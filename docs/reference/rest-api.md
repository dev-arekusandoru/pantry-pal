# REST API

The JSON API is at `/api/v1`. It uses the same services as MCP.
The running server's `/openapi.json` describes every endpoint, input, and response.

## Connect

| Setup | Base URL |
| --- | --- |
| Docker Compose | `http://localhost:8787/api/v1` |
| Source checkout | `http://localhost:4787/api/v1` |
| Cloudflare Tunnel | `https://pantry.example.com/api/v1` |

Send a bearer token:

```sh
curl -sS http://localhost:8787/api/v1/household \
  -H "Authorization: Bearer $PANTRYPAL_TOKEN"
```

Create a token in **Settings** > **API tokens**, or see [CLI commands](cli.md).

## Authentication

`/api/v1` checks credentials in this order:

1. If an `Authorization` header is present, it must be a valid bearer token. An
   invalid token returns `401`, even if the request also has a session cookie.
2. A valid browser session cookie authenticates the request as its account's
   household. Unsafe methods must also pass the same-origin check.
3. Otherwise the request returns `401`.

`/mcp` always needs a bearer token; it never accepts a session cookie. Each
account owns one household, so a token or session reaches exactly one household.
See [Access and security](../host/security.md).

### Account endpoints

These paths are outside `/api/v1`. They are public, but signup, login, and logout
require the app's own origin.

| Endpoint | Behavior |
| --- | --- |
| `POST /auth/signup` | JSON body `{"email", "password", "householdName"}`. `201`, sets the session cookie, and returns `{"account":{"email"},"household":{"id","name"}}`. `403 forbidden` when signup is closed or the request is cross-origin; `409 conflict` when the email already has an account; `400 validation` for a bad email, a password under 8 characters, or an empty household name; `429 rate_limited` when throttled. |
| `POST /auth/login` | JSON body `{"email", "password"}`. `200` with the same body and a new cookie; `401 unauthorized` on bad credentials (the same answer for an unknown email); `429` when throttled. |
| `POST /auth/logout` | `204`; deletes the session row and clears the cookie. |
| `GET /auth/session` | Signed in: `{"authenticated":true,"account":{"email","emailVerified","verifyBy"},"household":{"id","name"},"features":{"email","billing"},"supportEmail","access","billing"}`. Signed out: `{"authenticated":false,"signupOpen":boolean,"features","supportEmail"}`. `supportEmail` is `PANTRYPAL_SUPPORT_EMAIL` or `null`. Cache-Control is `no-store`. |

The cookie is `__Host-pantrypal_session`, valid for 30 days, `HttpOnly`,
`Secure`, `SameSite=Lax`, and scoped to `/`. Logout or a password reset
invalidates it. Login and signup accept JSON only, limit the body to 8 KiB
(`413`), and allow 10 attempts per 15 minutes per socket peer; behind a proxy,
clients may share the per-peer limit. Safe methods need no origin check; unsafe
cookie-authenticated requests need an `Origin` equal to `Host`, over HTTPS except
for loopback development. `X-Forwarded-Host` is ignored and
`Sec-Fetch-Site: cross-site` is rejected.

`GET /health` and `GET /openapi.json` are public. `/api/v1/health` uses API auth.

## Endpoint groups

Paths below are relative to `/api/v1`.

| Path | Tasks |
| --- | --- |
| `/household`, `/household/members` | Read and update settings and members |
| `/tokens` | List, create, and revoke API tokens. Needs a browser session; a bearer token gets `403`. The secret is only in the create response |
| `/ingredients` | Find, create, update, archive, alias, merge, review, and split ingredients; set an ingredient's USDA food |
| `/ingredients/{id}/measures`, `/units/convert` | Manage the weight of one unit of an ingredient, and convert amounts |
| `/pantry` | Read stock, set amounts, record changes, and check availability |
| `/recipes` | Manage recipes and step ingredient links, import a recipe from a link, scale servings, read nutrition, check rules, and set status |
| `/nutrition` | Search the bundled USDA foods |
| `/rules` | Manage dietary rules and check ingredient lists |
| `/plans` | Manage week plans, meal slots, dishes, swaps, cooks, and prep tasks |
| `/cook-events` | Create, complete, reopen, and undo cooks |
| `/prep-tasks` | Update or complete prep tasks |
| `/shopping-lists` | Generate lists, check items, and record purchases |

## Conventions

- Send JSON bodies with `Content-Type: application/json`.
- Fields use camelCase. Dates use `YYYY-MM-DD`; timestamps use ISO 8601.
- Reuse returned IDs. Do not construct them.
- Boolean query values are `true` or `false`.
- An unknown stock amount is not zero. Check its status as well as its quantity.
- Use server calculations for conversions, servings, demand, and shopping amounts.

