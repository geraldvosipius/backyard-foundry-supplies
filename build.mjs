// Backyard Foundry Supplies: static site builder.
// Reads data/ and images/ and writes a complete static site to dist/.
// No required dependencies. If the optional "sharp" package is installed (npm install),
// photos are resized to responsive WebP + JPEG; without it they are copied as-is.
// Run: node build.mjs        (set SITE_URL=https://your.domain to override data/site.json url)

import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync, cpSync, existsSync } from 'node:fs';
import { join, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, 'dist');
const readJSON = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

// ---------- Load and validate data ----------
const site = readJSON('data/site.json');
if (process.env.SITE_URL) site.url = process.env.SITE_URL;
site.url = site.url.replace(/\/$/, '');
const categories = readJSON('data/categories.json');
const products = readdirSync(join(ROOT, 'data/products'))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => readJSON(`data/products/${f}`));

const errors = [];
const catById = new Map(categories.map((c) => [c.id, c]));
const skus = new Set();
for (const c of categories) {
  if (c.parent && !catById.has(c.parent)) errors.push(`category ${c.id}: unknown parent ${c.parent}`);
}
for (const p of products) {
  for (const k of ['id', 'name', 'category', 'summary', 'description', 'variants']) {
    if (!p[k]) errors.push(`product ${p.id ?? '?'}: missing ${k}`);
  }
  const cat = catById.get(p.category);
  if (!cat) { errors.push(`product ${p.id}: unknown category ${p.category}`); continue; }
  const known = new Set(cat.attributes.map((a) => a.key));
  for (const k of Object.keys(p.common ?? {})) if (!known.has(k)) errors.push(`product ${p.id}: attribute "${k}" not defined on category ${cat.id}`);
  for (const v of p.variants ?? []) {
    if (!v.sku) errors.push(`product ${p.id}: variant without sku`);
    if (skus.has(v.sku)) errors.push(`duplicate sku ${v.sku}`);
    skus.add(v.sku);
    for (const k of Object.keys(v.attributes ?? {})) if (!known.has(k)) errors.push(`${v.sku}: attribute "${k}" not defined on category ${cat.id}`);
    if (v.price != null && typeof v.price !== 'number') errors.push(`${v.sku}: price must be a number or null`);
    if (v.buyUrl && !/^https:\/\//.test(v.buyUrl)) errors.push(`${v.sku}: buyUrl must start with https://`);
    if (v.buyUrlMulti && !/^https:\/\//.test(v.buyUrlMulti)) errors.push(`${v.sku}: buyUrlMulti must start with https://`);
    if (v.buyUrl && v.price == null) errors.push(`${v.sku}: has a buyUrl but no price; set the price shown on the site to match the payment link`);
  }
  for (const img of [...(p.images ?? []), ...(p.variants ?? []).flatMap((v) => v.images ?? [])]) {
    if (!img.file || !existsSync(join(ROOT, 'images', img.file))) errors.push(`product ${p.id}: image file images/${img.file} not found`);
    if (!img.alt || img.alt.length < 10) errors.push(`product ${p.id}: image ${img.file} needs alt text (describe what the photo shows)`);
  }
}
if (site.logo && !existsSync(join(ROOT, 'src', site.logo.file))) errors.push(`site.logo: src/${site.logo.file} not found`);
if (site.logo?.headerFile && !existsSync(join(ROOT, 'src', site.logo.headerFile))) errors.push(`site.logo.headerFile: src/${site.logo.headerFile} not found`);
if (errors.length) {
  console.error('Data errors:\n  ' + errors.join('\n  '));
  process.exit(1);
}

// ---------- Helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => String(s).toLowerCase().replace(/×/g, 'x').replace(/[^a-z0-9.]+/g, '-').replace(/\./g, '-').replace(/^-|-$/g, '');
const abs = (path) => site.url + path;
const money = (n) => new Intl.NumberFormat(site.language, { style: 'currency', currency: site.currency }).format(n);
const today = new Date().toISOString().slice(0, 10);

const catPath = (c) => `/c/${c.id}/`;
const productPath = (p) => `/p/${p.id}/`;
// Size labels like "3.5 × 12.0" become "3-5x12". A variant can set its own "slug" to override.
const variantSlug = (v) => v.slug ?? slug(String(v.sizeLabel ?? v.sku).replace(/\s*[×x]\s*/gi, 'x').replace(/\.0(?![0-9])/g, ''));
// Each size is an option on its product's page; its own address is the product page with ?size=.
const variantPath = (p, v) => `${productPath(p)}?size=${variantSlug(v)}`;
// Old per-size pages (before sizes were merged into product pages) redirect here.
const legacyVariantPath = (p, v) => `${productPath(p)}${variantSlug(v)}/`;
// Line total with the multi-pack rule: every full pack of N gets the discount.
const lineTotal = (v, q) => (multiTotal(v) != null ? Math.floor(q / mp.quantity) * multiTotal(v) + (q % mp.quantity) * v.price : q * v.price);

const attrsOf = (p, v) => ({ ...(p.common ?? {}), ...(v?.attributes ?? {}) });
const fmtAttr = (def, val) => (val == null ? '—' : def.unit ? `${val} ${def.unit}` : String(val));
const variantTitle = (p, v) => `${p.name}, ${v.sizeLabel}${v.attributes?.diameter ? ' in' : ''}`;
const packText = (v) => (v.pack ? `${v.pack.quantity} pieces per ${v.pack.unit}` : null);
const stockText = (v) => (site.showStock !== false && v.stock != null ? `${v.stock} piece${v.stock === 1 ? '' : 's'} in stock` : null);
// Prices are per piece (or per v.priceUnit, e.g. "lb" for alloys sold by weight).
const priceText = (v) => (v.price != null ? `${money(v.price)} ${v.priceUnit ? 'per ' + v.priceUnit : 'each'}` : 'Price on request');
// Multi-pack discount (site.multiPack, e.g. 10 for 5% off), only for items sold by the piece.
const mp = site.multiPack;
const multiEach = (v) => (mp && v.price != null && !v.priceUnit ? Math.round(v.price * (1 - mp.discount) * 100) / 100 : null);
const multiTotal = (v) => (multiEach(v) != null ? Math.round(multiEach(v) * mp.quantity * 100) / 100 : null);
const multiText = (v) => (multiTotal(v) != null ? `${mp.quantity} for ${money(multiTotal(v))} (save ${Math.round(mp.discount * 100)}%)` : null);
// ---------- Photos ----------
// Originals live in images/. Each is published as responsive WebP (480/960/1600 px wide) plus one
// 1200 px JPEG, which is what Google Shopping, social cards and schema.org get.
let sharp = null;
try { sharp = (await import('sharp')).default; } catch { /* optional */ }
const IMG_WIDTHS = [480, 960, 1600];
const imageCache = new Map();
function imgDims(file) {
  // Reads width/height from a JPEG or PNG header, for when sharp is not installed.
  const b = readFileSync(file);
  if (b[0] === 0x89 && b[1] === 0x50) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1], len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { width: undefined, height: undefined };
}
async function processImage(img) {
  if (imageCache.has(img.file)) return imageCache.get(img.file);
  const src = join(ROOT, 'images', img.file);
  const stem = slug(basename(img.file, extname(img.file)));
  mkdirSync(join(OUT, 'img'), { recursive: true });
  let out;
  if (sharp) {
    const meta = await sharp(src).rotate().metadata();
    const W = meta.autoOrient?.width ?? meta.width, H = meta.autoOrient?.height ?? meta.height;
    const widths = IMG_WIDTHS.filter((w) => w < W).concat(W <= IMG_WIDTHS.at(-1) ? [W] : []).filter((w, i, a) => a.indexOf(w) === i);
    const srcset = [];
    for (const w of widths) {
      const name = `img/${stem}-${w}.webp`;
      await sharp(src).rotate().resize({ width: w }).webp({ quality: 78 }).toFile(join(OUT, name));
      srcset.push(`/${name} ${w}w`);
    }
    const jw = Math.min(1200, W);
    const jpg = `img/${stem}-${jw}.jpg`;
    await sharp(src).rotate().resize({ width: jw }).jpeg({ quality: 82, mozjpeg: true }).toFile(join(OUT, jpg));
    out = { ...img, src: `/${jpg}`, webpSrcset: srcset.join(', '), width: jw, height: Math.round((H * jw) / W) };
  } else {
    const name = `img/${stem}${extname(img.file).toLowerCase()}`;
    copyFileSync(src, join(OUT, name));
    out = { ...img, src: `/${name}`, ...imgDims(src) };
  }
  imageCache.set(img.file, out);
  return out;
}
// A size's own photos come first, then the product family's shared photos.
const imagesFor = (p, v) => [...(v?.images ?? []), ...(p.images ?? [])];
function pictureHTML(im, { sizes = '(max-width: 40rem) 100vw, 28rem', eager = false } = {}) {
  const dims = im.width ? ` width="${im.width}" height="${im.height}"` : '';
  const img = `<img src="${im.src}" alt="${esc(im.alt)}"${dims} ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
  return im.webpSrcset ? `<picture><source type="image/webp" srcset="${im.webpSrcset}" sizes="${sizes}">${img}</picture>` : img;
}

// Live stock: when the shop service is set up (site.checkout.endpoint) and LIVE_STOCK=1 (set in the
// deploy workflow), counts come from the service, which lowers them after each sale. Otherwise, or if
// the service can't be reached, the counts in data/products are used.
const API = (process.env.SHOP_API ?? site.checkout?.endpoint ?? '').replace(/\/$/, '');
if (API && process.env.LIVE_STOCK === '1') {
  try {
    const res = await fetch(`${API}/stock`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const live = await res.json();
    let n = 0;
    for (const p of products) for (const v of p.variants) if (Number.isInteger(live[v.sku])) { v.stock = Math.max(0, live[v.sku]); n++; }
    console.log(`Live stock: ${n} sizes updated from ${API}/stock`);
  } catch (e) {
    console.warn(`Live stock unavailable (${e.message}); using counts from data/products.`);
  }
}
for (const p of products) for (const v of p.variants) if (!v.availability) v.availability = v.stock === 0 ? 'OutOfStock' : 'InStock';
// Condition: a product's own "condition" wins, then its category's. Schema stays NewCondition (unused stock).
const conditionOf = (p) => p.condition ?? catById.get(p.category).condition ?? null;
const conditionHTML = (p) => { const c = conditionOf(p); return c ? `<p class="condition"><strong>Condition: ${esc(c.label)}.</strong> ${esc(c.text)}</p>` : ''; };
const availText = { InStock: 'In stock', OutOfStock: 'Out of stock', PreOrder: 'On order', LimitedAvailability: 'Limited stock' };

const imageLD = (img) => {
  const im = imageCache.get(img.file);
  return { '@type': 'ImageObject', contentUrl: abs(im.src), url: abs(im.src), width: im.width, height: im.height, caption: im.alt };
};

function crumbsLD(items) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: abs(it.path) })),
  };
}

function offerLD(p, v) {
  if (v.price == null) return undefined; // No price, no Offer: we never publish a made-up price.
  return {
    '@type': 'Offer',
    url: abs(variantPath(p, v)),
    price: v.price.toFixed(2),
    priceCurrency: site.currency,
    priceSpecification: multiEach(v) != null ? [
      { '@type': 'UnitPriceSpecification', price: v.price.toFixed(2), priceCurrency: site.currency, referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'C62' } },
      { '@type': 'UnitPriceSpecification', price: multiEach(v).toFixed(2), priceCurrency: site.currency, referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'C62' }, eligibleQuantity: { '@type': 'QuantitativeValue', minValue: mp.quantity, unitCode: 'C62' }, name: `Price each when buying ${mp.quantity}` },
    ] : undefined,
    availability: `https://schema.org/${v.availability ?? 'InStock'}`,
    itemCondition: 'https://schema.org/NewCondition',
    inventoryLevel: site.showStock !== false && v.stock != null ? { '@type': 'QuantitativeValue', value: v.stock, unitCode: 'H87' } : undefined,
    seller: { '@id': `${site.url}/#org` },
  };
}

