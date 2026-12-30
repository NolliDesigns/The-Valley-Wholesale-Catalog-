#!/usr/bin/env node
// Update the product data in public/catalog.html. See README.md in this folder.
//
//   node scripts/catalog/update.mjs --full items.csv   catalog becomes exactly the export (minus rules.json exclusions)
//   node scripts/catalog/update.mjs --add items.csv    add/update these items, keep everything else
//   node scripts/catalog/update.mjs                    re-apply rules.json and A-Z order to the current catalog
//
// Options: --as-of YYYY-MM-DD (date the New Items window counts back from; default today)
//          --dry-run          (report only, don't write)
import fs from 'fs';
import { CATALOG, RULES, readCatalog, readExport, renderCatalog, splitName, groupLabel, norm, nameKey, cmp, totalItems, fmtCount } from './lib.mjs';
import { checkCatalog, matchesRule } from './check.mjs';

// ---- arguments ----
const argv = process.argv.slice(2);
const usage = msg => { console.error(`${msg ? msg + '\n' : ''}usage: node scripts/catalog/update.mjs [--full FILE | --add FILE] [--as-of YYYY-MM-DD] [--dry-run]`); process.exit(2); };
const take = flag => {
  const i = argv.indexOf(flag); if (i < 0) return undefined;
  const v = argv[i + 1]; if (!v || v.startsWith('--')) usage(`${flag} needs a value`);
  argv.splice(i, 2); return v;
};
const full = take('--full'), add = take('--add'), asOfArg = take('--as-of');
const dryRun = argv.includes('--dry-run'); if (dryRun) argv.splice(argv.indexOf('--dry-run'), 1);
if (argv.length) usage(`unexpected: ${argv.join(' ')}`);
if (full && add) usage('use either --full or --add, not both');
for (const f of [full, add]) if (f && !fs.existsSync(f)) usage(`file not found: ${f}`);
const mode = full ? 'full' : add ? 'add' : 'refresh';
const asOf = asOfArg ? Date.parse(asOfArg + 'T00:00:00Z') : Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
if (!isFinite(asOf)) usage('--as-of must be YYYY-MM-DD');

const rules = JSON.parse(fs.readFileSync(RULES, 'utf-8'));
const site = readCatalog();
const siteById = new Map(site.flat.map(i => [i.itemId, i]));
const siteNewIds = new Set(site.NEW.map(p => site.byPos.get(p).itemId));
const report = { warnings: [], excluded: [], notOnList: [], duplicates: [], filledCategory: [] };

// ---- 1. rows: the export, or the current catalog (+ the add file) ----
const catalogRows = () => site.flat.map(i => ({ itemName: i.itemName, brand: i.brand, cat: i.cat, price: i.price, itemId: i.itemId, sku: i.sku, status: 'Active', created: null }));
let rows, fileRows = 0;
const readOrDie = f => { try { return readExport(f); } catch (e) { usage(e.message); } };
if (mode === 'full') { rows = readOrDie(full); fileRows = rows.length; }
else {
  const byId = new Map(catalogRows().map(r => [r.itemId, r]));
  if (mode === 'add') { const extra = readOrDie(add); fileRows = extra.length; for (const r of extra) byId.set(r.itemId, { ...r, created: r.created ?? asOf }); }
  rows = [...byId.values()];
}
const inactive = rows.filter(r => !/^active$/i.test(r.status));
if (inactive.length) report.warnings.push(`${inactive.length} row(s) not Active were left off${inactive.some(r => siteById.has(r.itemId)) ? ' (any already listed are removed)' : ''}`);
rows = rows.filter(r => /^active$/i.test(r.status));
// Blank category: use the brand's category if the catalog has it in exactly one (or the item's current one).
{
  const brandCats = new Map();
  site.flat.forEach(i => brandCats.set(norm(i.brand), new Set([...(brandCats.get(norm(i.brand)) || []), i.cat])));
  for (const r of rows) if (!r.cat) {
    const cats = [...(brandCats.get(norm(r.brand)) || [])];
    const guess = siteById.get(r.itemId)?.cat || (cats.length === 1 ? cats[0] : '');
    if (guess) { r.cat = guess; report.filledCategory.push(`${r.itemName} -> ${guess}`); }
  }
}
rows = rows.filter(r => {
  const ok = r.itemName && r.brand && r.cat && r.itemId && r.sku && isFinite(r.price) && r.price > 0;
  if (!ok) report.warnings.push(`skipped (missing name/brand/category/ID/SKU or price not above $0): ${r.itemName || r.itemId} $${r.price}`);
  return ok;
});

