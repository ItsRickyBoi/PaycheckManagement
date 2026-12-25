const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { openDatabase } = require('../src/db');
const { seedDefaultCategories } = require('../src/db/migrate');
const { createApp } = require('../src/app');

function makeTestApp(fixedNow = Date.parse('2026-03-10T05:00:00Z')) {
  const tmpDb = path.join(
    os.tmpdir(),
    `st-features-${Date.now()}-${Math.random().toString(16).slice(2)}.db`,
  );
  const db = openDatabase(tmpDb);
  const app = createApp({
    db,
    config: {
      env: 'test',
      isProd: false,
      sessionSecret: 'test-session-secret-0123456789abcdef',
      csrfSecret: 'test-csrf-secret-0123456789abcdef',
      cookieSecure: false,
      timezone: 'Asia/Jakarta',
      cycleStartDay: 25,
      publicUrl: 'https://spend.example.com',
      discordWebhookUrl: '',
      discordSavingsWebhookUrl: '',
      backupDir: os.tmpdir(),
      backupKeep: 2,
      colabNotebookUrl: '',
    },
    logger: { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } },
    getNow: () => fixedNow,
  });

  const hash = bcrypt.hashSync('Password123!', 4);
  const userInfo = db
    .prepare(
      `INSERT INTO users (username, display_name, handle, password_hash, workspace_role, app_role)
       VALUES ('alice', 'Alice', '@alice_t1', ?, 'owner', 'super_admin')`,
    )
    .run(hash);
  const userId = Number(userInfo.lastInsertRowid);
  const wsInfo = db
    .prepare("INSERT INTO workspaces (name, owner_user_id) VALUES ('Test WS', ?)")
    .run(userId);
  const wsId = Number(wsInfo.lastInsertRowid);
  db.prepare('UPDATE users SET workspace_id = ? WHERE id = ?').run(wsId, userId);
  seedDefaultCategories(db, wsId);

  const memberInfo = db
    .prepare(
      `INSERT INTO users (username, display_name, handle, password_hash, workspace_id, workspace_role, app_role)
       VALUES ('bob', 'Bob', '@bob_t2', ?, ?, 'member', 'user')`,
    )
    .run(hash, wsId);
  const memberId = Number(memberInfo.lastInsertRowid);

  async function loginAs(username) {
    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username, password: 'Password123!' });
    assert.equal(loginRes.status, 200);
    const csrfRes = await agent.get('/api/auth/csrf');
    assert.equal(csrfRes.status, 200);
    return { agent, csrf: csrfRes.body.csrfToken };
  }

  function cleanup() {
    db.close();
    for (const suf of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(tmpDb + suf); } catch {}
    }
  }

  return { db, app, wsId, userId, memberId, loginAs, cleanup };
}

