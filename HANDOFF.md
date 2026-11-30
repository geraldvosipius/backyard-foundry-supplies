# Backyard Foundry Supplies: handoff

_Status as of 30 November 2026. Written so that a new person or AI agent can pick up the work without the earlier conversation._

**YOU** marks steps that need the owner's accounts or decisions. **Agent** marks steps an agent can do in this repository.

## 1. What we're building

This is an online shop for foundry consumables at **https://backyardfoundrysupplies.com**. It starts with riser sleeves and pouring bushings from storeroom surplus, and alloys sold by the pound come later. The About page says the shop comes "from the team at Augustine Solar" (https://augustine.solar/).

**Guiding preferences:**
- **Simple.** The site is plain static files, free hosting, and as few moving parts and accounts as possible. Ask before choosing any paid service.
- **Easy to find.** Search engines and AI agents should find it from day one. That means schema.org data on every page, plus `catalog.json`, `llms.txt`, `llms-full.txt`, a sitemap, a robots.txt that welcomes AI crawlers, and a Google Merchant feed.
- **A calm look called "Cast Plate".** Cream and black with a single brass accent (`--pop`), black header and footer bands, and uppercase Barlow Condensed headings like workshop signage. The body text is Barlow, and sizes and SKUs use IBM Plex Mono. The fonts are self-hosted. The logo is the "Crucible O": the O in FOUNDRY is a crucible with a flame.
- **Quiet, honest wording.** The reseller statement appears once, on About. Product pages carry only a small line naming the trademark owner. There are no manufacturer logos, and nothing implies Foseco affiliation. Never publish an invented fact or price. Condition is described as "New old stock".
- **Light layout.** Home and category pages list products as plain links. Each product page shows About first, then one size dropdown, a quantity field and an Add to cart button. There are no per-size boxes and no size tables. The owner removed those on purpose.
- **Safety wording.** Don't offer safety data sheets (SDS) the shop doesn't have. Each product gets a short "Handling" note instead: avoid breathing the dust, and wear a respirator, gloves and eye protection.

## 2. What's done

### The site
- **Builder.** The site is a zero-dependency Node static builder. `node build.mjs` writes to `dist/`, and `node scripts/check.mjs` checks titles, links, JSON-LD and the sitemap. `sharp` is optional and only resizes photos.
- **Hosting.** It runs on GitHub Pages through `.github/workflows/deploy.yml`, which deploys on every push to `main` and every 6 hours. The 6-hourly run refreshes the published stock counts once the shop service is live.
- **Pages:**
  - the home page
  - category pages `/c/<category>/`
  - product pages `/p/<product>/`, where `?size=<slug>` preselects a size
  - `/cart/`
  - `/thanks/`, which empties the cart after payment
  - `/about/`
  - Old per-size URLs `/p/<product>/<size>/` redirect to the product page with that size chosen.
- **Data:**
  - `data/site.json`: name, URL, email, currency, the 10-pack rule, the team credit and the condition note.
  - `data/categories.json`: the allowed attributes for each category.
  - `data/products/<id>.json`: one file per product line, with `variants` for the sizes (SKU, manufacturer code, attributes, pack, price, stock).
- **Catalog.** 9 product lines, 30 sizes and 3,758 pieces, entered from the owner's inventory PDF. Internal pallet IDs and supplier names are deliberately kept off the site.
- **Pricing (approved "for now").** Every price is per piece, and every full 10 of the same size is 5% off (`site.multiPack`). There are no lot, case or "make an offer" options. The reasoning is in `/mnt/project-files/pricing/pricing-recommendation.md` (project files, not the repo).
- **Condition wording.** "New old stock: new and unused, from storeroom surplus, kept indoors and dry. Some cartons carry light shelf dust or storage wear…" The schema.org condition stays `NewCondition`.
- **Cart** (`src/cart.js`). The cart is kept in the browser. It shows an order summary with items, 10-pack savings, shipping and sales-tax lines, and the total. The header shows a cart icon with a count badge. Until checkout is live, "Send this order by email" opens an email with the order filled in.
- **Offline preview.** `node scripts/preview-file.mjs dist preview.html` bundles the whole site into one HTML file.

