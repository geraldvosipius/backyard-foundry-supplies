// Record a sale: lowers the stock count for a SKU in data/products/.
//   node scripts/sold.mjs K77-TUBE-3.5x12 10
// Then commit and push (or just tell Claude "sold 10 of K77-TUBE-3.5x12").
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const [sku, qtyArg] = process.argv.slice(2);
const qty = Number(qtyArg);
if (!sku || !Number.isInteger(qty) || qty <= 0) { console.error('Usage: node scripts/sold.mjs <SKU> <quantity>'); process.exit(1); }
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'products');
const site = JSON.parse(readFileSync(join(dir, '..', 'site.json'), 'utf8'));
const pack = site.multiPack?.quantity ?? 10;
for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const path = join(dir, f); const p = JSON.parse(readFileSync(path, 'utf8'));
  const v = p.variants.find((x) => x.sku.toLowerCase() === sku.toLowerCase());
  if (!v) continue;
  if (v.stock == null) { console.error(`${v.sku} has no stock count.`); process.exit(1); }
  if (qty > v.stock) { console.error(`Only ${v.stock} of ${v.sku} in stock; not changing anything.`); process.exit(1); }
  const before = v.stock; v.stock -= qty;
  writeFileSync(path, JSON.stringify(p, null, 2) + '\n');
  console.log(`${v.sku}: ${before} → ${v.stock} in stock.`);
  if (v.stock === 0) console.log('SOLD OUT: the site will show "Out of stock" and hide its Buy buttons. Also deactivate its Stripe Payment Links.');
  else if (before >= pack && v.stock < pack && v.buyUrlMulti) console.log(`Under ${pack} left: the site hides the ${pack}-pack button. Also deactivate the ${pack}-pack Payment Link in Stripe.`);
  if (v.stripeLinkIds) console.log('Remember to lower the "maximum quantity" on its Stripe Payment Link if it is above the new count.');
  process.exit(0);
}
console.error(`No SKU "${sku}" found.`); process.exit(1);
