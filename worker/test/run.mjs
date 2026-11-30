// Offline tests for the shop service: a stand-in for Cloudflare D1 (built on Node's own SQLite),
// a fake Stripe and a fake Cloudflare Access. No accounts or network needed.
//   node worker/test/run.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac, generateKeyPairSync, createSign } from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const here = new URL('.', import.meta.url);
const SITE = 'https://shop.test';

// --- D1 stand-in ---
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', here), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    _exec: () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => { db.exec('BEGIN'); try { const r = list.map((s) => s._exec()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
  };
}

// --- catalog, Stripe and Access fakes ---
const catalog = {
  currency: 'USD',
  products: [{ name: 'KALMIN 77 tube', variants: [
    { sku: 'A', size: '3.5 × 12', url: `${SITE}/p/a/?size=a`, price: 6.49, priceUnit: 'each', stock: 40, multiPack: { quantity: 10, price: 61.7 } },
    { sku: 'B', size: '2.5 × 12', url: `${SITE}/p/a/?size=b`, price: 4.5, priceUnit: 'each', stock: 5, multiPack: { quantity: 10, price: 42.7 } },
    { sku: 'C', size: 'ask', url: `${SITE}/p/a/?size=c`, price: null, priceUnit: 'each', stock: 3 },
  ] }],
};
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const TEAM = 'https://bfs.cloudflareaccess.com', AUD = 'aud123';
const b64u = (b) => Buffer.from(b).toString('base64url');
function accessToken(email, over = {}) {
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
  const p = b64u(JSON.stringify({ aud: [AUD], iss: TEAM, email, exp: Math.floor(Date.now() / 1000) + 600, ...over }));
  const s = createSign('RSA-SHA256').update(`${h}.${p}`).sign(privateKey);
  return `${h}.${p}.${b64u(s)}`;
}

