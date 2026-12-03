#!/usr/bin/env node
// Integrity check for the catalog data in public/catalog.html.
//   node scripts/catalog/check.mjs        (exit code 1 if anything is wrong)
import fs from 'fs';
import { pathToFileURL } from 'url';
import { CATALOG, RULES, readCatalog, totalItems, fmtCount, norm, nameKey, cmp, splitName, groupLabel } from './lib.mjs';

export function matchesRule(rule, it) {
  const has = (hay, needle) => !needle || String(hay).toLowerCase().includes(needle.toLowerCase());
  return (!rule.brand || norm(rule.brand) === norm(it.brand))
    && has(it.group, rule.lineContains) && has(it.variant, rule.flavorContains) && has(it.itemName, rule.nameContains);
}

export function checkCatalog(html, rules = JSON.parse(fs.readFileSync(RULES, 'utf-8'))) {
  const problems = [];
  const bad = msg => problems.push(msg);
  let site;
  try { site = readCatalog(html); } catch (e) { return [e.message]; }
  const { DATA, flat, TOP, NEW, BRANDS, SINCE, ALSO } = site;

  // structure, prices, ids
  const ids = new Map(), skus = new Map();
  DATA.forEach(c => {
    if (!c.b.length) bad(`empty category: ${c.c}`);
    c.b.forEach(b => {
      if (!b.g.length) bad(`empty brand: ${c.c} / ${b.n}`);
      b.g.forEach(g => { if (!g.v.length) bad(`empty product line: ${c.c} / ${b.n} / ${g.n}`); });
    });
  });
  for (const it of flat) {
    const where = `${it.cat} / ${it.brand} / ${it.group} / ${it.variant || 'Standard'}`;
    if (!(typeof it.price === 'number' && isFinite(it.price) && it.price > 0)) bad(`bad price ${it.price}: ${where}`);
    if (!it.itemId || it.itemId === 'undefined') bad(`missing item ID: ${where}`);
    if (!it.sku) bad(`missing SKU: ${where}`);
    if (ids.has(it.itemId)) bad(`item ID ${it.itemId} listed twice: ${where} and ${ids.get(it.itemId)}`); else ids.set(it.itemId, where);
    if (it.sku && skus.has(it.sku)) bad(`SKU ${it.sku} listed twice: ${where} and ${skus.get(it.sku)}`); else skus.set(it.sku, where);
    const { prefix, variant } = splitName(it.itemName);
    if (variant !== (it.variant || '') || groupLabel(it.brand, prefix) !== it.group) bad(`full item name doesn't match its line/flavor: "${it.itemName}" at ${where}`);
  }

  // A-Z at every level
  const sorted = (arr, what) => arr.forEach((x, i) => { if (i && cmp(arr[i - 1], x) > 0) bad(`not A-Z: ${what}: "${arr[i - 1]}" before "${x}"`); });
  sorted(DATA.map(c => c.c), 'category tabs');
  DATA.forEach(c => {
    sorted(c.b.map(b => b.n), `${c.c} brands`);
    c.b.forEach(b => { sorted(b.g.map(g => g.n), `${c.c} / ${b.n} lines`); b.g.forEach(g => sorted(g.v.map(v => v[0]), `${b.n} / ${g.n} flavors`)); });
  });

  // marks point at real items
  const pos = new Set(flat.map(i => i.pos));
  for (const [name, list] of [['Bestseller', TOP], ['New', NEW]]) {
    if (new Set(list).size !== list.length) bad(`${name} marks listed twice`);
    list.filter(id => !pos.has(id)).forEach(id => bad(`${name} mark points at nothing: ${id}`));
  }
  BRANDS.forEach(([ci, bi, r]) => { if (!DATA[ci]?.b[bi]) bad(`Top Brand #${r} points at nothing: ${ci}.${bi}`); });
  if (!/^[A-Z][a-z]{2} \d{1,2}$/.test(SINCE)) bad(`NEW_SINCE looks wrong: "${SINCE}"`);

  // ALSO_LISTED entries resolve
  for (const a of ALSO) {
    const c = DATA.find(x => x.c === a.cat), b = c?.b.find(x => x.n === a.brand);
    if (!b?.g.some(g => g.n === a.line)) bad(`ALSO_LISTED line not found: ${a.cat} / ${a.brand} / ${a.line}`);
    if (!DATA.find(x => x.c === a.alsoIn)?.b.some(x => x.n === a.brand)) bad(`ALSO_LISTED: ${a.brand} has no section in ${a.alsoIn} to show it in`);
  }

  // product count text
  const n = fmtCount(totalItems(DATA));
  const counts = [...html.matchAll(/Search ([\d,]+) (?:products|wholesale products)/g)].map(m => m[1]);
  if (counts.length !== 3 || counts.some(c => c !== n)) bad(`product count text ${JSON.stringify(counts)} should all be ${n}`);

  // business rules
  for (const rule of rules.exclude || []) flat.filter(it => matchesRule(rule, it)).forEach(it => bad(`excluded item is listed (${rule._note || 'rules.json'}): ${it.itemName}`));
  for (const [brand, names] of Object.entries(rules.onlyList || {})) {
    const ok = new Set(names.map(nameKey));
    flat.filter(it => norm(it.brand) === norm(brand) && !ok.has(nameKey(it.itemName))).forEach(it => bad(`${brand} item not on its list: ${it.itemName}`));
  }
  for (const r of rules.categoryByName || []) flat.filter(it => nameKey(it.itemName).includes(nameKey(r.nameContains)) && it.cat !== r.category).forEach(it => bad(`should be in ${r.category}: ${it.itemName} (in ${it.cat})`));
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const html = fs.readFileSync(CATALOG, 'utf-8');
  const problems = checkCatalog(html);
  const site = readCatalog(html);
  if (problems.length) { console.log(`✗ ${problems.length} problem(s):`); problems.forEach(p => console.log('  - ' + p)); process.exit(1); }
  console.log(`✓ catalog OK: ${fmtCount(site.flat.length)} products, ${site.DATA.length} categories, ${site.TOP.length} Bestseller / ${site.NEW.length} New (since ${site.SINCE}) / ${site.BRANDS.length} Top Brand marks`);
}