describe('Presets (#2), Cycle Delta (#5), PWA (#3), and Savings Goals (#9)', () => {
  it('returns user-scoped top 5 frequent presets grouped by lowercase description + category', async () => {
    const ctx = makeTestApp(Date.parse('2026-03-10T05:00:00Z'));
    try {
      const { agent, csrf } = await ctx.loginAs('alice');
      const catRes = await agent.get('/api/categories');
      const food = catRes.body.categories.find((c) => c.name === 'Food');

      // Alice logs Kopi Susu 3 times (latest amount 25000) and Lunch 1 time
      for (const [desc, amount, spentOn] of [
        ['Kopi Susu', 20000, '2026-03-01'],
        ['kopi susu ', 22000, '2026-03-05'],
        ['Kopi Susu', 25000, '2026-03-09'],
        ['Nasi Padang', 35000, '2026-03-08'],
        ['Old Entry', 99000, '2025-10-01'], // outside 90 days
      ]) {
        const res = await agent
          .post('/api/expenses')
          .set('x-csrf-token', csrf)
          .send({ amount, description: desc, categoryId: food.id, spentOn });
        assert.equal(res.status, 201);
      }

      // Bob logs Tea twice; must not appear in Alice's presets
      ctx.db
        .prepare(
          'INSERT INTO expenses (workspace_id, user_id, amount, description, category_id, spent_on) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(ctx.wsId, ctx.memberId, 10000, 'Bob Tea', food.id, '2026-03-09');

      const presetsRes = await agent.get('/api/expenses/presets');
      assert.equal(presetsRes.status, 200);
      const { presets } = presetsRes.body;
      assert.equal(presets.length, 2);
      assert.equal(presets[0].description, 'Kopi Susu');
      assert.equal(presets[0].amount, 25000);
      assert.equal(presets[0].count, 3);
      assert.equal(presets[1].description, 'Nasi Padang');
    } finally {
      ctx.cleanup();
    }
  });

  it('computes pace-adjusted cycle-over-cycle delta respecting memberId filter', async () => {
    // Today: 2026-03-10 -> cycle 2026-02-25..2026-03-24 (elapsedDays = 14)
    // Prev window: 2026-01-25..2026-02-07 (14 days)
    const ctx = makeTestApp(Date.parse('2026-03-10T05:00:00Z'));
    try {
      const { agent, csrf } = await ctx.loginAs('alice');
      const catRes = await agent.get('/api/categories');
      const food = catRes.body.categories.find((c) => c.name === 'Food');

      const insert = ctx.db.prepare(
        'INSERT INTO expenses (workspace_id, user_id, amount, description, category_id, spent_on) VALUES (?, ?, ?, ?, ?, ?)',
      );
      // Prev window (2026-01-25..2026-02-07): Alice 100k, Bob 50k => total 150k
      insert.run(ctx.wsId, ctx.userId, 100000, 'Prev Alice', food.id, '2026-01-28');
      insert.run(ctx.wsId, ctx.memberId, 50000, 'Prev Bob', food.id, '2026-02-02');
      // After prev window (should be ignored for pace comparison)
      insert.run(ctx.wsId, ctx.userId, 900000, 'Prev Late', food.id, '2026-02-20');
      // Current window (2026-02-25..2026-03-10): Alice 80k, Bob 40k => total 120k (-20%)
      insert.run(ctx.wsId, ctx.userId, 80000, 'Cur Alice', food.id, '2026-03-01');
      insert.run(ctx.wsId, ctx.memberId, 40000, 'Cur Bob', food.id, '2026-03-02');

      const allRes = await agent.get('/api/summary');
      assert.equal(allRes.status, 200);
      assert.equal(allRes.body.cycleComparison.prevStart, '2026-01-25');
      assert.equal(allRes.body.cycleComparison.prevEnd, '2026-02-07');
      assert.equal(allRes.body.cycleComparison.prevTotal, 150000);
      assert.equal(allRes.body.cycleComparison.currentTotal, 120000);
      assert.equal(allRes.body.cycleComparison.deltaIdr, -30000);
      assert.equal(allRes.body.cycleComparison.deltaPct, -20);

      const bobRes = await agent.get(`/api/summary?memberId=${ctx.memberId}`);
      assert.equal(bobRes.status, 200);
      assert.equal(bobRes.body.cycleComparison.prevTotal, 50000);
      assert.equal(bobRes.body.cycleComparison.currentTotal, 40000);
      assert.equal(bobRes.body.cycleComparison.deltaPct, -20);
      assert.ok(csrf);
    } finally {
      ctx.cleanup();
    }
  });

  it('serves PWA manifest, service worker, offline page, icons, and strict CSP directives', async () => {
    const ctx = makeTestApp();
    try {
      const mRes = await request(ctx.app).get('/manifest.json');
      assert.equal(mRes.status, 200);
      assert.match(mRes.headers['content-type'], /manifest\+json/);
      assert.equal(mRes.body.display, 'standalone');
      assert.equal(mRes.body.shortcuts[0].url, '/?quickAdd=1');

      const swRes = await request(ctx.app).get('/sw.js');
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers['service-worker-allowed'], '/');
      assert.match(swRes.text, /url\.pathname\.startsWith\('\/api\/'\)/);

      const offRes = await request(ctx.app).get('/offline.html');
      assert.equal(offRes.status, 200);
      assert.match(offRes.text, /You&rsquo;re offline/);

      for (const icon of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
        const iRes = await request(ctx.app).get(`/icons/${icon}`);
        assert.equal(iRes.status, 200);
        assert.match(iRes.headers['content-type'], /image\/png/);
      }

      const loginRes = await request(ctx.app).get('/login');
      const csp = loginRes.headers['content-security-policy'];
      assert.match(csp, /worker-src 'self'/);
      assert.match(csp, /manifest-src 'self'/);
    } finally {
      ctx.cleanup();
    }
  });

  it('manages workspace-shared savings goals, blocks overdrafts, reverses deleted entries, and survives author deletion', async () => {
    const ctx = makeTestApp(Date.parse('2026-03-10T05:00:00Z'));
    try {
      const { agent: alice, csrf: aliceCsrf } = await ctx.loginAs('alice');
      const { agent: bob, csrf: bobCsrf } = await ctx.loginAs('bob');

      // Create goal with starting balance
      const createRes = await alice
        .post('/api/goals')
        .set('x-csrf-token', aliceCsrf)
        .send({ name: 'Emergency Fund', targetIdr: 1000000, initialSavedIdr: 400000, color: '#10b981' });
      assert.equal(createRes.status, 201);
      const goalId = createRes.body.goal.id;
      assert.equal(createRes.body.goal.savedIdr, 400000);
      assert.equal(createRes.body.goal.entries.length, 1);

      // Bob adds 700k -> reaches >=100% Completed
      const addRes = await bob
        .post(`/api/goals/${goalId}/entries`)
        .set('x-csrf-token', bobCsrf)
        .send({ type: 'add', amount: 700000, note: 'Bonus', entryDate: '2026-03-10' });
      assert.equal(addRes.status, 201);
      assert.equal(addRes.body.goal.savedIdr, 1100000);
      assert.equal(addRes.body.goal.completed, true);

      // Reject withdrawal exceeding balance
      const overRes = await alice
        .post(`/api/goals/${goalId}/entries`)
        .set('x-csrf-token', aliceCsrf)
        .send({ type: 'withdraw', amount: 1200000, note: 'Too big', entryDate: '2026-03-10' });
      assert.equal(overRes.status, 400);

      // Valid withdrawal
      const wdRes = await alice
        .post(`/api/goals/${goalId}/entries`)
        .set('x-csrf-token', aliceCsrf)
        .send({ type: 'withdraw', amount: 200000, note: 'Urgent', entryDate: '2026-03-10' });
      assert.equal(wdRes.status, 201);
      assert.equal(wdRes.body.goal.savedIdr, 900000);
      assert.equal(wdRes.body.goal.completed, false);

      // Cannot delete Bob's 700k contribution if later withdrawal would leave balance < 0? 900k - 700k = 200k >= 0, allowed!
      // Instead check withdrawing 800k -> 100k left -> deleting 700k MUST fail (100k - 700k < 0)
      const wd2Res = await alice
        .post(`/api/goals/${goalId}/entries`)
        .set('x-csrf-token', aliceCsrf)
        .send({ type: 'withdraw', amount: 800000, note: 'Big', entryDate: '2026-03-10' });
      assert.equal(wd2Res.status, 201);
      const bobEntry = wd2Res.body.goal.entries.find((e) => e.note === 'Bonus');
      const blockDel = await alice
        .delete(`/api/goals/${goalId}/entries/${bobEntry.id}`)
        .set('x-csrf-token', aliceCsrf);
      assert.equal(blockDel.status, 400);

      // Delete the 800k withdrawal -> restores balance to 900k
      const wd2Entry = wd2Res.body.goal.entries.find((e) => e.note === 'Big');
      const revRes = await alice
        .delete(`/api/goals/${goalId}/entries/${wd2Entry.id}`)
        .set('x-csrf-token', aliceCsrf);
      assert.equal(revRes.status, 200);
      assert.equal(revRes.body.goal.savedIdr, 900000);

      // Dashboard summary exposes goals
      const sumRes = await alice.get('/api/summary');
      assert.equal(sumRes.body.goals.totals.activeCount, 1);
      assert.equal(sumRes.body.goals.totals.totalSavedIdr, 900000);

      // Archive hides from Dashboard strip
      const archRes = await alice
        .put(`/api/goals/${goalId}`)
        .set('x-csrf-token', aliceCsrf)
        .send({ archived: true });
      assert.equal(archRes.status, 200);
      assert.equal(archRes.body.goal.archived, true);
      const sumAfterArch = await alice.get('/api/summary');
      assert.equal(sumAfterArch.body.goals.totals.activeCount, 0);

      // Deleting author Bob keeps goal entry with authorName = 'Former member'
      const delBob = await alice
        .delete(`/api/admin/users/${ctx.memberId}`)
        .set('x-csrf-token', aliceCsrf);
      assert.equal(delBob.status, 200);
      const goalsAfterDel = await alice.get('/api/goals');
      const surviving = goalsAfterDel.body.goals[0].entries.find((e) => e.note === 'Bonus');
      assert.ok(surviving);
      assert.equal(surviving.authorName, 'Former member');

      // Delete goal cleanly
      const delGoal = await alice
        .delete(`/api/goals/${goalId}`)
        .set('x-csrf-token', aliceCsrf);
      assert.equal(delGoal.status, 200);
    } finally {
      ctx.cleanup();
    }
  });
});
