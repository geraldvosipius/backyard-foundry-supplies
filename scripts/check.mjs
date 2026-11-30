// Checks dist/: every page has a title, description, canonical and one h1; JSON-LD parses;
// internal links resolve; every sitemap URL exists. Exits non-zero on any problem.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(DIST).filter((f) => f.endsWith('.html'));
const problems = [];
const BASE = new URL((readFileSync(join(DIST, 'robots.txt'), 'utf8').match(/Sitemap: (.*)\/sitemap\.xml/) ?? [])[1] + '/').pathname.replace(/\/$/, '');
const resolves = (href) => { const p = href.split('#')[0].split('?')[0].replace(new RegExp('^' + BASE + '(?=/)'), ''); const f = join(DIST, p); return existsSync(p.endsWith('/') ? join(f, 'index.html') : f); };
for (const f of files) {
  const html = readFileSync(f, 'utf8'); const name = '/' + relative(DIST, f);
  if (html.includes('http-equiv="refresh"')) continue; // redirect stubs for old addresses
  if (!/<title>[^<]{10,}<\/title>/.test(html)) problems.push(`${name}: missing or short <title>`);
  if (!/<meta name="description" content="[^"]{30,}"/.test(html)) problems.push(`${name}: missing or short meta description`);
  if (!/<link rel="canonical"/.test(html)) problems.push(`${name}: no canonical`);
  if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) problems.push(`${name}: should have exactly one h1`);
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch (e) { problems.push(`${name}: JSON-LD does not parse: ${e.message}`); }
  }
  for (const m of html.matchAll(/href="(\/[^"]*)"/g)) if (!resolves(m[1])) problems.push(`${name}: broken link ${m[1]}`);
}
const sitemap = readFileSync(join(DIST, 'sitemap.xml'), 'utf8');
const base = (readFileSync(join(DIST, 'robots.txt'), 'utf8').match(/Sitemap: (.*)\/sitemap\.xml/) ?? [])[1];
for (const m of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) if (!resolves(m[1].replace(base, ''))) problems.push(`sitemap: ${m[1]} has no page`);
JSON.parse(readFileSync(join(DIST, 'catalog.json'), 'utf8'));
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`OK: ${files.length} HTML files, links, JSON-LD, sitemap and catalog.json all check out.`);
