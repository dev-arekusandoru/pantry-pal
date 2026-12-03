import { describe, expect, it } from "vitest";
import {
  cleanText,
  extractRecipe,
  firstNumber,
  jsonLdBlocks,
  parseDurationMinutes,
} from "../src/services/recipeJsonLd.js";

const PAGE_URL = "https://www.example.com/recipes/soup/";

/** A page with one JSON-LD block per argument (a string is written as is). */
function page(...blocks: unknown[]): string {
  const scripts = blocks
    .map((block) => `<script type="application/ld+json">${typeof block === "string" ? block : JSON.stringify(block)}</script>`)
    .join("\n");
  return `<!doctype html><html><head><title>Soup</title>${scripts}</head><body>Soup</body></html>`;
}

const BASE = {
  "@type": "Recipe",
  name: "Tomato Soup",
  recipeIngredient: ["2 cups tomatoes"],
  recipeInstructions: ["Cook."],
};

const recipeOf = (node: Record<string, unknown>) => extractRecipe(page({ "@context": "https://schema.org", ...BASE, ...node }), PAGE_URL);

describe("jsonLdBlocks", () => {
  it("finds ld+json blocks only, with any quoting and case", () => {
    const html = `
      <script>var a = 1;</script>
      <script type='application/ld+json'>{"a":1}</script>
      <SCRIPT TYPE=application/ld+json id=x>{"b":2}</SCRIPT>
      <script type="application/json">{"c":3}</script>`;
    expect(jsonLdBlocks(html)).toEqual(['{"a":1}', '{"b":2}']);
  });
});

describe("extractRecipe: finding the recipe", () => {
  it("reads a recipe inside @graph", () => {
    const html = page({
      "@context": "https://schema.org",
      "@graph": [{ "@type": "WebSite", name: "Example" }, { "@type": "Article", headline: "Blog" }, BASE],
    });
    expect(extractRecipe(html, PAGE_URL)?.title).toBe("Tomato Soup");
  });

  it("reads a recipe in a top-level array and an @type array", () => {
    const html = page([{ "@type": "BreadcrumbList" }, { ...BASE, "@type": ["Recipe", "NewsArticle"] }]);
    expect(extractRecipe(html, PAGE_URL)?.title).toBe("Tomato Soup");
  });

  it("reads a full IRI type and a recipe nested in mainEntity", () => {
    const html = page({ "@type": "WebPage", mainEntity: { ...BASE, "@type": "http://schema.org/Recipe" } });
    expect(extractRecipe(html, PAGE_URL)?.title).toBe("Tomato Soup");
  });

  it("skips a block that is not valid JSON and reads the next one", () => {
    const html = page('{"@type": "Recipe", name: broken', BASE);
    expect(extractRecipe(html, PAGE_URL)?.title).toBe("Tomato Soup");
  });

  it("repairs raw line breaks inside strings", () => {
    const html = page('{"@type":"Recipe","name":"Soup","recipeIngredient":["1 cup\nwater"],"recipeInstructions":"Boil."}');
    expect(extractRecipe(html, PAGE_URL)?.ingredientLines).toEqual(["1 cup water"]);
  });

  it("prefers the recipe that has ingredients", () => {
    const html = page({ "@type": "Recipe", name: "Teaser", recipeInstructions: "See below." }, BASE);
    expect(extractRecipe(html, PAGE_URL)?.title).toBe("Tomato Soup");
  });

  it("returns null without a recipe, without a title, or with nothing to cook", () => {
    expect(extractRecipe(page({ "@type": "Article", headline: "Hi" }), PAGE_URL)).toBeNull();
    expect(extractRecipe("<html><body>No data</body></html>", PAGE_URL)).toBeNull();
    expect(extractRecipe(page({ ...BASE, name: undefined }), PAGE_URL)).toBeNull();
    expect(extractRecipe(page({ "@type": "Recipe", name: "Empty" }), PAGE_URL)).toBeNull();
  });
});

