import { describe, expect, it } from "vitest";
import { ingredients, recipes } from "../src/db/schema.js";
import { AppError } from "../src/lib/errors.js";
import type { FetchedPage, PageFetcher } from "../src/lib/safeFetch.js";
import { archiveIngredient, addAlias } from "../src/services/ingredients.js";
import {
  cleanSourceUrl,
  findStepLinks,
  importRecipe,
  MAX_IMPORTS_PER_HOUSEHOLD,
  MAX_INGREDIENT_LINES,
  MAX_STEPS,
  matchIngredientName,
  normalizeSourceUrl,
} from "../src/services/recipeImport.js";
import { createRecipe } from "../src/services/recipes.js";
import { addIngredient, makeTestCtx } from "./helpers.js";

const URL_IN = "https://www.example.com/recipes/chili/?utm_source=news#reviews";

const RECIPE = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", name: "Example Kitchen" },
    {
      "@type": "Recipe",
      name: "Weeknight Chili",
      description: "<p>Warm &amp; quick.</p>",
      url: "https://www.example.com/recipes/chili/",
      image: ["https://cdn.example.com/chili.jpg"],
      author: { "@type": "Person", name: "Jane Cook" },
      publisher: { "@type": "Organization", name: "Example Kitchen" },
      recipeYield: ["6", "6 servings"],
      prepTime: "PT15M",
      cookTime: "PT1H",
      totalTime: "PT1H15M",
      recipeCategory: "Dinner",
      keywords: "chili, beans",
      recipeIngredient: [
        "For the chili:",
        "1 large yellow onion, diced",
        "2 cloves garlic, minced",
        "1 pound ground beef",
        "1 (14 oz) can diced tomatoes",
        "2 tbsp chopped fresh cilantro",
        "1 cup boneless skinless chicken thighs",
        "Salt, to taste",
        "1 sprinkle of mystery spice",
      ],
      recipeInstructions: [
        {
          "@type": "HowToSection",
          name: "Cook",
          itemListElement: [
            { "@type": "HowToStep", text: "Fry the yellow onions and garlic until soft." },
            { "@type": "HowToStep", text: "Add the ground beef and the tomatoes. Season with salt." },
          ],
        },
        { "@type": "HowToStep", text: "Top with cilantro." },
        { "@type": "HowToStep", text: "Serve hot." },
      ],
    },
  ],
};

const html = (...blocks: unknown[]): string =>
  `<html><head>${blocks.map((block) => `<script type="application/ld+json">${JSON.stringify(block)}</script>`).join("")}</head></html>`;

function fetcher(page: string, finalUrl = "https://www.example.com/recipes/chili/"): PageFetcher & { urls: string[] } {
  const urls: string[] = [];
  const open = (async (url: string): Promise<FetchedPage> => {
    urls.push(url);
    return { html: page, finalUrl };
  }) as PageFetcher & { urls: string[] };
  open.urls = urls;
  return open;
}

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected an AppError");
}

const INGREDIENTS = ["Yellow onion", "Garlic", "Ground beef", "Tomatoes", "Cilantro", "Chicken thighs", "Salt"];