function variantLD(p, v) {
  const cat = catById.get(p.category);
  const a = attrsOf(p, v);
  return {
    '@type': 'Product',
    '@id': `${abs(variantPath(p, v))}#product`,
    name: variantTitle(p, v),
    url: abs(variantPath(p, v)),
    sku: v.sku,
    mpn: v.mpn ?? undefined,
    gtin: v.gtin ?? undefined,
    description: [p.summary, `Size ${v.sizeLabel}.`, packText(v) && packText(v) + '.'].filter(Boolean).join(' '),
    brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
    manufacturer: p.manufacturer ? { '@type': 'Organization', name: p.manufacturer } : undefined,
    category: cat.name,
    material: a.material,
    countryOfOrigin: p.countryOfOrigin,
    image: imagesFor(p, v).length ? imagesFor(p, v).map((i) => imageLD(i)) : undefined,
    size: v.sizeLabel,
    width: a.diameter != null ? { '@type': 'QuantitativeValue', value: a.diameter, unitCode: 'INH', name: 'Nominal diameter' } : undefined,
    height: a.height != null ? { '@type': 'QuantitativeValue', value: a.height, unitCode: 'INH' } : undefined,
    additionalProperty: cat.attributes
      .filter((d) => a[d.key] != null)
      .map((d) => ({ '@type': 'PropertyValue', name: d.label, value: a[d.key], unitText: d.unit })),
    isVariantOf: { '@id': `${abs(productPath(p))}#group` },
    offers: offerLD(p, v),
  };
}