// ---- 2. parse names, apply category rules ----
for (const r of rows) {
  const { prefix, variant } = splitName(r.itemName);
  Object.assign(r, { prefix, variant, group: groupLabel(r.brand, prefix) });
  for (const o of rules.categoryOverrides || []) if (nameKey(r.itemName).startsWith(nameKey(o.nameStartsWith))) r.cat = o.category;
  for (const o of rules.categoryByName || []) if (nameKey(r.itemName).includes(nameKey(o.nameContains))) r.cat = o.category;
}

// ---- 3. exclusions, per-brand lists, duplicates ----
rows = rows.filter(r => {
  const rule = (rules.exclude || []).find(x => matchesRule(x, r));
  if (rule) report.excluded.push(`${r.itemName} (${rule._note || 'rules.json'})`);
  return !rule;
});
for (const [brand, names] of Object.entries(rules.onlyList || {})) {
  const ok = new Set(names.map(nameKey));
  rows = rows.filter(r => { const keep = norm(r.brand) !== norm(brand) || ok.has(nameKey(r.itemName)); if (!keep) report.notOnList.push(r.itemName); return keep; });
}
{
  const groups = new Map();
  rows.forEach(r => { const k = norm(r.brand) + '|' + nameKey(r.itemName); groups.set(k, [...(groups.get(k) || []), r]); });
  const drop = new Set();
  for (const list of groups.values()) if (list.length > 1) {
    // keep the listing already on the site, else the most recently created
    const keep = list.find(r => siteById.has(r.itemId)) || [...list].sort((a, b) => (b.created || 0) - (a.created || 0))[0];
    list.filter(r => r !== keep).forEach(r => { drop.add(r); report.duplicates.push(`${r.itemName}: kept SKU ${keep.sku}, skipped ${r.sku}`); });
  }
  rows = rows.filter(r => !drop.has(r));
}

// ---- 4. re-listings: a new item ID for a product the site already has ----
const pkey = (cat, brand, group, variant) => [cat, norm(brand), norm(group), norm(variant)].join('|');
const rowIds = new Set(rows.map(r => r.itemId));
const goneByKey = new Map(site.flat.filter(i => !rowIds.has(i.itemId)).map(i => [pkey(i.cat, i.brand, i.group, i.variant), i]));
const predecessor = new Map();
for (const r of rows) if (!siteById.has(r.itemId)) { const old = goneByKey.get(pkey(r.cat, r.brand, r.group, r.variant)); if (old) predecessor.set(r.itemId, old); }

