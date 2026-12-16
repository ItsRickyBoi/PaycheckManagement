-- 005_workspaces.sql

CREATE TABLE IF NOT EXISTS workspaces (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT 'Personal' CHECK (length(name) BETWEEN 1 AND 80),
  owner_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS workspace_invites (
  id                 INTEGER PRIMARY KEY,
  workspace_id       INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invited_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  responded_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_invited ON workspace_invites (invited_user_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_ws ON workspace_invites (workspace_id, status);

ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN handle TEXT;
ALTER TABLE users ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id);
ALTER TABLE users ADD COLUMN workspace_role TEXT NOT NULL DEFAULT 'owner' CHECK (workspace_role IN ('owner', 'member'));

INSERT INTO workspaces (name, owner_user_id)
SELECT 'Personal', id FROM users;

UPDATE users
SET display_name = COALESCE(display_name, username),
    workspace_id = (SELECT id FROM workspaces WHERE owner_user_id = users.id ORDER BY id ASC LIMIT 1),
    workspace_role = 'owner'
WHERE workspace_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users (handle) WHERE handle IS NOT NULL;

-- 1. expenses: keep user_id as creator/author, scope by workspace_id
ALTER TABLE expenses ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id);
UPDATE expenses
SET workspace_id = (SELECT workspace_id FROM users WHERE users.id = expenses.user_id)
WHERE workspace_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_expenses_workspace_date ON expenses (workspace_id, spent_on);

-- 2. categories: rebuild with workspace_id + UNIQUE(workspace_id, name)
CREATE TABLE categories_new (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  archived     INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  UNIQUE (workspace_id, name)
);
INSERT INTO categories_new (id, workspace_id, name, color, sort_order, archived)
SELECT c.id, u.workspace_id, c.name, c.color, c.sort_order, c.archived
FROM categories c
JOIN users u ON u.id = c.user_id;
DROP TABLE categories;
ALTER TABLE categories_new RENAME TO categories;
CREATE INDEX IF NOT EXISTS idx_categories_workspace ON categories (workspace_id);

-- 3. budget_profiles: rebuild with workspace_id PK
CREATE TABLE budget_profiles_new (
  workspace_id   INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  monthly_salary INTEGER NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
  savings_target INTEGER NOT NULL DEFAULT 0 CHECK (savings_target >= 0),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO budget_profiles_new (workspace_id, monthly_salary, savings_target, updated_at)
SELECT u.workspace_id, bp.monthly_salary, bp.savings_target, bp.updated_at
FROM budget_profiles bp
JOIN users u ON u.id = bp.user_id;
DROP TABLE budget_profiles;
ALTER TABLE budget_profiles_new RENAME TO budget_profiles;

-- 4. cycle_incomes: rebuild with workspace_id + UNIQUE(workspace_id, cycle_start)
CREATE TABLE cycle_incomes_new (
  id               INTEGER PRIMARY KEY,
  workspace_id     INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  cycle_start      TEXT NOT NULL,
  cycle_end        TEXT NOT NULL,
  salary_override  INTEGER CHECK (salary_override IS NULL OR salary_override >= 0),
  extra_income     INTEGER NOT NULL DEFAULT 0 CHECK (extra_income >= 0),
  savings_override INTEGER CHECK (savings_override IS NULL OR savings_override >= 0),
  note             TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (workspace_id, cycle_start)
);
INSERT INTO cycle_incomes_new (
  id, workspace_id, cycle_start, cycle_end, salary_override, extra_income, savings_override, note, updated_at
)
SELECT
  ci.id, u.workspace_id, ci.cycle_start, ci.cycle_end, ci.salary_override, ci.extra_income, ci.savings_override, ci.note, ci.updated_at
FROM cycle_incomes ci
JOIN users u ON u.id = ci.user_id;
DROP TABLE cycle_incomes;
ALTER TABLE cycle_incomes_new RENAME TO cycle_incomes;
CREATE INDEX IF NOT EXISTS idx_cycle_incomes_ws_cycle ON cycle_incomes (workspace_id, cycle_start);

-- 5. category_budgets: rebuild with PRIMARY KEY (workspace_id, category_id)
CREATE TABLE category_budgets_new (
  workspace_id  INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  category_id   INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  monthly_limit INTEGER NOT NULL CHECK (monthly_limit > 0),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (workspace_id, category_id)
);
INSERT INTO category_budgets_new (workspace_id, category_id, monthly_limit, updated_at)
SELECT u.workspace_id, cb.category_id, cb.monthly_limit, cb.updated_at
FROM category_budgets cb
JOIN users u ON u.id = cb.user_id;
DROP TABLE category_budgets;
ALTER TABLE category_budgets_new RENAME TO category_budgets;

-- 6. budget_alerts: rebuild with UNIQUE(workspace_id, cycle_start, scope, threshold)
CREATE TABLE budget_alerts_new (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  cycle_start  TEXT NOT NULL,
  scope        TEXT NOT NULL,
  threshold    INTEGER NOT NULL CHECK (threshold IN (80, 100)),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (workspace_id, cycle_start, scope, threshold)
);
INSERT INTO budget_alerts_new (id, workspace_id, cycle_start, scope, threshold, created_at)
SELECT ba.id, u.workspace_id, ba.cycle_start, ba.scope, ba.threshold, ba.created_at
FROM budget_alerts ba
JOIN users u ON u.id = ba.user_id;
DROP TABLE budget_alerts;
ALTER TABLE budget_alerts_new RENAME TO budget_alerts;
CREATE INDEX IF NOT EXISTS idx_budget_alerts_lookup ON budget_alerts (workspace_id, cycle_start, scope);

-- 7. savings_holdings: rebuild with workspace_id + UNIQUE(workspace_id, fund_id)
CREATE TABLE savings_holdings_new (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  asset_kind   TEXT NOT NULL DEFAULT 'reksadana' CHECK (asset_kind IN ('reksadana', 'idx_stock', 'crypto')),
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
  UNIQUE (workspace_id, fund_id)
);
INSERT INTO savings_holdings_new (
  id, workspace_id, asset_kind, fund_id, name, fund_type, sharia,
  units, invested_idr, last_nav, nav_date, return_1y, synced_at, created_at, updated_at
)
SELECT
  sh.id, u.workspace_id, sh.asset_kind, sh.fund_id, sh.name, sh.fund_type, sh.sharia,
  sh.units, sh.invested_idr, sh.last_nav, sh.nav_date, sh.return_1y, sh.synced_at, sh.created_at, sh.updated_at
FROM savings_holdings sh
JOIN users u ON u.id = sh.user_id;
DROP TABLE savings_holdings;
ALTER TABLE savings_holdings_new RENAME TO savings_holdings;
CREATE INDEX IF NOT EXISTS idx_savings_holdings_ws ON savings_holdings (workspace_id);
