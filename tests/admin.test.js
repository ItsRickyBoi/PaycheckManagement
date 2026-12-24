const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createOrUpdateUser } = require('../scripts/create-user');

function makeTestConfig() {
  return {
    nodeEnv: 'test',
    isProd: false,
    port: 0,
    bcryptCost: 4,
    sessionSecret: 'test-session-secret-0123456789abcdef0123456789abcdef0123456789',
    csrfSecret: 'test-csrf-secret-fedcba9876543210fedcba9876543210fedcba98765432',
    databasePath: ':memory:',
    discordWebhookUrl: 'https://discord.com/api/webhooks/111/test-token',
    discordSavingsWebhookUrl: '',
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    backupDir: './data/backups',
  };
}

describe('Super admin role and user management', () => {
  let db;
  let app;
  let adminUser;
  let regularUser;
  let discordPayloads;

  beforeEach(async () => {
    discordPayloads = [];
    db = openDatabase(':memory:');
    adminUser = await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'admin-password-123',
      displayName: 'Rik',
      cost: 4,
    });
    regularUser = await createOrUpdateUser({
      db,
      username: 'alice',
      password: 'alice-password-123',
      displayName: 'Alice',
      add: true,
      cost: 4,
    });
    app = createApp({
      db,
      config: makeTestConfig(),
      fetchImpl: async (_url, opts) => {
        if (typeof opts?.body === 'string') {
          discordPayloads.push(JSON.parse(opts.body));
        }
        return new Response('{}', { status: 200 });
      },
      getNow: () => Date.parse('2026-12-24T10:00:00Z'),
    });
  });

  afterEach(() => {
    db.close();
  });

  it('enforces a single super_admin in SQLite and assigns roles correctly on creation', () => {
    assert.equal(adminUser.appRole, 'super_admin');
    assert.equal(regularUser.appRole, 'user');

    assert.throws(() => {
      db.prepare("UPDATE users SET app_role = 'super_admin' WHERE id = ?").run(regularUser.id);
    }, /UNIQUE constraint failed/);
  });

  it('blocks unauthenticated and non-admin access to /admin, /admin.html, and /api/admin/*', async () => {
    const anonPage = await request(app).get('/admin');
    assert.equal(anonPage.status, 302);
    assert.equal(anonPage.headers.location, '/login');

    const anonHtml = await request(app).get('/admin.html');
    assert.equal(anonHtml.status, 302);
    assert.equal(anonHtml.headers.location, '/login');

    const anonApi = await request(app).get('/api/admin/users');
    assert.equal(anonApi.status, 401);

    const aliceAgent = request.agent(app);
    const aliceLogin = await aliceAgent
      .post('/api/auth/login')
      .send({ username: 'alice', password: 'alice-password-123' });
    assert.equal(aliceLogin.status, 200);
    assert.equal(aliceLogin.body.user.appRole, 'user');
    const aliceCsrf = aliceLogin.body.csrfToken;

    assert.equal((await aliceAgent.get('/admin')).status, 403);
    assert.equal((await aliceAgent.get('/admin.html')).status, 403);
    assert.equal((await aliceAgent.get('/api/admin/users')).status, 403);
    assert.equal(
      (
        await aliceAgent
          .post('/api/admin/users')
          .set('x-csrf-token', aliceCsrf)
          .send({ username: 'bob', password: 'bob-password-123' })
      ).status,
      403,
    );
    assert.equal(
      (
        await aliceAgent
          .post(`/api/admin/users/${adminUser.id}/reset-password`)
          .set('x-csrf-token', aliceCsrf)
          .send({ newPassword: 'hacked-password-123' })
      ).status,
      403,
    );
    assert.equal(
      (
        await aliceAgent
          .post(`/api/admin/users/${adminUser.id}/unlock`)
          .set('x-csrf-token', aliceCsrf)
          .send({})
      ).status,
      403,
    );
  });

  it('lets super admin create users, unlock accounts, reset other passwords, and blocks self-reset', async () => {
    const adminAgent = request.agent(app);
    const adminLogin = await adminAgent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'admin-password-123' });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.appRole, 'super_admin');
    const adminCsrf = adminLogin.body.csrfToken;

    const meRes = await adminAgent.get('/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.user.appRole, 'super_admin');

    assert.equal((await adminAgent.get('/admin')).status, 200);
    assert.equal((await adminAgent.get('/admin.html')).status, 200);

    // Create a new user in a fresh Personal workspace
    const created = await adminAgent
      .post('/api/admin/users')
      .set('x-csrf-token', adminCsrf)
      .send({ username: 'budi', displayName: 'Budi', password: 'budi-password-123' });
    assert.equal(created.status, 201);
    assert.equal(created.body.user.username, 'budi');
    assert.equal(created.body.user.appRole, 'user');
    assert.match(created.body.user.handle, /^@budi_[a-z0-9]{4}$/);
    assert.equal(created.body.initialPassword, 'budi-password-123');

    // Duplicate username rejected with 409
    const dup = await adminAgent
      .post('/api/admin/users')
      .set('x-csrf-token', adminCsrf)
      .send({ username: 'BUDI', password: 'another-password-123' });
    assert.equal(dup.status, 409);

    // New user can log in and has their own categories
    const budiAgent = request.agent(app);
    const budiLogin = await budiAgent
      .post('/api/auth/login')
      .send({ username: 'budi', password: 'budi-password-123' });
    assert.equal(budiLogin.status, 200);
    assert.equal(budiLogin.body.user.appRole, 'user');
    const budiCats = await budiAgent.get('/api/categories');
    assert.ok(budiCats.body.categories.length > 0);

    // Self-reset blocked
    const selfReset = await adminAgent
      .post(`/api/admin/users/${adminUser.id}/reset-password`)
      .set('x-csrf-token', adminCsrf)
      .send({ newPassword: 'new-admin-password-456' });
    assert.equal(selfReset.status, 400);

    // Lock Alice, confirm listed as locked, unlock via admin
    db.prepare(
      'UPDATE users SET failed_login_count = 5, locked_until = ? WHERE id = ?',
    ).run('2026-12-24T12:00:00.000Z', regularUser.id);
    const listBefore = await adminAgent.get('/api/admin/users');
    assert.equal(listBefore.body.users.find((u) => u.id === regularUser.id).locked, true);

    const unlocked = await adminAgent
      .post(`/api/admin/users/${regularUser.id}/unlock`)
      .set('x-csrf-token', adminCsrf)
      .send({});
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.user.locked, false);
    assert.equal(unlocked.body.user.failedLoginCount, 0);

    // Admin resets Budi's password -> revokes Budi's session and sends Discord security notice
    const resetRes = await adminAgent
      .post(`/api/admin/users/${created.body.user.id}/reset-password`)
      .set('x-csrf-token', adminCsrf)
      .send({ newPassword: 'budi-reset-password-999' });
    assert.equal(resetRes.status, 200);
    assert.ok(resetRes.body.revokedSessions >= 1);

    // Old session revoked immediately
    assert.equal((await budiAgent.get('/api/auth/me')).status, 401);

    // New password works, old password rejected
    assert.equal(
      (await request(app).post('/api/auth/login').send({ username: 'budi', password: 'budi-password-123' })).status,
      401,
    );
    assert.equal(
      (await request(app).post('/api/auth/login').send({ username: 'budi', password: 'budi-reset-password-999' })).status,
      200,
    );

    // Discord security alert sent
    await new Promise((r) => setImmediate(r));
    assert.ok(
      discordPayloads.some((p) => p.embeds?.[0]?.title?.includes('Password Reset by Admin')),
    );
  });

  it('deletes users safely across solo and shared workspaces while protecting super admin', async () => {
    const adminAgent = request.agent(app);
    const adminLogin = await adminAgent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'admin-password-123' });
    const adminCsrf = adminLogin.body.csrfToken;

    // Regular user cannot delete anyone
    const aliceAgent = request.agent(app);
    const aliceLogin = await aliceAgent
      .post('/api/auth/login')
      .send({ username: 'alice', password: 'alice-password-123' });
    assert.equal(
      (
        await aliceAgent
          .delete(`/api/admin/users/${regularUser.id}`)
          .set('x-csrf-token', aliceLogin.body.csrfToken)
      ).status,
      403,
    );

    // Super admin cannot delete self
    assert.equal(
      (
        await adminAgent
          .delete(`/api/admin/users/${adminUser.id}`)
          .set('x-csrf-token', adminCsrf)
      ).status,
      400,
    );

    // Case 1: Solo user with expenses -> deletes user + solo workspace + expenses cleanly
    const soloCats = (await aliceAgent.get('/api/categories')).body.categories;
    await aliceAgent
      .post('/api/expenses')
      .set('x-csrf-token', aliceLogin.body.csrfToken)
      .send({ amount: 50_000, description: 'Solo tea', categoryId: soloCats[0].id, spentOn: '2026-12-24' });
    const delSolo = await adminAgent
      .delete(`/api/admin/users/${regularUser.id}`)
      .set('x-csrf-token', adminCsrf);
    assert.equal(delSolo.status, 200);
    assert.equal(delSolo.body.deleted, true);
    assert.equal((await aliceAgent.get('/api/auth/me')).status, 401);
    assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(regularUser.id), undefined);
    assert.equal(db.prepare('SELECT id FROM workspaces WHERE id = ?').get(regularUser.workspaceId), undefined);

    // Case 2: Shared workspace owner deleted -> promotes remaining member to owner & preserves expenses
    const bob = await createOrUpdateUser({ db, username: 'bob', password: 'bob-password-123', add: true, cost: 4 });
    const cara = await createOrUpdateUser({ db, username: 'cara', password: 'cara-password-123', add: true, cost: 4 });
    const bobAgent = request.agent(app);
    const bobLogin = await bobAgent.post('/api/auth/login').send({ username: 'bob', password: 'bob-password-123' });
    await bobAgent.put('/api/budget/profile').set('x-csrf-token', bobLogin.body.csrfToken).send({ monthlySalary: 5_000_000, savingsTarget: 1_000_000 });
    const bobCats = (await bobAgent.get('/api/categories')).body.categories;
    const sharedExp = await bobAgent
      .post('/api/expenses')
      .set('x-csrf-token', bobLogin.body.csrfToken)
      .send({ amount: 90_000, description: 'Shared dinner', categoryId: bobCats[0].id, spentOn: '2026-12-24' });
    await bobAgent
      .post('/api/workspace/invites')
      .set('x-csrf-token', bobLogin.body.csrfToken)
      .send({ handle: cara.handle });

    const caraAgent = request.agent(app);
    const caraLogin = await caraAgent.post('/api/auth/login').send({ username: 'cara', password: 'cara-password-123' });
    const caraWs = await caraAgent.get('/api/workspace');
    await caraAgent
      .post(`/api/workspace/invites/${caraWs.body.incomingInvites[0].id}/respond`)
      .set('x-csrf-token', caraLogin.body.csrfToken)
      .send({ action: 'accept' });
    await caraAgent
      .put('/api/budget/profile')
      .set('x-csrf-token', caraLogin.body.csrfToken)
      .send({ monthlySalary: 4_000_000, savingsTarget: 1_000_000 });

    const delBob = await adminAgent
      .delete(`/api/admin/users/${bob.id}`)
      .set('x-csrf-token', adminCsrf);
    assert.equal(delBob.status, 200);
    assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(bob.id), undefined);
    // Cara promoted to owner, shared expense preserved under Cara, combined salary synced to 4M
    const wsAfter = db.prepare('SELECT owner_user_id FROM workspaces WHERE id = ?').get(bob.workspaceId);
    assert.equal(wsAfter.owner_user_id, cara.id);
    const caraAfter = db.prepare('SELECT workspace_role FROM users WHERE id = ?').get(cara.id);
    assert.equal(caraAfter.workspace_role, 'owner');
    const expAfter = db.prepare('SELECT user_id FROM expenses WHERE id = ?').get(sharedExp.body.expense.id);
    assert.equal(expAfter.user_id, cara.id);
    const bpAfter = db.prepare('SELECT monthly_salary FROM budget_profiles WHERE workspace_id = ?').get(bob.workspaceId);
    assert.equal(bpAfter.monthly_salary, 4_000_000);

    await new Promise((r) => setImmediate(r));
    assert.ok(
      discordPayloads.some((p) => p.embeds?.[0]?.title?.includes('User Account Deleted')),
    );
  });
});