// ---- 5. build the tree, A-Z at every level ----
const siteBrandName = new Map(); site.DATA.forEach(c => c.b.forEach(b => siteBrandName.set(c.c + '|' + norm(b.n), b.n)));
const siteLabel = new Map(site.DATA.map(c => [c.c, c.l]));
const siteGroupR = new Map(); site.DATA.forEach(c => c.b.forEach(b => b.g.forEach(g => siteGroupR.set([c.c, norm(b.n), norm(g.n)].join('|'), g.r))));
const tree = new Map();
for (const r of rows) {
  if (!tree.has(r.cat)) tree.set(r.cat, new Map());
  const brands = tree.get(r.cat), bk = norm(r.brand);
  if (!brands.has(bk)) brands.set(bk, { n: siteBrandName.get(r.cat + '|' + bk) || r.brand, g: new Map() });
  const groups = brands.get(bk).g, gk = norm(r.group);
  if (!groups.has(gk)) groups.set(gk, { n: r.group, rows: [] });
  groups.get(gk).rows.push(r);
}
const DATA = [...tree.keys()].sort(cmp).map(cat => ({
  c: cat, l: siteLabel.get(cat) || cat,
  b: [...tree.get(cat).entries()].map(([bk, B]) => B).sort((x, y) => cmp(x.n, y.n)).map(B => ({
    n: B.n,
    g: [...B.g.values()].sort((x, y) => cmp(x.n, y.n)).map(G => {
      // shared name prefix: the most common one, ties going to what the site already uses
      const counts = new Map(); G.rows.forEach(r => counts.set(r.prefix, (counts.get(r.prefix) || 0) + 1));
      const was = siteGroupR.get([cat, norm(B.n), norm(G.n)].join('|'));
      const r0 = [...counts].sort((a, b) => b[1] - a[1] || (b[0] === was) - (a[0] === was) || cmp(a[0], b[0]))[0][0];
      return {
        n: G.n, r: r0,
        v: [...G.rows].sort((a, b) => cmp(a.variant, b.variant) || cmp(a.itemId, b.itemId)).map(r => {
          const v = [r.variant, r.price, r.itemId, r.sku];
          if (r0 + '- ' + r.variant !== r.itemName) v.push(r.itemName);
          return v;
        }),
      };
    }),
  })),
}));

// ---- 6. marks: follow each product by item ID ----
const posOf = new Map();
DATA.forEach((c, ci) => c.b.forEach((b, bi) => b.g.forEach((g, gi) => g.v.forEach((v, vi) => posOf.set(v[2], `${ci}.${bi}.${gi}.${vi}`)))));
const successor = new Map(); for (const [newId, old] of predecessor) successor.set(old.itemId, newId);
const follow = itemId => posOf.get(itemId) || posOf.get(successor.get(itemId));
const TOP = [...new Set(site.TOP.map(p => follow(site.byPos.get(p).itemId)).filter(Boolean))].sort();
const brandPos = new Map(); DATA.forEach((c, ci) => c.b.forEach((b, bi) => brandPos.set(c.c + '|' + norm(b.n), [ci, bi])));
const BRANDS = site.BRANDS.map(([ci, bi, r]) => { const p = brandPos.get(site.DATA[ci].c + '|' + norm(site.DATA[ci].b[bi].n)); return p && [p[0], p[1], r]; }).filter(Boolean);

// New Items: created within the window. An item already on the site keeps the
// site's call (so earlier re-listing/restock decisions stick); a new item ID is
// new unless it re-lists an existing product or is from a hardware brand.
const cutoff = asOf - (rules.newItems?.windowDays ?? 30) * 864e5;
const notNew = new Set((rules.newItems?.notNewBrands || []).map(norm));
const isNew = r => {
  if (r.created == null) return siteNewIds.has(r.itemId);
  if (r.created < cutoff) return false;
  if (siteById.has(r.itemId)) return siteNewIds.has(r.itemId);
  return !predecessor.has(r.itemId) && !notNew.has(norm(r.brand));
};
const NEW = rows.filter(isNew).map(r => posOf.get(r.itemId)).sort();
const SINCE = mode === 'full' ? new Date(cutoff).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : site.SINCE;

