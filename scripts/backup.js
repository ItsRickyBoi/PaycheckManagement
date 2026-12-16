#!/usr/bin/env node
require('dotenv').config();
const { openDatabase } = require('../src/db');
const { runDatabaseBackup } = require('../src/services/scheduler');

async function main() {
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const backupDir = process.env.BACKUP_DIR || './data/backups';
  const db = openDatabase(dbPath);
  try {
    const dest = await runDatabaseBackup(db, backupDir);
    console.log(`Backup written to ${dest}`);
  } catch (err) {
    console.error(`Backup failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main();
}
