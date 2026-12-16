const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HANDLE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

const DEFAULT_CATEGORIES = [
  { name: 'Food', color: '#F59E0B', sort_order: 1 },
  { name: 'Transport', color: '#4F8CFF', sort_order: 2 },
  { name: 'Bills', color: '#A78BFA', sort_order: 3 },
  { name: 'Shopping', color: '#F472B6', sort_order: 4 },
  { name: 'Entertainment', color: '#2DD4BF', sort_order: 5 },
  { name: 'Health', color: '#34D399', sort_order: 6 },
  { name: 'Other', color: '#94A3B8', sort_order: 7 },
];

function randomHandleSuffix(len = 4) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += HANDLE_ALPHABET[bytes[i] % HANDLE_ALPHABET.length];
  }
  return out;
}

function generateUniqueHandle(db, username) {
  const slug =
    String(username || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 14) || 'user';
  const check = db.prepare('SELECT 1 FROM users WHERE lower(handle) = lower(?)');
  for (let i = 0; i < 20; i += 1) {
    const candidate = `@${slug}_${randomHandleSuffix(4)}`;
    if (!check.get(candidate)) return candidate;
  }
  return `@${slug}_${randomHandleSuffix(6)}`;
}

function ensureUserHandles(db) {
  const rows = db
    .prepare('SELECT id, username, display_name, handle FROM users WHERE handle IS NULL OR display_name IS NULL')
    .all();
  if (rows.length === 0) return;
  const upd = db.prepare('UPDATE users SET display_name = ?, handle = ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const u of rows) {
      const displayName = u.display_name || u.username;
      const handle = u.handle || generateUniqueHandle(db, u.username);
      upd.run(displayName, handle, u.id);
    }
  });
  tx();
}

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  const current = row ? Number(row.value) : 0;

  const dir = path.join(__dirname, 'migrations');
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const pending = files
    .map((file) => ({ file, version: Number(file.split('_')[0]) }))
    .filter((m) => m.version > current);

  if (pending.length > 0) {
    db.pragma('foreign_keys = OFF');
    try {
      for (const { file, version } of pending) {
        const sql = fs.readFileSync(path.join(dir, file), 'utf8');
        const apply = db.transaction(() => {
          db.exec(sql);
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)").run(
            String(version),
          );
        });
        apply();
      }
    } finally {
      db.pragma('foreign_keys = ON');
    }
    const fkErrors = db.pragma('foreign_key_check');
    if (fkErrors.length > 0) {
      throw new Error(`Migration foreign key check failed: ${JSON.stringify(fkErrors[0])}`);
    }
  }

  ensureUserHandles(db);

  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('installed_at', ?)").run(
    new Date().toISOString(),
  );
}

function seedDefaultCategories(db, workspaceId) {
  const count = db
    .prepare('SELECT COUNT(*) AS c FROM categories WHERE workspace_id = ?')
    .get(workspaceId).c;
  if (count > 0) return;
  const insert = db.prepare(
    'INSERT INTO categories (workspace_id, name, color, sort_order) VALUES (?, ?, ?, ?)',
  );
  const tx = db.transaction(() => {
    for (const c of DEFAULT_CATEGORIES) {
      insert.run(workspaceId, c.name, c.color, c.sort_order);
    }
  });
  tx();
}

module.exports = {
  migrate,
  seedDefaultCategories,
  generateUniqueHandle,
  ensureUserHandles,
  DEFAULT_CATEGORIES,
};
