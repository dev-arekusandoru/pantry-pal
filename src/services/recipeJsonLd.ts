/**
 * Read a schema.org/Recipe from the JSON-LD of a web page and map it to plain fields. Pure
 * functions: no network, no database. Ingredient lines stay as text here; `ingredientLine.ts`
 * parses them.
 */
import type { MealType, NutritionInfo } from "../db/schema.js";

export interface ExtractedStep {
  text: string;
  groupLabel: string | null;
  imageUrl: string | null;
}

export interface ExtractedRecipe {
  title: string;
  description: string | null;
  /** `url` of the recipe node, absolute. */
  canonicalUrl: string | null;
  publisher: string | null;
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
  ingredientLines: string[];
  steps: ExtractedStep[];
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  deg: "°",
  frac12: "½",
  frac13: "⅓",
  frac14: "¼",
  frac34: "¾",
  frac18: "⅛",
  times: "×",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  ntilde: "ñ",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  reg: "®",
  trade: "™",
  copy: "©",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g, (whole, dec, hex, name) => {
    if (dec !== undefined || hex !== undefined) {
      const code = dec !== undefined ? Number(dec) : Number.parseInt(hex as string, 16);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return " ";
      return String.fromCodePoint(code);
    }
    const key = (name as string).toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, key) ? (NAMED_ENTITIES[key] as string) : whole;
  });
}

/**
 * Sentence end glued to the next sentence ("water.Reserve", "PEPPER.Preheat", "160°F.Transfer").
 * Some recipe plugins drop the HTML between sentences when they write JSON-LD. Two word characters
 * must come before the mark, so "U.S.A." and "10:30" stay as they are.
 */
const RUN_ON = /(?<=[\p{L}\p{N}°)"'’”]{2})([.!?:;])(?=\p{Lu})/gu;

/** Longest text `cleanText` reads. Longer input is cut, so a hostile page cannot make it slow. */
const MAX_TEXT_CHARS = 20_000;

/**
 * Plain text of an HTML snippet: block tags become line breaks, other tags go, entities decode.
 * Lines are trimmed and empty lines dropped; `keepLines: false` joins them with a space.
 */
export function cleanText(raw: string, keepLines = false): string {
  const withBreaks = raw
    .slice(0, MAX_TEXT_CHARS)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|ul|ol|h[1-6])\s*>/gi, "\n")
    .replace(/<li\b[^>]{0,500}>/gi, "\n");
  const decoded = decodeEntities(withBreaks);
  const noTags = decoded.replace(/<\/?[a-zA-Z][^>]{0,500}>/g, "");
  const lines = noTags
    .replace(/[\u00a0\u2009\u202f]/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").replace(RUN_ON, "$1 ").trim())
    .filter((line) => line !== "");
  return lines.join(keepLines ? "\n" : " ");
}

function textOf(value: unknown, depth = 0): string | null {
  if (depth > MAX_DEPTH) return null;
  if (typeof value === "string") return cleanText(value) || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (isRecord(value) && "@value" in value) return textOf(value["@value"], depth + 1);
  return null;
}

// ---------------------------------------------------------------------------
// Numbers and durations
// ---------------------------------------------------------------------------

/** Minutes of an ISO 8601 duration ("PT1H30M", "P0DT45M"). `null` when it is zero or not valid. */
export function parseDurationMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const number = "(\\d+(?:[.,]\\d+)?)";
  const match = new RegExp(
    `^\\s*P(?:${number}Y)?(?:${number}M)?(?:${number}W)?(?:${number}D)?(?:T(?:${number}H)?(?:${number}M)?(?:${number}S)?)?\\s*$`,
    "i",
  ).exec(value);
  if (!match) return null;
  const part = (index: number): number => Number((match[index] ?? "0").replace(",", "."));
  // Years (1) and months (2) have no fixed length; recipes do not use them.
  const minutes = part(3) * 7 * 1440 + part(4) * 1440 + part(5) * 60 + part(6) + part(7) / 60;
  const rounded = Math.round(minutes);
  return rounded > 0 ? rounded : null;
}

const UNICODE_FRACTIONS: Record<string, number> = {
  "½": 0.5,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "¼": 0.25,
  "¾": 0.75,
  "⅕": 0.2,
  "⅖": 0.4,
  "⅗": 0.6,
  "⅘": 0.8,
  "⅙": 1 / 6,
  "⅚": 5 / 6,
  "⅛": 0.125,
  "⅜": 0.375,
  "⅝": 0.625,
  "⅞": 0.875,
};

