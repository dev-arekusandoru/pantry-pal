import type { components } from "@/api";
import type { IngredientPick } from "../ingredients/refs";
import type { RecipeDetail } from "../recipe/lib";
import type { ImportDraft } from "./importDraft";

export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack", "dessert"] as const;
export type MealType = (typeof MEAL_TYPES)[number];

export interface LineDraft {
  key: string;
  /** The chosen ingredient; null until one is picked. */
  ingredient: IngredientPick | null;
  /** Stand-ins for the main ingredient ("Milk (or water)"). */
  alternatives: IngredientPick[];
  qty: string;
  qtyMax: string;
  unit: string;
  prepNote: string;
  groupLabel: string;
  optional: boolean;
  scalingExempt: boolean;
  /** Set on imported lines: the page's text and the parsed name, for comparison and aliases. */
  imported?: { originalText: string; parsedName: string };
}

export interface LinkDraft {
  key: string;
  lineKey: string;
  qty: string;
}

export interface StepDraft {
  key: string;
  text: string;
  durationMinutes: string;
  groupLabel: string;
  links: LinkDraft[];
}

let nextKey = 0;
export const newKey = () => `draft-${++nextKey}`;

export const text = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
export const num = (value: string): number | null => {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};
export const whole = (value: string): number | null => {
  const parsed = num(value);
  return parsed === null ? null : Math.trunc(parsed);
};

export function emptyLine(): LineDraft {
  return {
    key: newKey(),
    ingredient: null,
    alternatives: [],
    qty: "",
    qtyMax: "",
    unit: "",
    prepNote: "",
    groupLabel: "",
    optional: false,
    scalingExempt: false,
  };
}

export function emptyStep(): StepDraft {
  return { key: newKey(), text: "", durationMinutes: "", groupLabel: "", links: [] };
}

export function move<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

export interface DraftState {
  title: string;
  servings: string;
  prepMinutes: string;
  cookMinutes: string;
  totalMinutes: string;
  mealTypes: MealType[];
  tags: string[];
  equipment: string;
  notes: string;
  sourceName: string;
  sourceUrl: string;
  description: string;
  imageUrl: string;
  author: string;
  cuisine: string;
  yieldText: string;
  /** Carried from an import; the editor has no fields for it. Sent on create only. */
  nutrition: components["schemas"]["NutritionInfo"] | null;
  /** Source name of an import, for the banner. */
  importedFrom: string | null;
  lines: LineDraft[];
  steps: StepDraft[];
}