function groupLD(p) {
  return {
    '@type': 'ProductGroup',
    '@id': `${abs(productPath(p))}#group`,
    name: p.name,
    url: abs(productPath(p)),
    description: p.description.join(' '),
    productGroupID: p.id,
    brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
    manufacturer: p.manufacturer ? { '@type': 'Organization', name: p.manufacturer } : undefined,
    category: catById.get(p.category).name,
    image: p.images?.length ? p.images.map((i) => imageLD(i)) : undefined,
    variesBy: (p.variesBy ?? []).map((k) => ({ diameter: 'https://schema.org/size', height: 'https://schema.org/size' }[k] ?? k)).filter((x, i, arr) => arr.indexOf(x) === i),
    hasVariant: p.variants.map((v) => variantLD(p, v)),
  };
}

const orgLD = {
  '@type': 'Organization',
  '@id': `${site.url}/#org`,
  name: site.name,
  url: site.url + '/',
  email: site.email,
  description: site.description,
  logo: site.logo ? abs('/' + site.logo.file) : undefined,
};

// A simple line drawing of a sleeve, scaled from its real proportions. Decorative, so hidden from screen readers.
function sleeveSVG(a) {
  const d = Number(a.diameter) || 3, h = Number(a.height) || 4;
  const scale = 150 / Math.max(d, h);
  const w = d * scale, hh = h * scale, x = 90 - w / 2, y = 20, ry = Math.max(6, w * 0.18);
  return `<svg class="sleeve" viewBox="0 0 180 ${y + hh + ry + 44}" aria-hidden="true" focusable="false">
  <path d="M${x} ${y} v${hh} a${w / 2} ${ry} 0 0 0 ${w} 0 v-${hh}" class="body"/>
  <ellipse cx="90" cy="${y}" rx="${w / 2}" ry="${ry}" class="rim"/>
  <ellipse cx="90" cy="${y}" rx="${w / 2 - 6}" ry="${ry - 2}" class="bore"/>
  <line x1="${x}" y1="${y + hh + ry + 18}" x2="${x + w}" y2="${y + hh + ry + 18}" class="dim"/>
  <text x="90" y="${y + hh + ry + 34}" class="dimtext">${esc(d)}″</text>
</svg>`;
}

// ---------- Layout ----------
function page({ path, title, description, h1, body, ld = [], crumbs = [], image = null }) {
  const graph = [orgLD, ...(crumbs.length ? [crumbsLD(crumbs)] : []), ...ld];
  const ldJSON = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 1).replace(/</g, '\\u003c');
  const crumbHTML = crumbs.length > 1
    ? `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map((c, i) => i === crumbs.length - 1 ? `<li aria-current="page">${esc(c.name)}</li>` : `<li><a href="${c.path}">${esc(c.name)}</a></li>`).join('')}</ol></nav>`
    : '';
  return `<!doctype html>
<html lang="${site.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${abs(path)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${abs(path)}">
${image ? `<meta property="og:image" content="${abs(image.src)}">
<meta property="og:image:alt" content="${esc(image.alt)}">
<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
<link rel="alternate" type="application/json" href="/catalog.json" title="Product catalog (JSON)">
<link rel="sitemap" type="application/xml" href="/sitemap.xml">
${API ? `<meta name="shop-api" content="${esc(API)}">\n` : ''}<script src="/cart.js" defer></script>
<script type="application/ld+json">${ldJSON}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site">
  <a class="brand" href="/">${site.logo
    ? `<img src="/${esc(site.logo.headerFile ?? site.logo.file)}" alt="${esc(site.name)}" height="${site.logo.height ?? 48}" class="logo">`
    : esc(site.name)}</a>
  <nav aria-label="Main"><ul>
    ${categories.map((c) => `<li><a href="${catPath(c)}">${esc(c.name)}</a></li>`).join('')}
    <li><a href="/about/">About</a></li>
    <li class="cart-link"><a href="/cart/" title="Cart"><svg class="cart-icon" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M2 3h3l2.6 12.2h11.2L21.5 6.5H6.2"/><circle cx="9.5" cy="19.5" r="1.6" fill="currentColor" stroke="none"/><circle cx="17" cy="19.5" r="1.6" fill="currentColor" stroke="none"/></svg><span class="visually-hidden">Cart</span><span class="cart-count" data-cart-count hidden></span></a></li>
  </ul></nav>
