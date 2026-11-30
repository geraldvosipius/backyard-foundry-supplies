// Backyard Foundry Supplies shop service (a Cloudflare Worker).
//
//   GET  /stock            Live counts for every size, as { sku: pieces }. Public.
//   POST /checkout         { items: [{ sku, qty }] } → { url } of a Stripe Checkout page.
//                          Prices come from the site's own catalog.json, never from the browser.
//                          The pieces are held for 31 minutes while the buyer pays.
//   POST /stripe-webhook   Stripe tells us a checkout was paid (the hold becomes a sale) or
//                          expired (the pieces go back on the shelf).
//   GET  /admin            Stock page for the shop team: add stock, correct counts, see orders.
//                          Cloudflare Access (email login) guards it, and this code checks the
//                          Access token as well, so the page stays shut if Access is ever off.
//
// No dependencies. Settings live in wrangler.toml; secrets are set with `wrangler secret put`.

const HOLD_SECONDS = 31 * 60; // Stripe's shortest checkout lifetime is 30 minutes.
const MAX_LINES = 50;
const MAX_QTY = 999;
const MAX_OPEN_CHECKOUTS_PER_VISITOR = 3;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'OPTIONS') return preflight(request, env);
      if (url.pathname === '/stock' && request.method === 'GET') return await stockRoute(request, env);
      if (url.pathname === '/checkout' && request.method === 'POST') return await checkoutRoute(request, env);
      if (url.pathname === '/stripe-webhook' && request.method === 'POST') return await webhookRoute(request, env);
      if (url.pathname === '/admin' || url.pathname === '/admin/') return await adminPage(request, env);
      if (url.pathname === '/admin/api/state' && request.method === 'GET') return await adminState(request, env);
      if (url.pathname === '/admin/api/adjust' && request.method === 'POST') return await adminAdjust(request, env);
      if (url.pathname === '/') return new Response('Backyard Foundry Supplies shop service.\n', { headers: { 'content-type': 'text/plain' } });
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: 'Something went wrong on our side. Please try again, or email us your order.' }, 500, cors(request, env));
    }
  },

  // Hourly safety net: settle any hold whose Stripe message never arrived.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweepHolds(env));
  },
};

// ---------- helpers ----------

const now = () => new Date().toISOString();
const siteUrl = (env) => String(env.SITE_URL || '').replace(/\/$/, '');

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
}

function allowedOrigins(env) {
  return new Set([siteUrl(env), ...String(env.ALLOWED_ORIGINS || '').split(',')].map((s) => s.trim().replace(/\/$/, '')).filter(Boolean));
}