### The shop service (built and tested, not deployed)
`worker/` is a Cloudflare Worker with a D1 database, all on free plans:
- **`/checkout`** creates a Stripe Checkout session. Prices are read from the site's `catalog.json`, never from the browser. The pieces are held for 31 minutes, so two buyers can't both get the last piece.
- **`/stripe-webhook`** handles Stripe's messages. When a checkout is paid, the hold becomes a sale and stock goes down. When it expires, the pieces go back on the shelf. An hourly sweep catches anything Stripe didn't report.
- **`/stock`** returns live counts. Product pages and the cart read them, and sold-out sizes are greyed out.
- **`/admin`** is the stock page. The team adds stock and corrects counts there, and it lists recent orders and every change with who made it. Cloudflare Access (email login) guards it, and the code checks the login too, so the page stays locked until Access is set up.
- **Tests.** `node worker/test/run.mjs` runs 12 offline tests. It also passed a dry run with `wrangler deploy --dry-run` and a local run in Cloudflare's runtime against the site.
- **Setup steps** are in `worker/README.md`, and the same text is in `/mnt/project-files/stripe-and-inventory/plan.md`.

## 3. Where things stand

| Item | State |
|---|---|
| Domain DNS | Registered today at Namecheap and pointed at GitHub Pages. GitHub reported "InvalidDNSError" while DNS was still propagating. Re-check **Settings → Pages → Custom domain**, then tick **Enforce HTTPS**. |
| Contact email | Still the placeholder `hello@example.com` in `data/site.json`. It shows in the footer, on mailto links and in the email-order button. |
| Stripe | No account yet. Decide who the seller of record is (Augustine Solar or a separate business). |
| Cloudflare | No account yet. The Worker isn't deployed, so the cart still sends orders by email. |
| Sales tax | Undecided. Michigan charges 6%, and many foundry buyers are exempt (resale or industrial processing). The options are Stripe Tax or a manual rate. Check with an accountant. |
| Shipping | No rates yet. Weigh and measure one carton of each size, then create Stripe shipping rates. |
| Safety data sheets | Requested by email from Weaver Materiel (the Foseco distributor), Thermotec, Joy-Mark and ASK Chemicals. The site no longer offers SDS, so this is for the shop's own records and for buyers who ask. |
| Inventory questions | 1) What the size numbers mean. For example, is 4.0 × 2.0 × 6 top × neck × height, and is 5.5 × 6.5 × 12 inside × outside × height? Only the tube sizes are broken out as diameter × height. 2) Possible duplicate: a KALMIN "Round Neck Down 3.5 × 12.0" line of 40 pieces was left off as a likely duplicate of the 3.5 × 12 tube. 3) Possible typos: ExoChem "5.5x12.0.5" was read as 5.5 × 12 × 0.5, and KALMIN neck-down "6x10" has only two numbers. |
| Photos | None yet. Product pages show a proportional drawing or "Photo coming soon". The Google Merchant feed lists only sizes that have a price and a photo. |
| Alloys by the pound | Planned, not created. The builder already supports a per-pound price (`priceUnit`). Add a category and products when the owner is ready. |
| Logo | The Crucible O is live. The owner called an earlier round "generic", and the logo work restarted at round 3. Treat it as open to refinement. |

## 4. Next steps, in priority order