</header>
<main id="main">
${crumbHTML}
<h1>${esc(h1)}</h1>
${body}
</main>
<footer class="site">
  <p>${esc(site.resellerNotice)}</p>
  <p><a href="/safety/">Safety data sheets</a> · <a href="mailto:${esc(site.email)}">${esc(site.email)}</a> · <a href="/catalog.json">Catalog JSON</a> · <a href="/llms.txt">llms.txt</a> · <a href="/sitemap.xml">Sitemap</a></p>
</footer>
</body>
</html>
`;
}

// ---------- Page bodies ----------
function specTable(cat, rows, caption) {
  // rows: [{ p, v }]
  // Only show columns that have a value somewhere in the table, so unknown specs don't fill it with dashes.
  const has = (fn) => rows.some(({ p, v }) => fn(p, v) != null);
  // ...and, when there are several rows, skip columns where every row says the same thing (the page says it already).
  const varies = (fn) => rows.length < 2 || new Set(rows.map(({ p, v }) => String(fn(p, v)))).size > 1;
  const defs = cat.attributes.filter((d) => has((p, v) => attrsOf(p, v)[d.key]) && varies((p, v) => attrsOf(p, v)[d.key]));
  const cols = [
    ...(rows.length > 0 && new Set(rows.map(({ p }) => p.id)).size > 1 ? [{ label: 'Product', get: (p) => p.shortName ?? p.name }] : []),
    ...defs.map((d) => ({ label: `${d.label}${d.unit ? ` (${d.unit})` : ''}`, get: (p, v) => attrsOf(p, v)[d.key] })),
    { label: 'In stock', get: (p, v) => (site.showStock !== false ? v.stock : null) },
    { label: 'Price each', get: (p, v) => priceText(v).replace(/ each$/, '') },
    { label: mp ? `${mp.quantity}-pack (${Math.round(mp.discount * 100)}% off)` : '', get: (p, v) => (multiTotal(v) != null ? money(multiTotal(v)) : null) },
    { label: 'Pack', get: (p, v) => packText(v) },
    { label: 'Mfr. code', get: (p, v) => v.mpn },
  ].filter((c) => has(c.get));
  return `<div class="table-wrap"><table>