describe("extractRecipe: images", () => {
  it.each([
    ["a string", "https://cdn.example.com/a.jpg", "https://cdn.example.com/a.jpg"],
    ["a relative string", "/img/a.jpg", "https://www.example.com/img/a.jpg"],
    ["a protocol-relative string", "//cdn.example.com/a.jpg", "https://cdn.example.com/a.jpg"],
    ["an array of strings", ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"], "https://cdn.example.com/1.jpg"],
    ["an ImageObject", { "@type": "ImageObject", url: "https://cdn.example.com/o.jpg", width: 800 }, "https://cdn.example.com/o.jpg"],
    ["an ImageObject with contentUrl", { "@type": "ImageObject", contentUrl: "/o.jpg" }, "https://www.example.com/o.jpg"],
    [
      "an array of ImageObjects",
      [{ "@type": "ImageObject", url: "https://cdn.example.com/x.jpg" }, { "@type": "ImageObject", url: "https://cdn.example.com/y.jpg" }],
      "https://cdn.example.com/x.jpg",
    ],
  ])("%s", (_label, image, expected) => {
    expect(recipeOf({ image })?.imageUrl).toBe(expected);
  });

  it("drops an image that is not http or https, and follows an @id reference", () => {
    expect(recipeOf({ image: "javascript:alert(1)" })?.imageUrl).toBeNull();
    const html = page({
      "@graph": [
        { "@type": "ImageObject", "@id": "#img", url: "https://cdn.example.com/ref.jpg" },
        { ...BASE, image: { "@id": "#img" } },
      ],
    });
    expect(extractRecipe(html, PAGE_URL)?.imageUrl).toBe("https://cdn.example.com/ref.jpg");
  });
});

describe("extractRecipe: author, publisher and link", () => {
  it("reads a string, a Person, an array and an @id reference", () => {
    expect(recipeOf({ author: "Jane Cook" })?.author).toBe("Jane Cook");
    expect(recipeOf({ author: { "@type": "Person", name: "Jane Cook" } })?.author).toBe("Jane Cook");
    expect(recipeOf({ author: [{ "@type": "Person", name: "Jane" }, { "@type": "Person", name: "Joe" }] })?.author).toBe("Jane, Joe");
    const html = page({
      "@graph": [{ "@type": "Person", "@id": "#me", name: "Ref Person" }, { ...BASE, author: { "@id": "#me" } }],
    });
    expect(extractRecipe(html, PAGE_URL)?.author).toBe("Ref Person");
  });

  it("reads the publisher and the canonical url", () => {
    const recipe = recipeOf({ publisher: { "@type": "Organization", name: "Example Kitchen" }, url: "/recipes/soup" });
    expect(recipe?.publisher).toBe("Example Kitchen");
    expect(recipe?.canonicalUrl).toBe("https://www.example.com/recipes/soup");
  });
});

describe("extractRecipe: yield", () => {
  it.each([
    ["4 servings", 4, null],
    ["4", 4, null],
    [6, 6, null],
    ["Makes 12 cookies", 12, "Makes 12 cookies"],
    ["1 loaf", 1, "1 loaf"],
    [["4", "4 servings"], 4, null],
    [["8", "1 loaf"], 8, "1 loaf"],
    ["4-6 servings", 4, null],
    ["a few bowls", null, "a few bowls"],
  ])("%j", (recipeYield, servings, yieldText) => {
    const recipe = recipeOf({ recipeYield });
    expect(recipe?.servings).toBe(servings);
    expect(recipe?.yieldText).toBe(yieldText);
  });
});

describe("parseDurationMinutes", () => {
  it.each([
    ["PT15M", 15],
    ["PT1H30M", 90],
    ["PT1H", 60],
    ["P0DT45M", 45],
    ["P0DT1H5M", 65],
    ["P1DT2H", 1560],
    ["PT90S", 2],
    ["pt20m", 20],
    ["PT1.5H", 90],
    ["P1W", 10080],
    ["PT0M", null],
    ["P0D", null],
    ["45 minutes", null],
    ["", null],
  ])("%s", (text, minutes) => {
    expect(parseDurationMinutes(text)).toBe(minutes);
  });

  it("is null for a value that is not a string", () => {
    expect(parseDurationMinutes(30)).toBeNull();
    expect(parseDurationMinutes(undefined)).toBeNull();
  });

  it("maps prep, cook and total time", () => {
    const recipe = recipeOf({ prepTime: "PT10M", cookTime: "PT1H", totalTime: "PT1H10M" });
    expect([recipe?.prepMinutes, recipe?.cookMinutes, recipe?.totalMinutes]).toEqual([10, 60, 70]);
  });
});

describe("extractRecipe: steps", () => {
  it("splits one string at line breaks and drops step numbers", () => {
    const recipe = recipeOf({ recipeInstructions: "1. Chop the onion.\n2) Fry it.\n\nStep 3: Serve." });
    expect(recipe?.steps.map((step) => step.text)).toEqual(["Chop the onion.", "Fry it.", "Serve."]);
  });

  it("reads a string array and HowToStep objects with images", () => {
    const recipe = recipeOf({
      recipeInstructions: [
        "Chop.",
        { "@type": "HowToStep", text: "Fry.", image: "https://cdn.example.com/fry.jpg" },
        { "@type": "HowToStep", name: "Serve" },
      ],
    });
    expect(recipe?.steps).toEqual([
      { text: "Chop.", groupLabel: null, imageUrl: null },
      { text: "Fry.", groupLabel: null, imageUrl: "https://cdn.example.com/fry.jpg" },
      { text: "Serve", groupLabel: null, imageUrl: null },
    ]);
  });

  it("uses a HowToSection name as the group label", () => {
    const recipe = recipeOf({
      recipeInstructions: [
        {
          "@type": "HowToSection",
          name: "Make the sauce",
          itemListElement: [
            { "@type": "HowToStep", text: "Simmer." },
            { "@type": "HowToStep", text: "Blend." },
          ],
        },
        { "@type": "HowToSection", name: "Assemble", itemListElement: [{ "@type": "HowToStep", text: "Plate." }] },
        { "@type": "HowToStep", text: "Eat." },
      ],
    });
    expect(recipe?.steps.map((step) => [step.text, step.groupLabel])).toEqual([
      ["Simmer.", "Make the sauce"],
      ["Blend.", "Make the sauce"],
      ["Plate.", "Assemble"],
      ["Eat.", null],
    ]);
  });

  it("reads nested sections and a section of plain strings", () => {
    const recipe = recipeOf({
      recipeInstructions: {
        "@type": "ItemList",
        itemListElement: [
          { "@type": "HowToSection", name: "Dough", itemListElement: ["Mix.", { "@type": "HowToStep", itemListElement: [{ "@type": "HowToDirection", text: "Knead." }] }] },
        ],
      },
    });
    expect(recipe?.steps.map((step) => [step.text, step.groupLabel])).toEqual([
      ["Mix.", "Dough"],
      ["Knead.", "Dough"],
    ]);
  });

  it("keeps the text of a HowToStep that also lists sub-steps", () => {
    const recipe = recipeOf({
      recipeInstructions: [
        { "@type": "HowToStep", name: "Make the dough", itemListElement: [{ "@type": "HowToDirection", text: "Mix." }] },
      ],
    });
    expect(recipe?.steps.map((step) => [step.text, step.groupLabel])).toEqual([
      ["Make the dough", null],
      ["Mix.", null],
    ]);
  });

  it("turns list markup into steps and decodes entities", () => {
    const recipe = recipeOf({ recipeInstructions: "<ol><li>Mix flour &amp; water.</li><li>Bake at 200&deg;C.</li></ol>" });
    expect(recipe?.steps.map((step) => step.text)).toEqual(["Mix flour & water.", "Bake at 200°C."]);
  });
});

describe("extractRecipe: categories, tags, equipment", () => {
  it("maps meal types, tags, cuisine and equipment", () => {
    const recipe = recipeOf({
      recipeCategory: ["Main Course", "Soup", "Brunch"],
      keywords: "Winter, Tomato, soup,  Easy ",
      recipeCuisine: ["Italian", "Mediterranean"],
      tool: ["Dutch oven", { "@type": "HowToTool", name: "Blender" }],
    });
    expect(recipe?.mealTypes).toEqual(["dinner", "breakfast"]);
    expect(recipe?.tags).toEqual(["soup", "winter", "tomato", "easy"]);
    expect(recipe?.cuisine).toBe("Italian");
    expect(recipe?.equipment).toEqual(["Dutch oven", "Blender"]);
  });

  it("splits a comma list of categories and keeps at most 15 short tags", () => {
    const keywords = Array.from({ length: 20 }, (_unused, index) => `tag${index}`).join(",");
    const recipe = recipeOf({ recipeCategory: "Dinner, Dessert, Side dish", keywords: `${keywords}, ${"x".repeat(60)}` });
    expect(recipe?.mealTypes).toEqual(["dinner", "dessert"]);
    expect(recipe?.tags).toHaveLength(15);
    expect(recipe?.tags[0]).toBe("side dish");
  });
});

describe("extractRecipe: nutrition", () => {
  it("maps the supported fields and parses the numbers", () => {
    const recipe = recipeOf({
      nutrition: {
        "@type": "NutritionInformation",
        calories: "240 calories",
        proteinContent: "12 g",
        carbohydrateContent: "30.5 grams",
        fatContent: "9g",
        fiberContent: "1,200 mg",
        sugarContent: "4",
        sodiumContent: "0.5 g",
        cholesterolContent: "10 mg",
        servingSize: "1 bowl",
      },
    });
    expect(recipe?.nutrition).toEqual({
      calories: 240,
      proteinG: 12,
      carbsG: 30.5,
      fatG: 9,
      fiberG: 1.2,
      sugarG: 4,
      sodiumMg: 500,
    });
  });

  it("is null when no supported field has a number", () => {
    expect(recipeOf({ nutrition: { "@type": "NutritionInformation", servingSize: "1 bowl", calories: "n/a" } })?.nutrition).toBeNull();
    expect(recipeOf({})?.nutrition).toBeNull();
  });
});

describe("text helpers", () => {
  it("decodes entities and strips tags", () => {
    expect(cleanText("<p>Tom &amp; Jerry&#39;s &#x2013; <b>best</b>&nbsp;soup</p>")).toBe("Tom & Jerry's – best soup");
    expect(cleanText("&lt;b&gt;bold&lt;/b&gt; and 1 &lt; 2")).toBe("bold and 1 < 2");
    expect(cleanText("&unknown; &constructor;")).toBe("&unknown; &constructor;");
  });

  it("puts a space between sentences that a site glued together", () => {
    expect(cleanText("Cook the pasta:Cook the PENNE in water.Reserve ½ cup, drain.")).toBe(
      "Cook the pasta: Cook the PENNE in water. Reserve ½ cup, drain.",
    );
    expect(cleanText("Season with PEPPER.Preheat to 160°F.Transfer it.")).toBe("Season with PEPPER. Preheat to 160°F. Transfer it.");
    expect(cleanText("Bake at 10:30 in the U.S.A. Visit https://a.com/X")).toBe("Bake at 10:30 in the U.S.A. Visit https://a.com/X");
  });

  it("cleans title, description and ingredient lines", () => {
    const recipe = recipeOf({
      name: "  Mom&#39;s <em>Best</em> Soup ",
      description: "<p>Warm &amp; easy.</p>",
      recipeIngredient: ["1&nbsp;cup <b>water</b>"],
    });
    expect(recipe?.title).toBe("Mom's Best Soup");
    expect(recipe?.description).toBe("Warm & easy.");
    expect(recipe?.ingredientLines).toEqual(["1 cup water"]);
  });

  it("finds the first number", () => {
    expect(firstNumber("serves 4-6")).toBe(4);
    expect(firstNumber("1 1/2 cups")).toBe(1.5);
    expect(firstNumber("½")).toBe(0.5);
    expect(firstNumber("1½")).toBe(1.5);
    expect(firstNumber("1,250 mg")).toBe(1250);
    expect(firstNumber("none")).toBeNull();
  });
});

describe("hostile pages", () => {
  it("finds a block, then stops at unclosed script tags, in one pass", () => {
    const started = performance.now();
    const blocks = jsonLdBlocks(page(BASE) + "<script>".repeat(60_000));
    expect(blocks).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("cleans a long run of unclosed tags without a slow scan", () => {
    const started = performance.now();
    const text = cleanText("<a".repeat(60_000) + " <li".repeat(60_000));
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("ignores values nested far deeper than any real page", () => {
    const deep = "[".repeat(100_000) + '"1 cup flour"' + "]".repeat(100_000);
    const html = page(`{"@type":"Recipe","name":"Soup","recipeInstructions":["Cook."],"recipeIngredient":${deep}}`);
    const recipe = extractRecipe(html, PAGE_URL);
    expect(recipe?.title).toBe("Soup");
    expect(recipe?.ingredientLines).toEqual([]);
  });
});
