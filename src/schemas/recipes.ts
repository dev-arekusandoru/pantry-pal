import { z } from "@hono/zod-openapi";
import {
  INGREDIENT_CATEGORIES,
  MEAL_TYPES,
  RECIPE_STATUSES,
  SPICE_LEVELS,
} from "../db/schema.js";
import { ingredientRefFields, ingredientRefSchema } from "./ingredients.js";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const ingredientCategorySchema = z
  .enum(INGREDIENT_CATEGORIES)
  .openapi("IngredientCategory", { description: "Ingredient category." });

export const mealTypeSchema = z
  .enum(MEAL_TYPES)
  .openapi("MealType", { description: "Meal a recipe suits." });

export const recipeStatusSchema = z
  .enum(RECIPE_STATUSES)
  .openapi("RecipeStatus", {
    description:
      'Recipe lifecycle status: "want_to_try", "rotation" (household favorites), "never" or "archived".',
  });

export const spiceLevelSchema = z
  .enum(SPICE_LEVELS)
  .openapi("SpiceLevel", { description: "Heat level, ordered none < mild < medium < hot." });

export const nutritionSchema = z
  .object({
    calories: z.number().nonnegative().optional().describe("Energy per serving (kcal)."),
    proteinG: z.number().nonnegative().optional().describe("Protein per serving (g)."),
    carbsG: z.number().nonnegative().optional().describe("Carbohydrates per serving (g)."),
    fatG: z.number().nonnegative().optional().describe("Fat per serving (g)."),
    fiberG: z.number().nonnegative().optional().describe("Fiber per serving (g)."),
    sugarG: z.number().nonnegative().optional().describe("Sugar per serving (g)."),
    sodiumMg: z.number().nonnegative().optional().describe("Sodium per serving (mg)."),
  })
  .openapi("NutritionInfo", { description: "Per-serving nutrition estimate." });

// ---------------------------------------------------------------------------
// Recipe ingredient / step inputs
// ---------------------------------------------------------------------------

export const recipeIngredientInputSchema = z
  .object({
    ...ingredientRefFields,
    alternatives: z
      .array(ingredientRefSchema)
      .optional()
      .describe(
        'Ingredients that can stand in for the main one ("milk or water" => ingredient milk, alternatives [water]). Same references and 422 rules as the main ingredient. Nutrition, stock, shopping and dietary rules use the main ingredient only.',
      ),
    qty: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe("Quantity written for the recipe servings. Null/omitted = unmeasured (to taste)."),
    qtyMax: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe('Upper bound of a range ("1-2 heads" => qty 1, qtyMax 2).'),
    unit: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Unit as written ("Tbsp", "pounds", "large", "cloves"); normalized to a canonical unit. It must be a built-in mass, volume or count unit, a size (small, medium, large, extra-large, jumbo) or a unit the ingredient has a measure for (see GET /ingredients/{id}/measures); anything else is a 422 with suggestions. Sizes are count units: "2 large eggs" is qty 2, unit "large".',
      ),
    prepNote: z.string().nullable().optional().describe('Preparation note, e.g. "diced".'),
    originalText: z
      .string()
      .nullable()
      .optional()
      .describe('Original recipe line, e.g. "1 large yellow onion, diced".'),
    optional: z.boolean().optional().describe("Ingredient is optional."),
    scalingExempt: z
      .boolean()
      .optional()
      .describe("Do not scale this ingredient with servings (salt, spices to taste)."),
    groupLabel: z
      .string()
      .nullable()
      .optional()
      .describe('Section header, e.g. "Sauce" or "Marinade".'),
  })
  .openapi("RecipeIngredientInput");

export const recipeStepLinkInputSchema = z
  .object({
    ingredientIndex: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Zero-based position of the ingredient line in the submitted `ingredients` array (the stored line order when only `steps` are patched). The link always uses that line's unit.",
      ),
    qty: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe("Amount used by this step, in the line's unit. Null/omitted = the whole line amount."),
  })
  .openapi("RecipeStepLinkInput");

export const recipeStepInputSchema = z
  .object({
    text: z.string().min(1).describe("Instruction text."),
    groupLabel: z
      .string()
      .nullable()
      .optional()
      .describe('Section header, e.g. "Sauce" or "Assembly".'),
    durationMinutes: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional()
      .describe("Timer hint for cooking mode."),
    imageUrl: z.string().nullable().optional().describe("Illustration for this step."),
    links: z
      .array(recipeStepLinkInputSchema)
      .optional()
      .describe("Ingredient lines used by this step; positions follow array order."),
  })
  .openapi("RecipeStepInput");

// ---------------------------------------------------------------------------
// Recipe inputs
// ---------------------------------------------------------------------------