<caption>${esc(caption)}</caption>
<thead><tr><th scope="col">Size</th>${cols.map((c) => `<th scope="col">${esc(c.label)}</th>`).join('')}</tr></thead>
<tbody>
${rows.map(({ p, v }) => `<tr><th scope="row"><a href="${variantPath(p, v)}">${esc(v.sizeLabel)}</a></th>${cols.map((c) => `<td>${esc(c.get(p, v) ?? '—')}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>`;
}

function safetyBlock(p, headingLevel = 2) {
  const s = p.safety;
  if (!s) return '';
  const h = `h${headingLevel}`;
  return `<section class="safety" aria-labelledby="safety-${p.id}">
<${h} id="safety-${p.id}">Safety${s.signalWord ? `: ${esc(s.signalWord)}` : ''}</${h}>
${!s.hazards?.length && !s.precautions?.length ? `<p>Hazard statements for this product are being confirmed from the manufacturer's label and safety data sheet. Until they are listed here, treat it like any refractory product: avoid breathing dust, wear gloves and eye protection, and ask us for the SDS.</p>` : ''}
${s.hazards?.length ? `<p><strong>Hazards.</strong></p><ul>${s.hazards.map((x) => `<li><strong>${esc(x.code)}</strong> ${esc(x.text)}</li>`).join('')}</ul>` : ''}
${s.precautions?.length ? `<p><strong>Precautions.</strong></p><ul>${s.precautions.map((x) => `<li><strong>${esc(x.code)}</strong> ${esc(x.text)}</li>`).join('')}</ul>` : ''}
${s.notes ? `<p>${esc(s.notes)}</p>` : ''}
<p>${s.sdsUrl
  ? `<a href="${esc(s.sdsUrl)}">Download the safety data sheet (SDS)</a>${s.sdsDate ? ` (revision ${esc(s.sdsDate)})` : ''}.`
  : `Safety data sheet (SDS): <a href="mailto:${esc(site.email)}?subject=${encodeURIComponent('SDS request: ' + p.name)}">email us for a copy</a>. We send it with every first order.${s.sdsSource ? ` You can also ask the manufacturer: <a href="${esc(s.sdsSource.url)}" rel="noopener">${esc(s.sdsSource.name)}</a>.` : ''}`}</p>
</section>`;
}

const enquiryHref = (p, v) => `mailto:${esc(site.email)}?subject=${encodeURIComponent(`Order enquiry: ${v.sku} (${p.shortName ?? p.name} ${v.sizeLabel})`)}`;
// With a price and a payment link (e.g. a Stripe Payment Link): a Buy button. Otherwise: an email enquiry.
function orderLink(p, v) {
  if (v.buyUrl && v.price != null && v.availability !== 'OutOfStock') {
    // The 10-pack button shows only while at least 10 are in stock.
    const multi = v.buyUrlMulti && multiTotal(v) != null && (v.stock == null || v.stock >= mp.quantity);
    return `<p class="buttons"><a class="button" href="${esc(v.buyUrl)}" rel="nofollow">Buy, ${esc(priceText(v))}</a>${multi ? ` <a class="button" href="${esc(v.buyUrlMulti)}" rel="nofollow">Buy ${mp.quantity}, ${esc(money(multiTotal(v)))}</a>` : ''}</p>
<p class="small">${esc(site.checkout?.note ?? 'Secure card checkout.')} Questions first? <a href="${enquiryHref(p, v)}">Email us</a>.</p>`;
  }
  return `<p><a class="button" href="${enquiryHref(p, v)}">Ask about ordering</a></p>`;
}

function productCard(p) {
  const sizes = p.variants.map((v) => v.sizeLabel).join(', ');
  const thumb = imagesFor(p, p.variants[0])[0];
  return `<li class="card">${thumb ? `<a href="${productPath(p)}" tabindex="-1" aria-hidden="true" class="thumb">${pictureHTML(imageCache.get(thumb.file), { sizes: '20rem' })}</a>` : ''}<a href="${productPath(p)}"><span class="card-title">${esc(p.name)}</span></a>
<p>${esc(p.summary)}</p><p class="meta">${p.variants.length} size${p.variants.length === 1 ? '' : 's'}: ${esc(sizes)}</p></li>`;
}

// ---------- Write pages ----------
rmSync(OUT, { recursive: true, force: true });
const pages = []; // { path, lastmod }
// If the site lives under a sub-path (e.g. https://name.github.io/repo), prefix root-relative links.
const BASE = new URL(site.url).pathname.replace(/\/$/, '');
const withBase = (html) => !BASE ? html : html
  .replace(/(href|src)="\/(?!\/)/g, `$1="${BASE}/`)
  .replace(/srcset="([^"]*)"/g, (m, v) => `srcset="${v.split(', ').map((x) => BASE + x).join(', ')}"`);
function emit(path, html) {
  html = withBase(html);
  const file = join(OUT, path.endsWith('/') ? path + 'index.html' : path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
  if (path.endsWith('/')) pages.push({ path, lastmod: today });
}

const home = { name: 'Home', path: '/' };
for (const p of products) for (const img of [...(p.images ?? []), ...p.variants.flatMap((v) => v.images ?? [])]) await processImage(img);
if (imageCache.size && !sharp) console.warn('Note: "sharp" is not installed, so photos were copied without resizing. Run "npm install" to enable it.');

// Home
emit('/', page({
  path: '/',
  title: `${site.name}: insulating riser sleeves and foundry consumables`,
  description: site.description,
  h1: site.name,
  ld: [{ '@type': 'WebSite', '@id': `${site.url}/#site`, name: site.name, url: site.url + '/', publisher: { '@id': `${site.url}/#org` } }],
  body: `<p class="lede">${esc(site.tagline)}</p>
<p>${esc(site.description)}</p>
${categories.map((c) => `<section aria-labelledby="h-${c.id}"><h2 id="h-${c.id}"><a href="${catPath(c)}">${esc(c.name)}</a></h2><p>${esc(c.summary)}</p>
<ul class="cards">${products.filter((p) => p.category === c.id).map(productCard).join('')}</ul></section>`).join('\n')}`,
}));

// Category pages
for (const c of categories) {
  const ps = products.filter((p) => p.category === c.id);
  const rows = ps.flatMap((p) => p.variants.map((v) => ({ p, v })));
  emit(catPath(c), page({
    path: catPath(c),
    title: `${c.name}: sizes, specs and safety data | ${site.name}`,
    description: c.summary,
    h1: c.name,
    crumbs: [home, { name: c.name, path: catPath(c) }],
    ld: [{
      '@type': 'CollectionPage', name: c.name, url: abs(catPath(c)), description: c.summary,
      mainEntity: { '@type': 'ItemList', numberOfItems: ps.length, itemListElement: ps.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(productPath(p)), name: p.name })) },
    }],
    body: `${c.description.map((t) => `<p>${esc(t)}</p>`).join('')}
<h2>Products</h2><ul class="cards">${ps.map(productCard).join('')}</ul>
<h2>Every size at a glance</h2>
${specTable(c, rows, `All ${c.name.toLowerCase()} we stock, with dimensions and pack sizes`)}`,
  }));
}

// Product pages: one per product, with every size as an option you can add to the cart.
function sizeOption(p, v, c, varyingDefs) {
  const a = attrsOf(p, v);
  const specs = [
    ...varyingDefs.filter((d) => a[d.key] != null).map((d) => `${d.label}: ${fmtAttr(d, a[d.key])}`),
    packText(v) && `Factory pack: ${packText(v)}`,
    v.mpn && `Mfr. code ${v.mpn}`,
    `SKU ${v.sku}`,
  ].filter(Boolean);
  const canBuy = v.price != null && v.availability !== 'OutOfStock' && (v.stock == null || v.stock > 0);
  return `<li class="size-option" id="size-${variantSlug(v)}" data-sku="${esc(v.sku)}">
<div class="size-name"><h3>${esc(v.sizeLabel)}</h3><p class="meta">${specs.map(esc).join(' · ')}</p></div>
<div class="size-price">${v.price != null ? `<strong>${esc(money(v.price))}</strong> each${multiTotal(v) != null ? `<br><span class="meta">${mp.quantity} for ${esc(money(multiTotal(v)))}</span>` : ''}` : 'Price on request'}</div>
<div class="size-stock">${esc(v.availability === 'InStock' && v.stock != null && site.showStock !== false ? `${v.stock} in stock` : availText[v.availability] ?? '')}</div>
${canBuy
  ? `<form class="add-to-cart" data-sku="${esc(v.sku)}" data-max="${v.stock ?? 999}">
<label>Qty <input type="number" name="qty" value="1" min="1" max="${v.stock ?? 999}" inputmode="numeric"></label>
<button type="submit" class="button">Add to cart</button>
<span class="added" role="status" aria-live="polite"></span>
</form>`
  : `<p><a href="${enquiryHref(p, v)}">Ask about ordering</a></p>`}
</li>`;
}

