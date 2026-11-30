// Creates a Stripe Product, Prices and Payment Links for every priced size, and writes the
// links into data/products/*.json (buyUrl for single pieces, buyUrlMulti for the multi-pack).
//
// You run this yourself, on your own computer, with your own Stripe key. The key is read from
// the environment and is never written to any file.
//
//   1. Try it in test mode first (key starts with sk_test_ or rk_test_):
//        STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-links.mjs            (shows the plan only)
//        STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-links.mjs --create   (creates the links)
//   2. Click a few links, pay with Stripe's test card, and check the receipts.
//   3. Run again with your live key and --create --replace to swap in live links.
//
// Optional: STRIPE_SHIPPING_RATES=shr_123,shr_456 adds shipping options you made in the Stripe
// dashboard (Product catalog → Shipping rates) to every link.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const key = process.env.STRIPE_SECRET_KEY;
const create = process.argv.includes('--create');
const replace = process.argv.includes('--replace');
const shippingRates = (process.env.STRIPE_SHIPPING_RATES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (!key) { console.error('Set STRIPE_SECRET_KEY first (use a test key to start).'); process.exit(1); }
const mode = /_live_/.test(key) ? 'LIVE' : 'TEST';

const site = JSON.parse(readFileSync(join(ROOT, 'data/site.json'), 'utf8'));
const mp = site.multiPack;
const cents = (n) => Math.round(n * 100);

async function stripe(path, params) {
  const body = new URLSearchParams();
  const add = (k, v) => {
    if (v == null) return;
    if (typeof v === 'object') for (const [kk, vv] of Object.entries(v)) add(`${k}[${kk}]`, vv);
    else body.append(k, String(v));
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  const res = await fetch(`https://api.stripe.com/v1/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${json.error?.message ?? res.status}`);
  return json;
}

function linkParams(priceId, sku, maxQty, label) {
  return {
    line_items: { 0: { price: priceId, quantity: 1, adjustable_quantity: { enabled: true, minimum: 1, maximum: Math.max(1, Math.min(maxQty, 999)) } } },
    shipping_address_collection: { allowed_countries: { 0: 'US' } },
    phone_number_collection: { enabled: true },
    shipping_options: shippingRates.length ? Object.fromEntries(shippingRates.map((r, i) => [i, { shipping_rate: r }])) : undefined,
    metadata: { sku, pack: label },
  };
}

console.log(`Stripe ${mode} mode. ${create ? 'Creating links.' : 'Plan only (add --create to make the links).'}\n`);
const dir = join(ROOT, 'data/products');
let made = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const path = join(dir, f);
  const p = JSON.parse(readFileSync(path, 'utf8'));
  let changed = false;
  for (const v of p.variants) {
    if (v.price == null || !v.stock) { console.log(`skip ${v.sku}: no price or no stock`); continue; }
    if (v.buyUrl && !replace) { console.log(`skip ${v.sku}: already has a link (use --replace to make new ones)`); continue; }
    const name = `${p.name}, ${v.sizeLabel}`;
    const multiEach = mp ? Math.round(v.price * (1 - mp.discount) * 100) / 100 : null;
    const multiTotal = multiEach != null ? Math.round(multiEach * mp.quantity * 100) / 100 : null;
    const wantMulti = multiTotal != null && v.stock >= mp.quantity;
    console.log(`${v.sku}: $${v.price.toFixed(2)} each (max ${v.stock})${wantMulti ? `; ${mp.quantity}-pack $${multiTotal.toFixed(2)} (max ${Math.floor(v.stock / mp.quantity)})` : ''}`);
    if (!create) continue;
    const product = await stripe('products', { name, metadata: { sku: v.sku }, url: `${site.url}/p/${p.id}/` });
    const each = await stripe('prices', { product: product.id, unit_amount: cents(v.price), currency: site.currency.toLowerCase(), nickname: 'Each' });
    const link = await stripe('payment_links', linkParams(each.id, v.sku, v.stock, 'each'));
    v.buyUrl = link.url;
    v.stripe = { mode, product: product.id, price: each.id, link: link.id };
    if (wantMulti) {
      const pack = await stripe('prices', { product: product.id, unit_amount: cents(multiTotal), currency: site.currency.toLowerCase(), nickname: `${mp.quantity}-pack` });
      const plink = await stripe('payment_links', linkParams(pack.id, v.sku, Math.floor(v.stock / mp.quantity), `${mp.quantity}-pack`));
      v.buyUrlMulti = plink.url;
      Object.assign(v.stripe, { multiPrice: pack.id, multiLink: plink.id });
    } else v.buyUrlMulti = null;
    changed = true; made++;
  }
  if (changed) writeFileSync(path, JSON.stringify(p, null, 2) + '\n');
}
console.log(create ? `\nDone: links made for ${made} sizes. Run "node build.mjs", check the pages, then commit and push.` : '');