describe("importRecipe", () => {
  it("builds a draft with parsed lines, matches and step links, and saves nothing", async () => {
    const { ctx, db } = makeTestCtx({ ingredients: INGREDIENTS });
    const open = fetcher(html(RECIPE));

    const { draft, existing } = await importRecipe(ctx, URL_IN, { fetchPage: open });

    expect(open.urls).toEqual(["https://www.example.com/recipes/chili/?utm_source=news#reviews"]);
    expect(existing).toEqual([]);
    expect(draft).toMatchObject({
      title: "Weeknight Chili",
      description: "Warm & quick.",
      sourceUrl: "https://www.example.com/recipes/chili/",
      sourceName: "Example Kitchen",
      author: "Jane Cook",
      imageUrl: "https://cdn.example.com/chili.jpg",
      servings: 6,
      yieldText: null,
      prepMinutes: 15,
      cookMinutes: 60,
      totalMinutes: 75,
      cuisine: null,
      mealTypes: ["dinner"],
      tags: ["chili", "beans"],
      equipment: [],
      nutrition: null,
    });

    // The group heading line is dropped; every other line stays, in order.
    expect(draft.ingredients.map((line) => [line.name, line.qty, line.unit, line.match?.name ?? null])).toEqual([
      ["yellow onion", 1, "large", "Yellow Onion"],
      ["garlic", 2, "clove", "Garlic"],
      ["ground beef", 1, "lb", "Ground Beef"],
      ["diced tomatoes", 1, "can", "Tomatoes"],
      ["fresh cilantro", 2, "tbsp", "Cilantro"],
      ["boneless skinless chicken thighs", 1, "cup", "Chicken Thighs"],
      ["salt", null, null, "Salt"],
      ["sprinkle of mystery spice", 1, null, null],
    ]);
    expect(draft.ingredients[6]).toMatchObject({ scalingExempt: true, prepNote: "to taste" });
    expect(draft.ingredients[1]).toMatchObject({ originalText: "2 cloves garlic, minced", prepNote: "minced" });

    expect(draft.steps).toEqual([
      {
        text: "Fry the yellow onions and garlic until soft.",
        groupLabel: "Cook",
        imageUrl: null,
        links: [
          { ingredientIndex: 0 },
          { ingredientIndex: 1 },
        ],
      },
      {
        text: "Add the ground beef and the tomatoes. Season with salt.",
        groupLabel: "Cook",
        imageUrl: null,
        links: [
          { ingredientIndex: 2 },
          { ingredientIndex: 3 },
          { ingredientIndex: 6 },
        ],
      },
      { text: "Top with cilantro.", groupLabel: null, imageUrl: null, links: [{ ingredientIndex: 4 }] },
      { text: "Serve hot.", groupLabel: null, imageUrl: null, links: [] },
    ]);

    // Nothing was created: same ingredients, no recipe.
    expect(db.select().from(ingredients).all()).toHaveLength(INGREDIENTS.length);
    expect(db.select().from(recipes).all()).toHaveLength(0);
  });

  it("uses the final url when the page names another site, and the host as source name", async () => {
    const { ctx } = makeTestCtx();
    const other = html({ ...RECIPE["@graph"][1], url: "https://evil.example.net/copy", publisher: undefined });
    const { draft } = await importRecipe(ctx, "https://www.example.com/r", {
      fetchPage: fetcher(other, "https://www.example.com/r?utm_medium=x&id=3#top"),
    });
    expect(draft.sourceUrl).toBe("https://www.example.com/r?id=3");
    expect(draft.sourceName).toBe("example.com");
  });

  it("lists household recipes with the same source link, compared in normalized form", async () => {
    const { ctx } = makeTestCtx({ ingredients: ["Onion"] });
    const same = createRecipe(ctx, { title: "Saved chili", sourceUrl: "https://www.example.com/recipes/chili#notes" });
    createRecipe(ctx, { title: "Other", sourceUrl: "https://www.example.com/recipes/other" });
    createRecipe(ctx, { title: "Authored" });

    const { existing } = await importRecipe(ctx, URL_IN, { fetchPage: fetcher(html(RECIPE)) });
    expect(existing).toEqual([{ id: same.id, slug: same.slug, title: "Saved chili" }]);
  });

  it("does not see recipes of another household", async () => {
    const first = makeTestCtx();
    const second = makeTestCtx();
    createRecipe(second.ctx, { title: "Theirs", sourceUrl: "https://www.example.com/recipes/chili/" });
    const { existing } = await importRecipe(first.ctx, URL_IN, { fetchPage: fetcher(html(RECIPE)) });
    expect(existing).toEqual([]);
  });

  describe("errors", () => {
    it("is validation for a link that is not http or https", async () => {
      const { ctx } = makeTestCtx();
      const open = fetcher("");
      for (const bad of ["", "chili", "ftp://example.com/x", "file:///etc/hosts", "http://u:p@example.com/"]) {
        expect((await failure(importRecipe(ctx, bad, { fetchPage: open }))).code).toBe("validation");
      }
      expect(open.urls).toEqual([]);
    });

    it("is no_recipe when the page has no readable recipe", async () => {
      const { ctx } = makeTestCtx();
      const pages = [
        "<html><body>Just text</body></html>",
        html({ "@type": "Article", headline: "Blog" }),
        '<script type="application/ld+json">{ broken</script>',
        html({ "@type": "Recipe", name: "Empty" }),
      ];
      for (const page of pages) {
        const error = await failure(importRecipe(ctx, "https://example.com/x", { fetchPage: fetcher(page) }));
        expect(error.code).toBe("unprocessable");
        expect(error.details).toEqual({ reason: "no_recipe" });
        expect(error.message).toBe("This page has no recipe data we can read. Add the recipe by hand.");
      }
    });

    it("passes on the errors of the fetcher", async () => {
      const { ctx } = makeTestCtx();
      for (const reason of ["not_html", "fetch_failed", "too_large", "blocked_address"]) {
        const open: PageFetcher = async () => {
          throw new AppError("unprocessable", "x", { reason });
        };
        const error = await failure(importRecipe(ctx, "https://example.com/x", { fetchPage: open }));
        expect(error.details).toEqual({ reason });
      }
    });

    it("is blocked_address for a private link with the default fetcher", async () => {
      const { ctx } = makeTestCtx();
      const error = await failure(importRecipe(ctx, "http://169.254.169.254/latest/meta-data/"));
      expect(error.details).toEqual({ reason: "blocked_address" });
    });
  });
});