function cors(request, env) {
  const origin = request.headers.get('origin');
  return origin && allowedOrigins(env).has(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
}

function preflight(request, env) {
  const h = cors(request, env);
  if (!h['access-control-allow-origin']) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: { ...h, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
}

// The site's catalog.json is the price list. Cached at the edge for a minute.
async function loadCatalog(env) {
  const res = await fetch(`${siteUrl(env)}/catalog.json`, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!res.ok) throw new Error(`catalog.json: HTTP ${res.status}`);
  const c = await res.json();
  const bySku = new Map();
  for (const p of c.products || []) {
    for (const v of p.variants || []) {
      bySku.set(v.sku, {
        sku: v.sku, name: p.name, size: v.size, url: v.url, price: v.price, priceUnit: v.priceUnit || 'each',
        multi: v.multiPack && v.multiPack.quantity && v.multiPack.price != null ? { qty: v.multiPack.quantity, price: v.multiPack.price } : null,
        startingStock: Number.isInteger(v.stock) ? v.stock : 0,
      });
    }
  }
  return { currency: String(c.currency || 'USD').toLowerCase(), bySku };
}

// A size the service has never seen starts with the count published on the site. After that, the
// service's own count is the truth and the site's number is never read again for that size.
let seededThisIsolate = false;
async function seed(env, cat, force = false) {
  if (seededThisIsolate && !force) return;
  const t = now();
  const skus = [...cat.bySku.values()];
  const results = await env.DB.batch(skus.map((v) => env.DB.prepare('INSERT OR IGNORE INTO stock (sku, qty, updated_at) VALUES (?1, ?2, ?3)').bind(v.sku, v.startingStock, t)));
  const added = skus.filter((v, i) => results[i].meta.changes === 1);
  if (added.length) {
    await env.DB.batch(added.map((v) => env.DB.prepare("INSERT INTO ledger (at, sku, delta, reason, who) VALUES (?1, ?2, ?3, 'starting count from the site', 'system')").bind(t, v.sku, v.startingStock)));
  }
  seededThisIsolate = true;
}

const cents = (n) => Math.round(Number(n) * 100);

// Turns { a: { b: [x] } } into Stripe's a[b][0]=x form fields.
function stripeForm(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') stripeForm(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, params) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, ...(params ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: params ? stripeForm(params) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Stripe ${path}: ${data.error && data.error.message || res.status}`);
  return data;
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- stock ----------

async function stockRoute(request, env) {
  await seed(env, await loadCatalog(env));
  const { results } = await env.DB.prepare('SELECT sku, qty FROM stock').all();
  const out = {};
  for (const r of results) out[r.sku] = Math.max(0, r.qty);
  return json(out, 200, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=15' });
}

// ---------- checkout ----------

// The 10-pack rule, the same one the site shows: every full 10 of a size is one discounted
// 10-pack, and the rest are single pieces.
export function lineItems(cat, items) {
  const lines = [];
  for (const it of items) {
    const v = cat.bySku.get(it.sku);
    const packs = v.multi ? Math.floor(it.qty / v.multi.qty) : 0;
    const singles = it.qty - packs * (v.multi ? v.multi.qty : 0);
    const product = (suffix) => ({ name: `${v.name}, ${v.size}${suffix}`, metadata: { sku: v.sku } });
    if (packs) lines.push({ quantity: packs, price_data: { currency: cat.currency, unit_amount: cents(v.multi.price), product_data: { ...product(`, ${v.multi.qty}-pack`), description: `${v.multi.qty} pieces at the ${v.multi.qty}-or-more price` } } });
    if (singles) lines.push({ quantity: singles, price_data: { currency: cat.currency, unit_amount: cents(v.price), product_data: product('') } });
  }
  return lines;
}

async function checkoutRoute(request, env) {
  const h = cors(request, env);
  if (!h['access-control-allow-origin']) return json({ error: 'Checkout is only available from the shop website.' }, 403);
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'Online checkout is not switched on yet. Please email us your order.' }, 503, h);

  const body = await request.json().catch(() => null);
  const raw = body && Array.isArray(body.items) ? body.items : null;
  if (!raw || !raw.length || raw.length > MAX_LINES) return json({ error: 'Your cart looks empty.' }, 400, h);
  const merged = new Map();
  for (const it of raw) {
    const qty = Number(it && it.qty);
    if (!it || typeof it.sku !== 'string' || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return json({ error: 'A quantity in your cart is not valid.' }, 400, h);
    merged.set(it.sku, (merged.get(it.sku) || 0) + qty);
  }
  const items = [...merged].map(([sku, qty]) => ({ sku, qty }));

  const cat = await loadCatalog(env);
  for (const it of items) {
    const v = cat.bySku.get(it.sku);
    if (!v || v.price == null || v.priceUnit !== 'each') return json({ error: `${v ? `${v.name}, ${v.size}` : it.sku} can't be bought online. Please email us about it.` }, 400, h);
  }
  await seed(env, cat);

  // A visitor can have only a few unpaid checkouts open, so nobody can tie up the shelf.
  const visitor = await sha256Hex(`${request.headers.get('cf-connecting-ip') || ''}|${env.STRIPE_WEBHOOK_SECRET || ''}`);
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations WHERE status = 'pending' AND visitor = ?1 AND created_at > ?2")
    .bind(visitor, new Date(Date.now() - HOLD_SECONDS * 1000).toISOString()).first();
  if (open && open.n >= MAX_OPEN_CHECKOUTS_PER_VISITOR) return json({ error: 'You already have checkouts open. Please finish one of those, or wait half an hour.' }, 429, h);

  // Hold the pieces. Each update succeeds only if enough are left, so two buyers can never both
  // get the last piece. If any size is short, everything taken so far goes back.
  const t = now();
  const taken = [];
  for (const it of items) {
    const r = await env.DB.prepare('UPDATE stock SET qty = qty - ?1, updated_at = ?3 WHERE sku = ?2 AND qty >= ?1').bind(it.qty, it.sku, t).run();
    if (r.meta.changes !== 1) {
      if (taken.length) await env.DB.batch(taken.map((x) => env.DB.prepare('UPDATE stock SET qty = qty + ?1, updated_at = ?3 WHERE sku = ?2').bind(x.qty, x.sku, t)));
      const row = await env.DB.prepare('SELECT qty FROM stock WHERE sku = ?1').bind(it.sku).first();
      const left = Math.max(0, row ? row.qty : 0);
      const v = cat.bySku.get(it.sku);
      return json({ error: left ? `Only ${left} of ${v.name}, ${v.size} left. Please lower the quantity in your cart.` : `${v.name}, ${v.size} just sold out. Please remove it from your cart.`, sku: it.sku, left }, 409, h);
    }
    taken.push(it);
  }

  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO reservations (id, status, created_at, visitor) VALUES (?1, 'pending', ?2, ?3)").bind(id, t, visitor),
    ...items.map((it) => env.DB.prepare('INSERT INTO reservation_items (reservation_id, sku, qty) VALUES (?1, ?2, ?3)').bind(id, it.sku, it.qty)),
  ]);

  const site = siteUrl(env);
  const rates = String(env.SHIPPING_RATES || '').split(',').map((s) => s.trim()).filter(Boolean);
  let session;
  try {
    session = await stripe(env, 'POST', 'checkout/sessions', {
      mode: 'payment',
      line_items: lineItems(cat, items),
      success_url: `${site}/thanks/`,
      cancel_url: `${site}/cart/`,
      expires_at: Math.floor(Date.now() / 1000) + HOLD_SECONDS,
      metadata: { reservation: id },
      payment_intent_data: { metadata: { reservation: id } },
      shipping_address_collection: { allowed_countries: ['US'] },
      shipping_options: rates.length ? rates.map((r) => ({ shipping_rate: r })) : undefined,
      phone_number_collection: { enabled: true },
      automatic_tax: env.AUTOMATIC_TAX === 'true' ? { enabled: true } : undefined,
    });
  } catch (e) {
    console.error(e.message);
    await env.DB.batch(releaseStatements(env, id, now()));
    return json({ error: 'Checkout is unavailable right now. Please try again in a minute, or email us your order.' }, 502, h);
  }
  await env.DB.prepare('UPDATE reservations SET session_id = ?2 WHERE id = ?1').bind(id, session.id).run();
  return json({ url: session.url }, 200, h);
}

// Puts a pending hold back on the shelf. Safe to run twice: the second time changes nothing.
function releaseStatements(env, id, t) {
  return [
    env.DB.prepare(`UPDATE stock SET qty = qty + (SELECT ri.qty FROM reservation_items ri WHERE ri.reservation_id = ?1 AND ri.sku = stock.sku), updated_at = ?2
      WHERE sku IN (SELECT sku FROM reservation_items WHERE reservation_id = ?1)
        AND EXISTS (SELECT 1 FROM reservations WHERE id = ?1 AND status = 'pending')`).bind(id, t),
    env.DB.prepare("UPDATE reservations SET status = 'released', closed_at = ?2 WHERE id = ?1 AND status = 'pending'").bind(id, t),
  ];
}

// Turns a hold into a sale. If the hold had already been released (very rare: a payment that
// arrived after its checkout expired), the pieces are taken off the shelf again.
function paidStatements(env, id, t, session) {
  const email = session.customer_details && session.customer_details.email || null;
  return [
    env.DB.prepare(`UPDATE stock SET qty = qty - (SELECT ri.qty FROM reservation_items ri WHERE ri.reservation_id = ?1 AND ri.sku = stock.sku), updated_at = ?2
      WHERE sku IN (SELECT sku FROM reservation_items WHERE reservation_id = ?1)
        AND EXISTS (SELECT 1 FROM reservations WHERE id = ?1 AND status = 'released')`).bind(id, t),
    env.DB.prepare(`INSERT INTO ledger (at, sku, delta, reason, ref, who)
      SELECT ?2, sku, -qty, 'sold online', ?3, ?4 FROM reservation_items
      WHERE reservation_id = ?1 AND EXISTS (SELECT 1 FROM reservations WHERE id = ?1 AND status IN ('pending', 'released'))`).bind(id, t, session.id, email),
    env.DB.prepare("UPDATE reservations SET status = 'paid', closed_at = ?2, session_id = ?3, email = ?4, amount_total = ?5 WHERE id = ?1 AND status IN ('pending', 'released')")
      .bind(id, t, session.id, email, session.amount_total ?? null),
  ];
}

// ---------- Stripe webhook ----------

export async function verifyStripeSignature(payload, header, secret, toleranceSeconds = 300) {
  if (!header || !secret) return false;
  let t = null;
  const sigs = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = Number(v);
    if (k === 'v1' && v) sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return sigs.some((s) => timingSafeEqual(s, hex));
}

async function webhookRoute(request, env) {
  const payload = await request.text();
  if (!(await verifyStripeSignature(payload, request.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET))) return json({ error: 'Bad signature' }, 400);
  const event = JSON.parse(payload);
  const seen = await env.DB.prepare('SELECT 1 AS x FROM stripe_events WHERE id = ?1').bind(event.id).first();
  if (seen) return json({ received: true, duplicate: true });

  const session = event.data && event.data.object || {};
  const id = session.metadata && session.metadata.reservation;
  const t = now();
  let statements = [];
  if (id) {
    const paid = session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (event.type === 'checkout.session.completed' && paid) statements = paidStatements(env, id, t, session);
    else if (event.type === 'checkout.session.async_payment_succeeded') statements = paidStatements(env, id, t, session);
    else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') statements = releaseStatements(env, id, t);
  }
  await env.DB.batch([...statements, env.DB.prepare('INSERT OR IGNORE INTO stripe_events (id, type, at) VALUES (?1, ?2, ?3)').bind(event.id, event.type, t)]);
  return json({ received: true });
}

// Holds older than an hour should have been settled by Stripe's messages. If one was missed,
// ask Stripe directly.
export async function sweepHolds(env) {
  const cutoff = new Date(Date.now() - 2 * HOLD_SECONDS * 1000).toISOString();
  const { results } = await env.DB.prepare("SELECT id, session_id FROM reservations WHERE status = 'pending' AND created_at < ?1 LIMIT 25").bind(cutoff).all();
  for (const r of results) {
    const t = now();
    if (!r.session_id) { await env.DB.batch(releaseStatements(env, r.id, t)); continue; }
    try {
      const s = await stripe(env, 'GET', `checkout/sessions/${encodeURIComponent(r.session_id)}`);
      if (s.status === 'expired') await env.DB.batch(releaseStatements(env, r.id, t));
      else if (s.status === 'complete' && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')) await env.DB.batch(paidStatements(env, r.id, t, s));
    } catch (e) { console.error(e.message); }
  }
}

// ---------- admin ----------

const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const b64urlJSON = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
let certCache = { at: 0, keys: [] };

// Returns the signed-in person's email when the request carries a valid Cloudflare Access token
// for this app, and null otherwise. Without Access settings the admin pages stay locked.
export async function accessUser(request, env) {
  const team = String(env.ACCESS_TEAM_DOMAIN || '').replace(/\/$/, '').replace(/^(?!https:\/\/)/, 'https://');
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  let header, claims;
  try { header = b64urlJSON(h); claims = b64urlJSON(p); } catch { return null; }
  if (header.alg !== 'RS256') return null;
  if (Date.now() - certCache.at > 3600_000 || !certCache.keys.some((k) => k.kid === header.kid)) {
    const res = await fetch(`${team}/cdn-cgi/access/certs`);
    if (!res.ok) return null;
    certCache = { at: Date.now(), keys: (await res.json()).keys || [] };
  }
  const jwk = certCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (claims.iss !== team) return null;
  if (!claims.exp || claims.exp * 1000 < Date.now()) return null;
  return claims.email || null;
}

const adminHeaders = { 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };

async function adminState(request, env) {
  const user = await accessUser(request, env);
  if (!user) return json({ error: 'Please sign in.' }, 403, adminHeaders);
  const cat = await loadCatalog(env);
  await seed(env, cat, true);
  const [stock, held, ledger, orders] = await Promise.all([
    env.DB.prepare('SELECT sku, qty, updated_at FROM stock').all(),
    env.DB.prepare("SELECT ri.sku, SUM(ri.qty) AS qty FROM reservation_items ri JOIN reservations r ON r.id = ri.reservation_id WHERE r.status = 'pending' GROUP BY ri.sku").all(),
    env.DB.prepare('SELECT at, sku, delta, reason, ref, who FROM ledger ORDER BY id DESC LIMIT 40').all(),
    env.DB.prepare(`SELECT r.closed_at AS at, r.email, r.amount_total, r.session_id, GROUP_CONCAT(ri.qty || ' × ' || ri.sku, ', ') AS items
      FROM reservations r JOIN reservation_items ri ON ri.reservation_id = r.id WHERE r.status = 'paid' GROUP BY r.id ORDER BY r.closed_at DESC LIMIT 20`).all(),
  ]);
  const heldBy = Object.fromEntries(held.results.map((r) => [r.sku, r.qty]));
  const rows = stock.results.map((r) => {
    const v = cat.bySku.get(r.sku);
    return { sku: r.sku, name: v ? v.name : '(no longer on the site)', size: v ? v.size : '', url: v ? v.url : null, qty: r.qty, held: heldBy[r.sku] || 0, updated: r.updated_at };
  }).sort((a, b) => (a.name + a.size).localeCompare(b.name + b.size, 'en', { numeric: true }));
  return json({ user, rows, ledger: ledger.results, orders: orders.results, live: /^sk_live_|^rk_live_/.test(env.STRIPE_SECRET_KEY || '') }, 200, adminHeaders);
}

async function adminAdjust(request, env) {
  const user = await accessUser(request, env);
  if (!user) return json({ error: 'Please sign in.' }, 403, adminHeaders);
  // Only this page may change counts (a JSON request from its own address).
  if (request.headers.get('origin') !== new URL(request.url).origin || !String(request.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'Refused.' }, 403, adminHeaders);
  const b = await request.json().catch(() => null);
  const qty = Number(b && b.qty);
  const note = String(b && b.note || '').slice(0, 200);
  if (!b || typeof b.sku !== 'string' || !Number.isInteger(qty)) return json({ error: 'Enter a whole number.' }, 400, adminHeaders);
  const row = await env.DB.prepare('SELECT qty FROM stock WHERE sku = ?1').bind(b.sku).first();
  if (!row) return json({ error: 'Unknown SKU.' }, 404, adminHeaders);
  const t = now();
  if (b.mode === 'add') {
    if (qty === 0 || Math.abs(qty) > 100000) return json({ error: 'Enter how many pieces to add (or a negative number to take away).' }, 400, adminHeaders);
    await env.DB.batch([
      env.DB.prepare('UPDATE stock SET qty = qty + ?2, updated_at = ?3 WHERE sku = ?1').bind(b.sku, qty, t),
      env.DB.prepare('INSERT INTO ledger (at, sku, delta, reason, who) VALUES (?1, ?2, ?3, ?4, ?5)').bind(t, b.sku, qty, note || (qty > 0 ? 'stock added' : 'stock removed'), user),
    ]);
  } else if (b.mode === 'set') {
    if (qty < 0 || qty > 100000) return json({ error: 'A count can be 0 or more.' }, 400, adminHeaders);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO ledger (at, sku, delta, reason, who) SELECT ?1, sku, ?3 - qty, ?4, ?5 FROM stock WHERE sku = ?2 AND qty <> ?3').bind(t, b.sku, qty, note || 'count corrected', user),
      env.DB.prepare('UPDATE stock SET qty = ?2, updated_at = ?3 WHERE sku = ?1').bind(b.sku, qty, t),
    ]);
  } else return json({ error: 'Unknown change.' }, 400, adminHeaders);
  const after = await env.DB.prepare('SELECT qty FROM stock WHERE sku = ?1').bind(b.sku).first();
  return json({ sku: b.sku, qty: after.qty }, 200, adminHeaders);
}