Most lists return `{"items": [...]}`. Recipes also return `total`, `limit`, and
`offset`. Pantry movements use `limit` and `before` for older entries. Shopping
list detail returns `list`, `items`, `groups`, `counts`, and `runningLow`.

### Ingredient references

Recipe lines, `alternatives[]`, pantry lines, and rule targets name an
ingredient with exactly one of these forms:

| Form | Meaning |
| --- | --- |
| `{"ingredientId": "ing_..."}` | An existing ingredient. |
| `{"ingredient": "Onion"}` | An existing ingredient name or alias. It never creates an ingredient. |
| `{"fdcId": 170000, "name": "Onion", "category": "produce"}` | A USDA food. Rakumi reuses the household ingredient that links to this food, or creates a linked one. `name` and `category` are optional. Without `name`, the name comes from the USDA description. The default category is `other`. |

Zero or several forms in one reference returns `validation` (400). Rule targets
accept `ingredientId`, `ingredient`, or `fdcId` with `name`; if more than one is
present, `ingredientId` wins, then the name, then `fdcId`.

A recipe line has `qty`, `qtyMax`, `unit`, `prepNote`, and `alternatives[]`, a
list of references. Recipe reads return `alternatives: [{ingredientId, name}]`.
Alternatives are for display. Nutrition, stock, shopping, and dietary checks use
only the main ingredient.

### Unknown ingredient names

A name that matches no ingredient returns `unprocessable` (422). Nothing is
written; a request runs in one transaction.

```json
{"error":{"code":"unprocessable","message":"...","details":{"unresolved":[
  {"name":"milk or water","hint":"contains \"or\". Use the main ingredient and add the others as alternatives.","suggestions":[
    {"kind":"ingredient","ingredientId":"ing_...","name":"Milk","score":0.95},
    {"kind":"food","fdcId":171265,"description":"Milk, whole, 3.25% milkfat","suggestedName":"Milk","score":0.9}]}]}}}
```

`unresolved` lists every unknown name in the request, including names in
`alternatives[]` and in all lines of a bulk request. Each entry has up to 5
`suggestions`: existing ingredients first, then USDA foods. A food that the
household already links comes back as an ingredient. `hint` appears when the name
fails the name rules. To retry, send the suggested `ingredientId`, or send the
`fdcId`.

### Ingredient names

A create or rename must pass these checks. An unchanged name is not checked
again; a change of letter case only is not a new name. Aliases are not checked.
A failure returns `unprocessable` with `details: {name, reason, hint}`. A saved
name is in Title Case (see below).

A name fails when it has any of these:

- A list of choices: `or`, `and/or`, `/`, `&`, or `+`. Use the main ingredient
  and add the others as `alternatives`.
- A comma, a semicolon, or brackets. Put preparation in `prepNote`.
- A quantity: a leading number, or a number with a unit such as "2 cups".
  Put the amount in `qty` and `unit`.
- A size word: `small`, `medium`, `large`, `jumbo`, or `extra large`. Use a size
  unit instead.
- Preparation text such as "chopped", "minced", "to taste", "room temperature",
  or "for garnish". Put it in `prepNote`.

### Create, custom, and review

`POST /ingredients` takes `name`, `category`, `aliases`, `stockUnit`, `parQty`,
`parUnit`, and `defaultPortion`, plus one of:

| Field | Result |
| --- | --- |
| `fdcId` | Creates an ingredient linked to that USDA food. `name` is optional. If a non-archived ingredient already links that food, the response is `conflict` (409) with `details.ingredientId`. |
| `custom: true` | Creates a custom ingredient with no USDA food. Use it as a last resort. |

With neither, the response is `unprocessable` with suggestions. With both, it is
`validation`. A custom ingredient has `needsReview: true`, unless the request
came from a browser session. A request with a bearer token, or a network-trust
request with no `Authorization` header, counts as an API request. Linking a food
clears `needsReview`.