describe("matchIngredientName", () => {
  it("tries the name, an alias, plural forms, then shorter endings", () => {
    const { ctx } = makeTestCtx({ ingredients: ["Yellow onion", "Onion", "Chicken thighs", "Butter"] });
    const garlic = addIngredient(ctx, "Garlic");
    addAlias(ctx, garlic.id, "garlic cloves");

    expect(matchIngredientName(ctx, "yellow onion")?.name).toBe("Yellow Onion");
    expect(matchIngredientName(ctx, "yellow onions")?.name).toBe("Yellow Onion");
    expect(matchIngredientName(ctx, "large red onion")?.name).toBe("Onion");
    expect(matchIngredientName(ctx, "boneless skinless chicken thigh")?.name).toBe("Chicken Thighs");
    expect(matchIngredientName(ctx, "garlic cloves")?.id).toBe(garlic.id);
    expect(matchIngredientName(ctx, "butter or margarine")?.name).toBe("Butter");
    expect(matchIngredientName(ctx, "unsalted butter")?.name).toBe("Butter");
    expect(matchIngredientName(ctx, "mystery spice")).toBeNull();
    expect(matchIngredientName(ctx, "")).toBeNull();
  });

  it("does not guess for two things in one line", () => {
    const { ctx } = makeTestCtx({ ingredients: ["Pepper"] });
    expect(matchIngredientName(ctx, "salt and pepper")).toBeNull();
  });

  it("does not match an archived ingredient", () => {
    const { ctx } = makeTestCtx();
    const rice = addIngredient(ctx, "Rice");
    archiveIngredient(ctx, rice.id);
    expect(matchIngredientName(ctx, "rice")).toBeNull();
  });
});