// ---- 7. check, write, report ----
const html = renderCatalog(site, { DATA, TOP, NEW, BRANDS, SINCE });
const problems = checkCatalog(html, rules);
const after = new Map(); DATA.forEach(c => c.b.forEach(b => b.g.forEach(g => g.v.forEach(v => after.set(String(v[2]), { cat: c.c, brand: b.n, group: g.n, variant: v[0], price: v[1] })))));
const added = [...after.keys()].filter(id => !siteById.has(id) && !predecessor.has(id));
const relisted = [...predecessor.keys()].filter(id => after.has(id));
const removed = site.flat.filter(i => !after.has(i.itemId) && !successor.has(i.itemId));
const priceChanges = [...after].map(([id, a]) => { const was = siteById.get(id) || predecessor.get(id); return was && was.price !== a.price ? { a, was: was.price } : null; }).filter(Boolean);
const moved = [...after].filter(([id, a]) => siteById.has(id) && siteById.get(id).cat !== a.cat).map(([id, a]) => ({ a, was: siteById.get(id).cat }));

const cap = (lines, max = 25) => lines.length > max ? [...lines.slice(0, max), `    ...and ${lines.length - max} more`] : lines;
const tally = (list, f) => { const m = new Map(); list.forEach(x => m.set(f(x), (m.get(f(x)) || 0) + 1)); return cap([...m].sort((a, b) => cmp(a[0], b[0])).map(([k, n]) => `    ${n}x ${k}`)); };
const out = [];
out.push(`Mode: ${mode}${mode !== 'refresh' ? ` (${full || add}, ${fileRows} rows)` : ''}${dryRun ? '  [dry run, nothing written]' : ''}`);
out.push(`Products: ${fmtCount(site.flat.length)} -> ${fmtCount(totalItems(DATA))} | categories: ${DATA.map(c => c.c).join(', ')}`);
if (added.length) out.push(`Added ${added.length}:`, ...tally(added, id => { const a = after.get(id); return `${a.cat} | ${a.brand} | ${a.group}`; }));
if (relisted.length) out.push(`Re-listed under a new item ID (same product, kept in place): ${relisted.length}`, ...tally(relisted, id => { const a = after.get(id); return `${a.brand} | ${a.group}`; }));
if (removed.length) out.push(`Removed ${removed.length}:`, ...tally(removed, i => `${i.cat} | ${i.brand} | ${i.group}`));
if (priceChanges.length) out.push(`Price changes ${priceChanges.length}:`, ...tally(priceChanges, x => `${x.a.brand} | ${x.a.group}: $${x.was} -> $${x.a.price}`));
if (moved.length) out.push(`Moved category ${moved.length}:`, ...tally(moved, x => `${x.a.brand} | ${x.a.group}: ${x.was} -> ${x.a.cat}`));
if (report.excluded.length) out.push(`Kept off by rules.json ${report.excluded.length}:`, ...cap(report.excluded.map(s => '    ' + s), 12));
if (report.notOnList.length) out.push(`Not on a brand's onlyList ${report.notOnList.length} (add to rules.json to list them):`, ...cap(report.notOnList.map(s => '    ' + s), 12));
if (report.filledCategory.length) out.push(`Blank category filled from the brand's category ${report.filledCategory.length} (set it in inventory to make this permanent):`, ...cap(report.filledCategory.map(s => '    ' + s), 12));
if (report.duplicates.length) out.push(`Duplicate listings skipped ${report.duplicates.length}:`, ...cap(report.duplicates.map(s => '    ' + s), 12));
const lostTop = site.TOP.length - TOP.length, lostBrands = site.BRANDS.length - BRANDS.length;
out.push(`Marks: Bestseller ${TOP.length}${lostTop ? ` (${lostTop} went with removed products)` : ''}, Top Brand ${BRANDS.length}${lostBrands ? ` (${lostBrands} went with removed brands)` : ''}, New ${NEW.length} (since ${SINCE})`);
report.warnings.forEach(w => out.push('WARNING: ' + w));
if (problems.length) out.push(`CHECK FAILED (${problems.length}), nothing written:`, ...problems.map(p => '    - ' + p));
console.log(out.join('\n'));
if (problems.length) process.exit(1);
if (!dryRun) { fs.writeFileSync(CATALOG, html, 'utf-8'); console.log(`Wrote ${CATALOG.replace(process.cwd() + '/', '')}. Check passed.`); }
