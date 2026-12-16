const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { migrate, seedDefaultCategories } = require('./migrate');

function openDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new Database(dbPath);
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);

  const workspaces = db.prepare('SELECT id FROM workspaces').all();
  for (const w of workspaces) {
    seedDefaultCategories(db, w.id);
  }
  return db;
}

module.exports = { openDatabase };
