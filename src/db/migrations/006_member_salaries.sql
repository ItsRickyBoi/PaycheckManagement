-- 006_member_salaries.sql

ALTER TABLE users
  ADD COLUMN monthly_salary INTEGER NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0);

UPDATE users
SET monthly_salary = COALESCE(
  (SELECT bp.monthly_salary FROM budget_profiles bp WHERE bp.workspace_id = users.workspace_id),
  0
)
WHERE workspace_role = 'owner';
