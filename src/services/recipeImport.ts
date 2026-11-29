/**
 * Import a recipe draft from a link: fetch the page, read its schema.org/Recipe JSON-LD, parse the
 * ingredient lines, match them to household ingredients and link steps to ingredients. Nothing is
 * saved and no ingredient is created; the client saves the draft with `createRecipe`.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Ctx } from "../context.js";
import { ingredientAliases, recipes, type MealType, type NutritionInfo } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { fetchPage, parseWebUrl, type PageFetcher } from "../lib/safeFetch.js";
import { isGroupHeading, parseIngredientLine } from "./ingredientLine.js";
import { findIngredientByName } from "./ingredients.js";
import { extractRecipe } from "./recipeJsonLd.js";

export interface ImportedIngredient {
  originalText: string;
  name: string;
  qty: number | null;
  qtyMax: number | null;
  unit: string | null;
  prepNote: string | null;
  optional: boolean;
  scalingExempt: boolean;
  match: { id: string; name: string } | null;
}

export interface ImportedStep {
  text: string;
  groupLabel: string | null;
  imageUrl: string | null;
  links: Array<{ ingredientIndex: number }>;
}

export interface ImportedDraft {
  title: string;
  description: string | null;
  sourceUrl: string;
  sourceName: string | null;
  author: string | null;
  imageUrl: string | null;
  servings: number | null;
  yieldText: string | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  totalMinutes: number | null;
  cuisine: string | null;
  mealTypes: MealType[];
  tags: string[];
  equipment: string[];
  nutrition: NutritionInfo | null;
  ingredients: ImportedIngredient[];
  steps: ImportedStep[];
}

export interface RecipeImportResult {
  draft: ImportedDraft;
  existing: Array<{ id: string; slug: string; title: string }>;
}

export interface ImportDeps {
  /** Opens the page. Defaults to the guarded network fetch; tests inject a fake. */
  fetchPage?: PageFetcher;
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** Link without fragment and tracking parameters (utm_*). Other parts stay as written. */
export function cleanSourceUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith("utm_")) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return raw;
  }
}

