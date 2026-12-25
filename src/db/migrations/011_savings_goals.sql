-- 011_savings_goals.sql
-- Workspace-shared named savings goals with contribution/withdrawal ledger

CREATE TABLE IF NOT EXISTS savings_goals (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  target_idr   INTEGER NOT NULL CHECK (target_idr > 0),
  saved_idr    INTEGER NOT NULL DEFAULT 0 CHECK (saved_idr >= 0),
  target_date  TEXT,
  color        TEXT NOT NULL DEFAULT '#10B981' CHECK (length(color) = 7),
  archived     INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_savings_goals_ws ON savings_goals (workspace_id, archived);

CREATE TABLE IF NOT EXISTS savings_goal_entries (
  id         INTEGER PRIMARY KEY,
  goal_id    INTEGER NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  delta_idr  INTEGER NOT NULL CHECK (delta_idr != 0),
  note       TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 160),
  entry_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_savings_goal_entries_goal ON savings_goal_entries (goal_id, entry_date DESC, id DESC);
