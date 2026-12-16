-- 003_savings.sql

CREATE TABLE IF NOT EXISTS savings_holdings (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  fund_id      TEXT NOT NULL,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  fund_type    TEXT NOT NULL DEFAULT 'Pasar Uang',
  sharia       INTEGER NOT NULL DEFAULT 0 CHECK (sharia IN (0, 1)),
  units        REAL NOT NULL CHECK (units >= 0),
  invested_idr INTEGER NOT NULL CHECK (invested_idr >= 0),
  last_nav     REAL NOT NULL CHECK (last_nav >= 0),
  nav_date     TEXT,
  return_1y    REAL,
  synced_at    TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, fund_id)
);
CREATE INDEX IF NOT EXISTS idx_savings_holdings_user ON savings_holdings (user_id);
