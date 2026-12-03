import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SafeFetch from "../src/lib/safeFetch.js";
import { AppError } from "../src/lib/errors.js";

// The route calls the default page fetcher. Replace only the network part: no test reads the network.
const fetchPage = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/safeFetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof SafeFetch>()),
  fetchPage,
}));

import { createApp } from "../src/api/app.js";
import { createRecipe } from "../src/services/recipes.js";
import { makeTestApp } from "./helpers.js";

const PAGE = `<html><head><script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Pancakes",
  recipeIngredient: ["1 cup flour", "2 large eggs"],
  recipeInstructions: [{ "@type": "HowToStep", text: "Whisk the eggs into the flour." }],
})}</script></head></html>`;

interface ImportBody {
  draft: {
    title: string;
    sourceUrl: string;
    sourceName: string | null;
    ingredients: Array<{ name: string; match: { id: string; name: string } | null }>;
    steps: Array<{ links: Array<{ ingredientIndex: number }> }>;
  };
  existing: Array<{ id: string; slug: string; title: string }>;
}

describe("POST /api/v1/recipes/import", () => {
  beforeEach(() => {
    fetchPage.mockReset();
  });

  it("returns a draft with matches and links, and saves nothing", async () => {
    fetchPage.mockResolvedValue({ html: PAGE, finalUrl: "https://food.example.org/pancakes" });
    const { request, ctx } = makeTestApp({ ingredients: ["Flour", "Eggs"] });

    const response = await request<ImportBody>("POST", "/api/v1/recipes/import", { url: "https://food.example.org/pancakes" });

    expect(response.status).toBe(200);
    expect(fetchPage).toHaveBeenCalledWith("https://food.example.org/pancakes");
    expect(response.body.draft.title).toBe("Pancakes");
    expect(response.body.draft.sourceUrl).toBe("https://food.example.org/pancakes");
    expect(response.body.draft.sourceName).toBe("food.example.org");
    expect(response.body.draft.ingredients.map((line) => line.match?.name)).toEqual(["Flour", "Eggs"]);
    expect(response.body.draft.steps[0]?.links).toEqual([
      { ingredientIndex: 0 },
      { ingredientIndex: 1 },
    ]);
    expect(response.body.existing).toEqual([]);
    expect((await request<{ items: unknown[] }>("GET", "/api/v1/recipes")).body.items).toHaveLength(0);
    expect(ctx.householdId).toBeTruthy();
  });

  it("lists a recipe with the same source link", async () => {
    fetchPage.mockResolvedValue({ html: PAGE, finalUrl: "https://food.example.org/pancakes" });
    const { request, ctx } = makeTestApp();
    const saved = createRecipe(ctx, { title: "Old pancakes", sourceUrl: "https://food.example.org/pancakes/" });

    const response = await request<ImportBody>("POST", "/api/v1/recipes/import", { url: "https://food.example.org/pancakes?utm_source=x" });

    expect(response.status).toBe(200);
    expect(response.body.existing).toEqual([{ id: saved.id, slug: saved.slug, title: "Old pancakes" }]);
  });

  it("is 422 with the reason of the failure", async () => {
    const { request } = makeTestApp();
    fetchPage.mockRejectedValue(new AppError("unprocessable", "We could not open this page.", { reason: "fetch_failed", status: 404 }));
    const failed = await request<{ error: { code: string; details: unknown } }>("POST", "/api/v1/recipes/import", { url: "https://example.com/x" });
    expect(failed.status).toBe(422);
    expect(failed.body.error).toMatchObject({ code: "unprocessable", details: { reason: "fetch_failed", status: 404 } });

    fetchPage.mockResolvedValue({ html: "<html><body>Nothing</body></html>", finalUrl: "https://example.com/x" });
    const none = await request<{ error: { details: unknown } }>("POST", "/api/v1/recipes/import", { url: "https://example.com/x" });
    expect(none.status).toBe(422);
    expect(none.body.error.details).toEqual({ reason: "no_recipe" });
  });

  it("is 400 for a missing or bad link, without opening a page", async () => {
    const { request } = makeTestApp();
    for (const body of [{}, { url: "" }, { url: "ftp://example.com/a" }, { url: "recipe" }]) {
      const response = await request<{ error: { code: string } }>("POST", "/api/v1/recipes/import", body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("validation");
    }
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("needs a token", async () => {
    const { db, now } = (() => {
      const context = makeTestApp();
      return { db: context.db, now: context.ctx.now };
    })();
    const response = await createApp({ db, now }).request("/api/v1/recipes/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/x" }),
    });
    expect(response.status).toBe(401);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("is in the OpenAPI document with the RecipeImport component", async () => {
    const { app } = makeTestApp();
    const doc = (await (await app.request("/openapi.json")).json()) as {
      paths: Record<string, { post?: { responses: Record<string, unknown> } }>;
      components: { schemas: Record<string, unknown> };
    };
    expect(doc.paths["/api/v1/recipes/import"]?.post?.responses["200"]).toBeDefined();
    expect(doc.components.schemas.RecipeImport).toBeDefined();
  });
});
