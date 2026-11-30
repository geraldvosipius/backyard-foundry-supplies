// Bundles dist/ into one self-contained HTML file (CSS, fonts and logos inlined, hash navigation)
// that opens straight from a download. Run after the build:
//   node scripts/preview-file.mjs dist preview.html
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
const DIST = process.argv[2], OUT = process.argv[3];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const pages = walk(DIST).filter((f) => f.endsWith('index.html')).map((f) => ({ path: '/' + relative(DIST, f).replace(/index\.html$/, ''), html: readFileSync(f, 'utf8') }))
  .filter((p) => !p.html.includes('http-equiv="refresh"'));
pages.sort((a, b) => a.path.localeCompare(b.path));
const css = readFileSync(join(DIST, 'styles.css'), 'utf8').replace(/url\(\/fonts\/([^)]+)\)/g, (m, f) => `url(data:font/woff2;base64,${readFileSync(join(DIST, 'fonts', f)).toString('base64')})`);
const svg = (f) => 'data:image/svg+xml;base64,' + readFileSync(join(DIST, f)).toString('base64');
const logo = 'data:image/svg+xml;base64,' + readFileSync(join(DIST, 'logo.svg')).toString('base64');
const fav = 'data:image/svg+xml;base64,' + readFileSync(join(DIST, 'favicon.svg')).toString('base64');
const fix = (h) => h.replace(/href="\/([^"]*\/)?(\?[^"]*)?"/g, (m, p, q) => `href="#/${p ?? ''}${(q ?? '').replace(/&amp;/g, '&')}"`).replace(/src="\/([\w-]+\.svg)"/g, (m, f) => `src="${svg(f)}"`);
const home = pages.find((p) => p.path === '/').html;
const header = fix(home.match(/<header class="site">[\s\S]*?<\/header>/)[0]);
const footer = fix(home.match(/<footer class="site">[\s\S]*?<\/footer>/)[0]);
const sections = pages.map((p) => {
  const main = p.html.match(/<main id="main">([\s\S]*?)<\/main>/)[1];
  const title = p.html.match(/<title>([^<]*)<\/title>/)[1];
  return `<section data-path="${p.path}" data-title="${title}" hidden>${fix(main)}</section>`;
}).join('\n');
writeFileSync(OUT, `<!doctype html>
<html lang="en-US"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Backyard Foundry Supplies (preview)</title><link rel="icon" href="${fav}">
<style>${css}
.preview-note{background:var(--panel);border-bottom:1px solid var(--line);font-size:.85rem;color:var(--muted);text-align:center;padding:.4rem 1rem}</style></head>
<body>
<div class="preview-note">Offline preview of backyardfoundrysupplies.com: ${pages.length} pages in one file.</div>
${header}
<main id="main">${sections}</main>
${footer}
<script>${readFileSync(join(DIST, 'cart.js'), 'utf8')}</script>
<script>
function show(){var h=(location.hash||'#/').slice(1),i=h.indexOf('?'),p=i<0?h:h.slice(0,i),q=i<0?'':h.slice(i);var found=false;document.querySelectorAll('main>section').forEach(function(s){var on=s.dataset.path===p;s.hidden=!on;if(on){found=true;document.title=s.dataset.title;}});if(!found){location.hash='#/';return;}window.scrollTo(0,0);dispatchEvent(new Event('bfs-cart-refresh'));if(window.bfsHighlightSize)bfsHighlightSize(q);}
addEventListener('hashchange',show);show();
</script></body></html>`);
console.log(pages.length, 'pages');