for (const p of products) {
  const c = catById.get(p.category);
  const pCrumbs = [home, { name: c.name, path: catPath(c) }, { name: p.name, path: productPath(p) }];
  const rows = p.variants.map((v) => ({ p, v }));
  const varies = (fn) => rows.length < 2 || new Set(rows.map(({ v }) => String(fn(v)))).size > 1;
  const varyingDefs = c.attributes.filter((d) => varies((v) => attrsOf(p, v)[d.key]));
  const sharedDefs = c.attributes.filter((d) => !varyingDefs.includes(d) && attrsOf(p, p.variants[0])[d.key] != null);
  const imgs = (p.images ?? []).map((i) => imageCache.get(i.file));
  const drawV = p.variants.find((v) => attrsOf(p, v).diameter && attrsOf(p, v).height);
  const priced = p.variants.filter((v) => v.price != null);
  const from = priced.length ? Math.min(...priced.map((v) => v.price)) : null;
  emit(productPath(p), page({
    path: productPath(p),
    title: `${p.name}${p.variants.length > 1 ? `: ${p.variants.length} sizes` : `, ${p.variants[0].sizeLabel}`}${from != null ? ` from ${money(from)}` : ''} | ${site.name}`,
    description: [p.summary, `Sizes: ${p.variants.map((v) => v.sizeLabel).join(', ')}.`, from != null ? `From ${money(from)} each${mp ? `, ${Math.round(mp.discount * 100)}% off in tens` : ''}.` : null, conditionOf(p) ? `${conditionOf(p).label}.` : null].filter(Boolean).join(' '),
    h1: p.name,
    crumbs: pCrumbs,
    ld: [groupLD(p)],
    image: imgs[0] ?? null,
    body: `<div class="product${imgs.length ? ' has-photo' : ''}">
${imgs.length
  ? `<div class="photos"><figure class="photo">${pictureHTML(imgs[0], { eager: true })}${imgs[0].caption ? `<figcaption>${esc(imgs[0].caption)}</figcaption>` : ''}</figure>${imgs.length > 1 ? `<div class="more">${imgs.slice(1).map((im) => `<figure><a href="${im.src}">${pictureHTML(im, { sizes: '8rem' })}</a></figure>`).join('')}</div>` : ''}</div>`
  : drawV
    ? `<figure class="drawing">${sleeveSVG(attrsOf(p, drawV))}<figcaption>Proportional drawing, not a photo.</figcaption></figure>`
    : `<figure class="drawing placeholder"><p>Photo coming soon</p></figure>`}
<div class="buy">
<p class="lede">${esc(p.summary)}</p>
<dl class="facts">
${conditionOf(p) ? `<dt>Condition</dt><dd>${esc(conditionOf(p).label)}</dd>` : ''}
${from != null ? `<dt>Price</dt><dd>From ${esc(money(from))} each${mp ? `; ${Math.round(mp.discount * 100)}% off every ${mp.quantity}` : ''}</dd>` : ''}
${sharedDefs.map((d) => `<dt>${esc(d.label)}</dt><dd>${esc(fmtAttr(d, attrsOf(p, p.variants[0])[d.key]))}</dd>`).join('')}
${p.brand ? `<dt>Brand</dt><dd>${esc(p.brand)}</dd>` : ''}
${p.manufacturer ? `<dt>Manufacturer</dt><dd>${esc(p.manufacturer)}</dd>` : ''}
${p.countryOfOrigin ? `<dt>Made in</dt><dd>${esc(p.countryOfOrigin === 'US' ? 'USA' : p.countryOfOrigin)}</dd>` : ''}
</dl>
${conditionOf(p) ? `<p class="small">${esc(conditionOf(p).text)}</p>` : ''}
</div></div>
<h2 id="sizes">Choose a size</h2>
${mp ? `<p class="small">Prices are per piece. Every ${mp.quantity} of the same size you buy gets ${Math.round(mp.discount * 100)}% off.</p>` : ''}
<ul class="sizes">
${p.variants.map((v) => sizeOption(p, v, c, varyingDefs)).join('\n')}
</ul>
<p class="cart-next"><a class="button secondary" href="/cart/">View cart</a></p>
<h2>About this product</h2>
${p.description.map((t) => `<p>${esc(t)}</p>`).join('')}
${p.uses?.length ? `<h3>Typical uses</h3><ul>${p.uses.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>` : ''}
${safetyBlock(p)}
<p class="small">${esc(p.trademarkNotice ?? '')} ${esc(site.name)} is an independent reseller and is not affiliated with ${esc(p.manufacturer ?? 'the manufacturer')}.</p>`,
  }));

  // Old per-size addresses keep working: they forward to the size on the product page.
  for (const v of p.variants) {
    const to = variantPath(p, v);
    const file = join(OUT, legacyVariantPath(p, v), 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, withBase(`<!doctype html>
<html lang="${site.language}"><head><meta charset="utf-8">
<title>${esc(variantTitle(p, v))}</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${abs(productPath(p))}">
<meta http-equiv="refresh" content="0; url=${to}">
<script>location.replace(${JSON.stringify(BASE + to)})</script>
</head><body><p>This size now lives on the <a href="${to}">${esc(p.name)}</a> page.</p></body></html>
`));
  }
}

// Cart page. The cart lives in the browser; the price list is embedded so the page works anywhere.
const cartData = Object.fromEntries(products.flatMap((p) => p.variants.filter((v) => v.price != null).map((v) => [v.sku, {
  name: p.shortName ?? p.name, size: v.sizeLabel, url: variantPath(p, v), price: v.price, stock: v.stock ?? null,
  multi: multiTotal(v) != null ? { qty: mp.quantity, price: multiTotal(v) } : null,
}])));
emit('/cart/', page({
  path: '/cart/',
  title: `Your cart | ${site.name}`,
  description: 'Your cart at Backyard Foundry Supplies: review sizes and quantities, then check out.',
  h1: 'Your cart',
  crumbs: [home, { name: 'Cart', path: '/cart/' }],
  body: `<div id="cart" data-email="${esc(site.email)}" data-checkout="${esc(API ? `${API}/checkout` : '')}" data-currency="${esc(site.currency)}"><p>Loading your cart…</p></div>
<noscript><p>The cart needs JavaScript. You can also order by email: <a href="mailto:${esc(site.email)}">${esc(site.email)}</a>.</p></noscript>
<script type="application/json" id="cart-data">${JSON.stringify(cartData).replace(/</g, '\\u003c')}</script>`,
}).replace('<head>', '<head>\n<meta name="robots" content="noindex">'));

// Thank-you page: Stripe returns buyers here after paying. It empties the cart.
emit('/thanks/', page({
  path: '/thanks/',
  title: `Thank you for your order | ${site.name}`,
  description: 'Order received at Backyard Foundry Supplies.',
  h1: 'Thank you',
  crumbs: [home, { name: 'Thank you', path: '/thanks/' }],
  body: `<div id="order-done"><p class="lede">Your order is in. A receipt is on its way to your email.</p>
<p>We pack and ship as soon as we can and will email you tracking. Questions about your order: <a href="mailto:${esc(site.email)}">${esc(site.email)}</a>.</p>
<p><a class="button secondary" href="/">Back to the shop</a></p></div>`,
}).replace('<head>', '<head>\n<meta name="robots" content="noindex">'));

// Safety index
emit('/safety/', page({
  path: '/safety/',
  title: `Safety data sheets for every product | ${site.name}`,
  description: 'Safety data sheets (SDS), hazard statements and precautions for every foundry product we sell.',
  h1: 'Safety data sheets',
  crumbs: [home, { name: 'Safety data sheets', path: '/safety/' }],
  body: `<p>Foundry work is hot, heavy and dusty. Here are the hazard and precaution statements for every product we sell, copied from the manufacturer's label, and how to get each safety data sheet (SDS). We include the SDS with every first order of a product.</p>
${products.map((p) => `<h2><a href="${productPath(p)}">${esc(p.name)}</a></h2>${safetyBlock(p, 3)}`).join('\n')}`,
}));

// About
emit('/about/', page({
  path: '/about/',
  title: `About ${site.name}`,
  description: `Who we are, how ordering works, and our relationship to the manufacturers we resell.`,
  h1: `About ${site.name}`,
  crumbs: [home, { name: 'About', path: '/about/' }],
  ld: [{ '@type': 'AboutPage', name: `About ${site.name}`, url: abs('/about/'), about: { '@id': `${site.url}/#org` } }],
  body: `<p>${esc(site.description)}</p>
${site.team ? `<p>${esc(site.name)} comes to you from the team at <a href="${esc(site.team.url)}">${esc(site.team.name)}</a>.</p>` : ''}
<h2>How ordering works</h2>
<p>${products.some((p) => p.variants.some((v) => v.buyUrl)) ? `Sizes with a Buy button can be paid for online by card. ${esc(site.checkout?.note ?? '')} For anything else, email us.` : 'For now we take orders by email.'} Prices are per piece${mp ? `, and buying ${mp.quantity} of a size saves ${Math.round(mp.discount * 100)}%` : ''}. Tell us the SKU and how many you need, and we'll reply with a total including shipping. Email <a href="mailto:${esc(site.email)}">${esc(site.email)}</a>.</p>
${site.conditionNote ? `<h2>About our stock</h2>\n<p>${esc(site.conditionNote)}</p>` : ''}
<h2>Independent reseller</h2>
<p>${esc(site.resellerNotice)}</p>
<h2>For software agents</h2>
<p>The whole catalog is available as structured data at <a href="/catalog.json">/catalog.json</a>, as plain text at <a href="/llms-full.txt">/llms-full.txt</a>, and every product page carries schema.org markup.</p>`,
}));

// 404
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, '404.html'), withBase(page({
  path: '/404.html', title: `Page not found | ${site.name}`, description: 'This page does not exist. Browse our riser sleeves and foundry supplies instead.', h1: 'Page not found',
  body: `<p>That page isn't here. Try <a href="/">the home page</a> or one of these:</p><ul>${categories.map((c) => `<li><a href="${catPath(c)}">${esc(c.name)}</a></li>`).join('')}</ul>`,
}).replace('<head>', '<head>\n<meta name="robots" content="noindex">')));

