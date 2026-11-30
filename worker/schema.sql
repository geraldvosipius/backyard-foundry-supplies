-- Backyard Foundry Supplies shop service: stock counts and order holds.
-- Apply once:  npx wrangler d1 execute bfs-shop --remote --file=schema.sql

-- What is on the shelf and available to sell right now. Pieces held by an open checkout are
-- already taken out of qty; they come back if the checkout expires unpaid.
CREATE TABLE IF NOT EXISTS stock (
  sku        TEXT PRIMARY KEY,
  qty        INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- One row per checkout. status: pending (waiting for payment), paid, released (expired or failed).
CREATE TABLE IF NOT EXISTS reservations (
  id           TEXT PRIMARY KEY,
  session_id   TEXT,
  status       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  closed_at    TEXT,
  visitor      TEXT, -- a one-way hash of the buyer's network address, to limit open checkouts
  email        TEXT,
  amount_total INTEGER
);
CREATE INDEX IF NOT EXISTS reservations_status ON reservations (status, created_at);

CREATE TABLE IF NOT EXISTS reservation_items (
  reservation_id TEXT NOT NULL,
  sku            TEXT NOT NULL,
  qty            INTEGER NOT NULL,
  PRIMARY KEY (reservation_id, sku)
);

-- Every change to a count: sales, stock added, counts corrected.
CREATE TABLE IF NOT EXISTS ledger (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  sku    TEXT NOT NULL,
  delta  INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref    TEXT,
  who    TEXT
);

-- Stripe events already handled, so a repeated delivery changes nothing.
CREATE TABLE IF NOT EXISTS stripe_events (
  id   TEXT PRIMARY KEY,
  type TEXT,
  at   TEXT NOT NULL
);
