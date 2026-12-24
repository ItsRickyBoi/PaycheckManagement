-- 009_member_cycle_incomes.sql

CREATE TABLE IF NOT EXISTS member_cycle_incomes (
  id              INTEGER PRIMARY KEY,
  workspace_id    INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cycle_start     TEXT NOT NULL,
  cycle_end       TEXT NOT NULL,
  salary_override INTEGER CHECK (salary_override IS NULL OR salary_override >= 0),
  extra_income    INTEGER NOT NULL DEFAULT 0 CHECK (extra_income >= 0),
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (workspace_id, user_id, cycle_start)
);

CREATE INDEX IF NOT EXISTS idx_member_cycle_incomes_lookup
  ON member_cycle_incomes (workspace_id, cycle_start, user_id);

-- Backfill existing workspace-level salary overrides / extra income under workspace owner
INSERT OR IGNORE INTO member_cycle_incomes (
  workspace_id, user_id, cycle_start, cycle_end, salary_override, extra_income, note, updated_at
)
SELECT
  ci.workspace_id, w.owner_user_id, ci.cycle_start, ci.cycle_end,
  ci.salary_override, ci.extra_income, ci.note, ci.updated_at
FROM cycle_incomes ci
JOIN workspaces w ON w.id = ci.workspace_id
WHERE ci.salary_override IS NOT NULL OR ci.extra_income > 0 OR length(trim(ci.note)) > 0;

-- Keep cycle_incomes strictly for workspace-wide savings_override to prevent double counting
UPDATE cycle_incomes
SET salary_override = NULL, extra_income = 0, note = ''
WHERE salary_override IS NOT NULL OR extra_income > 0 OR length(trim(note)) > 0;

DELETE FROM cycle_incomes
WHERE salary_override IS NULL AND extra_income = 0 AND savings_override IS NULL AND length(trim(note)) = 0;