// ---------- Machine-readable outputs ----------
const catalog = {
  name: site.name,
  url: site.url + '/',
  generated: new Date().toISOString(),
  currency: site.currency,
  ordering: { email: site.email, onlineCheckout: products.some((p) => p.variants.some((v) => v.buyUrl)) },
  resellerNotice: site.resellerNotice,
  categories: categories.map((c) => ({ id: c.id, name: c.name, parent: c.parent, url: abs(catPath(c)), summary: c.summary, attributes: c.attributes })),
  products: products.map((p) => ({
    id: p.id, name: p.name, url: abs(productPath(p)), category: p.category, brand: p.brand, manufacturer: p.manufacturer,
    countryOfOrigin: p.countryOfOrigin, summary: p.summary, condition: conditionOf(p), uses: p.uses, attributes: p.common, safety: p.safety, trademarkNotice: p.trademarkNotice,
    variants: p.variants.map((v) => ({
      sku: v.sku, mpn: v.mpn, gtin: v.gtin, size: v.sizeLabel, url: abs(variantPath(p, v)), attributes: v.attributes, pack: v.pack,
      stock: site.showStock !== false ? v.stock ?? null : undefined,
      price: v.price, priceUnit: v.priceUnit ?? 'each', priceText: priceText(v),
      multiPack: multiTotal(v) != null ? { quantity: mp.quantity, price: multiTotal(v), priceEach: multiEach(v) } : null, availability: v.availability, buyUrl: v.buyUrl ?? null, buyUrlMulti: v.buyUrlMulti ?? null,
      images: imagesFor(p, v).map((i) => ({ url: abs(imageCache.get(i.file).src), alt: i.alt })),
    })),
  })),
};
writeFileSync(join(OUT, 'catalog.json'), JSON.stringify(catalog, null, 2));