const recipeScalarFields = {
  title: z.string().min(1).describe("Recipe title."),
  slug: z
    .string()
    .min(1)
    .describe("URL-safe identifier. Derived from the title when omitted; suffixed -2, -3 on collision."),
  description: z.string().nullable().describe("Short description / summary."),
  sourceUrl: z.string().nullable().describe("URL the recipe was imported from."),
  sourceName: z.string().nullable().describe('Source label, e.g. "NYT Cooking".'),
  author: z.string().nullable().describe("Recipe author."),
  imageUrl: z.string().nullable().describe("Hero image URL."),
  servings: z
    .number()
    .positive()
    .describe("Servings the ingredient quantities are written for."),
  yieldText: z.string().nullable().describe('Human yield, e.g. "6 bowls".'),
  prepMinutes: z.number().int().nonnegative().nullable().describe("Active preparation time."),
  cookMinutes: z.number().int().nonnegative().nullable().describe("Cooking time."),
  totalMinutes: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe("Total time; derived from prep + cook when omitted on create."),
  spiceLevel: spiceLevelSchema.nullable().describe("Heat level of the dish."),
  cuisine: z.string().nullable().describe('Cuisine label, e.g. "Thai".'),
  mealTypes: z.array(mealTypeSchema).describe("Meals this recipe suits."),
  tags: z.array(z.string()).describe('Free-form tags, e.g. ["spicy", "one-pot"].'),
  equipment: z.array(z.string()).describe('Equipment needed, e.g. ["cast iron skillet"].'),
  nutrition: nutritionSchema.nullable().describe("Per-serving nutrition estimate."),
  storageNotes: z.string().nullable().describe("Storage / reheat guidance for leftovers."),
  leftoverDays: z.number().int().nonnegative().nullable().describe("Days leftovers keep."),
  status: recipeStatusSchema.describe("Lifecycle status."),
  rating: z.number().int().min(1).max(5).nullable().describe("Household rating 1-5."),
  notes: z.string().nullable().describe("Free-form household notes."),
} as const;

export const createRecipeSchema = z
  .object(recipeScalarFields)
  .partial()
  .extend({
    title: z.string().min(1).describe("Recipe title."),
    statusNote: z
      .string()
      .optional()
      .describe(
        "Why the recipe starts in this status; stored as the note of the initial status history event.",
      ),
    servings: z
      .number()
      .positive()
      .optional()
      .describe("Servings the quantities are written for (defaults to household defaultServings)."),
    ingredients: z
      .array(recipeIngredientInputSchema)
      .optional()
      .describe("Ingredient list; positions follow array order."),
    steps: z
      .array(recipeStepInputSchema)
      .optional()
      .describe("Instruction steps; positions follow array order."),
  })
  .openapi("CreateRecipeInput");

export const updateRecipeSchema = z
  .object({
    ...recipeScalarFields,
    statusNote: z
      .string()
      .optional()
      .describe(
        "Why the status or rating changed; stored as the note of the status-history event the patch writes.",
      ),
    ingredients: z
      .array(recipeIngredientInputSchema)
      .optional()
      .describe("Replaces the FULL ingredient list when present."),
    steps: z
      .array(recipeStepInputSchema)
      .optional()
      .describe("Replaces the FULL step list when present."),
  })
  .partial()
  .openapi("UpdateRecipeInput");

export const setRecipeStatusSchema = z
  .object({
    status: recipeStatusSchema,
    rating: z.number().int().min(1).max(5).nullable().optional().describe("Household rating 1-5."),
    note: z.string().nullable().optional().describe("Why the status changed (shown in history)."),
  })
  .openapi("SetRecipeStatusInput");

// ---------------------------------------------------------------------------
// Recipe views
// ---------------------------------------------------------------------------

