-- 010_super_admin.sql

ALTER TABLE users
  ADD COLUMN app_role TEXT NOT NULL DEFAULT 'user' CHECK (app_role IN ('user', 'super_admin'));

-- Promote 'rik' if present; otherwise promote the earliest user on the instance.
UPDATE users
SET app_role = 'super_admin'
WHERE id = COALESCE(
  (SELECT id FROM users WHERE username = 'rik' LIMIT 1),
  (SELECT id FROM users ORDER BY id ASC LIMIT 1)
);

-- Enforce at most one super_admin account across the entire database.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_super_admin
  ON users (app_role)
  WHERE app_role = 'super_admin';
