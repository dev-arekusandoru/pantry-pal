/**
 * Fetch a web page on behalf of a user. The hosted server opens links that users type, so every
 * connection is guarded against SSRF: only http/https, and the address that the socket really
 * connects to (not a name that was checked earlier) must be public. Redirects are followed by hand
 * and each hop is checked again.
 */
import dns from "node:dns";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { pipeline, type Readable, type Transform } from "node:stream";
import zlib from "node:zlib";
import { AppError } from "./errors.js";

export type FetchFailureReason = "not_html" | "fetch_failed" | "too_large" | "blocked_address";

export interface FetchedPage {
  html: string;
  /** URL of the page after redirects. */
  finalUrl: string;
}

/** Opens a page and returns its text. Tests inject a fake one so no test reads the network. */
export type PageFetcher = (url: string) => Promise<FetchedPage>;

export interface TransportResponse {
  status: number;
  /** Lowercase header names. */
  headers: Record<string, string | string[] | undefined>;
  /** Decoded body bytes. */
  body: AsyncIterable<Uint8Array>;
  /** Stop reading and close the connection. */
  close(): void;
}

/** One HTTP request without redirects. The default talks to the network; tests inject a fake. */
export type Transport = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<TransportResponse>;

export interface FetchPageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  transport?: Transport;
}

export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

const REQUEST_HEADERS: Record<string, string> = {
  "user-agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "accept-encoding": "gzip, deflate, br",
  "upgrade-insecure-requests": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
};

// ---------------------------------------------------------------------------
// Address check
// ---------------------------------------------------------------------------

/** Error that the guarded `lookup` raises, so the caller can tell it from a network failure. */
export class BlockedAddressError extends Error {
  constructor(readonly address: string) {
    super(`Blocked address ${address}`);
    this.name = "BlockedAddressError";
  }
}

/** [network, prefix length] pairs of IPv4 ranges that are not public. */
const BLOCKED_V4: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // "this" network
  [0x0a000000, 8], // private
  [0x64400000, 10], // carrier-grade NAT 100.64/10
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local, cloud metadata (169.254.169.254)
  [0xac100000, 12], // private 172.16/12
  [0xc0000000, 24], // IETF protocol assignments
  [0xc0000200, 24], // documentation
  [0xc0a80000, 16], // private 192.168/16
  [0xc6120000, 15], // benchmarking 198.18/15
  [0xc6336400, 24], // documentation
  [0xcb007100, 24], // documentation
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved, broadcast
];