1. **YOU:** confirm the custom domain works under GitHub **Settings → Pages**, then tick **Enforce HTTPS**.
2. **YOU → Agent:** choose the real contact email. Agent: set `email` in `data/site.json`, then build, check and push.
3. **YOU:** create the Stripe account and the free Cloudflare account. **YOU + Agent:** follow `worker/README.md` steps 2 to 8. These cover `wrangler login`, `d1 create` and `d1 execute --file=schema.sql`, `wrangler secret put STRIPE_SECRET_KEY` (test key first, typed into your own terminal and never into chat or a file), `wrangler deploy`, the Stripe webhook, and Cloudflare Access for `/admin`.
4. **Agent:** when the owner sends the service address (`https://bfs-shop.<name>.workers.dev`), set `"checkout": { "endpoint": "<address>" }` in `data/site.json`. Then build, check and push. The cart switches to "Check out", and product pages show live stock.
5. **YOU:** decide shipping rates and sales tax. **Agent:** put the `shr_…` ids in `SHIPPING_RATES` and set `AUTOMATIC_TAX` in `worker/wrangler.toml`, then redeploy.
6. **YOU:** place a test order with the card 4242 4242 4242 4242, and check the count drops on the product page and at `/admin`. Then switch to the live key and live webhook (`worker/README.md`, step 11).
7. **YOU:** answer the inventory questions in section 3. **Agent:** fix the size data in `data/products/*.json`.
8. **YOU:** take photos. **Agent:** add them by following `images/README.md`. Then set up Google Merchant Center with `/feeds/google-merchant.xml`.
9. Later: alloys by the pound, and Google Search Console with a sitemap submission.

**Everyday commands:**
```
npm install                      # once; only installs the optional photo resizer
node build.mjs                   # build dist/
node scripts/check.mjs           # check the build
node scripts/serve.mjs           # preview at http://localhost:8080
node worker/test/run.mjs         # test the shop service
node scripts/preview-file.mjs dist preview.html   # one-file offline preview
```
Once the shop service is live, stock changes go through `/admin`, not the product files. Before that, `node scripts/sold.mjs <SKU> <qty>` lowers a count in the data.

## 5. Moving the code to a new GitHub home

The code is at `github.com/geraldvosipius/backyard-foundry-supplies` (public, MIT licence). There are two ways to move it.

**A. Transfer ownership (recommended).** This keeps the history, issues, stars and settings, and GitHub redirects the old address.
1. Create the new account or organization. If it's an organization, you need permission to create repositories there.
2. In the current repository, go to **Settings → General → Danger Zone → Transfer ownership**, and enter the new owner and the repository name.
3. If the new owner is a person, they accept the email invitation.

**B. Fresh repository with the history.**
1. Create an empty repository under the new owner, without a README or licence.
2. Push everything to it:
   ```
   git clone --mirror https://github.com/geraldvosipius/backyard-foundry-supplies.git
   cd backyard-foundry-supplies.git
   git push --mirror https://github.com/<new-owner>/<repo>.git
   ```
3. Archive or delete the old repository once the new one is live.

**After either move:**
1. Go to **Settings → Pages** in the new repository and set **Source: GitHub Actions**. A Pages site needs a public repository unless the account has a paid plan.
2. **Custom domain.** Remove `backyardfoundrysupplies.com` from the old repository's Pages settings first, because a domain can be attached to only one Pages site. Then add it to the new one and tick **Enforce HTTPS** once it's offered. Optionally, verify the domain in the new account under **Settings → Pages → Verified domains**.
3. **DNS at Namecheap.** The four `A` records for the bare domain (185.199.108.153, 185.199.109.153, 185.199.110.153 and 185.199.111.153) stay the same. Change the `www` CNAME to `<new-owner>.github.io`.
4. In the new repository, re-create any Actions variables (for example `SITE_URL`, if one was set), then run the "Deploy site" workflow once by hand.
5. Update the repository URL in `README.md` and in this file. The Cloudflare Worker doesn't care where the code lives. Its `SITE_URL` is the domain, so nothing changes there.

## 6. Where everything is

- **Repository:** this folder. The site code is `build.mjs`, `src/`, `data/` and `scripts/`. The shop service is `worker/`.
- **Project files** (outside the repo):
  - `/mnt/project-files/backyard-foundry-preview.html`: the one-file preview
  - `/mnt/project-files/stripe-and-inventory/plan.md`: the setup steps
  - `/mnt/project-files/pricing/pricing-recommendation.md`: the pricing reasoning
  - `/mnt/project-files/logo/`: logo rounds and masters
  - `/mnt/project-files/foundry-site/screenshots/`: screenshots
- **Never commit:** Stripe keys, webhook secrets, or Cloudflare tokens. They belong in `wrangler secret`. Internal pallet IDs and supplier source names stay out of the public repository too.
