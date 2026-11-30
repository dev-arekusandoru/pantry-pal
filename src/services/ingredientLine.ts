/**
 * Parse one recipe ingredient line ("1 1/2 cups all-purpose flour, sifted") into quantity, unit,
 * name and notes. Pure and forgiving: a line it cannot read still gives a name.
 */
import { SIZE_UNITS, normalizeUnit, unitFamily } from "./unitNames.js";

export interface ParsedIngredientLine {
  /** The line as written, with white space cleaned. */
  originalText: string;
  /** Lowercase ingredient name without quantity, unit and notes. */
  name: string;
  qty: number | null;
  qtyMax: number | null;
  unit: string | null;
  prepNote: string | null;
  optional: boolean;
  scalingExempt: boolean;
}

const FRACTIONS: Record<string, string> = {
  "½": "1/2",
  "⅓": "1/3",
  "⅔": "2/3",
  "¼": "1/4",
  "¾": "3/4",
  "⅕": "1/5",
  "⅖": "2/5",
  "⅗": "3/5",
  "⅘": "4/5",
  "⅙": "1/6",
  "⅚": "5/6",
  "⅐": "1/7",
  "⅛": "1/8",
  "⅜": "3/8",
  "⅝": "5/8",
  "⅞": "7/8",
  "⅑": "1/9",
  "⅒": "1/10",
};
const FRACTION_CLASS = Object.keys(FRACTIONS).join("");

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

/** Units the unit table does not list. Value = singular name stored on the line. */
const EXTRA_UNITS: Record<string, string> = {
  pinch: "pinch",
  pinches: "pinch",
  dash: "dash",
  dashes: "dash",
  handful: "handful",
  handfuls: "handful",
  splash: "splash",
  splashes: "splash",
  drop: "drop",
  drops: "drop",
  knob: "knob",
  knobs: "knob",
  bulb: "bulb",
  bulbs: "bulb",
  ear: "ear",
  ears: "ear",
  rib: "rib",
  ribs: "rib",
  sheet: "sheet",
  sheets: "sheet",
  wedge: "wedge",
  wedges: "wedge",
  rasher: "rasher",
  rashers: "rasher",
  strip: "strip",
  strips: "strip",
  leaf: "leaf",
  leaves: "leaf",
  tin: "can",
  tins: "can",
};

/** Words the unit table accepts but a recipe line uses as part of a name ("whole wheat flour"). */
const NOT_UNITS: Record<string, true> = { whole: true, x: true, each: true, ea: true, count: true };

/** Package units: a size in front of them ("400g tin") describes the package. */
const PACKAGING: Record<string, true> = {
  can: true,
  jar: true,
  package: true,
  bottle: true,
  bag: true,
  box: true,
  carton: true,
};

const SIZE_WORDS = new Set<string>(SIZE_UNITS);

/** Words before a name that tell the preparation. Not "ground" or "crushed": they name products. */
const PREP_PARTICIPLES =
  "chopped|diced|minced|sliced|grated|shredded|melted|softened|beaten|peeled|cubed|julienned|halved|quartered|trimmed|drained|rinsed";
const LEADING_PREP = new RegExp(
  `^((?:(?:finely|roughly|thinly|coarsely|freshly|lightly)\\s+)?(?:${PREP_PARTICIPLES})(?:\\s+and\\s+(?:${PREP_PARTICIPLES}))?)\\s+(.+)$`,
  "i",
);

const NO_QTY_PHRASE =
  /\b(?:to taste|as needed|as required|for serving|to serve|for garnish|to garnish|for dusting|for frying|for greasing|for brushing|for drizzling|for sprinkling|for decorating)\b/i;
const TRAILING_PHRASE = new RegExp(`\\s+(${NO_QTY_PHRASE.source})\\s*$`, "i");

// "1,500" is a thousands group (three digits). "1,5" and "1,25" are a decimal comma.
const NUMBER = `(?:\\d+\\s+\\d+\\/[1-9]\\d*|\\d+\\/[1-9]\\d*|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+,\\d{1,2}(?!\\d)|\\d+(?:\\.\\d+)?|\\.\\d+)`;
const QTY_RE = new RegExp(`^(${NUMBER})(?:\\s*(?:-|–|—|to)\\s*(${NUMBER}))?(?![\\d/])`, "i");