/** First number in a text: "4 servings" → 4, "1 1/2 cups" → 1.5, "½" → 0.5. `null` when none. */
export function firstNumber(text: string): number | null {
  const match = /(\d+)?\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])|(\d+)\s+(\d+)\/(\d+)|(\d+)\/(\d+)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)/.exec(text);
  if (!match) return null;
  if (match[2] !== undefined) return Number(match[1] ?? 0) + (UNICODE_FRACTIONS[match[2]] ?? 0);
  if (match[3] !== undefined) return Number(match[3]) + Number(match[4]) / Number(match[5]);
  if (match[6] !== undefined) return Number(match[6]) / Number(match[7]);
  return Number((match[8] as string).replaceAll(",", ""));
}

// ---------------------------------------------------------------------------
// JSON-LD blocks
// ---------------------------------------------------------------------------

function parseBlock(raw: string): unknown {
  const body = raw
    .replace(/^\s*<!--/, "")
    .replace(/-->\s*$/, "")
    .replace(/^\s*<!\[CDATA\[/, "")
    .replace(/\]\]>\s*$/, "")
    .trim();
  try {
    return JSON.parse(body);
  } catch {
    // Raw line breaks inside strings are the usual fault; whitespace is harmless elsewhere.
    try {
      return JSON.parse(body.replace(/[\u0000-\u001f]+/g, " "));
    } catch {
      return null;
    }
  }
}

