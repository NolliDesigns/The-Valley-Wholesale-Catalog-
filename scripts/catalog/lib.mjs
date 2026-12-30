// Shared helpers for reading and writing the catalog data embedded in
// public/catalog.html. See README.md in this folder.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CATALOG = process.env.CATALOG_HTML ? path.resolve(process.env.CATALOG_HTML) : path.resolve(HERE, '../../public/catalog.html');
export const RULES = path.join(HERE, 'rules.json');

export const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
export const squash = s => String(s).replace(/\s+/g, ' ').trim();
// Compare item names ignoring case and spacing (exports sometimes double a space).
export const nameKey = s => squash(s).toLowerCase();
// A-Z, number-aware: 3mg < 6mg < 12mg, 30ml < 100ml. Matches the page's sort.
export const cmp = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }) || a.localeCompare(b);

export function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// "2026-12-01 13:44:42" or "2025-12-31 9:26:55" -> ms (UTC); null if blank/unreadable.
export function parseDate(s) {
  const m = String(s || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}

// Split "Brand | spec | spec- Flavor" into the shared prefix and the flavor. The
// separator is the first hyphen in the LAST pipe segment that is followed by a
// space, so "Side-Fill", "J-Vapes", "B-Pop", "Straw-Melon" and
// "Blue Dolphin - Electric Blue Razz" stay whole; failing that, the first hyphen
// in that segment ("6pk Display-Blue Razz", "|-Sour Cherry").
export function splitName(name) {
  const lastPipe = name.lastIndexOf('|');
  const seg = name.slice(lastPipe + 1);
  let k = seg.search(/-\s/);
  if (k === -1) k = seg.indexOf('-');
  if (k === -1) return { prefix: squash(name), variant: '' };
  const at = lastPipe + 1 + k;
  return { prefix: squash(name.slice(0, at).replace(/[\s|]+$/, '')), variant: squash(name.slice(at + 1)) };
}

// Product-line label shown in the catalog: the prefix minus a leading segment
// that is just the brand ("7Stax" ~ "7 Stax", "TRE House" ~ "Tre House"), with
// the "DS" packaging tag dropped wherever it appears.
export function groupLabel(brand, prefix) {
  const segs = prefix.split('|').map(squash).filter(Boolean);
  if (segs.length > 1 && norm(brand) && norm(segs[0]) === norm(brand)) segs.shift();
  const shown = segs.map(s => squash(s.replace(/\bDS\b/g, ''))).filter(Boolean);
  return shown.join(' | ') || prefix;
}

// An inventory export (CSV with Item Name, Brand, Selling Price, Item ID, SKU,
// and optionally Product Category, Status, Created Time) -> rows.
// Column names accepted for each field: Zoho's item export, and the
// snake_case item list (full_name, price, zoho_item_id, date_added, ...).
const COLUMNS = {
  'Item Name': ['item name', 'full_name'],
  'Brand': ['brand'],
  'Selling Price': ['selling price', 'price', 'rate'],
  'Product Category': ['product category', 'product_category'],
  'Item ID': ['item id', 'zoho_item_id', 'item_id'],
  'SKU': ['sku'],
  'Status': ['status'],
  'Created Time': ['created time', 'date_added', 'created_time'],
};

export function readExport(file) {
  const [head, ...body] = parseCsv(fs.readFileSync(file, 'utf-8'));
  const names = head.map(h => h.trim().toLowerCase());
  const col = field => { for (const n of COLUMNS[field]) { const i = names.indexOf(n); if (i >= 0) return i; } return -1; };
  // Product Category may be present but blank; update.mjs can fill it from the brand.
  const need = ['Item Name', 'Brand', 'Selling Price', 'Item ID', 'SKU'];
  const missing = need.filter(n => col(n) < 0);
  if (missing.length) throw new Error(`${path.basename(file)} is missing column(s): ${missing.join(', ')}`);
  const get = (r, n) => (col(n) < 0 ? '' : squash(r[col(n)] ?? ''));
  return body.map(r => ({
    itemName: String(r[col('Item Name')] ?? '').trim(), // kept exact: order CSV imports match on it
    brand: get(r, 'Brand'), cat: get(r, 'Product Category'),
    price: Number(get(r, 'Selling Price').replace(/^USD\s*/i, '').replace(/[$,]/g, '')),
    itemId: get(r, 'Item ID'), sku: get(r, 'SKU'),
    status: get(r, 'Status') || 'Active', created: parseDate(get(r, 'Created Time')),
  }));
}

// The pieces of catalog.html this tooling reads and rewrites.
const PATTERNS = {
  data: /const DATA = (\[.*?\]);\n/s,
  top: /const TOP_ITEM_IDS = new Set\((\[.*?\])\);\n/s,
  nw: /const NEW_ITEM_IDS = new Set\((\[.*?\])\);\n/s,
  since: /const NEW_SINCE = "([^"]*)";\n/,
  brands: /const TOP_BRAND_RANK = \{\}; \/\/ "ci\.bi" -> rank\n(\[.*?\])\.forEach/s,
  also: /const ALSO_LISTED = \[(.*?)\];\n/s,
};