function toNumber(text: string): number {
  const clean = /^\d+,\d{1,2}$/.test(text) ? text.replace(",", ".") : text.replaceAll(",", "");
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(clean);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = /^(\d+)\/(\d+)$/.exec(clean);
  if (fraction) return Number(fraction[1]) / Number(fraction[2]);
  return Number(clean);
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** Replace unicode fractions with ASCII ones: "1½" → "1 1/2", "⅓ cup" → "1/3 cup". */
function asciiFractions(text: string): string {
  return text
    .replace(/\u2044/g, "/")
    .replace(new RegExp(`(\\d)\\s*([${FRACTION_CLASS}])`, "g"), (_whole, digit: string, fraction: string) => `${digit} ${FRACTIONS[fraction]}`)
    .replace(new RegExp(`[${FRACTION_CLASS}]`, "g"), (fraction) => FRACTIONS[fraction] ?? fraction);
}

/** Canonical unit for a word, or null when the word is not a unit. */
function unitFor(word: string): string | null {
  const bare = word.replace(/\.$/, "");
  if (bare === "") return null;
  const lower = bare.toLowerCase();
  if (Object.hasOwn(NOT_UNITS, lower)) return null;
  const extra = Object.hasOwn(EXTRA_UNITS, lower) ? EXTRA_UNITS[lower] : undefined;
  if (extra !== undefined) return normalizeUnit(extra) ?? extra;
  return normalizeUnit(bare);
}

const joinNotes = (notes: string[]): string | null => {
  const list = notes.map((note) => note.replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")).filter((note) => note !== "");
  return list.length > 0 ? list.join(", ") : null;
};

/** True for a line that only titles a group ("For the sauce:"). */
export function isGroupHeading(text: string): boolean {
  return /:\s*$/.test(text) && !/\d/.test(text);
}

export function parseIngredientLine(raw: string): ParsedIngredientLine {
  const originalText = raw.replace(/\s+/g, " ").trim();
  let text = asciiFractions(originalText).replace(/^[\s▢☐□•*·-]+/, "");
  // Words that soften the amount: "about 2 cups", "heaping 1/2 tsp". The original text keeps them.
  text = text.replace(/^(?:about|approximately|approx\.?|around|roughly|~|heaping|heaped|scant|generous|level|rounded)\s+/i, "");

  // Brackets hold notes ("(14 oz)", "(optional)"); take them out before anything else.
  const notes: string[] = [];
  let optional = false;
  for (let guard = 0; guard < 8; guard += 1) {
    const inner = /\(([^()]*)\)|\[([^[\]]*)\]/.exec(text);
    if (!inner) break;
    const note = (inner[1] ?? inner[2] ?? "").trim();
    text = `${text.slice(0, inner.index)} ${text.slice(inner.index + inner[0].length)}`.replace(/\s+/g, " ");
    if (/^optional$/i.test(note)) optional = true;
    else if (note !== "" && !/^notes?\s*\d*$/i.test(note)) notes.push(note); // "(Note 1)" points at the page
  }
  text = text.trim();

  // Quantity.
  let qty: number | null = null;
  let qtyMax: number | null = null;
  text = text.replace(/^(\d+)-(?=[A-Za-z])/, "$1 "); // "8-ounce can"
  const hyphenMixed = /^(\d+)-(\d+\/\d+)(?![\d/])/.exec(text); // "1-1/2 cups"
  if (hyphenMixed) text = `${hyphenMixed[1]} ${hyphenMixed[2]}${text.slice(hyphenMixed[0].length)}`;
  const amount = QTY_RE.exec(text);
  if (amount) {
    qty = round(toNumber(amount[1] as string));
    if (amount[2] !== undefined) {
      const max = round(toNumber(amount[2]));
      if (max > qty) qtyMax = max;
    }
    text = text.slice(amount[0].length).trimStart();
  } else {
    const word = /^([A-Za-z]+)\s+/.exec(text);
    const wordKey = word ? (word[1] as string).toLowerCase() : "";
    const count = Object.hasOwn(NUMBER_WORDS, wordKey) ? NUMBER_WORDS[wordKey] : undefined;
    if (word && count !== undefined) {
      qty = count;
      text = text.slice(word[0].length);
    } else if (/^an?\s+/i.test(text)) {
      // "a pinch of salt", "a handful of basil": the article counts only before a unit.
      const next = /^an?\s+([A-Za-z.]+)/i.exec(text)?.[1] ?? "";
      if (unitFor(next) !== null && !SIZE_WORDS.has(next.toLowerCase())) {
        qty = 1;
        text = text.replace(/^an?\s+/i, "");
      }
    }
  }

  // Unit. Only after a quantity: "salt" alone is a name.
  let unit: string | null = null;
  const sizeNotes: string[] = [];
  if (qty !== null) {
    const first = /^([A-Za-z][A-Za-z.-]*)/.exec(text)?.[1] ?? "";
    const second = /^[A-Za-z][A-Za-z.-]*\s+([A-Za-z][A-Za-z.-]*)/.exec(text)?.[1] ?? "";
    const pair = /^(fl|fluid|extra)\.?\s+([A-Za-z]+)\.?/i.exec(text);
    const pairUnit = pair ? unitFor(`${pair[1]} ${pair[2]}`) : null;
    if (pair && pairUnit !== null) {
      unit = pairUnit;
      text = text.slice(pair[0].length);
    } else if (unitFor(first) !== null) {
      unit = unitFor(first);
      const sizeFirst = SIZE_WORDS.has(first.toLowerCase());
      const secondUnit = unitFor(second);
      if (sizeFirst && secondUnit !== null && !SIZE_WORDS.has(second.toLowerCase())) {
        // "1 large can tomatoes": the can is the unit, "large" is a note.
        sizeNotes.push(first.toLowerCase());
        unit = secondUnit;
        text = text.replace(/^[A-Za-z][A-Za-z.-]*\s+[A-Za-z][A-Za-z.-]*/, "");
      } else {
        text = text.slice(first.length);
      }
    }
    text = text.replace(/^\s+/, "").replace(/^of\s+/i, "");

    // "600g / 1.2lb chicken": the second amount is a note.
    const alternate = new RegExp(`^\\/\\s*(${NUMBER}\\s*[A-Za-z]+\\.?)\\s+`).exec(text);
    if (alternate) {
      sizeNotes.push((alternate[1] as string).toLowerCase());
      text = text.slice(alternate[0].length);
    }

    // "1½ cups plus 1 Tbsp. flour": the second amount is a note.
    const plusAmount = new RegExp(`^plus\\s+(${NUMBER}\\s*[A-Za-z]+\\.?)\\s+`, "i").exec(text);
    if (plusAmount) {
      sizeNotes.push(`plus ${(plusAmount[1] as string).toLowerCase()}`);
      text = text.slice(plusAmount[0].length);
    }

    // "400g tin chickpeas", "8-ounce package cream cheese": keep the weight or volume as the
    // amount (it converts without a measure) and the package word as a note.
    const measured = unit !== null && unitFamily(unit) !== null && unitFamily(unit) !== "count";
    const pack = measured && qtyMax === null ? /^([A-Za-z]+)\.?\s+/.exec(text) : null;
    const packUnit = pack ? unitFor(pack[1] as string) : null;
    if (pack && packUnit !== null && Object.hasOwn(PACKAGING, packUnit)) {
      sizeNotes.push((pack[1] as string).toLowerCase());
      text = text.slice(pack[0].length).replace(/^of\s+/i, "");
    }
  }

  // Name, then notes after the first comma.
  const comma = text.indexOf(",");
  let name = (comma === -1 ? text : text.slice(0, comma)).trim();
  const afterComma = comma === -1 ? "" : text.slice(comma + 1).trim();

  const allNotes = [...sizeNotes, ...notes];
  const extra = /\s+(plus\s+.+)$/i.exec(name); // "olive oil plus extra for the dish"
  if (extra) {
    allNotes.push((extra[1] as string).toLowerCase());
    name = name.slice(0, extra.index).trim();
  }
  const trailing = TRAILING_PHRASE.exec(name);
  if (trailing) {
    allNotes.push((trailing[1] as string).toLowerCase());
    name = name.slice(0, trailing.index).trim();
  }
  // "diced tomatoes" from a can is a product, not a preparation.
  const leading = unit !== null && Object.hasOwn(PACKAGING, unit) ? null : LEADING_PREP.exec(name);
  if (leading) {
    allNotes.push((leading[1] as string).toLowerCase());
    name = (leading[2] as string).trim();
  }
  if (afterComma !== "") allNotes.push(afterComma);

  // "optional" written as a word.
  const optionalWord = /\boptional\b/i;
  if (optionalWord.test(name) || allNotes.some((note) => optionalWord.test(note))) {
    optional = true;
    name = name.replace(/\boptional\b/gi, "").replace(/\s+/g, " ").trim();
    for (let index = 0; index < allNotes.length; index += 1) {
      allNotes[index] = (allNotes[index] as string).replace(/\boptional\b/gi, "").replace(/\s+/g, " ");
    }
  }

  const scalingExempt = qty === null && NO_QTY_PHRASE.test([name, ...allNotes].join(" "));

  name = name
    .replace(/^of\s+/i, "")
    .replace(/[\s,;:.-]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (name === "") name = originalText.toLowerCase();

  return {
    originalText,
    name,
    qty,
    qtyMax,
    unit,
    prepNote: joinNotes(allNotes),
    optional,
    scalingExempt,
  };
}