export function initialState(recipe: RecipeDetail | undefined, imported?: ImportDraft): DraftState {
  if (recipe === undefined && imported !== undefined) return importedState(imported);
  if (recipe === undefined) {
    return {
      title: "",
      servings: "2",
      prepMinutes: "",
      cookMinutes: "",
      totalMinutes: "",
      mealTypes: [],
      tags: [],
      equipment: "",
      notes: "",
      sourceName: "",
      sourceUrl: "",
      description: "",
      imageUrl: "",
      author: "",
      cuisine: "",
      yieldText: "",
      nutrition: null,
      importedFrom: null,
      lines: [emptyLine()],
      steps: [emptyStep()],
    };
  }

  const lineKeyById = new Map<string, string>();
  const lines = recipe.ingredients.map<LineDraft>((ri) => {
    const key = newKey();
    lineKeyById.set(ri.id, key);
    return {
      key,
      ingredient: { id: ri.ingredient.id, name: ri.ingredient.name },
      alternatives: ri.alternatives.map((alternative) => ({ id: alternative.ingredientId, name: alternative.name })),
      qty: text(ri.qty),
      qtyMax: text(ri.qtyMax),
      unit: ri.unit ?? "",
      prepNote: ri.prepNote ?? "",
      groupLabel: ri.groupLabel ?? "",
      optional: ri.optional,
      scalingExempt: ri.scalingExempt,
    };
  });

  return {
    title: recipe.title,
    servings: text(recipe.servings),
    prepMinutes: text(recipe.prepMinutes),
    cookMinutes: text(recipe.cookMinutes),
    totalMinutes: text(recipe.totalMinutes),
    mealTypes: recipe.mealTypes.filter((m): m is MealType => (MEAL_TYPES as readonly string[]).includes(m)),
    tags: [...recipe.tags],
    equipment: recipe.equipment.join(", "),
    notes: recipe.notes ?? "",
    sourceName: recipe.sourceName ?? "",
    sourceUrl: recipe.sourceUrl ?? "",
    description: recipe.description ?? "",
    imageUrl: recipe.imageUrl ?? "",
    author: recipe.author ?? "",
    cuisine: recipe.cuisine ?? "",
    yieldText: recipe.yieldText ?? "",
    nutrition: null,
    importedFrom: null,
    lines: lines.length > 0 ? lines : [emptyLine()],
    steps:
      recipe.steps.length > 0
        ? recipe.steps.map((step) => ({
            key: newKey(),
            text: step.text,
            durationMinutes: text(step.durationMinutes),
            groupLabel: step.groupLabel ?? "",
            links: step.links.flatMap<LinkDraft>((link) => {
              const lineKey = lineKeyById.get(link.recipeIngredientId);
              return lineKey === undefined
                ? []
                : [{ key: newKey(), lineKey, qty: text(link.qty) }];
            }),
          }))
        : [emptyStep()],
  };
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Editor state for a new recipe pre-filled from an import draft. */
export function importedState(draft: ImportDraft): DraftState {
  const lines = draft.ingredients.map<LineDraft>((line) => ({
    key: newKey(),
    ingredient: line.match === null ? null : { id: line.match.id, name: line.match.name },
    alternatives: [],
    qty: text(line.qty),
    qtyMax: text(line.qtyMax),
    unit: line.unit ?? "",
    prepNote: line.prepNote ?? "",
    groupLabel: "",
    optional: line.optional,
    scalingExempt: line.scalingExempt,
    imported: { originalText: line.originalText, parsedName: line.name },
  }));

  const steps = draft.steps.map<StepDraft>((step) => ({
    key: newKey(),
    text: step.text,
    durationMinutes: "",
    groupLabel: step.groupLabel ?? "",
    links: step.links.flatMap<LinkDraft>((link) => {
      const line = lines[link.ingredientIndex];
      return line === undefined ? [] : [{ key: newKey(), lineKey: line.key, qty: "" }];
    }),
  }));

  return {
    title: draft.title,
    servings: text(draft.servings ?? 2),
    prepMinutes: text(draft.prepMinutes),
    cookMinutes: text(draft.cookMinutes),
    totalMinutes: text(draft.totalMinutes),
    mealTypes: draft.mealTypes.filter((m): m is MealType => (MEAL_TYPES as readonly string[]).includes(m)),
    tags: [...draft.tags],
    equipment: draft.equipment.join(", "),
    notes: "",
    sourceName: draft.sourceName ?? "",
    sourceUrl: draft.sourceUrl,
    description: draft.description ?? "",
    imageUrl: draft.imageUrl ?? "",
    author: draft.author ?? "",
    cuisine: draft.cuisine ?? "",
    yieldText: draft.yieldText ?? "",
    nutrition: draft.nutrition,
    importedFrom: draft.sourceName ?? hostname(draft.sourceUrl),
    lines: lines.length > 0 ? lines : [emptyLine()],
    steps: steps.length > 0 ? steps : [emptyStep()],
  };
}

export interface AliasCandidate {
  ingredientId: string;
  alias: string;
}

/**
 * Aliases to save after an import: the parsed name of each line whose chosen
 * ingredient has another name, lowercased and without repeats.
 */
export function aliasCandidates(lines: LineDraft[]): AliasCandidate[] {
  const seen = new Set<string>();
  const result: AliasCandidate[] = [];
  for (const line of lines) {
    if (line.imported === undefined || line.ingredient === null) continue;
    const parsed = line.imported.parsedName.trim().toLowerCase();
    if (parsed === "" || parsed === line.ingredient.name.trim().toLowerCase()) continue;
    const key = `${line.ingredient.id}|${parsed}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ingredientId: line.ingredient.id, alias: parsed });
  }
  return result;
}
