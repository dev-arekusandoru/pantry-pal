import { describe, expect, it } from "vitest";
import { isGroupHeading, parseIngredientLine } from "../src/services/ingredientLine.js";

interface Expected {
  name: string;
  qty: number | null;
  qtyMax?: number | null;
  unit: string | null;
  prepNote?: string | null;
  optional?: boolean;
  scalingExempt?: boolean;
}

const CASES: Array<[string, Expected]> = [
  ["1 1/2 cups all-purpose flour, sifted", { name: "all-purpose flour", qty: 1.5, unit: "cup", prepNote: "sifted" }],
  ["2 large eggs", { name: "eggs", qty: 2, unit: "large" }],
  ["½ tsp salt", { name: "salt", qty: 0.5, unit: "tsp" }],
  ["1½ tbsp olive oil", { name: "olive oil", qty: 1.5, unit: "tbsp" }],
  ["1 ⅓ cups flour", { name: "flour", qty: 1.333, unit: "cup" }],
  ["¾ cup milk", { name: "milk", qty: 0.75, unit: "cup" }],
  ["0.5 kg potatoes", { name: "potatoes", qty: 0.5, unit: "kg" }],
  ["1-1/2 cups sugar", { name: "sugar", qty: 1.5, unit: "cup" }],
  ["2-3 cloves garlic, minced", { name: "garlic", qty: 2, qtyMax: 3, unit: "clove", prepNote: "minced" }],
  ["1 to 2 tablespoons honey", { name: "honey", qty: 1, qtyMax: 2, unit: "tbsp" }],
  ["1–2 heads romaine lettuce", { name: "romaine lettuce", qty: 1, qtyMax: 2, unit: "head" }],
  ["1 (14 oz) can diced tomatoes, drained", { name: "diced tomatoes", qty: 1, unit: "can", prepNote: "14 oz, drained" }],
  ["1 can (15 oz) black beans, drained and rinsed", { name: "black beans", qty: 1, unit: "can", prepNote: "15 oz, drained and rinsed" }],
  ["400g tin chickpeas", { name: "chickpeas", qty: 400, unit: "g", prepNote: "tin" }],
  ["8-ounce package cream cheese, softened", { name: "cream cheese", qty: 8, unit: "oz", prepNote: "package, softened" }],
  ["1 large yellow onion, diced", { name: "yellow onion", qty: 1, unit: "large", prepNote: "diced" }],
  ["1 large can crushed tomatoes", { name: "crushed tomatoes", qty: 1, unit: "can", prepNote: "large" }],
  ["2 tbsp. chopped fresh cilantro", { name: "fresh cilantro", qty: 2, unit: "tbsp", prepNote: "chopped" }],
  ["about 2 c. milk", { name: "milk", qty: 2, unit: "cup" }],
  ["1 lb. chicken thighs, boneless", { name: "chicken thighs", qty: 1, unit: "lb", prepNote: "boneless" }],
  ["1 fl. oz. vodka", { name: "vodka", qty: 1, unit: "fl_oz" }],
  ["¼ cup (60 ml) heavy cream", { name: "heavy cream", qty: 0.25, unit: "cup", prepNote: "60 ml" }],
  ["A pinch of cayenne", { name: "cayenne", qty: 1, unit: "pinch" }],
  ["Two cloves garlic", { name: "garlic", qty: 2, unit: "clove" }],
  ["3 eggs", { name: "eggs", qty: 3, unit: null }],
  ["2 whole wheat tortillas", { name: "whole wheat tortillas", qty: 2, unit: null }],
  ["1 cup of milk", { name: "milk", qty: 1, unit: "cup" }],
  ["3 slices bacon (optional)", { name: "bacon", qty: 3, unit: "slice", optional: true }],
  ["2 tsp vanilla extract, optional", { name: "vanilla extract", qty: 2, unit: "tsp", optional: true }],
  ["Heaping ½ teaspoon ground cumin", { name: "ground cumin", qty: 0.5, unit: "tsp" }],
  [
    "Salt and freshly ground black pepper, to taste",
    { name: "salt and freshly ground black pepper", qty: null, unit: null, prepNote: "to taste", scalingExempt: true },
  ],
  ["Fresh parsley, for garnish", { name: "fresh parsley", qty: null, unit: null, prepNote: "for garnish", scalingExempt: true }],
  ["Olive oil, as needed", { name: "olive oil", qty: null, unit: null, prepNote: "as needed", scalingExempt: true }],
  ["1 tbsp olive oil for frying", { name: "olive oil", qty: 1, unit: "tbsp", prepNote: "for frying", scalingExempt: false }],
  ["Juice of 1 lemon", { name: "juice of 1 lemon", qty: null, unit: null }],
  [
    "1½ cups plus 1 Tbsp. (200 g) all-purpose flour",
    { name: "all-purpose flour", qty: 1.5, unit: "cup", prepNote: "plus 1 tbsp, 200 g" },
  ],
  ["600g / 1.2lb chicken thighs (Note 1)", { name: "chicken thighs", qty: 600, unit: "g", prepNote: "1.2lb" }],
  ["2 tbsp olive oil plus extra for the dish", { name: "olive oil", qty: 2, unit: "tbsp", prepNote: "plus extra for the dish" }],
  ["1/0 cup flour", { name: "1/0 cup flour", qty: null, unit: null }],
  ["1,5 kg potatoes", { name: "potatoes", qty: 1.5, unit: "kg" }],
  ["1,25 l milk", { name: "milk", qty: 1.25, unit: "l" }],
  ["1,500 g flour", { name: "flour", qty: 1500, unit: "g" }],
];

describe("parseIngredientLine", () => {
  it.each(CASES)("%s", (line, expected) => {
    const parsed = parseIngredientLine(line);
    expect(parsed).toEqual({
      originalText: line,
      name: expected.name,
      qty: expected.qty,
      qtyMax: expected.qtyMax ?? null,
      unit: expected.unit,
      prepNote: expected.prepNote ?? null,
      optional: expected.optional ?? false,
      scalingExempt: expected.scalingExempt ?? false,
    });
  });

  it("keeps the line as written, with white space cleaned", () => {
    expect(parseIngredientLine("  2   cups\n rice ").originalText).toBe("2 cups rice");
  });

  it("does not take a word that is also a property name for a unit or number", () => {
    expect(parseIngredientLine("constructor").name).toBe("constructor");
    expect(parseIngredientLine("1 constructor").unit).toBeNull();
  });

  it("ignores a range that does not grow", () => {
    expect(parseIngredientLine("3-2 cups rice")).toMatchObject({ qty: 3, qtyMax: null });
  });
});

describe("isGroupHeading", () => {
  it("finds a title of a group, not a line with an amount", () => {
    expect(isGroupHeading("For the sauce:")).toBe(true);
    expect(isGroupHeading("1 cup stock:")).toBe(false);
    expect(isGroupHeading("Salt")).toBe(false);
  });
});
