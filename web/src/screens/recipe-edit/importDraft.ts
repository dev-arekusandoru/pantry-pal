import type { components } from "@/api";

/** Response of POST /api/v1/recipes/import: a draft for the editor plus recipes from the same link. */
export type RecipeImport = components["schemas"]["RecipeImport"];
export type ImportDraft = RecipeImport["draft"];
export type ImportLine = ImportDraft["ingredients"][number];
export type ImportStep = ImportDraft["steps"][number];

/** Router state key that carries a draft from the recipes list to the new-recipe editor. */
export interface ImportState {
  recipeImport?: ImportDraft;
}

/** Reads a draft from router state; anything that is not a draft with a title is ignored. */
export function draftFromRouterState(state: unknown): ImportDraft | undefined {
  if (typeof state !== "object" || state === null) return undefined;
  const value = (state as ImportState).recipeImport;
  if (typeof value !== "object" || value === null) return undefined;
  if (typeof value.title !== "string" || !Array.isArray(value.ingredients) || !Array.isArray(value.steps)) {
    return undefined;
  }
  return value;
}
