import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.js";
import {
  BlockedAddressError,
  fetchPage,
  guardedLookup,
  isBlockedAddress,
  nodeTransport,
  parseWebUrl,
  type Transport,
  type TransportResponse,
} from "../src/lib/safeFetch.js";

const BLOCKED = [
  "0.0.0.0",
  "0.1.2.3",
  "10.0.0.1",
  "10.255.255.255",
  "100.64.0.1",
  "100.127.255.255",
  "127.0.0.1",
  "127.255.0.9",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.1.1",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "239.255.255.250",
  "255.255.255.255",
  "::",
  "::1",
  "[::1]",
  "fc00::1",
  "fd12:3456:789a::1",
  "fe80::1",
  "febf::1",
  "ff02::1",
  "::ffff:127.0.0.1",
  "::ffff:7f00:1",
  "::ffff:10.1.2.3",
  "::ffff:a9fe:a9fe",
  "::127.0.0.1",
  "64:ff9b::7f00:1",
  "2002:7f00:1::1",
  "2002:a00:1::",
  "2001::1",
  "2001:db8::1",
  "fe80::1%eth0",
  "not an address",
  "999.1.1.1",
];

const PUBLIC = [
  "1.1.1.1",
  "8.8.8.8",
  "93.184.216.34",
  "100.63.255.255",
  "100.128.0.1",
  "172.15.255.255",
  "172.32.0.1",
  "192.169.0.1",
  "169.253.1.1",
  "223.255.255.255",
  "2606:4700:4700::1111",
  "2a00:1450:4001:81b::200e",
  "::ffff:8.8.8.8",
  "2002:808:808::1",
];

const BLOCKED_V6_RANGES = ["64:ff9b:1::1", "64:ff9b:1:2::3", "100::1", "100::ffff", "2001:1::1", "2001:1ff::1", "::ffff:0:10.0.0.1", "::ffff:0:127.0.0.1"];
const PUBLIC_V6_RANGES = ["64:ff9b::808:808", "::ffff:0:8.8.8.8", "2001:200::1", "2001:4860:4860::8888"];