describe("findStepLinks", () => {
  const terms = [["onion", "yellow onion"], ["tomato"], ["berry"], ["egg"], ["ab"]];

  it("links whole words in singular or plural, in any case", () => {
    expect(findStepLinks("Dice the ONIONS and tomatoes.", terms)).toEqual([0, 1]);
    expect(findStepLinks("Add one tomato", terms)).toEqual([1]);
    expect(findStepLinks("Fold in the berries, then the egg.", terms)).toEqual([2, 3]);
  });

  it("does not link a part of a word", () => {
    expect(findStepLinks("Use the onionskin and eggplant. Tomatoey.", terms)).toEqual([]);
    expect(findStepLinks("Add some yellow onion", terms)).toEqual([0]);
  });

  it("uses the aliases and the matched name of an imported line", async () => {
    const { ctx } = makeTestCtx();
    const scallion = addIngredient(ctx, "Scallions");
    addAlias(ctx, scallion.id, "green onions");
    const page = html({
      "@type": "Recipe",
      name: "Noodles",
      recipeIngredient: ["3 spring onions, sliced", "1 cup rice"],
      recipeInstructions: ["Slice the green onions.", "Top with Scallions.", "Boil the rice.", "Slice the spring onion."],
    });
    const { draft } = await importRecipe(ctx, "https://example.com/n", { fetchPage: fetcher(page, "https://example.com/n") });
    expect(draft.ingredients[0]?.match).toBeNull();
    // An unmatched line still links by its parsed name.
    expect(draft.steps.map((step) => step.links.map((link) => link.ingredientIndex))).toEqual([[], [], [1], [0]]);

    // After the household adds an alias for the parsed name, the alias links the first step
    // that names the line; later steps get no second whole-line link.
    addAlias(ctx, scallion.id, "spring onions");
    const again = await importRecipe(ctx, "https://example.com/n", { fetchPage: fetcher(page, "https://example.com/n") });
    expect(again.draft.ingredients[0]?.match?.name).toBe("Scallions");
    expect(again.draft.steps.map((step) => step.links.map((link) => link.ingredientIndex))).toEqual([[0], [], [1], []]);
  });
});

describe("source links", () => {
  it("cleans a link: no fragment, no utm_* parameters", () => {
    expect(cleanSourceUrl("https://a.com/x/?utm_source=a&id=2&UTM_medium=b#top")).toBe("https://a.com/x/?id=2");
  });

  it("normalizes a link for comparison", () => {
    expect(normalizeSourceUrl("https://A.com/x/?utm_campaign=1#c")).toBe("https://a.com/x");
    expect(normalizeSourceUrl("https://a.com/x")).toBe("https://a.com/x");
    expect(normalizeSourceUrl("https://a.com/")).toBe("https://a.com");
    expect(normalizeSourceUrl("https://a.com/x?id=1")).not.toBe(normalizeSourceUrl("https://a.com/x?id=2"));
  });
});

describe("importRecipe: limits", () => {
  it("refuses a page with too many ingredient lines or steps", async () => {
    const { ctx } = makeTestCtx({ ingredients: INGREDIENTS });
    const base = { "@type": "Recipe", name: "Big" };
    const manyLines = {
      ...base,
      recipeIngredient: Array.from({ length: MAX_INGREDIENT_LINES + 1 }, (_, index) => `${index + 1} cup flour`),
      recipeInstructions: ["Mix."],
    };
    const manySteps = {
      ...base,
      recipeIngredient: ["1 cup flour"],
      recipeInstructions: Array.from({ length: MAX_STEPS + 1 }, (_, index) => `Step ${index + 1}.`),
    };
    for (const recipe of [manyLines, manySteps]) {
      const error = await failure(importRecipe(ctx, URL_IN, { fetchPage: fetcher(html(recipe)) }));
      expect(error.code).toBe("unprocessable");
      expect(error.details).toEqual({ reason: "too_large" });
    }
  });

  it("refuses an import over the household limit, then accepts one when a slot is free", async () => {
    const { ctx } = makeTestCtx({ ingredients: INGREDIENTS });
    let release: () => void = () => undefined;
    // The project's TypeScript lib has no Promise.withResolvers.
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = (async (): Promise<FetchedPage> => {
      await gate;
      return { html: html(RECIPE), finalUrl: "https://www.example.com/recipes/chili/" };
    }) as PageFetcher;
    const running = Array.from({ length: MAX_IMPORTS_PER_HOUSEHOLD }, () => importRecipe(ctx, URL_IN, { fetchPage: slow }));

    const error = await failure(importRecipe(ctx, URL_IN, { fetchPage: slow }));
    expect(error.code).toBe("unavailable");

    release();
    await Promise.all(running);
    const { draft } = await importRecipe(ctx, URL_IN, { fetchPage: fetcher(html(RECIPE)) });
    expect(draft.title).toBe("Weeknight Chili");
  });
});