async function adminPage(request, env) {
  const user = await accessUser(request, env);
  const locked = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shop admin</title>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h1>Shop admin is locked</h1>
<p>${env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD ? 'Please sign in through the shop’s Cloudflare Access login.' : 'Cloudflare Access is not set up yet, so this page stays shut. See worker/README.md, step 7.'}</p></body>`;
  if (!user) return new Response(locked, { status: 403, headers: { 'content-type': 'text/html; charset=utf-8', ...adminHeaders } });
  return new Response(ADMIN_HTML.replace('__SITE__', siteUrl(env)), { headers: { 'content-type': 'text/html; charset=utf-8', ...adminHeaders } });
}

const ADMIN_HTML = `<!doctype html>
<html lang="en-US"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Stock | Backyard Foundry Supplies</title>
<link rel="stylesheet" href="__SITE__/styles.css">
<style>
main{max-width:72rem;margin:0 auto;padding:1.5rem 1rem 4rem}
table{width:100%;border-collapse:collapse}td,th{padding:.45rem .5rem;border-bottom:1px solid var(--line,#ccc);text-align:left;vertical-align:middle}
td.n{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
form.row{display:flex;gap:.35rem;align-items:center;flex-wrap:wrap}form.row input[type=number]{width:5.5rem}form.row input[type=text]{width:9rem}
.msg{min-height:1.5em}.low{color:#9b2c1f;font-weight:600}.who{color:var(--muted,#666);font-size:.9rem}
.table-wrap{overflow-x:auto}
@media (max-width:48rem){td.hide,th.hide{display:none}}
</style></head>
<body>
<header class="site"><a class="brand" href="__SITE__/"><img src="__SITE__/logo-on-dark.svg" alt="Backyard Foundry Supplies" height="48" class="logo"></a></header>
<main>
<h1>Stock</h1>
<p class="who" id="who"></p>
<p>“On the shelf” is what buyers can order now. “In checkout” is held for someone who is paying; it comes back on its own if they don’t finish within half an hour. Sales lower the count automatically.</p>
<p><strong>Received stock?</strong> Type how many pieces arrived and press Add. <strong>Counted the shelf?</strong> Type the real count and press Set. A note is optional.</p>
<p class="msg" id="msg" role="status"></p>
<div class="table-wrap"><table><thead><tr><th>Product and size</th><th class="n">On the shelf</th><th class="n hide">In checkout</th><th>Change</th></tr></thead><tbody id="rows"><tr><td colspan="4">Loading…</td></tr></tbody></table></div>
<h2>Recent orders</h2><div class="table-wrap"><table><thead><tr><th>When</th><th>Items</th><th class="n">Total</th><th class="hide">Buyer</th></tr></thead><tbody id="orders"></tbody></table></div>
<h2>Recent changes</h2><div class="table-wrap"><table><thead><tr><th>When</th><th>SKU</th><th class="n">Change</th><th>Why</th><th class="hide">Who</th></tr></thead><tbody id="ledger"></tbody></table></div>
</main>
<script>
var esc=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};
var when=function(s){return s?new Date(s).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}):''};
function load(){fetch('/admin/api/state',{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(d){
 if(d.error){document.getElementById('msg').textContent=d.error;return}
 document.getElementById('who').textContent='Signed in as '+d.user+'. Payments: '+(d.live?'live':'test mode')+'.';
 document.getElementById('rows').innerHTML=d.rows.map(function(r){return '<tr><td>'+(r.url?'<a href="'+esc(r.url)+'">':'')+esc(r.name)+', '+esc(r.size)+(r.url?'</a>':'')+'<br><span class="who">'+esc(r.sku)+'</span></td>'+
  '<td class="n'+(r.qty<10?' low':'')+'">'+r.qty+'</td><td class="n hide">'+(r.held||'')+'</td>'+
  '<td><form class="row" data-sku="'+esc(r.sku)+'"><input type="number" name="qty" step="1" aria-label="Pieces" required><input type="text" name="note" placeholder="Note (optional)" aria-label="Note" maxlength="200">'+
  '<button class="button" name="mode" value="add">Add</button><button class="button secondary" name="mode" value="set">Set</button></form></td></tr>'}).join('');
 document.getElementById('orders').innerHTML=d.orders.map(function(o){return '<tr><td>'+esc(when(o.at))+'</td><td>'+esc(o.items)+'</td><td class="n">'+(o.amount_total!=null?'$'+(o.amount_total/100).toFixed(2):'')+'</td><td class="hide">'+esc(o.email)+'</td></tr>'}).join('')||'<tr><td colspan="4">No online orders yet.</td></tr>';
 document.getElementById('ledger').innerHTML=d.ledger.map(function(l){return '<tr><td>'+esc(when(l.at))+'</td><td>'+esc(l.sku)+'</td><td class="n">'+(l.delta>0?'+':'')+l.delta+'</td><td>'+esc(l.reason)+'</td><td class="hide">'+esc(l.who)+'</td></tr>'}).join('');
})}
document.addEventListener('submit',function(e){var f=e.target;if(!f.dataset.sku)return;e.preventDefault();
 var mode=e.submitter&&e.submitter.value||'add',qty=Number(f.qty.value),msg=document.getElementById('msg');
 if(mode==='set'&&!confirm('Set '+f.dataset.sku+' to exactly '+qty+' pieces?'))return;
 fetch('/admin/api/adjust',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({sku:f.dataset.sku,mode:mode,qty:qty,note:f.note.value})})
 .then(function(r){return r.json()}).then(function(d){msg.textContent=d.error||(d.sku+' now has '+d.qty+' on the shelf.');load()});});
load();
</script></body></html>`;