describe("isBlockedAddress: IPv6 special ranges", () => {
  it.each(BLOCKED_V6_RANGES)("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(PUBLIC_V6_RANGES)("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("isBlockedAddress", () => {
  it.each(BLOCKED)("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(PUBLIC)("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("guardedLookup", () => {
  function lookup(hostname: string, all = false): Promise<{ error: Error | null; address: unknown }> {
    return new Promise((resolve) => {
      guardedLookup(hostname, { all }, (error, address) => resolve({ error, address }));
    });
  }

  it("refuses the address that a name resolves to", async () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      const result = await lookup(host);
      expect(result.error).toBeInstanceOf(BlockedAddressError);
    }
    expect((await lookup("127.0.0.1", true)).error).toBeInstanceOf(BlockedAddressError);
  });

  it("returns a public address in both callback shapes", async () => {
    const single = await lookup("8.8.8.8");
    expect(single.error).toBeNull();
    expect(single.address).toBe("8.8.8.8");
    const all = await lookup("8.8.8.8", true);
    expect(all.address).toEqual([{ address: "8.8.8.8", family: 4 }]);
  });
});

describe("parseWebUrl", () => {
  it.each(["", "not a url", "ftp://example.com/a", "file:///etc/passwd", "javascript:alert(1)", "http://user:pass@example.com/", "http://"])(
    "rejects %j",
    (raw) => {
      expect(() => parseWebUrl(raw)).toThrowError(AppError);
      try {
        parseWebUrl(raw);
      } catch (error) {
        expect((error as AppError).code).toBe("validation");
      }
    },
  );

  it("accepts http and https links", () => {
    expect(parseWebUrl(" https://example.com/a ").href).toBe("https://example.com/a");
    expect(parseWebUrl("http://example.com").protocol).toBe("http:");
  });
});

// ---------------------------------------------------------------------------
// fetchPage with a fake transport
// ---------------------------------------------------------------------------

interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array | Uint8Array[];
}

function reply({ status = 200, headers = { "content-type": "text/html; charset=utf-8" }, body = "<html></html>" }: FakeReply): TransportResponse {
  const chunks = Array.isArray(body) ? body : [typeof body === "string" ? new TextEncoder().encode(body) : body];
  return {
    status,
    headers,
    body: (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
    close: () => undefined,
  };
}

/** Transport that answers from a table keyed by URL and records what it was asked. */
function fakeTransport(table: Record<string, FakeReply>): Transport & { calls: string[]; headers: Record<string, string>[] } {
  const calls: string[] = [];
  const headers: Record<string, string>[] = [];
  const transport: Transport = async (url, sent) => {
    calls.push(url.href);
    headers.push(sent);
    const found = table[url.href];
    if (!found) throw new Error(`unexpected request ${url.href}`);
    return reply(found);
  };
  return Object.assign(transport, { calls, headers });
}

async function reason(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected the fetch to fail");
}

describe("fetchPage", () => {
  it("returns the html and the final url, and sends browser-like headers", async () => {
    const transport = fakeTransport({ "https://example.com/r": { body: "<p>Hi</p>" } });
    const page = await fetchPage("https://example.com/r", { transport });
    expect(page).toEqual({ html: "<p>Hi</p>", finalUrl: "https://example.com/r" });
    expect(transport.headers[0]?.["user-agent"]).toMatch(/Mozilla\/5\.0/);
    expect(transport.headers[0]?.accept).toContain("text/html");
  });

  it("follows redirects and returns the last url", async () => {
    const transport = fakeTransport({
      "https://example.com/a": { status: 301, headers: { location: "/b" } },
      "https://example.com/b": { status: 302, headers: { location: "https://other.example.org/c" } },
      "https://other.example.org/c": { body: "done" },
    });
    const page = await fetchPage("https://example.com/a", { transport });
    expect(page.finalUrl).toBe("https://other.example.org/c");
    expect(transport.calls).toHaveLength(3);
  });

  it("checks every redirect hop: a redirect to a private address is blocked", async () => {
    for (const target of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:8080/", "http://[::1]/", "http://2130706433/", "http://10.0.0.5/"]) {
      const transport = fakeTransport({ "https://example.com/a": { status: 302, headers: { location: target } } });
      const error = await reason(fetchPage("https://example.com/a", { transport }));
      expect(error.details).toMatchObject({ reason: "blocked_address" });
      expect(transport.calls).toEqual(["https://example.com/a"]);
    }
  });

  it("refuses a redirect to another scheme", async () => {
    const transport = fakeTransport({ "https://example.com/a": { status: 302, headers: { location: "file:///etc/passwd" } } });
    const error = await reason(fetchPage("https://example.com/a", { transport }));
    expect(error.code).toBe("validation");
  });

  it("stops after 5 redirects", async () => {
    const table: Record<string, FakeReply> = {};
    for (let index = 0; index < 8; index += 1) {
      table[`https://example.com/${index}`] = { status: 302, headers: { location: `/${index + 1}` } };
    }
    const transport = fakeTransport(table);
    const error = await reason(fetchPage("https://example.com/0", { transport }));
    expect(error.details).toMatchObject({ reason: "fetch_failed" });
    expect(transport.calls).toHaveLength(6);
  });

  it("blocks an IP literal and a local name before any connection", async () => {
    const transport = fakeTransport({});
    for (const url of ["http://127.0.0.1/", "http://[::1]:8080/x", "http://169.254.169.254/", "http://0x7f.1/", "http://192.168.0.10/"]) {
      const error = await reason(fetchPage(url, { transport }));
      expect(error.code).toBe("unprocessable");
      expect(error.details).toMatchObject({ reason: "blocked_address" });
    }
    expect(transport.calls).toEqual([]);
    // The default transport resolves the name itself and refuses what it finds.
    const local = await reason(fetchPage("http://localhost:9/"));
    expect(local.details).toMatchObject({ reason: "blocked_address" });
  });

  it("reports a status that is not 2xx", async () => {
    const transport = fakeTransport({
      "https://example.com/missing": { status: 404 },
      "https://example.com/denied": { status: 403 },
      "https://example.com/broken": { status: 500 },
    });
    for (const [path, status] of [["missing", 404], ["denied", 403], ["broken", 500]] as const) {
      const error = await reason(fetchPage(`https://example.com/${path}`, { transport }));
      expect(error.details).toEqual({ reason: "fetch_failed", status });
    }
  });

  it("reports a network error as fetch_failed", async () => {
    const transport: Transport = async () => {
      throw new Error("ECONNRESET");
    };
    const error = await reason(fetchPage("https://example.com/", { transport }));
    expect(error.details).toEqual({ reason: "fetch_failed" });
  });

  it("stops after the timeout", async () => {
    const transport: Transport = (_url, _headers, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    const error = await reason(fetchPage("https://example.com/", { transport, timeoutMs: 20 }));
    expect(error.details).toEqual({ reason: "fetch_failed" });
    expect(error.message).toMatch(/too long/);
  });

  it("accepts text/html and application/xhtml+xml only", async () => {
    const transport = fakeTransport({
      "https://example.com/xhtml": { headers: { "content-type": "Application/XHTML+xml" }, body: "<x/>" },
      "https://example.com/json": { headers: { "content-type": "application/json" }, body: "{}" },
      "https://example.com/pdf": { headers: { "content-type": "application/pdf" }, body: "%PDF" },
      "https://example.com/none": { headers: {}, body: "x" },
    });
    expect((await fetchPage("https://example.com/xhtml", { transport })).html).toBe("<x/>");
    for (const path of ["json", "pdf", "none"]) {
      const error = await reason(fetchPage(`https://example.com/${path}`, { transport }));
      expect(error.details).toEqual({ reason: "not_html" });
    }
  });

  it("refuses a body over the limit, by header and while streaming", async () => {
    const transport = fakeTransport({
      "https://example.com/declared": { headers: { "content-type": "text/html", "content-length": "5000" }, body: "x" },
      "https://example.com/streamed": { body: [new Uint8Array(600), new Uint8Array(600)] },
      "https://example.com/fits": { body: [new Uint8Array(600).fill(97), new Uint8Array(400).fill(97)] },
    });
    for (const path of ["declared", "streamed"]) {
      const error = await reason(fetchPage(`https://example.com/${path}`, { transport, maxBytes: 1000 }));
      expect(error.details).toEqual({ reason: "too_large" });
    }
    expect((await fetchPage("https://example.com/fits", { transport, maxBytes: 1000 })).html).toHaveLength(1000);
  });

  it("decodes the charset of the header, then of a meta tag, then utf-8", async () => {
    const latin1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]); // "café" in latin-1
    const transport = fakeTransport({
      "https://example.com/header": { headers: { "content-type": "text/html; charset=ISO-8859-1" }, body: latin1 },
      "https://example.com/meta": {
        headers: { "content-type": "text/html" },
        body: Uint8Array.from([...new TextEncoder().encode('<meta charset="iso-8859-1">'), ...latin1]),
      },
      "https://example.com/default": { headers: { "content-type": "text/html" }, body: "café" },
      "https://example.com/unknown": { headers: { "content-type": "text/html; charset=nonsense-9" }, body: "café" },
    });
    expect((await fetchPage("https://example.com/header", { transport })).html).toBe("café");
    expect((await fetchPage("https://example.com/meta", { transport })).html).toContain("café");
    expect((await fetchPage("https://example.com/default", { transport })).html).toBe("café");
    expect((await fetchPage("https://example.com/unknown", { transport })).html).toBe("café");
  });
});

// ---------------------------------------------------------------------------
// The real transport against a server on this machine
// ---------------------------------------------------------------------------

describe("nodeTransport", () => {
  let server: Server | undefined;

  afterEach(async () => {
    const open = server;
    server = undefined;
    if (open) await new Promise<void>((resolve) => open.close(() => resolve()));
  });

  async function serve(handler: Parameters<typeof createServer>[1]): Promise<URL> {
    const created = createServer(handler);
    server = created;
    await new Promise<void>((resolve) => created.listen(0, "127.0.0.1", () => resolve()));
    return new URL(`http://127.0.0.1:${(created.address() as AddressInfo).port}/page`);
  }

  async function text(response: TransportResponse): Promise<string> {
    const parts: Uint8Array[] = [];
    for await (const chunk of response.body) parts.push(chunk);
    return Buffer.concat(parts).toString("utf8");
  }

  it("sends the headers and reads a gzip body", async () => {
    let seen = "";
    const url = await serve((request, response) => {
      seen = String(request.headers["user-agent"]);
      response.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      response.end(gzipSync("<p>zipped café</p>"));
    });
    const response = await nodeTransport(url, { "user-agent": "test-agent", "accept-encoding": "gzip" }, AbortSignal.timeout(2000));
    expect(response.status).toBe(200);
    expect(await text(response)).toBe("<p>zipped café</p>");
    expect(seen).toBe("test-agent");
  });

  it("does not follow a redirect by itself", async () => {
    const url = await serve((_request, response) => {
      response.writeHead(302, { location: "http://127.0.0.1:1/" });
      response.end();
    });
    const response = await nodeTransport(url, {}, AbortSignal.timeout(2000));
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe("http://127.0.0.1:1/");
    response.close();
  });

  it("is never reached for a loopback server by fetchPage", async () => {
    let hits = 0;
    const url = await serve((_request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<p>secret</p>");
    });
    const error = await reason(fetchPage(url.href));
    expect(error.details).toEqual({ reason: "blocked_address" });
    expect(hits).toBe(0);
  });
});