/** Form of a link that is equal for the same page: no fragment, no utm_* parameters, no trailing slash. */
export function normalizeSourceUrl(raw: string): string {
  try {
    const url = new URL(cleanSourceUrl(raw));
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host}${path}${url.search}`;
  } catch {
    return raw.trim();
  }
}

const bareHost = (host: string): string => host.toLowerCase().replace(/^www\./, "");

function sameSite(a: string, b: string): boolean {
  try {
    const hostA = bareHost(new URL(a).hostname);
    const hostB = bareHost(new URL(b).hostname);
    return hostA === hostB || hostA.endsWith(`.${hostB}`) || hostB.endsWith(`.${hostA}`);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Matching and step links
// ---------------------------------------------------------------------------

const CONNECTOR = /\s(?:and|with|in|plus)\s/;

/**
 * Household ingredient for a parsed name: the name itself, then shorter endings of it
 * ("large yellow onion" → "yellow onion" → "onion"). Archived ingredients do not match.
 */
export function matchIngredientName(ctx: Ctx, name: string): { id: string; name: string } | null {
  // "butter or margarine" names the first choice. "salt and pepper" names two things: no guess.
  const first = name.split(/\s+(?:or|and\/or)\s+/)[0] ?? name;
  const words = first.split(" ").filter((word) => word !== "");
  const endings = CONNECTOR.test(` ${first} `) ? 1 : words.length;
  for (let start = 0; start < endings; start += 1) {
    const found = findIngredientByName(ctx, words.slice(start).join(" "));
    if (found && found.archivedAt === null) return { id: found.id, name: found.name };
  }
  return null;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches the term as whole words, in singular or plural, in any case. */
function termPattern(term: string): RegExp {
  const forms = new Set<string>([term, `${term}s`, `${term}es`]);
  if (term.endsWith("ies")) forms.add(`${term.slice(0, -3)}y`);
  else if (term.endsWith("y")) forms.add(`${term.slice(0, -1)}ies`);
  if (term.endsWith("es")) forms.add(term.slice(0, -2));
  if (term.endsWith("s")) forms.add(term.slice(0, -1));
  const body = [...forms].map((form) => escapeRegex(form).replace(/ /g, "[\\s-]+")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "iu");
}

const MIN_TERM_LENGTH = 3;

function linksIn(text: string, patterns: RegExp[][]): number[] {
  const linked: number[] = [];
  patterns.forEach((linePatterns, index) => {
    if (linePatterns.some((pattern) => pattern.test(text))) linked.push(index);
  });
  return linked;
}

/** Position in `terms` of every ingredient line that the text names. */
export function findStepLinks(text: string, terms: string[][]): number[] {
  return linksIn(
    text,
    terms.map((lineTerms) => lineTerms.map(termPattern)),
  );
}

function linkTerms(ingredient: ImportedIngredient, aliases: Map<string, string[]>): string[] {
  const terms = new Set<string>([ingredient.name.toLowerCase()]);
  if (ingredient.match) {
    terms.add(ingredient.match.name.toLowerCase());
    for (const alias of aliases.get(ingredient.match.id) ?? []) terms.add(alias.toLowerCase());
  }
  return [...terms].filter((term) => term.length >= MIN_TERM_LENGTH);
}

function aliasesOf(ctx: Ctx, ids: string[]): Map<string, string[]> {
  const byId = new Map<string, string[]>();
  if (ids.length === 0) return byId;
  const rows = ctx.db
    .select({ ingredientId: ingredientAliases.ingredientId, alias: ingredientAliases.alias })
    .from(ingredientAliases)
    .where(and(eq(ingredientAliases.householdId, ctx.householdId), inArray(ingredientAliases.ingredientId, ids)))
    .all();
  for (const row of rows) {
    const list = byId.get(row.ingredientId);
    if (list) list.push(row.alias);
    else byId.set(row.ingredientId, [row.alias]);
  }
  return byId;
}

/** Household recipes whose source link is one of `urls`, compared in normalized form. */
export function findRecipesBySourceUrl(ctx: Ctx, urls: string[]): RecipeImportResult["existing"] {
  const wanted = new Set(urls.map(normalizeSourceUrl));
  return ctx.db
    .select({ id: recipes.id, slug: recipes.slug, title: recipes.title, sourceUrl: recipes.sourceUrl })
    .from(recipes)
    .where(and(eq(recipes.householdId, ctx.householdId), isNotNull(recipes.sourceUrl)))
    .all()
    .filter((row) => row.sourceUrl !== null && wanted.has(normalizeSourceUrl(row.sourceUrl)))
    .map(({ id, slug, title }) => ({ id, slug, title }));
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** Most ingredient lines and steps that one page may have. A bigger page is not a recipe. */
export const MAX_INGREDIENT_LINES = 200;
export const MAX_STEPS = 100;

async function readRecipe(ctx: Ctx, rawUrl: string, deps: ImportDeps): Promise<RecipeImportResult> {
  const requested = parseWebUrl(rawUrl);
  const open = deps.fetchPage ?? ((url: string) => fetchPage(url));
  const page = await open(requested.href);

  const extracted = extractRecipe(page.html, page.finalUrl);
  if (extracted === null) {
    throw new AppError(
      "unprocessable",
      "This page has no recipe data we can read. Add the recipe by hand.",
      { reason: "no_recipe" },
    );
  }
  if (extracted.ingredientLines.length > MAX_INGREDIENT_LINES || extracted.steps.length > MAX_STEPS) {
    throw new AppError(
      "unprocessable",
      `This page has too many ingredients or steps. We read at most ${MAX_INGREDIENT_LINES} ingredients and ${MAX_STEPS} steps.`,
      { reason: "too_large" },
    );
  }

  const ingredients: ImportedIngredient[] = extracted.ingredientLines
    .filter((line) => !isGroupHeading(line))
    .map((line) => {
      const parsed = parseIngredientLine(line);
      return { ...parsed, match: matchIngredientName(ctx, parsed.name) };
    });

  const matchedIds = [...new Set(ingredients.flatMap((line) => (line.match ? [line.match.id] : [])))];
  const aliases = aliasesOf(ctx, matchedIds);
  const patterns = ingredients.map((line) => linkTerms(line, aliases).map(termPattern));
  // Link each line to the first step that names it only: a link means the whole line, so a
  // second whole-line link would double the amount. The user splits amounts in the editor.
  const linkedLines = new Set<number>();
  const steps: ImportedStep[] = extracted.steps.map((step) => ({
    ...step,
    links: linksIn(step.text, patterns)
      .filter((ingredientIndex) => !linkedLines.has(ingredientIndex) && linkedLines.add(ingredientIndex))
      .map((ingredientIndex) => ({ ingredientIndex })),
  }));

  const canonical = extracted.canonicalUrl;
  const sourceUrl = cleanSourceUrl(canonical !== null && sameSite(canonical, page.finalUrl) ? canonical : page.finalUrl);

  const draft: ImportedDraft = {
    title: extracted.title,
    description: extracted.description,
    sourceUrl,
    sourceName: extracted.publisher ?? bareHost(new URL(page.finalUrl).hostname),
    author: extracted.author,
    imageUrl: extracted.imageUrl,
    servings: extracted.servings,
    yieldText: extracted.yieldText,
    prepMinutes: extracted.prepMinutes,
    cookMinutes: extracted.cookMinutes,
    totalMinutes: extracted.totalMinutes,
    cuisine: extracted.cuisine,
    mealTypes: extracted.mealTypes,
    tags: extracted.tags,
    equipment: extracted.equipment,
    nutrition: extracted.nutrition,
    ingredients,
    steps,
  };
  return { draft, existing: findRecipesBySourceUrl(ctx, [requested.href, page.finalUrl, sourceUrl]) };
}

/** Imports one household may run at the same time. Each one opens a connection and reads a page. */
export const MAX_IMPORTS_PER_HOUSEHOLD = 3;

const importsRunning = new Map<string, number>();

/**
 * Read a recipe from a link. Throws `AppError("validation")` for a bad link,
 * `AppError("unavailable")` when the household already runs too many imports, and
 * `AppError("unprocessable", …, { reason })` when the page cannot be used; `reason` is one of
 * `not_html`, `no_recipe`, `fetch_failed`, `too_large`, `blocked_address`.
 */
export async function importRecipe(ctx: Ctx, rawUrl: string, deps: ImportDeps = {}): Promise<RecipeImportResult> {
  const running = importsRunning.get(ctx.householdId) ?? 0;
  if (running >= MAX_IMPORTS_PER_HOUSEHOLD) {
    throw new AppError("unavailable", "Too many imports are running. Wait for one to finish, then try again.");
  }
  importsRunning.set(ctx.householdId, running + 1);
  try {
    return await readRecipe(ctx, rawUrl, deps);
  } finally {
    const left = (importsRunning.get(ctx.householdId) ?? 1) - 1;
    if (left > 0) importsRunning.set(ctx.householdId, left);
    else importsRunning.delete(ctx.householdId);
  }
}
