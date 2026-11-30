# Shop service (Cloudflare Worker)

A small service that runs card checkout, keeps live stock counts, and serves the stock page for the shop team. It runs on Cloudflare's free Workers plan with a free D1 database.

## What it does

- **Live stock.** Each size's count lives here. Product pages fetch `/stock` and show the current count. A sold-out size can't be added to the cart. The site's build also reads these counts every 6 hours, so search engines see them too.
- **Checkout.** The cart sends `{ sku, qty }` to `/checkout`. Prices come from the site's own `catalog.json`, never from the browser. Every full 10 of a size is charged as a 10-pack at 5% off, as on the site. The pieces are held for 31 minutes while the buyer pays on Stripe's page.
- **Sales lower stock by themselves.** Stripe tells `/stripe-webhook` when a checkout is paid, and the hold becomes a sale. If the buyer walks away, Stripe reports the checkout as expired and the pieces go back on the shelf. An hourly check catches anything Stripe didn't report.
- **No overselling.** A hold only succeeds if enough pieces are left, so two buyers can never both get the last piece.
- **Stock page at `/admin`.** Add stock when a delivery arrives, or set the real count after counting the shelf. It also shows recent orders and every change, with who made it. Cloudflare Access (email login) guards the page, and the code checks the login too. Until Access is set up, the page stays locked.

## Setup

Steps marked **YOU** need your accounts. The other steps can run on your computer, or Claude can run them there through Remote Control. Keys are always typed into your own terminal, never into chat or a file.

| # | Step | Who |
|---|---|---|
| 1 | Create a free Cloudflare account at dash.cloudflare.com/sign-up. | **YOU** |
| 2 | In this folder (`worker/`), run `npx wrangler login` and approve in the browser. | **YOU** |
| 3 | `npx wrangler d1 create bfs-shop`. Copy the `database_id` it prints into `wrangler.toml`. The id is not secret. | on your computer |
| 4 | `npx wrangler d1 execute bfs-shop --remote --file=schema.sql` | on your computer |
| 5 | Stripe: in test mode, copy the secret key (Developers → API keys), then run `npx wrangler secret put STRIPE_SECRET_KEY` and paste it at the prompt. | **YOU** |
| 6 | `npx wrangler deploy`. It prints the service address, like `https://bfs-shop.<name>.workers.dev`. Send that address to Claude, who sets it as `checkout.endpoint` in `data/site.json` and pushes. | on your computer |
| 7 | **Stripe webhook.** In Stripe, go to Developers → Webhooks → Add endpoint. The URL is `<service address>/stripe-webhook`. Select the events `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed`. Copy the signing secret (`whsec_…`) and run `npx wrangler secret put STRIPE_WEBHOOK_SECRET`. | **YOU** |
| 8 | **Admin login.** In Cloudflare go to Zero Trust (the free plan is fine), then Access → Applications → Add an application → Self-hosted. Domain: your service address with path `admin*`. Policy: Allow, Include → Emails → the addresses of the people who manage stock. Then copy two values into `wrangler.toml` and deploy again: the application's **Audience (AUD) tag** → `ACCESS_AUD`, and your **team domain** (Zero Trust → Settings, `<team>.cloudflareaccess.com`) → `ACCESS_TEAM_DOMAIN`. Don't use the "protect this whole Worker" switch, because it would also lock out shoppers. | **YOU** |
| 9 | **Shipping and tax.** Create shipping rates in Stripe (Product catalog → Shipping rates) and put their `shr_…` ids in `SHIPPING_RATES`. If you turn on Stripe Tax, set `AUTOMATIC_TAX = "true"`. Deploy again. | **YOU** decide, Claude wires in |
| 10 | Test: buy something on the site with Stripe's test card 4242 4242 4242 4242. The count drops on the product page and at `/admin`. | **YOU** click |
| 11 | Go live: `npx wrangler secret put STRIPE_SECRET_KEY` with the live key, add the same webhook in live mode, and `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with the live signing secret. | **YOU** |

The first time the service runs, each size starts with the count published on the site. After that, the service's count is the one that matters. Use `/admin` to change it, not the product files.

## Checking changes

`node worker/test/run.mjs` runs the offline tests: checkout, the 10-pack math, holds, sales, expiry, the hourly sweep, overselling, and the admin login checks. It uses a stand-in database and a fake Stripe, so no accounts are needed.