const variantLine = (p, v) => {
  const c = catById.get(p.category); const a = attrsOf(p, v);
  const specs = c.attributes.filter((d) => a[d.key] != null).map((d) => `${d.label}: ${fmtAttr(d, a[d.key])}`).join('; ');
  return `- [${v.sizeLabel}](${abs(variantPath(p, v))}): SKU ${v.sku}${v.mpn ? `, manufacturer code ${v.mpn}` : ''}. ${[packText(v), stockText(v), priceText(v), multiText(v), specs].filter(Boolean).join('. ')}.`;
};

writeFileSync(join(OUT, 'llms.txt'), `# ${site.name}

> ${site.description}

${site.resellerNotice}

Ordering is by email for now: ${site.email}. Prices not shown are available on request.

## Catalog

- [Full catalog as JSON](${abs('/catalog.json')}): every category, product, size, pack, price and safety statement.
- [Full catalog as text](${abs('/llms-full.txt')}): the same, as Markdown.
${categories.map((c) => `- [${c.name}](${abs(catPath(c))}): ${c.summary}`).join('\n')}

## Products

${products.map((p) => `- [${p.name}](${abs(productPath(p))}): ${p.summary} Sizes: ${p.variants.map((v) => v.sizeLabel).join(', ')}.`).join('\n')}

## Optional

- [Safety data sheets](${abs('/safety/')}): hazard and precaution statements, and how to get the SDS, for every product.
- [About](${abs('/about/')}): who we are and how ordering works.
`);

writeFileSync(join(OUT, 'llms-full.txt'), `# ${site.name}: full catalog

> ${site.description}

${site.resellerNotice}

Ordering: email ${site.email}. Currency: ${site.currency}.

${categories.map((c) => `## ${c.name}

${c.description.join('\n\n')}

${products.filter((p) => p.category === c.id).map((p) => `### ${p.name}

${p.description.join('\n\n')}

${conditionOf(p) ? `Condition: ${conditionOf(p).label}. ${conditionOf(p).text}\n\n` : ''}${p.uses?.length ? 'Typical uses:\n' + p.uses.map((u) => `- ${u}`).join('\n') + '\n\n' : ''}Sizes:
${p.variants.map((v) => variantLine(p, v)).join('\n')}

Safety (${p.safety?.signalWord ?? 'hazard statements being confirmed; see SDS'}): ${(p.safety?.hazards ?? []).map((h) => `${h.code} ${h.text}`).join(' ')} ${(p.safety?.precautions ?? []).map((h) => `${h.code} ${h.text}`).join(' ')} ${p.safety?.notes ?? ''} SDS: ${p.safety?.sdsUrl ?? 'on request from ' + site.email}.

${p.trademarkNotice ?? ''}
`).join('\n')}`).join('\n')}`);

writeFileSync(join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.filter((pg) => !['/cart/', '/thanks/'].includes(pg.path)).map((pg) => `  <url><loc>${abs(pg.path)}</loc><lastmod>${pg.lastmod}</lastmod></url>`).join('\n')}
</urlset>
`);

// Google Merchant Center feed (free Shopping listings). Only sizes with a price and a photo qualify,
// because Google rejects items without them. Brand + MPN identify the product when there's no GTIN.
const feedItems = products.flatMap((p) => p.variants.map((v) => ({ p, v, img: imagesFor(p, v)[0] }))).filter(({ v, img }) => v.price != null && img);
mkdirSync(join(OUT, 'feeds'), { recursive: true });
writeFileSync(join(OUT, 'feeds/google-merchant.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>${esc(site.name)}</title>
<link>${site.url}/</link>
<description>${esc(site.description)}</description>
${feedItems.map(({ p, v, img }) => `<item>
  <g:id>${esc(v.sku)}</g:id>
  <title>${esc(variantTitle(p, v) + (v.pack ? `, ${v.pack.quantity} per ${v.pack.unit}` : ''))}</title>
  <description>${esc(p.summary + ' ' + p.description.join(' '))}</description>
  <link>${abs(variantPath(p, v))}</link>
  <g:image_link>${abs(imageCache.get(img.file).src)}</g:image_link>
${imagesFor(p, v).slice(1, 10).map((i) => `  <g:additional_image_link>${abs(imageCache.get(i.file).src)}</g:additional_image_link>`).join('\n')}
  <g:availability>${{ InStock: 'in_stock', OutOfStock: 'out_of_stock', PreOrder: 'preorder', LimitedAvailability: 'in_stock' }[v.availability ?? 'InStock']}</g:availability>
  <g:price>${v.price.toFixed(2)} ${site.currency}</g:price>
  <g:condition>new</g:condition>
  ${v.gtin ? `<g:gtin>${esc(v.gtin)}</g:gtin>` : ''}
  ${p.brand ? `<g:brand>${esc(p.brand)}</g:brand>` : ''}
  ${v.mpn ? `<g:mpn>${esc(v.mpn)}</g:mpn>` : ''}
  <g:identifier_exists>${v.gtin || (p.brand && v.mpn) ? 'yes' : 'no'}</g:identifier_exists>
  <g:item_group_id>${esc(p.id)}</g:item_group_id>
  <g:size>${esc(v.sizeLabel)}</g:size>
  <g:product_type>${esc(catById.get(p.category).name + ' > ' + p.name)}</g:product_type>
</item>`).join('\n')}
</channel>
</rss>
`);

// Search engines and AI crawlers are welcome: being found is the point.
writeFileSync(join(OUT, 'robots.txt'), `# Search engines and AI agents are welcome to read and cite this catalog.
User-agent: *
Allow: /

Sitemap: ${abs('/sitemap.xml')}
`);

// ---------- Static assets ----------
cpSync(join(ROOT, 'src'), OUT, { recursive: true });

console.log(`Built ${pages.length} pages, ${products.reduce((n, p) => n + p.variants.length, 0)} sizes, ${imageCache.size} photos${imageCache.size ? (sharp ? ' (resized)' : ' (copied)') : ''}, ${feedItems.length} Shopping feed items, into dist/ for ${site.url}`);
