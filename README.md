# Backyard Foundry Supplies: catalog site

A fast, static store catalog built to be found by search engines and AI agents. No database and no server code: Node 18+ turns a few JSON files and a folder of photos into plain HTML you can host anywhere for free. The one optional package, `sharp`, resizes photos (`npm install` once).

## Everyday use

```
node build.mjs                                   # build dist/
node scripts/check.mjs                           # check titles, links, JSON-LD, sitemap
node scripts/serve.mjs                           # preview at http://localhost:8080
SITE_URL=https://your.domain node build.mjs      # build for the real domain
```

## Photos, payments, logo

- **Photos:** see [images/README.md](images/README.md). Each photo becomes responsive WebP plus a 1200px JPEG, with width and height set so pages don't jump while loading, alt text required, and schema.org `ImageObject` and social-card tags added.
- **Payments:** give a priced size a `"buyUrl"` (for example a Stripe Payment Link) and its page shows a **Buy now** button. Sizes without one keep the email enquiry button. The build refuses a `buyUrl` without a `price`, so the price on the page always matches.
- **Logo:** drop the file in `src/` and set `"logo": { "file": "logo.svg", "height": 48 }` in `data/site.json`. Until then the header shows the shop name as text. The current logo is `src/logo.svg` (Crucible O, set in Barlow Condensed and converted to outlines). Its one-color masters are in `/logo/final/`.
- **Look ("Cast Plate"):** black header and footer bands with the reversed logo (`src/logo-on-dark.svg`, set as `logo.headerFile` in `data/site.json`; the dark-ink `logo.svg` stays the main logo for search engines), uppercase Barlow Condensed headings, Barlow body text, IBM Plex Mono for sizes and SKUs. The fonts are self-hosted in `src/fonts/` (SIL Open Font License), and the styles are in the "Cast Plate" section at the end of `src/styles.css`.
- **Colors:** cream and black, with one accent ("pop") used only on the logo flame, under buttons, and when you hover over, press, or tab to something. To change it, edit the `pop:start` and `popdark:start` blocks at the top of `src/styles.css`, and the flame color in `src/logo.svg` and `src/favicon.svg`.

## Hosting on GitHub Pages

`.github/workflows/deploy.yml` builds, checks and publishes the site on every push to `main`. In the repository, set **Settings → Pages → Source** to **GitHub Actions**. For a custom domain, add it under Settings → Pages and set an Actions variable `SITE_URL` to `https://your.domain`. Free GitHub accounts can only publish Pages from a public repository; that's fine here, since nothing in it is secret.

## Inventory and Stripe

- **Stock counts live in `data/products/*.json` (`stock`).** That file is the one source of truth. After a sale, run `node scripts/sold.mjs <SKU> <quantity>`, edit the number on github.com, or ask Claude. The site redeploys in about a minute. At 0 the size shows "Out of stock" and hides its Buy buttons. Under 10 it hides the 10-pack button.
- **Stripe Payment Links:** `scripts/stripe-links.mjs` makes a Product, an "each" price and a 10-pack price, plus two Payment Links, for every priced size. It writes `buyUrl` and `buyUrlMulti` into the data. Run it yourself with your own key, test mode first. The key is read from the environment and never saved.

## Adding things

Everything lives in `data/`:

- `site.json`: shop name, domain, email, currency, reseller notice.
- `categories.json`: each category lists the **attributes** its products may use (key, label, unit). That list drives the spec tables, the schema.org `additionalProperty` values and the build's data checks. A new kind of supply (crucibles, flux, filters, ladles…) is a new category entry with its own attributes, and `parent` lets you nest categories later.
- `products/<id>.json`: one file per product family. Shared attributes go in `common`, and each size or shape is an entry in `variants` with its own SKU, manufacturer code, attributes, pack, price and availability.

To add a size, copy a variant block and change it. To add a product, copy a product file. The build stops with a clear message if a SKU repeats, a category is unknown, or a variant uses an attribute its category doesn't define.

Prices are `null` until you set them. A null price shows "Price on request" and emits no schema.org Offer, so the site never publishes a made-up price. Set a number (e.g. `"price": 189.00`, per pack) and the Offer appears automatically, which is what Google needs for price-rich results.

## What the build makes

| Output | For |
|---|---|
| `/`, `/c/<category>/`, `/p/<product>/`, `/p/<product>/<size>/` | People and search engines. Every size has its own page and URL, so "3.5 x 12 riser sleeve" can match a page exactly. |
| JSON-LD on every page | `Organization`, `WebSite`, `BreadcrumbList`, `CollectionPage`, `ProductGroup` + `hasVariant` `Product`s with `sku`, `mpn`, size, material, `additionalProperty`, and `Offer` when priced. |
| `/catalog.json` | AI agents and scripts: the whole catalog, including safety statements. |
| `/llms.txt`, `/llms-full.txt` | AI agents: a map of the site and the full catalog as Markdown. |
| `/sitemap.xml`, `/robots.txt` | Crawlers. robots.txt welcomes everyone, including AI crawlers. |
| `/safety/` | Hazard and precaution statements for every product, plus SDS links. |
| `/feeds/google-merchant.xml` | Google Merchant Center, for free listings in Google Shopping. Includes every size that has a price and a photo. |

## Trademarks

We describe ourselves as an independent reseller everywhere (footer, product pages, About, llms.txt, catalog.json). Use brand names only as plain text to identify the genuine product. Don't use manufacturer logos or photos of their branded artwork, and don't add phrases like "official" or "authorized" unless you have a written agreement.

## Still to do

- Real domain and email in `data/site.json`.
- Prices, and confirm that "3.5 × 12.0" means 3.5 in diameter × 12 in height.
- Product photos (see images/README.md).
- Payment links, once a payment provider is chosen.
- SDS links: put the PDF in `src/` (e.g. `src/sds-kalmin-77.pdf`) and set `"sdsUrl": "/sds-kalmin-77.pdf"`.
- The rest of your sizes and shapes.
