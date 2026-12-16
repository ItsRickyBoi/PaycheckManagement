-- 002_budgeting.sql

CREATE TABLE IF NOT EXISTS budget_profiles (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id),
  monthly_salary INTEGER NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
  savings_target INTEGER NOT NULL DEFAULT 0 CHECK (savings_target >= 0),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS cycle_incomes (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  cycle_start      TEXT NOT NULL,
  cycle_end        TEXT NOT NULL,
  salary_override  INTEGER CHECK (salary_override IS NULL OR salary_override >= 0),
  extra_income     INTEGER NOT NULL DEFAULT 0 CHECK (extra_income >= 0),
  savings_override INTEGER CHECK (savings_override IS NULL OR savings_override >= 0),
  note             TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, cycle_start)
);
CREATE INDEX IF NOT EXISTS idx_cycle_incomes_user_cycle ON cycle_incomes (user_id, cycle_start);

CREATE TABLE IF NOT EXISTS category_budgets (
  user_id       INTEGER NOT NULL REFERENCES users(id),
  category_id   INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  monthly_limit INTEGER NOT NULL CHECK (monthly_limit > 0),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, category_id)
);

CREATE TABLE IF NOT EXISTS budget_alerts (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  cycle_start TEXT NOT NULL,
  scope       TEXT NOT NULL,
  threshold   INTEGER NOT NULL CHECK (threshold IN (80, 100)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, cycle_start, scope, threshold)
);
CREATE INDEX IF NOT EXISTS idx_budget_alerts_lookup ON budget_alerts (user_id, cycle_start, scope);