`PATCH /ingredients/{id}` also takes `defaultPortion`, which must exist on the
linked food, and `stockUnit`. See [Units and measures](#units-and-measures).

| Endpoint | Purpose |
| --- | --- |
| `GET /ingredients/find?query=&limit=` | Search ingredients and USDA foods together. Returns `{ingredients: [{id, name, category, stockUnit, defaultPortion, aliases, linked, fdcId, needsReview, score}], foods: [{fdcId, description, suggestedName, score, ingredientId}]}`. `ingredientId` is `null` when no ingredient links the food. |
| `GET /ingredients/{id}` | The ingredient view plus `usage` and `review`. `usage` has `recipes` (`id`, `slug`, `title`, `lines`, `asMain`, `asAlternative`), `pantryItem` (`id`, `qty`, `unit`, `qtyApprox`, `status`, or `null`), `shoppingItems` (`itemId`, `listId`, `listTitle`, `listStatus`, `name`, `qty`, `unit`, `checked`; only lists that are not done), and `rules` (ingredient-scoped dietary rules). `review` is `{reasons, lint?, units?, suggestions}`, or `null` when nothing needs attention. |
| `GET /ingredients/usage` | List `{items: [{ingredientId, recipes, pantry, shopping, rules}]}` with counts for every ingredient that is used. An ingredient that is not listed is unused. |
| `GET /ingredients/review` | List `{items: [{ingredient, reasons, lint?, suggestions}]}`. `reasons` has `unlinked`, `lint`, `custom_unreviewed`, or `unit`. A lint problem stays listed until the name is fixed. With `unit`, `units` lists the units of a recipe line or pantry row that convert to neither grams nor the stock unit. |
| `POST /ingredients/{id}/review` | Clear `needsReview`. |
| `POST /ingredients/{id}/split` | Body `{main, alternatives?}` with references. Moves recipe lines, alternative lines, pantry items, and shopping items to `main` and the alternatives, then archives the source. Returns `{source, main, alternatives, moved}`. |

Every create and rename saves the name in Title Case: `birria paste` becomes
`Birria Paste`. `normalizedName` stays lower case. See
[Naming rules](../use/ingredients.md#naming-rules).

### Sizes and default portion

`small`, `medium`, `large`, `extra-large`, and `jumbo` are count units. A recipe
line of "2 large" Egg has `qty: 2` and `unit: "large"`. "extra large" and "xl"
normalize to `extra-large`. An ingredient with `defaultPortion: "large"` reads a
bare count as that size. `GET /nutrition/foods` items have `suggestedName`, and
an ingredient's `nutrition` has `portions`.

### Units and measures

A **measure** is the weight of one unit of an ingredient in grams. An ingredient
has one **stock unit**. Pantry amounts, `parQty`, and shopping quantities are stored in it.
See [Units and measures](../use/units.md) for what the web app shows.

The ingredient view has these fields:

| Field | Meaning |
| --- | --- |
| `stockUnit` | The stock unit, or `null` until the first pantry write sets it. |
| `measures[]` | The effective measures. Each has `unit`, `grams`, `source`, `estimated`, `label`, `note`, and `usdaGrams`. |
| `units[]` | The units a picker can offer: the stock unit, then the measures, then the built-in units. |

`source` is `usda` (a portion of the linked food), `usda_estimated` (a portion
borrowed from a similar food, with `estimated: true`), or `user` (your own
measure). USDA measures are derived when you read them, so a new link changes them.
Your measure replaces the USDA one for the same unit. On such a measure,
`usdaGrams` holds the USDA weight, so a client can offer a reset.

| Endpoint | Purpose |
| --- | --- |
| `GET /ingredients/{id}/measures` | Returns `{items: Measure[]}`. |
| `PUT /ingredients/{id}/measures/{unit}` | Body `{grams, note?}`. Creates or changes your measure for the unit. Returns the effective measure. The unit can be new, such as `handful`. A mass unit (`g`, `kg`, `oz`, `lb`) is fixed and cannot be set. |
| `DELETE /ingredients/{id}/measures/{unit}` | Deletes your measure (`204`). A USDA measure shows again. The response is `not_found` when you have no measure for the unit. |
| `POST /units/convert` | Body `{qty, from, to, ingredientId?}`. With `ingredientId`, the ingredient's measures cross families, for example cup to g. Units that do not compare return `qty: null` and `comparable: false`. |

A volume measure such as `{"unit": "cup", "grams": 30}` also sets the weight for
every other volume unit of that ingredient.

**Stock unit changes.** `PATCH /ingredients/{id}` with `stockUnit` converts the
pantry amount and `parQty` into the new unit. If a value cannot convert, the
response is `unprocessable` (422) and nothing changes. Its `details` name the
`unit`, the `toUnit`, and a `hint`. `parUnit` is an optional input: it converts
`parQty` into the stock unit. It sets the stock unit when there is none. The view
has no `parUnit`.

**Unknown units.** These writes check every unit: recipe lines, pantry set,
adjust, bulk, and verify, `parUnit`, `stockUnit`, shopping items that have an
ingredient, and measures. A unit is valid when it is a built-in mass, volume, or
count unit, a size, or a unit with a measure on this ingredient. Names such as
`cups` and `Tbsp` are normalized first. An unknown unit returns `unprocessable`
(422). Nothing is written, and all failures are in one response:

```json
{"error":{"code":"unprocessable","message":"...","details":{"unresolvedUnits":[
  {"unit":"handful","ingredientId":"ing_...","ingredientName":"Baby Spinach",
   "suggestions":["cup","oz","bunch"],"hint":"Add a measure for handful first (PUT /ingredients/ing_.../measures/handful, or the ingredient_measures tool), or use a suggested unit."}]}}}
```

Add the measure with `PUT`, or use a suggestion, and send the request again.

A valid unit that cannot convert, such as `cup` with no density, is accepted.
Nutrition marks the line `no_conversion`, and `GET /ingredients/review` lists the
ingredient with the `unit` reason. A pantry write that cannot convert into the
stock unit is `unprocessable` with `details` that name the `unit` and the `toUnit`.
A cook that finishes skips such a line with a warning.

### Recipe step links

Recipe create and update bodies accept `steps[].links`. Each link has an
`ingredientIndex` and an optional `qty`:

- `ingredientIndex` is the zero-based position in the same payload's
  `ingredients` array. When a patch sends only `steps`, it uses the stored line
  order.
- `qty` uses the linked line's unit. `null` or omitted means the whole line.
- The server rejects an index that does not point to a line of the same recipe.
- If `ingredients` is replaced without `steps`, the links are removed.

Recipe read returns the links on each step as `links[]`, with `ingredientName`,
`qty`, `unit`, `prepNote`, and `position`. The recipe also returns
`cookEventCount`; `DELETE /recipes/{idOrSlug}` conflicts when it is greater than
zero.

### Recipe import from a link

`POST /recipes/import` with `{"url": "https://…"}` reads a recipe from a web page
and returns a draft. It saves nothing and creates no ingredient. To keep the
draft, send it to `POST /recipes`. There is no MCP tool for this endpoint.

The page must have schema.org `Recipe` data (JSON-LD). Only `http` and `https`
links are accepted. The server opens the page. It refuses private, loopback, and
link-local addresses, also on each redirect, so it cannot import from a site on
your local network. It follows up to 5 redirects, waits up to 10 seconds, reads up
to 5 MB, and accepts `text/html` and `application/xhtml+xml`. A page can have at
most 200 ingredient lines and 100 steps. One household can run 3 imports at the
same time.

The response has two fields:

- `draft` has the recipe fields (`title`, `description`, `sourceUrl`,
  `sourceName`, `author`, `imageUrl`, `servings`, `yieldText`, `prepMinutes`,
  `cookMinutes`, `totalMinutes`, `cuisine`, `mealTypes`, `tags`, `equipment`,
  `nutrition`), `ingredients[]`, and `steps[]`. `sourceUrl` is the canonical link
  of the page when it is on the same site as the link that you sent; otherwise it
  is the final link after redirects. `imageUrl` is the link of the source image;
  the server does not copy it.
- `existing` lists the household recipes (`id`, `slug`, `title`) that have the
  same source link. The comparison ignores the fragment, `utm_*` parameters, and a
  trailing slash. It checks the link that you sent, the final link, and
  `sourceUrl`. The draft is returned anyway.

Each ingredient line has `originalText`, `name`, `qty`, `qtyMax`, `unit`,
`prepNote`, `optional`, `scalingExempt`, and `match`. `match` is
`{id, name}` for the household ingredient that fits the parsed name (name, alias,
singular or plural, then shorter endings of the name), or `null`. For a `null`
`match`, find or create an ingredient before you save the recipe.

Each step has `text`, `groupLabel` (the section name on the page), `imageUrl`,
and `links[]`. A link is `{ingredientIndex}`: the step is the first step whose text
names that ingredient line, and it uses the whole line. Each line is linked to one
step at most. Ingredient groups are not read.

| Status | `error.details.reason` | Meaning |
| --- | --- | --- |
| `400` | — | The link is empty, longer than 2048 characters, has a user name or password, or is not an `http` or `https` link. |
| `422` | `no_recipe` | The page has no schema.org `Recipe` data that the server can read. |
| `422` | `not_html` | The link does not point to a web page. |
| `422` | `fetch_failed` | A network error, a timeout, or a status that is not 2xx. `details.status` has the status when known. |
| `422` | `too_large` | The page is larger than 5 MB, or has more than 200 ingredient lines or 100 steps. |
| `422` | `blocked_address` | The link points to a private or local address. |
| `503` | — | The household already runs 3 imports. Try again when one ends. |

### Recipe nutrition

Nutrition comes from the bundled USDA FoodData Central data. See
[Nutrition](../use/nutrition.md) for what the web app shows.

| Endpoint | Purpose |
| --- | --- |
| `GET /recipes/{idOrSlug}/nutrition` | Calories, protein, carbs, fat, fiber, sugar, and sodium for the recipe and per serving, with one entry for each ingredient line. |
| `GET /nutrition/foods?q=&limit=` | Search USDA foods by name, best match first. `limit` is 1 to 50; the default is 10. |
| `PUT /ingredients/{id}/nutrition` | Set the ingredient's USDA food. Returns the ingredient. |

The recipe response has these fields:

- `total` and `perServing` hold `calories` (kcal), `protein`, `carbs`, `fat`,
  `fiber`, `sugar` (g), and `sodium` (mg). A value is `null` when no counted line
  has it. `perServing` is `null` when the recipe has no servings.
- `countedLines` and `missingLines` count the non-optional lines that have, and
  do not have, a calculated value.
- `source` names the dataset. `lines[]` has `qty`, `qtyMax`, `unit`, `grams`,
  the matched `food`, `nutrients`, and a `status`.

A line `status` is one of these. The server checks them in this order:

| `status` | Meaning |
| --- | --- |
| `optional` | The line is optional. It is not counted. |
| `no_quantity` | The line has no quantity. |
| `no_match` | The ingredient has no USDA food. |
| `no_conversion` | The amount cannot be turned into grams. The line has a `hint`, such as `Add a measure: 1 cup = ? g`. |
| `ok` | The line is counted in the totals. |

A quantity range uses its middle. The server converts to grams with the same
converter as the pantry. See [Units and measures](#units-and-measures). Add a
measure for the unit to make a `no_conversion` line count.

Food search items have `fdcId`, `description`, `dataType`, `per100g`,
`portions`, and a `score` from 0 to 1. Nutrients are for 100 g.

`PUT /ingredients/{id}/nutrition` takes one of these bodies:

| Body | Effect |
| --- | --- |
| `{"mode": "auto"}` | Run the name match again. |
| `{"mode": "manual", "fdcId": 170000}` | Use this USDA food. An unknown `fdcId` returns `not_found`. |
| `{"mode": "manual", "fdcId": null}` | Clear the match. The ingredient is not matched again by itself. |

The ingredient view has a `nutrition` field: `null` when no food is matched, or
`{source, fdcId, description, per100g}`. `source` is `auto` or `manual`. After
a manual clear, `source` is `manual` and `fdcId` is `null`. The match belongs to
the ingredient, so it applies to every recipe that uses it.

Write and delete responses vary. Use the response schema for the endpoint.

## Errors

```json
{"error":{"code":"not_found","message":"Recipe not found","details":{}}}
```

`details` is optional. Use the code, not the message text, in client logic.

| Code | HTTP status | Meaning |
| --- | --- | --- |
| `validation` | 400, 413 | Invalid body, path, or query; login body over 4 KiB |
| `unauthorized` | 401 | Missing, invalid, or revoked token; missing or invalid browser session; wrong password |
| `forbidden` | 403 | Cross-origin login, logout, or unsafe cookie request; token management with a bearer token |
| `not_found` | 404 | No matching record in this household, or browser login is not configured |
| `conflict` | 409 | A conflict with current data |
| `unsupported_media_type` | 415 | Login body is not `application/json` |
| `unprocessable` | 422 | Valid input that cannot be applied |
| `rate_limited` | 429 | Too many failed logins; retry after `Retry-After` seconds |
| `unavailable` | 503 | A required resource is not ready, such as the household |
| `internal` | 500 | Unexpected server error |

## OpenAPI

Download the schema from a running server:

```sh
curl -sS http://localhost:8787/openapi.json -o pantrypal-openapi.json
```

To update the committed schema and web client types from source:

```sh
pnpm openapi
```

This writes [`web/openapi.json`](https://github.com/dev-arekusandoru/pantry-pal/blob/main/web/openapi.json) and
[`web/src/api/schema.d.ts`](https://github.com/dev-arekusandoru/pantry-pal/blob/main/web/src/api/schema.d.ts).
Do not edit those files by hand.

The web client uses `openapi-fetch`. Its base URL is `/api/v1`; its generated
paths omit that prefix. The OpenAPI document keeps the full paths and has no
`servers` entry. Set the base URL when you generate another client.

Next: [MCP tools](mcp-tools.md) · [Architecture](../develop/architecture.md)
