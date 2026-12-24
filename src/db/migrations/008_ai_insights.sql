-- 008_ai_insights.sql

CREATE TABLE IF NOT EXISTS workspace_ai_tokens (
  workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_insights (
  id             INTEGER PRIMARY KEY,
  workspace_id   INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  model_name     TEXT NOT NULL,
  spending_score INTEGER NOT NULL CHECK (spending_score BETWEEN 0 AND 100),
  saving_score   INTEGER NOT NULL CHECK (saving_score BETWEEN 0 AND 100),
  summary        TEXT NOT NULL,
  findings_json  TEXT NOT NULL,
  tips_json      TEXT NOT NULL,
  metrics_json   TEXT NOT NULL DEFAULT '{}',
  generated_at   TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_insights_ws_created
  ON ai_insights (workspace_id, generated_at DESC, id DESC);
