import { describe, expect, it } from "vitest";
import { aliasCandidates, importedState, initialState } from "./editorState";
import { draftFromRouterState, type ImportDraft, type ImportLine } from "./importDraft";

const line = (over: Partial<ImportLine>): ImportLine => ({
  originalText: "1 onion",
  name: "onion",
  qty: 1,
  qtyMax: null,
  unit: null,
  prepNote: null,
  optional: false,
  scalingExempt: false,
  match: null,
  ...over,
});

const draft = (over: Partial<ImportDraft> = {}): ImportDraft => ({
  title: "Soup",
  description: "Warm.",
  sourceUrl: "https://www.example.com/soup",
  sourceName: null,
  author: "Ann",
  imageUrl: "https://example.com/soup.jpg",
  servings: null,
  yieldText: "1 pot",
  prepMinutes: 10,
  cookMinutes: null,
  totalMinutes: null,
  cuisine: "French",
  mealTypes: ["dinner"],
  tags: ["soup"],
  equipment: ["pot", "ladle"],
  nutrition: null,
  ingredients: [
    line({ match: { id: "ing_1", name: "Onion" } }),
    line({ originalText: "2 large leeks, sliced", name: "leek", qty: 2, unit: "large", prepNote: "sliced", optional: true }),
  ],
  steps: [
    { text: "Cook the onion.", groupLabel: "Base", imageUrl: null, links: [{ ingredientIndex: 0 }] },
    { text: "Add leeks.", groupLabel: null, imageUrl: null, links: [{ ingredientIndex: 1 }, { ingredientIndex: 9 }] },
  ],
  ...over,
});

describe("importedState", () => {
  it("fills fields and defaults", () => {
    const state = importedState(draft());
    expect(state.title).toBe("Soup");
    expect(state.servings).toBe("2");
    expect(state.prepMinutes).toBe("10");
    expect(state.cookMinutes).toBe("");
    expect(state.equipment).toBe("pot, ladle");
    expect(state.yieldText).toBe("1 pot");
    expect(state.importedFrom).toBe("example.com");
    expect(state.notes).toBe("");
  });

  it("uses the source name for the banner", () => {
    expect(importedState(draft({ sourceName: "Soup Blog" })).importedFrom).toBe("Soup Blog");
  });

  it("matches lines and keeps unmatched ones empty with their parsed unit", () => {
    const [matched, unmatched] = importedState(draft()).lines;
    expect(matched?.ingredient).toEqual({ id: "ing_1", name: "Onion" });
    expect(unmatched?.ingredient).toBeNull();
    expect(unmatched?.unit).toBe("large");
    expect(unmatched?.qty).toBe("2");
    expect(unmatched?.optional).toBe(true);
    expect(unmatched?.imported).toEqual({ originalText: "2 large leeks, sliced", parsedName: "leek" });
  });

  it("maps step links to line keys by index and drops bad indexes", () => {
    const state = importedState(draft());
    const [a, b] = state.lines;
    expect(state.steps[0]?.groupLabel).toBe("Base");
    expect(state.steps[0]?.links.map((l) => l.lineKey)).toEqual([a?.key]);
    expect(state.steps[1]?.links.map((l) => l.lineKey)).toEqual([b?.key]);
    expect(state.steps[1]?.links[0]?.qty).toBe("");
  });

  it("adds an empty line and step when the draft has none", () => {
    const state = importedState(draft({ ingredients: [], steps: [] }));
    expect(state.lines).toHaveLength(1);
    expect(state.steps).toHaveLength(1);
  });

  it("initialState uses the draft only for a new recipe", () => {
    expect(initialState(undefined, draft()).importedFrom).toBe("example.com");
    expect(initialState(undefined).importedFrom).toBeNull();
  });
});

describe("aliasCandidates", () => {
  it("returns parsed names that differ from the chosen ingredient", () => {
    const state = importedState(draft());
    const lines = state.lines.map((l, i) =>
      i === 1 ? { ...l, ingredient: { id: "ing_2", name: "Leeks" } } : l,
    );
    expect(aliasCandidates(lines)).toEqual([{ ingredientId: "ing_2", alias: "leek" }]);
  });

  it("ignores same names (case and spaces), unpicked and non-imported lines, and repeats", () => {
    const base = importedState(draft({ ingredients: [line({ name: " Onion " }), line({}), line({})] })).lines;
    const lines = [
      { ...base[0]!, ingredient: { id: "a", name: "onion" } },
      { ...base[1]!, ingredient: { id: "b", name: "Shallot" } },
      { ...base[2]!, ingredient: { id: "b", name: "Shallot" } },
      { ...base[0]!, imported: undefined, ingredient: { id: "c", name: "X" } },
      { ...base[0]!, ingredient: null },
    ];
    expect(aliasCandidates(lines)).toEqual([{ ingredientId: "b", alias: "onion" }]);
  });
});

describe("draftFromRouterState", () => {
  it("accepts a draft and rejects junk", () => {
    const d = draft();
    expect(draftFromRouterState({ recipeImport: d })).toBe(d);
    expect(draftFromRouterState({})).toBeUndefined();
    expect(draftFromRouterState(null)).toBeUndefined();
    expect(draftFromRouterState({ recipeImport: { title: 1 } })).toBeUndefined();
  });

  it("rejects a draft whose steps or lines have the wrong shape", () => {
    expect(draftFromRouterState({ recipeImport: { ...draft(), steps: [null] } })).toBeUndefined();
    expect(draftFromRouterState({ recipeImport: { ...draft(), steps: [{ text: "Mix." }] } })).toBeUndefined();
    expect(draftFromRouterState({ recipeImport: { ...draft(), ingredients: [{ qty: 1 }] } })).toBeUndefined();
  });
});