const stripeCalls = [];
let stripeFails = false;
const sessions = new Map();
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url === `${SITE}/catalog.json`) return Response.json(catalog);
  if (url === `${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
  if (url.startsWith('https://api.stripe.com/v1/checkout/sessions')) {
    if (init.method === 'GET') { const id = url.split('/').pop(); return Response.json(sessions.get(id)); }
    const form = new URLSearchParams(init.body);
    stripeCalls.push(form);
    if (stripeFails) return Response.json({ error: { message: 'down' } }, { status: 500 });
    const id = `cs_test_${stripeCalls.length}`;
    sessions.set(id, { id, status: 'open', metadata: { reservation: form.get('metadata[reservation]') } });
    return Response.json({ id, url: `https://checkout.stripe.com/c/${id}` });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const env = { DB: d1(), SITE_URL: SITE, ALLOWED_ORIGINS: '', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', ACCESS_TEAM_DOMAIN: 'bfs.cloudflareaccess.com', ACCESS_AUD: AUD, SHIPPING_RATES: 'shr_1,shr_2' };
const call = (path, { method = 'GET', body, headers = {} } = {}) => worker.fetch(new Request(`https://api.shop.test${path}`, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), env, {});
const checkout = (items, ip = '1.1.1.1') => call('/checkout', { method: 'POST', body: { items }, headers: { origin: SITE, 'cf-connecting-ip': ip } });
const stock = async () => (await call('/stock')).json();
async function hook(event, secret = env.STRIPE_WEBHOOK_SECRET) {
  const payload = JSON.stringify(event), t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return worker.fetch(new Request('https://api.shop.test/stripe-webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': `t=${t},v1=${sig}` } }), env, {});
}
const sessionEvent = (type, n, extra = {}) => {
  const s = sessions.get(`cs_test_${n}`);
  return { id: `evt_${type}_${n}`, type, data: { object: { ...s, payment_status: 'paid', amount_total: 1234, customer_details: { email: 'buyer@example.com' }, ...extra } } };
};
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok  ${name}`); };

await test('stock starts from the site counts', async () => {
  assert.deepEqual(await stock(), { A: 40, B: 5, C: 3 });
});

await test('checkout uses the 10-pack rule and holds stock', async () => {
  const r = await checkout([{ sku: 'A', qty: 12 }, { sku: 'B', qty: 2 }]);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  assert.match((await r.json()).url, /checkout\.stripe\.com/);
  const f = stripeCalls.at(-1);
  assert.equal(f.get('line_items[0][quantity]'), '1');
  assert.equal(f.get('line_items[0][price_data][unit_amount]'), '6170');
  assert.equal(f.get('line_items[1][quantity]'), '2');
  assert.equal(f.get('line_items[1][price_data][unit_amount]'), '649');
  assert.equal(f.get('line_items[2][price_data][unit_amount]'), '450');
  assert.equal(f.get('shipping_options[1][shipping_rate]'), 'shr_2');
  assert.equal(f.get('success_url'), `${SITE}/thanks/`);
  assert.deepEqual(await stock(), { A: 28, B: 3, C: 3 });
});

await test('paid checkout becomes a sale, once', async () => {
  assert.equal((await hook(sessionEvent('checkout.session.completed', 1))).status, 200);
  assert.equal((await hook(sessionEvent('checkout.session.completed', 1))).status, 200);
  assert.deepEqual(await stock(), { A: 28, B: 3, C: 3 });
  const sales = env.DB.raw.prepare("SELECT sku, delta FROM ledger WHERE reason = 'sold online' ORDER BY sku").all();
  assert.deepEqual(sales.map((r) => [r.sku, r.delta]), [['A', -12], ['B', -2]]);
});

await test('expired checkout puts the pieces back, once', async () => {
  await checkout([{ sku: 'A', qty: 3 }]);
  assert.equal((await stock()).A, 25);
  await hook(sessionEvent('checkout.session.expired', 2));
  await hook({ ...sessionEvent('checkout.session.expired', 2), id: 'evt_other' });
  assert.equal((await stock()).A, 28);
});

await test('cannot buy more than is on the shelf', async () => {
  const r = await checkout([{ sku: 'A', qty: 1 }, { sku: 'B', qty: 4 }], '2.2.2.2');
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /Only 3 of/);
  assert.deepEqual(await stock(), { A: 28, B: 3, C: 3 });
});

await test('refuses sizes without a price, bad quantities and other websites', async () => {
  assert.equal((await checkout([{ sku: 'C', qty: 1 }])).status, 400);
  assert.equal((await checkout([{ sku: 'A', qty: 0 }])).status, 400);
  assert.equal((await checkout([{ sku: 'A', qty: 1.5 }])).status, 400);
  assert.equal((await checkout([{ sku: 'nope', qty: 1 }])).status, 400);
  assert.equal((await call('/checkout', { method: 'POST', body: { items: [{ sku: 'A', qty: 1 }] }, headers: { origin: 'https://evil.test' } })).status, 403);
});

await test('a Stripe outage releases the hold', async () => {
  stripeFails = true;
  assert.equal((await checkout([{ sku: 'A', qty: 2 }], '3.3.3.3')).status, 502);
  stripeFails = false;
  assert.equal((await stock()).A, 28);
});

await test('webhook rejects a bad signature', async () => {
  assert.equal((await hook(sessionEvent('checkout.session.expired', 1), 'whsec_wrong')).status, 400);
});

await test('one visitor can hold only three checkouts', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await checkout([{ sku: 'A', qty: 1 }], '9.9.9.9')).status, 200);
  assert.equal((await checkout([{ sku: 'A', qty: 1 }], '9.9.9.9')).status, 429);
  assert.equal((await stock()).A, 25);
});

await test('hourly sweep settles holds Stripe never told us about', async () => {
  env.DB.raw.prepare("UPDATE reservations SET created_at = '2000-01-01T00:00:00.000Z' WHERE status = 'pending'").run();
  const pending = env.DB.raw.prepare("SELECT session_id FROM reservations WHERE status = 'pending' ORDER BY session_id").all();
  sessions.get(pending[0].session_id).status = 'expired';
  Object.assign(sessions.get(pending[1].session_id), { status: 'complete', payment_status: 'paid', amount_total: 649 });
  let waited;
  await worker.scheduled({}, env, { waitUntil: (p) => { waited = p; } });
  await waited;
  assert.equal((await stock()).A, 26); // one back, one sold, one still open
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM reservations WHERE status = 'pending'").get().n, 1);
});

await test('admin is shut without a valid Access login', async () => {
  assert.equal((await call('/admin')).status, 403);
  assert.equal((await call('/admin/api/state')).status, 403);
  const forged = accessToken('x@example.com').replace(/\.[^.]+$/, '.AAAA');
  assert.equal((await call('/admin/api/state', { headers: { 'cf-access-jwt-assertion': forged } })).status, 403);
  assert.equal((await call('/admin/api/state', { headers: { 'cf-access-jwt-assertion': accessToken('x@example.com', { aud: ['other'] }) } })).status, 403);
  assert.equal((await call('/admin/api/state', { headers: { 'cf-access-jwt-assertion': accessToken('x@example.com', { exp: 1 }) } })).status, 403);
});

await test('admin adds stock and corrects counts, with a record of who', async () => {
  const h = { 'cf-access-jwt-assertion': accessToken('owner@example.com'), origin: 'https://api.shop.test' };
  const page = await call('/admin', { headers: h });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>Stock<\/h1>/);
  let r = await call('/admin/api/adjust', { method: 'POST', headers: h, body: { sku: 'B', mode: 'add', qty: 20, note: 'new pallet' } });
  assert.deepEqual(await r.json(), { sku: 'B', qty: 23 });
  r = await call('/admin/api/adjust', { method: 'POST', headers: h, body: { sku: 'B', mode: 'set', qty: 21 } });
  assert.deepEqual(await r.json(), { sku: 'B', qty: 21 });
  assert.equal((await call('/admin/api/adjust', { method: 'POST', headers: { ...h, origin: 'https://evil.test' }, body: { sku: 'B', mode: 'add', qty: 5 } })).status, 403);
  const state = await (await call('/admin/api/state', { headers: h })).json();
  assert.equal(state.user, 'owner@example.com');
  assert.equal(state.rows.find((x) => x.sku === 'A').held, 1);
  assert.deepEqual(state.ledger.slice(0, 2).map((l) => [l.delta, l.reason, l.who]), [[-2, 'count corrected', 'owner@example.com'], [20, 'new pallet', 'owner@example.com']]);
  assert.equal(state.orders.length, 2);
});

console.log(`\n${passed} tests passed.`);
