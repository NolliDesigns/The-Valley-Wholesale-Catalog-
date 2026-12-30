# Updating the catalog

The product list lives inside `public/catalog.html`. Don't edit it by hand:
these scripts rebuild it from your inventory exports, apply the business rules
in `rules.json`, keep everything A–Z, and check the result before saving.

Needs only Node.js (no `npm install`). Run from the repository root.

## The three ways to update

| You have… | Run | Result |
|---|---|---|
| A full item export | `npm run catalog:update -- --full items.csv` | Catalog becomes exactly the export (minus rule exclusions). Items not in the export are removed. New Items is recalculated. |
| A few new or changed items | `npm run catalog:update -- --add items.csv` | Those items are added or updated; everything else stays. A row with Status other than Active removes that item. |
| A change to `rules.json` | `npm run catalog:update` | Re-applies the rules and A–Z order to the current catalog. |

Add `--dry-run` to see the report without saving. Add `--as-of 2026-12-01` to
count the New Items window back from a date other than today.

Then check the report it prints, run `npm run catalog:check`, look at the page,
commit `public/catalog.html`, and merge to `main` (Vercel deploys `main`).

### What the export needs

A CSV with these columns (any order): **Item Name, Brand, Selling Price,
Item ID, SKU**, and optionally **Product Category, Status** and **Created
Time**. The snake_case item list works too (`full_name`, `brand`, `price`,
`zoho_item_id`, `sku`, `product_category`, `status`, `date_added`). Prices like
`USD 45.00` are fine. Created Time is what puts items on the New Items tab;
without it, `--add` treats the rows as created today.

A blank Product Category is filled from the brand's category when the catalog
has that brand in exactly one category (or from the item's current category),
and the report lists each one. Set the category in inventory to make it stick.

## What happens automatically

- **Product lines and flavors** come from the Item Name: it splits at the first
  `- ` after the last `|`, so the line is before it and the flavor after
  (`Buzzers | 125mg | 2ct Sachet | 10pk Display- Baja Rush` → line *125mg | 2ct
  Sachet | 10pk Display*, flavor *Baja Rush*). Hyphens inside names stay whole:
  *Side-Fill*, *B-Pop*, *Blue Dolphin - Electric Blue Razz*. The brand name and the "DS" tag are left off the shown line
  name. The full Item Name is kept exactly, because the order CSV your reps
  import matches on it and on SKU.
- **A–Z** at every level: category tabs, brands, product lines (number-aware:
  3mg, 6mg, 12mg) and flavors.
- **New Items tab**: items created in the last 30 days, except hardware brands
  (restocks) and re-listings of a product already in the catalog.
- **Bestseller / Top Brand marks** follow each product by item ID, including
  when a product is re-listed under a new item ID.
- **Re-listings**: a new item ID for the same brand/line/flavor replaces the old
  listing in place, at the new price.
- **Duplicates**: two listings with the same name keep the one already on the
  site (else the newest) and report the other.
- **Skipped with a warning**: price of $0 or less, or a missing name, brand,
  category, item ID or SKU.
- **Safety check**: `check.mjs` runs before anything is saved (unique IDs and
  SKUs, valid prices, A–Z, marks pointing at real items, rules respected,
  product count text). If it fails, nothing is written.

## Business rules (`rules.json`)

Edit this file to change what the scripts do every time, then run
`npm run catalog:update` to apply it.

- **`exclude`**: items kept off the catalog even if the export has them. Match by
  `brand`, plus optionally `lineContains`, `flavorContains` or `nameContains`.
  Example: `{ "brand": "GeekVape", "lineContains": "Q Side-Fill" }`.
- **`onlyList`**: brands limited to a list of exact Item Names (Pod Juice). New
  items from that brand are reported as "Not on a brand's onlyList" until you
  add them here.
- **`categoryByName`**: items whose name contains some text go to a category
  (everything with "Nixodine" goes to the Nixodine tab).
- **`categoryOverrides`**: move items whose name starts with some text to a
  category (fixes a flavor filed under the wrong category in inventory).
- **`newItems`**: the New Items window in days, and brands never marked new.

Showing a product line in a second category (like the American Standard
battery under Nicotine Disposable) is set in `catalog.html` itself, in the
`ALSO_LISTED` block near the sales contacts. It's the same item in both
places, and it survives every update.

## Not handled here

Bestseller and Top Brand rankings are carried over, not recalculated. To
re-rank them from a sales export, ask for that separately.
