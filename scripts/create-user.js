#!/usr/bin/env node
require('dotenv').config();
const readline = require('node:readline');
const bcrypt = require('bcrypt');
const { openDatabase } = require('../src/db');
const { seedDefaultCategories, generateUniqueHandle } = require('../src/db/migrate');
const { revokeUserSessions } = require('../src/middleware/session');

const BCRYPT_COST = 12;

function parseArgs(argv) {
  const out = { force: false, add: false, username: null, password: null, displayName: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--force' || a === '-f') out.force = true;
    else if (a === '--add' || a === '-a') out.add = true;
    else if (a === '--username' || a === '-u') out.username = argv[++i];
    else if (a === '--password' || a === '-p') out.password = argv[++i];
    else if (a === '--name' || a === '-n') out.displayName = argv[++i];
  }
  return out;
}

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    if (hidden) {
      const orig = rl._writeToOutput;
      rl._writeToOutput = function writeMasked(str) {
        if (str.includes(question)) orig.call(rl, question);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function createOrUpdateUser({
  db,
  username,
  password,
  displayName,
  force = false,
  add = false,
  cost = BCRYPT_COST,
}) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const cleanDisplay = String(displayName || '').trim() || cleanUser;
  if (!cleanUser || cleanUser.length > 64) {
    throw new Error('Username must be 1–64 characters.');
  }
  if (cleanPass.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }

  const byName = db
    .prepare('SELECT id, username, display_name, handle, workspace_id FROM users WHERE username = ?')
    .get(cleanUser);
  const firstExisting = db
    .prepare('SELECT id, username, display_name, handle, workspace_id FROM users ORDER BY id ASC LIMIT 1')
    .get();

  if (add && byName) {
    throw new Error(`Username "${cleanUser}" already exists.`);
  }
  if (!add && firstExisting && !force) {
    throw new Error(
      `A user ("${firstExisting.username}") already exists. Re-run with --add to create another user or --force to update credentials.`,
    );
  }

  const hash = await bcrypt.hash(cleanPass, cost);
  const totalUsers = Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c || 0);
  if (!add && force && totalUsers > 1 && !byName) {
    throw new Error(`User "${cleanUser}" not found. Enter an existing username to reset its password.`);
  }
  const targetUpdate = !add && force ? byName || firstExisting : null;

  if (targetUpdate) {
    db.prepare(
      'UPDATE users SET username = ?, password_hash = ?, display_name = ?, failed_login_count = 0, locked_until = NULL WHERE id = ?',
    ).run(
      cleanUser,
      hash,
      displayName ? cleanDisplay : targetUpdate.display_name || cleanUser,
      targetUpdate.id,
    );
    revokeUserSessions(db, targetUpdate.id);
    seedDefaultCategories(db, targetUpdate.workspace_id);
    return {
      id: targetUpdate.id,
      username: cleanUser,
      displayName: displayName ? cleanDisplay : targetUpdate.display_name || cleanUser,
      handle: targetUpdate.handle,
      workspaceId: targetUpdate.workspace_id,
      updated: true,
    };
  }

  const created = db.transaction(() => {
    const appRole = totalUsers === 0 ? 'super_admin' : 'user';
    const handle = generateUniqueHandle(db, cleanUser);
    const info = db
      .prepare(
        `
        INSERT INTO users (username, password_hash, display_name, handle, workspace_role, app_role)
        VALUES (?, ?, ?, ?, 'owner', ?)
      `,
      )
      .run(cleanUser, hash, cleanDisplay, handle, appRole);
    const userId = Number(info.lastInsertRowid);
    const wsInfo = db
      .prepare("INSERT INTO workspaces (name, owner_user_id) VALUES ('Personal', ?)")
      .run(userId);
    const workspaceId = Number(wsInfo.lastInsertRowid);
    db.prepare('UPDATE users SET workspace_id = ? WHERE id = ?').run(workspaceId, userId);
    seedDefaultCategories(db, workspaceId);
    return {
      id: userId,
      username: cleanUser,
      displayName: cleanDisplay,
      handle,
      workspaceId,
      appRole,
      updated: false,
    };
  })();

  return created;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const db = openDatabase(dbPath);
  try {
    const existingUsers = db
      .prepare('SELECT id, username, COALESCE(display_name, username) AS displayName, handle FROM users ORDER BY id ASC')
      .all();

    let addMode = args.add;
    let forceMode = args.force;

    if (existingUsers.length > 0 && !addMode && !forceMode) {
      console.log('Existing users:');
      for (const u of existingUsers) {
        console.log(`  - ${u.username} (${u.handle || 'no handle'})`);
      }
      console.log('');
      const choice = (
        await ask('Choose action — [1] Add a new user, [2] Reset password for existing user: ')
      ).trim();
      if (choice === '1') {
        addMode = true;
      } else if (choice === '2') {
        forceMode = true;
      } else {
        console.log('Cancelled.');
        return;
      }
    }

    const username = args.username || (await ask('Username: '));
    const displayName =
      args.displayName || (addMode ? (await ask(`Display name [${username}]: `)).trim() : null);
    const password = args.password || (await ask('Password (min 8 chars): ', { hidden: true }));
    const res = await createOrUpdateUser({
      db,
      username,
      password,
      displayName: displayName || undefined,
      force: forceMode,
      add: addMode,
    });
    console.log(
      res.updated
        ? `Updated user "${res.username}" (${res.handle}, id=${res.id}).`
        : `Created user "${res.username}" (${res.handle}, id=${res.id}, workspace=${res.workspaceId}) and seeded default categories.`,
    );
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main();
}

module.exports = { createOrUpdateUser };