function typesOf(node: Json): string[] {
  const raw = node["@type"];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.split(/[/#]/).pop() ?? entry);
}

const MAX_DEPTH = 10;

interface Collected {
  recipes: Json[];
  refs: Map<string, Json>;
}

function collect(node: unknown, found: Collected, depth: number): void {
  if (depth > MAX_DEPTH) return;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, found, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  const id = node["@id"];
  if (typeof id === "string" && Object.keys(node).length > 1 && !found.refs.has(id)) found.refs.set(id, node);
  if (typesOf(node).some((type) => type.toLowerCase() === "recipe")) {
    found.recipes.push(node);
    return;
  }
  for (const value of Object.values(node)) collect(value, found, depth + 1);
}

function listOf(value: unknown, depth = 0): unknown[] {
  if (value === undefined || value === null || depth > MAX_DEPTH) return [];
  return Array.isArray(value) ? value.flatMap((item) => listOf(item, depth + 1)) : [value];
}

// ---------------------------------------------------------------------------
// Field mappers (each one closes over the page URL and the @id table)
// ---------------------------------------------------------------------------

const MEAL_BY_CATEGORY: Record<string, MealType> = {
  breakfast: "breakfast",
  brunch: "breakfast",
  lunch: "lunch",
  dinner: "dinner",
  supper: "dinner",
  "main course": "dinner",
  "main courses": "dinner",
  "main dish": "dinner",
  "main dishes": "dinner",
  main: "dinner",
  entree: "dinner",
  entrée: "dinner",
  snack: "snack",
  snacks: "snack",
  dessert: "dessert",
  desserts: "dessert",
};

const MAX_TAGS = 15;
const MAX_TAG_LENGTH = 40;

class Mapper {
  constructor(
    private readonly pageUrl: string,
    private readonly refs: Map<string, Json>,
  ) {}

  /** Follow a bare `{"@id": …}` reference to its node. */
  private deref(value: unknown): unknown {
    if (isRecord(value) && Object.keys(value).length === 1 && typeof value["@id"] === "string") {
      return this.refs.get(value["@id"]) ?? value;
    }
    return value;
  }

  private absolute(raw: string): string | null {
    try {
      const url = new URL(raw.trim(), this.pageUrl);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  }

  /** Name of a string, Person/Organization or array of them. */
  private names(value: unknown, depth = 0): string[] {
    const out: string[] = [];
    for (const item of listOf(value)) {
      const node = this.deref(item);
      const direct = textOf(node);
      if (typeof node === "string" || typeof node === "number") {
        if (direct) out.push(direct);
      } else if (isRecord(node) && depth < 3) {
        const name = textOf(node["name"]);
        if (name) out.push(name);
      }
    }
    return out;
  }

  image(value: unknown, depth = 0): string | null {
    for (const item of listOf(value)) {
      const node = this.deref(item);
      let candidate: string | null = null;
      if (typeof node === "string") candidate = this.absolute(node);
      else if (isRecord(node) && depth < 3) {
        candidate =
          this.image(node["url"], depth + 1) ??
          this.image(node["contentUrl"], depth + 1) ??
          this.image(node["@id"], depth + 1);
      }
      if (candidate) return candidate;
    }
    return null;
  }

  author(value: unknown): string | null {
    const names = [...new Set(this.names(value))];
    return names.length > 0 ? names.join(", ") : null;
  }

  publisher(value: unknown): string | null {
    return this.names(value)[0] ?? null;
  }

  url(value: unknown): string | null {
    const text = typeof value === "string" ? value : null;
    return text === null ? null : this.absolute(text);
  }

  yields(value: unknown): { servings: number | null; yieldText: string | null } {
    const texts = listOf(value)
      .map((item) => textOf(item))
      .filter((text): text is string => text !== null);
    const servings = texts.map((text) => firstNumber(text)).find((n): n is number => n !== null && n > 0) ?? null;
    const isPlain = (text: string): boolean => /^(?:\d+(?:\.\d+)?|(?:\d+\s*(?:-|–|to)\s*)?\d+\s*(?:servings?|portions?|people|persons?))$/i.test(text);
    const yieldText = texts.find((text) => !isPlain(text)) ?? null;
    return { servings, yieldText };
  }

  categories(value: unknown, keywords: unknown, cuisine: unknown): Pick<ExtractedRecipe, "mealTypes" | "tags" | "cuisine"> {
    const split = (raw: unknown): string[] =>
      listOf(raw)
        .map((item) => textOf(item))
        .filter((text): text is string => text !== null)
        .flatMap((text) => text.split(","))
        .map((part) => part.trim())
        .filter((part) => part !== "");

    const mealTypes: MealType[] = [];
    const tags: string[] = [];
    const seen = new Set<string>();
    const addTag = (text: string): void => {
      const tag = text.toLowerCase();
      if (tag.length > MAX_TAG_LENGTH || seen.has(tag) || tags.length >= MAX_TAGS) return;
      seen.add(tag);
      tags.push(tag);
    };
    for (const category of split(value)) {
      const key = category.toLowerCase();
      const meal = Object.hasOwn(MEAL_BY_CATEGORY, key) ? MEAL_BY_CATEGORY[key] : undefined;
      if (meal === undefined) addTag(category);
      else if (!mealTypes.includes(meal)) mealTypes.push(meal);
    }
    for (const keyword of split(keywords)) addTag(keyword);

    return { mealTypes, tags, cuisine: split(cuisine)[0] ?? null };
  }

  equipment(value: unknown): string[] {
    return [...new Set(this.names(value))];
  }

  nutrition(value: unknown): NutritionInfo | null {
    const node = this.deref(value);
    if (!isRecord(node)) return null;
    const fields: Array<[keyof NutritionInfo, string, "kcal" | "g" | "mg"]> = [
      ["calories", "calories", "kcal"],
      ["proteinG", "proteinContent", "g"],
      ["carbsG", "carbohydrateContent", "g"],
      ["fatG", "fatContent", "g"],
      ["fiberG", "fiberContent", "g"],
      ["sugarG", "sugarContent", "g"],
      ["sodiumMg", "sodiumContent", "mg"],
    ];
    const out: NutritionInfo = {};
    for (const [key, source, target] of fields) {
      const amount = parseNutrient(textOf(node[source]), target);
      if (amount !== null) out[key] = amount;
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  steps(value: unknown): ExtractedStep[] {
    const out: ExtractedStep[] = [];
    this.collectSteps(value, null, out, 0);
    return out;
  }

  private collectSteps(value: unknown, group: string | null, out: ExtractedStep[], depth: number): void {
    if (depth > 6) return;
    for (const item of listOf(value)) {
      const node = this.deref(item);
      if (typeof node === "string") {
        const text = cleanText(node, true);
        for (const line of text.split("\n")) {
          const step = line.replace(/^(?:step\s*)?\d{1,2}\s*[.):]\s+/i, "").trim();
          if (step !== "") out.push({ text: step, groupLabel: group, imageUrl: null });
        }
      } else if (isRecord(node)) {
        const nested = node["itemListElement"];
        const types = typesOf(node).map((type) => type.toLowerCase());
        // A HowToStep is never a section, even when it lists sub-steps: keep its own text too.
        const isSection =
          types.includes("howtosection") || (nested !== undefined && !("text" in node) && !types.includes("howtostep"));
        if (isSection) {
          this.collectSteps(nested, textOf(node["name"]) ?? group, out, depth + 1);
          continue;
        }
        const text = textOf(node["text"]) ?? textOf(node["name"]) ?? textOf(node["description"]);
        if (text !== null) out.push({ text, groupLabel: group, imageUrl: this.image(node["image"]) });
        if (nested !== undefined) this.collectSteps(nested, group, out, depth + 1);
      }
    }
  }
}

/** A number in a nutrition string ("12 g", "240 calories", "1.2 g"), converted to the target unit. */
function parseNutrient(text: string | null, target: "kcal" | "g" | "mg"): number | null {
  if (text === null) return null;
  const amount = firstNumber(text);
  if (amount === null || amount < 0) return null;
  const unit = /\d\s*([a-zµ]+)/i.exec(text)?.[1]?.toLowerCase() ?? "";
  let value = amount;
  if (target === "kcal" && (unit === "kj" || unit === "kilojoules")) value = amount / 4.184;
  else if (target === "g") {
    if (unit === "mg" || unit === "milligrams") value = amount / 1000;
    else if (unit === "mcg" || unit === "µg" || unit === "μg") value = amount / 1_000_000;
  } else if (target === "mg") {
    // Sites without a unit often mean salt in grams, not sodium in mg: skip rather than guess.
    if (unit === "") return null;
    if (unit === "g" || unit === "grams" || unit === "gram") value = amount * 1000;
    else if (unit === "mcg" || unit === "µg" || unit === "μg") value = amount / 1000;
  }
  return Math.round(value * 100) / 100;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Contents of every `<script type="application/ld+json">` block. Scans with `indexOf`, so a page
 * with many unclosed `<script` tags costs one pass, not one pass per tag.
 */
export function jsonLdBlocks(html: string): string[] {
  const blocks: string[] = [];
  const lower = html.toLowerCase();
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<script", at);
    if (open === -1) break;
    const tagEnd = lower.indexOf(">", open);
    if (tagEnd === -1) break;
    const close = lower.indexOf("</script", tagEnd + 1);
    if (close === -1) break;
    at = close + "</script".length;
    // `<scripts>` or `<script-x>` is another tag.
    if (/[\w-]/.test(lower.charAt(open + "<script".length))) continue;
    const attributes = html.slice(open + "<script".length, tagEnd);
    if (/\btype\s*=\s*["']?\s*application\/ld\+json/i.test(attributes)) blocks.push(html.slice(tagEnd + 1, close));
  }
  return blocks;
}

/**
 * The first usable schema.org Recipe of a page, or `null`. Tolerates arrays, `@graph`, nested
 * nodes, `@type` arrays and a block that is not valid JSON (that block is skipped).
 */
export function extractRecipe(html: string, pageUrl: string): ExtractedRecipe | null {
  const found: Collected = { recipes: [], refs: new Map() };
  for (const block of jsonLdBlocks(html)) collect(parseBlock(block), found, 0);

  const mapper = new Mapper(pageUrl, found.refs);
  const candidates: ExtractedRecipe[] = [];
  for (const node of found.recipes) {
    const title = textOf(node["name"]) ?? textOf(node["headline"]);
    const ingredientLines = listOf(node["recipeIngredient"] ?? node["ingredients"])
      .map((line) => textOf(line))
      .filter((line): line is string => line !== null);
    const steps = mapper.steps(node["recipeInstructions"]);
    if (title === null || (ingredientLines.length === 0 && steps.length === 0)) continue;

    const { servings, yieldText } = mapper.yields(node["recipeYield"]);
    candidates.push({
      title,
      description: textOf(node["description"]),
      canonicalUrl: mapper.url(node["url"]),
      publisher: mapper.publisher(node["publisher"]),
      author: mapper.author(node["author"]),
      imageUrl: mapper.image(node["image"]),
      servings,
      yieldText,
      prepMinutes: parseDurationMinutes(node["prepTime"]),
      cookMinutes: parseDurationMinutes(node["cookTime"]),
      totalMinutes: parseDurationMinutes(node["totalTime"]),
      ...mapper.categories(node["recipeCategory"], node["keywords"], node["recipeCuisine"]),
      equipment: mapper.equipment(node["tool"]),
      nutrition: mapper.nutrition(node["nutrition"]),
      ingredientLines,
      steps,
    });
  }
  return candidates.find((recipe) => recipe.ingredientLines.length > 0) ?? candidates[0] ?? null;
}