function parseV4(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function blockedV4(value: number): boolean {
  return BLOCKED_V4.some(([network, bits]) => {
    const size = 2 ** (32 - bits);
    return value >= network && value < network + size;
  });
}

/** Eight 16-bit groups of an IPv6 address, or null when the text is not valid. */
function parseV6(raw: string): number[] | null {
  let address = raw;
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);

  // A dotted IPv4 tail ("::ffff:1.2.3.4") stands for the last two groups.
  const tail = address.lastIndexOf(":");
  if (address.includes(".")) {
    const v4 = parseV4(address.slice(tail + 1));
    if (v4 === null) return null;
    address = `${address.slice(0, tail + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }

  const halves = address.split("::");
  if (halves.length > 2) return null;
  const toGroups = (text: string): number[] | null => {
    if (text === "") return [];
    const groups: number[] = [];
    for (const part of text.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0] ?? "");
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toGroups(halves[1] ?? "");
  if (rest === null) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

const v4From = (high: number, low: number): number => high * 65536 + low;

function blockedV6(groups: number[]): boolean {
  const g = groups as [number, number, number, number, number, number, number, number];
  const firstFiveZero = g.slice(0, 5).every((group) => group === 0);
  // ::/96 (unspecified, loopback, deprecated IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped).
  if (firstFiveZero && (g[5] === 0 || g[5] === 0xffff)) {
    return g[5] === 0 && g[6] === 0 && g[7] <= 1 ? true : blockedV4(v4From(g[6], g[7]));
  }
  // 64:ff9b::/96 NAT64 carries an IPv4 address; 64:ff9b:1::/48 is local-use NAT64.
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    if (g[2] === 1) return true;
    return g.slice(2, 6).every((group) => group === 0) ? blockedV4(v4From(g[6], g[7])) : false;
  }
  // 100::/64 discard-only.
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // ::ffff:0:a.b.c.d (SIIT, ::ffff:0:0:0/96) carries an IPv4 address.
  if (g.slice(0, 4).every((group) => group === 0) && g[4] === 0xffff && g[5] === 0) {
    return blockedV4(v4From(g[6], g[7]));
  }
  // 2002::/16 6to4 carries an IPv4 address.
  if (g[0] === 0x2002) return blockedV4(v4From(g[1], g[2]));
  // 2001::/23 IETF protocol assignments (includes Teredo), 2001:db8::/32 documentation.
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0x0db8)) return true;
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

/** True when the IP address is not a public unicast address (or is not an IP address at all). */
export function isBlockedAddress(address: string): boolean {
  const text = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  if (net.isIPv4(text)) {
    const value = parseV4(text);
    return value === null || blockedV4(value);
  }
  const groups = net.isIPv6(text) ? parseV6(text) : null;
  return groups === null || blockedV6(groups);
}

/**
 * `lookup` for http.request. It resolves the name itself and refuses when any address is not
 * public, so the check covers the address the socket connects to.
 */
export const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 4);
      return;
    }
    const blocked = addresses.find((entry) => isBlockedAddress(entry.address));
    if (blocked) {
      callback(new BlockedAddressError(blocked.address), "", 4);
      return;
    }
    if (options.all) {
      callback(null, addresses);
      return;
    }
    const first = addresses[0];
    if (!first) {
      callback(new Error(`No address for ${hostname}`), "", 4);
      return;
    }
    callback(null, first.address, first.family);
  });
};

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

const DECODERS: Record<string, () => Transform> = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
};

/** Wraps a response body: decompresses it, and silences the late errors of an aborted stream. */
function decodedBody(stream: Readable, contentEncoding: unknown): Readable {
  const encoding = String(contentEncoding ?? "").trim().toLowerCase();
  const makeDecoder = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding] : undefined;
  const body: Readable = makeDecoder ? pipeline(stream, makeDecoder(), () => undefined) : stream;
  // An aborted stream raises late errors; the reader already handles the first one.
  body.on("error", () => undefined);
  return body;
}

/** Plain http: one HTTP/1.1 request with the guarded lookup. */
function http1Request(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  socket?: tls.TLSSocket,
): Promise<TransportResponse> {
  // The compiler target has no Promise.withResolvers, so the executor form stays.
  return new Promise<TransportResponse>((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        headers,
        agent: false,
        signal,
        ...(socket ? { createConnection: () => socket } : { lookup: guardedLookup }),
      },
      (response) => {
        const body = decodedBody(response, response.headers["content-encoding"]);
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body,
          close: () => {
            response.destroy();
            body.destroy();
          },
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

/** One HTTP/2 request on a TLS socket that already agreed on `h2`. */
function http2Request(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  socket: tls.TLSSocket,
): Promise<TransportResponse> {
  return new Promise<TransportResponse>((resolve, reject) => {
    const session = http2.connect(url.origin, { createConnection: () => socket });
    const closeSession = () => {
      if (!session.destroyed) session.destroy();
    };
    session.on("error", reject);
    signal.addEventListener("abort", closeSession, { once: true });
    const stream = session.request({ ":method": "GET", ":path": `${url.pathname}${url.search}`, ...headers });
    stream.on("error", reject);
    stream.on("close", closeSession);
    stream.on("response", (responseHeaders) => {
      const body = decodedBody(stream, responseHeaders["content-encoding"]);
      resolve({
        status: Number(responseHeaders[":status"] ?? 0),
        headers: responseHeaders,
        body,
        close: () => {
          stream.destroy();
          body.destroy();
          closeSession();
        },
      });
    });
    stream.end();
  });
}

/** A TLS socket to the URL's host through the guarded lookup, offering HTTP/2 and HTTP/1.1. */
function tlsConnect(url: URL, signal: AbortSignal): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ...(net.isIP(host) === 0 ? { servername: host } : {}),
      ALPNProtocols: ["h2", "http/1.1"],
      lookup: guardedLookup,
    });
    const abort = () => socket.destroy(new Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
    socket.once("secureConnect", () => {
      signal.removeEventListener("abort", abort);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

/**
 * The default transport: HTTP/2 when the site offers it, else HTTP/1.1. Some bot filters refuse
 * Node's HTTP/1.1 client but accept its HTTP/2 client, so https offers both and lets the site pick.
 */
export const nodeTransport: Transport = async (url, headers, signal) => {
  if (url.protocol !== "https:") return http1Request(url, headers, signal);
  const socket = await tlsConnect(url, signal);
  return socket.alpnProtocol === "h2"
    ? http2Request(url, headers, signal, socket)
    : http1Request(url, headers, signal, socket);
};

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

function blocked(): AppError {
  return new AppError("unprocessable", "We cannot open this link. Use the link of a public web page.", {
    reason: "blocked_address" satisfies FetchFailureReason,
  });
}

function failed(message: string, status?: number): AppError {
  return new AppError("unprocessable", message, {
    reason: "fetch_failed" satisfies FetchFailureReason,
    ...(status === undefined ? {} : { status }),
  });
}

/** Parse a user link. Only http and https links without a password are accepted. */
export function parseWebUrl(raw: string): URL {
  const invalid = () =>
    new AppError("validation", "Enter a full link that starts with http:// or https://.");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalid();
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") throw invalid();
  if (url.username !== "" || url.password !== "") throw invalid();
  return url;
}

function headerText(headers: TransportResponse["headers"], name: string): string | null {
  const value = headers[name];
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined ? null : text;
}

function charsetOf(contentType: string, head: Uint8Array): string {
  const fromHeader = /charset\s*=\s*["']?([\w:.-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader;
  const sniff = new TextDecoder("latin1").decode(head.subarray(0, 4096));
  return (
    /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(sniff)?.[1] ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset=([\w:.-]+)/i.exec(sniff)?.[1] ??
    "utf-8"
  );
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const label = charsetOf(contentType, bytes);
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

async function readBody(response: TransportResponse, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(headerText(response.headers, "content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.close();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) {
        response.close();
        throw tooLarge();
      }
      chunks.push(chunk);
    }
  } catch (error) {
    response.close();
    throw error;
  }
  return Buffer.concat(chunks);
}

function tooLarge(): AppError {
  return new AppError("unprocessable", "This page is too large to read.", {
    reason: "too_large" satisfies FetchFailureReason,
  });
}

/**
 * Open a web page. Follows up to `maxRedirects` redirects by hand, checks every hop, and stops after
 * `timeoutMs` in total. Throws `AppError("unprocessable", …, { reason })` with one of
 * `blocked_address`, `fetch_failed`, `too_large` or `not_html`, and `AppError("validation")` for a
 * bad link.
 */
export async function fetchPage(rawUrl: string, options: FetchPageOptions = {}): Promise<FetchedPage> {
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const transport = options.transport ?? nodeTransport;
  const signal = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);

  let url = parseWebUrl(rawUrl);
  try {
    for (let hop = 0; ; hop += 1) {
      // The lookup guards names. An IP literal skips the lookup, so check it here.
      if (net.isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0 && isBlockedAddress(url.hostname)) {
        throw blocked();
      }
      const response = await transport(url, REQUEST_HEADERS, signal);

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        response.close();
        const location = headerText(response.headers, "location");
        if (location === null) throw failed("The site sent a bad redirect.", response.status);
        if (hop >= maxRedirects) throw failed("The link redirects too many times.");
        url = parseWebUrl(new URL(location, url).href);
        continue;
      }
      if (response.status < 200 || response.status > 299) {
        response.close();
        throw failed(statusMessage(response.status), response.status);
      }

      const contentType = headerText(response.headers, "content-type") ?? "";
      const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (mime !== "text/html" && mime !== "application/xhtml+xml") {
        response.close();
        throw new AppError(
          "unprocessable",
          "This link does not point to a web page. Add the recipe by hand.",
          { reason: "not_html" satisfies FetchFailureReason },
        );
      }

      const bytes = await readBody(response, maxBytes);
      return { html: decodeBody(bytes, contentType), finalUrl: url.href };
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (hasBlockedCause(error)) throw blocked();
    if (signal.aborted) throw failed("The site took too long to answer. Try again later.");
    throw failed("We could not open this page. Check the link and try again.");
  }
}

function hasBlockedCause(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (current instanceof BlockedAddressError) return true;
    if (current instanceof AggregateError && current.errors.some((inner) => inner instanceof BlockedAddressError)) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function statusMessage(status: number): string {
  if (status === 404 || status === 410) return "This page does not exist. Check the link.";
  if (status === 401 || status === 403 || status === 429) {
    return "This site does not let us read the page. Add the recipe by hand.";
  }
  return "We could not open this page. Check the link and try again.";
}