export const recipeSchema = z
  .object({
    id: z.string(),
    householdId: z.string(),
    title: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    sourceUrl: z.string().nullable(),
    sourceName: z.string().nullable(),
    author: z.string().nullable(),
    imageUrl: z.string().nullable(),
    servings: z.number(),
    yieldText: z.string().nullable(),
    prepMinutes: z.number().nullable(),
    cookMinutes: z.number().nullable(),
    totalMinutes: z.number().nullable(),
    spiceLevel: spiceLevelSchema.nullable(),
    cuisine: z.string().nullable(),
    mealTypes: z.array(mealTypeSchema),
    tags: z.array(z.string()),
    equipment: z.array(z.string()),
    nutrition: nutritionSchema.nullable(),
    storageNotes: z.string().nullable(),
    leftoverDays: z.number().nullable(),
    status: recipeStatusSchema,
    rating: z.number().nullable(),
    notes: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Recipe");

export const recipeIngredientSchema = z
  .object({
    id: z.string(),
    householdId: z.string(),
    recipeId: z.string(),
    ingredientId: z.string(),
    ingredient: z
      .object({
        id: z.string(),
        name: z.string(),
        category: ingredientCategorySchema,
        imageUrl: z
          .string()
          .nullable()
          .describe("Bundled icon name or http(s) URL; null = automatic icon."),
      })
      .describe("Referenced ingredient."),
    alternatives: z
      .array(z.object({ ingredientId: z.string(), name: z.string() }))
      .describe('Stand-ins for the main ingredient, in order, e.g. [{"name":"Water"}] for "Milk (or water)".'),
    qty: z.number().nullable(),
    qtyMax: z.number().nullable(),
    unit: z.string().nullable(),
    prepNote: z.string().nullable(),
    originalText: z.string().nullable(),
    optional: z.boolean(),
    scalingExempt: z.boolean(),
    groupLabel: z.string().nullable(),
    position: z.number(),
  })
  .openapi("RecipeIngredient");

export const recipeStepLinkSchema = z
  .object({
    id: z.string(),
    stepId: z.string(),
    recipeIngredientId: z.string(),
    qty: z.number().nullable().describe("Amount in the linked line's unit; null = whole line amount."),
    position: z.number(),
    ingredientId: z.string(),
    ingredientName: z.string(),
    imageUrl: z
      .string()
      .nullable()
      .describe("Bundled icon name or http(s) URL; null = automatic icon."),
    unit: z.string().nullable().describe("Unit of the linked ingredient line."),
    prepNote: z.string().nullable(),
  })
  .openapi("RecipeStepLink");

export const recipeStepSchema = z
  .object({
    id: z.string(),
    householdId: z.string(),
    recipeId: z.string(),
    position: z.number(),
    groupLabel: z.string().nullable(),
    text: z.string(),
    durationMinutes: z.number().nullable(),
    imageUrl: z.string().nullable(),
    links: z.array(recipeStepLinkSchema).describe("Ingredient lines used by this step, in order."),
  })
  .openapi("RecipeStep");

export const recipeStatsSchema = z
  .object({
    timesCooked: z.number(),
    lastCookedAt: z.string().nullable(),
  })
  .openapi("RecipeStats");

export const recipeViewSchema = recipeSchema
  .extend({
    ingredients: z.array(recipeIngredientSchema).describe("Ordered by position."),
    steps: z.array(recipeStepSchema).describe("Ordered by position."),
    stats: recipeStatsSchema,
    cookEventCount: z
      .number()
      .describe("All cook events (any status); delete conflicts when greater than zero."),
  })
  .openapi("RecipeView");

export const recipeSummarySchema = recipeSchema
  .extend({
    ingredientCount: z.number(),
    timesCooked: z.number(),
    lastCookedAt: z.string().nullable(),
  })
  .openapi("RecipeSummary");

export const recipeSearchResultSchema = z
  .object({
    items: z.array(recipeSummarySchema),
    total: z.number().describe("Total matches before limit/offset."),
    limit: z.number(),
    offset: z.number(),
  })
  .openapi("RecipeSearchResult");

export const recipeStatusEventSchema = z
  .object({
    id: z.string(),
    householdId: z.string(),
    recipeId: z.string(),
    status: recipeStatusSchema,
    rating: z.number().nullable(),
    note: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("RecipeStatusEvent");

export const recipeStatusHistorySchema = z
  .object({ items: z.array(recipeStatusEventSchema) })
  .openapi("RecipeStatusHistory");

export const setRecipeStatusResultSchema = z
  .object({
    recipe: recipeViewSchema,
    event: recipeStatusEventSchema,
  })
  .openapi("SetRecipeStatusResult");

export const deleteRecipeResultSchema = z
  .object({ deleted: z.boolean(), id: z.string() })
  .openapi("DeleteRecipeResult");

export const scaledIngredientSchema = z
  .object({
    recipeIngredientId: z.string(),
    ingredientId: z.string(),
    ingredientName: z.string(),
    category: ingredientCategorySchema,
    qty: z.number().nullable(),
    qtyMax: z.number().nullable(),
    unit: z.string().nullable(),
    optional: z.boolean(),
    scalingExempt: z.boolean(),
    prepNote: z.string().nullable(),
    alternatives: z.array(z.object({ ingredientId: z.string(), name: z.string() })),
  })
  .openapi("ScaledIngredient");

export const scaledIngredientsResultSchema = z
  .object({ items: z.array(scaledIngredientSchema) })
  .openapi("ScaledIngredientsResult");

// ---------------------------------------------------------------------------
// Recipe import (from a link)
// ---------------------------------------------------------------------------

export const importRecipeInputSchema = z
  .object({
    url: z
      .string()
      .min(1)
      .max(2048)
      .describe("Link to a recipe web page. Only http and https links are accepted."),
  })
  .openapi("ImportRecipeInput");

export const recipeImportIngredientSchema = z
  .object({
    originalText: z.string().describe("The ingredient line as written, with white space cleaned."),
    name: z.string().describe('Ingredient name parsed from the line, e.g. "yellow onion".'),
    qty: z.number().nullable().describe("Quantity. Null when the line has none (to taste)."),
    qtyMax: z.number().nullable().describe('Upper bound of a range ("1-2 heads" => qty 1, qtyMax 2).'),
    unit: z
      .string()
      .nullable()
      .describe("Canonical unit when known, else the unit word as written, else null."),
    prepNote: z
      .string()
      .nullable()
      .describe('Preparation and other notes, e.g. "diced" or "14 oz, drained".'),
    optional: z.boolean().describe("The line says the ingredient is optional."),
    scalingExempt: z
      .boolean()
      .describe('The line has no quantity and says "to taste", "for serving" or "as needed".'),
    match: z
      .object({ id: z.string(), name: z.string() })
      .nullable()
      .describe(
        "Existing household ingredient that matches the name (name, alias, singular or plural, then shorter endings of the name). Null when none matches. Nothing is created.",
      ),
  })
  .openapi("RecipeImportIngredient");

export const recipeImportStepSchema = z
  .object({
    text: z.string(),
    groupLabel: z.string().nullable().describe("Name of the section of the source page, if any."),
    imageUrl: z.string().nullable(),
    links: z
      .array(z.object({ ingredientIndex: z.number().int().nonnegative() }))
      .describe(
        "Ingredient lines that the step text names. `ingredientIndex` is the position in `ingredients`. Each link uses the whole line.",
      ),
  })
  .openapi("RecipeImportStep");

export const recipeImportDraftSchema = z
  .object({
    title: z.string(),
    description: z.string().nullable(),
    sourceUrl: z
      .string()
      .describe("Canonical link from the page when it is on the same site, else the link that was opened."),
    sourceName: z.string().nullable().describe("Publisher name, else the site name without www."),
    author: z.string().nullable(),
    imageUrl: z.string().nullable().describe("Absolute URL of the source image. The image is not copied."),
    servings: z.number().nullable().describe("First number of the yield. Null when the page has none."),
    yieldText: z.string().nullable().describe('Yield text that is not only a number, e.g. "1 loaf".'),
    prepMinutes: z.number().nullable(),
    cookMinutes: z.number().nullable(),
    totalMinutes: z.number().nullable(),
    cuisine: z.string().nullable(),
    mealTypes: z.array(mealTypeSchema),
    tags: z.array(z.string()).describe("Lowercase, without duplicates, at most 15."),
    equipment: z.array(z.string()),
    nutrition: nutritionSchema.nullable().describe("Per-serving values that the page gives."),
    ingredients: z.array(recipeImportIngredientSchema),
    steps: z.array(recipeImportStepSchema),
  })
  .openapi("RecipeImportDraft");

export const recipeImportExistingSchema = z
  .object({ id: z.string(), slug: z.string(), title: z.string() })
  .openapi("RecipeImportExisting");

export const recipeImportSchema = z
  .object({
    draft: recipeImportDraftSchema,
    existing: z
      .array(recipeImportExistingSchema)
      .describe("Household recipes that have the same source link."),
  })
  .openapi("RecipeImport");

// ---------------------------------------------------------------------------
// Query / param schemas
// ---------------------------------------------------------------------------

export const searchRecipesQuerySchema = z.object({
  query: z
    .string()
    .optional()
    .describe("Case-insensitive substring over title, description and tags."),
  status: recipeStatusSchema.optional(),
  tags: z.string().optional().describe("Comma-separated tags; a recipe must carry at least one."),
  mealType: mealTypeSchema.optional().describe("Only recipes suited to this meal."),
  ingredientId: z.string().optional().describe("Only recipes using this ingredient id."),
  maxTotalMinutes: z.coerce
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Maximum total time in minutes; recipes without time data are excluded."),
  limit: z.coerce.number().int().min(1).max(200).optional().describe("Page size (default 50, max 200)."),
  offset: z.coerce.number().int().min(0).optional().describe("Rows to skip."),
});

export const idOrSlugParamSchema = z.object({
  idOrSlug: z.string().min(1).describe("Recipe id or slug."),
});

export const scaleRecipeQuerySchema = z.object({
  servings: z.coerce.number().positive().describe("Target servings to scale to."),
});
