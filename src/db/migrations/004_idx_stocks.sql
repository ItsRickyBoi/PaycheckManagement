-- 004_idx_stocks.sql

ALTER TABLE savings_holdings
  ADD COLUMN asset_kind TEXT NOT NULL DEFAULT 'reksadana'
  CHECK (asset_kind IN ('reksadana', 'idx_stock', 'crypto'));