export function readCatalog(html = fs.readFileSync(CATALOG, 'utf-8')) {
  const m = {};
  for (const [k, re] of Object.entries(PATTERNS)) {
    m[k] = html.match(re);
    if (!m[k]) throw new Error(`catalog.html: could not find the ${k} block; the page layout changed`);
  }
  const DATA = JSON.parse(m.data[1]);
  const flat = [];
  DATA.forEach((c, ci) => c.b.forEach((b, bi) => b.g.forEach((g, gi) => g.v.forEach((v, vi) => flat.push({
    pos: `${ci}.${bi}.${gi}.${vi}`, cat: c.c, brand: b.n, group: g.n, variant: v[0], price: v[1],
    itemId: String(v[2]), sku: v[3], itemName: v[4] || (g.r ? g.r + '- ' + v[0] : v[0]), r: g.r,
  })))));
  const also = [...m.also[1].matchAll(/line:\s*\[\s*"([^"]*)",\s*"([^"]*)",\s*"([^"]*)"\s*\],\s*alsoIn:\s*"([^"]*)"/g)]
    .map(x => ({ cat: x[1], brand: x[2], line: x[3], alsoIn: x[4] }));
  return {
    html, m, DATA, flat, byPos: new Map(flat.map(i => [i.pos, i])),
    TOP: JSON.parse(m.top[1]), NEW: JSON.parse(m.nw[1]), BRANDS: JSON.parse(m.brands[1]), SINCE: m.since[1], ALSO: also,
  };
}

export const totalItems = DATA => DATA.reduce((a, c) => a + c.b.reduce((x, b) => x + b.g.reduce((y, g) => y + g.v.length, 0), 0), 0);
export const fmtCount = n => n.toLocaleString('en-US');

// Rewrite the data blocks (and the "Search N products" text) in catalog.html.
export function renderCatalog(site, { DATA, TOP, NEW, BRANDS, SINCE }) {
  let html = site.html;
  const swap = (k, s) => { html = html.replace(site.m[k][0], () => s); };
  swap('data', `const DATA = ${JSON.stringify(DATA)};\n`);
  swap('top', `const TOP_ITEM_IDS = new Set(${JSON.stringify(TOP)});\n`);
  swap('nw', `const NEW_ITEM_IDS = new Set(${JSON.stringify(NEW)});\n`);
  swap('since', `const NEW_SINCE = "${SINCE}";\n`);
  swap('brands', `const TOP_BRAND_RANK = {}; // "ci.bi" -> rank\n${JSON.stringify(BRANDS)}.forEach`);
  html = html.replace(/Search [\d,]+ (products|wholesale products)/g, (_, w) => `Search ${fmtCount(totalItems(DATA))} ${w}`);
  return html;
}
