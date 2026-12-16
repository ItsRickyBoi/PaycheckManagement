const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createOrUpdateUser } = require('../scripts/create-user');
const { clientIp } = require('../src/middleware/security');

function makeTestConfig() {
  return {
    nodeEnv: 'test',
    isProd: false,
    port: 0,
    sessionSecret: 'test-session-secret-0123456789abcdef0123456789abcdef0123456789',
    csrfSecret: 'test-csrf-secret-fedcba9876543210fedcba9876543210fedcba98765432',
    databasePath: ':memory:',
    discordWebhookUrl: 'https://discord.com/api/webhooks/111/test-token',
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    backupDir: './data/backups',
  };
}

describe('API & Security integration tests', () => {
  let db;
  let app;
  let agent;

  beforeEach(async () => {
    db = openDatabase(':memory:');
    await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'correct-horse-battery',
      cost: 4,
    });
    app = createApp({
      db,
      config: makeTestConfig(),
      fetchImpl: async () => new Response('{}', { status: 200 }),
      getNow: () => Date.parse('2026-11-08T05:00:00Z'),
    });
    agent = request.agent(app);
  });

  afterEach(() => {
    db.close();
  });

  it('serves /healthz without auth and protects all pages and APIs without a session', async () => {
    const health = await request(app).get('/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.text, 'ok');

    const unauthPage = await request(app).get('/');
    assert.equal(unauthPage.status, 302);
    assert.equal(unauthPage.headers.location, '/login');

    const unauthReports = await request(app).get('/reports/render?start=2026-10-25&end=2026-11-24');
    assert.equal(unauthReports.status, 302);

    for (const apiPath of ['/api/auth/me', '/api/expenses', '/api/categories', '/api/summary']) {
      const res = await request(app).get(apiPath);
      assert.equal(res.status, 401, `Expected 401 for ${apiPath}`);
    }
  });

  it('enforces CSRF on state-changing requests and completes full expense + category CRUD + outbox', async () => {
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(loginRes.status, 200);
    const csrfToken = loginRes.body.csrfToken;
    assert.ok(csrfToken);

    // Mutating request without CSRF token must return 403
    const noCsrf = await agent.post('/api/categories').send({ name: 'Coffee', color: '#FB7185' });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.error, 'csrf');

    // Create a category with CSRF token
    const createdCat = await agent
      .post('/api/categories')
      .set('x-csrf-token', csrfToken)
      .send({ name: 'Coffee', color: '#fb7185' });
    assert.equal(createdCat.status, 201);
    assert.equal(createdCat.body.category.name, 'Coffee');
    assert.equal(createdCat.body.category.color, '#FB7185');
    const coffeeId = createdCat.body.category.id;

    // Validation errors on expense creation
    const badExpense = await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrfToken)
      .send({
        amount: -500,
        description: '',
        categoryId: coffeeId,
        spentOn: '2026-11-15', // > 1 day in future from 2026-11-08
      });
    assert.equal(badExpense.status, 400);
    assert.equal(badExpense.body.error, 'validation');
    assert.ok(badExpense.body.fields.amount);
    assert.ok(badExpense.body.fields.description);
    assert.ok(badExpense.body.fields.spentOn);

    // Create a valid expense -> also enqueues an outbox notification row
    const expRes = await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrfToken)
      .send({
        amount: 35000,
        description: 'Es kopi susu <script>alert(1)</script>',
        categoryId: coffeeId,
        spentOn: '2026-11-08',
      });
    assert.equal(expRes.status, 201);
    const expenseId = expRes.body.expense.id;

    const outboxRow = db.prepare('SELECT * FROM notifications WHERE id = 1').get();
    assert.ok(outboxRow);
    assert.equal(outboxRow.kind, 'expense_created');
    assert.equal(outboxRow.status, 'pending');

    // Deleting a category that has expenses archives it instead of deleting
    const archiveRes = await agent
      .delete(`/api/categories/${coffeeId}`)
      .set('x-csrf-token', csrfToken);
    assert.equal(archiveRes.status, 200);
    assert.equal(archiveRes.body.action, 'archived');
    assert.equal(archiveRes.body.category.archived, true);

    // Render standalone HTML report and verify XSS payloads are escaped & CSP uses nonce
    const reportRes = await agent.get('/reports/render?start=2026-10-25&end=2026-11-24&theme=dark');
    assert.equal(reportRes.status, 200);
    assert.match(reportRes.headers['content-type'], /text\/html/);
    const reportCsp = reportRes.headers['content-security-policy'];
    assert.ok(reportCsp);
    const nonceMatch = reportCsp.match(/script-src 'nonce-([^']+)'/);
    assert.ok(nonceMatch, 'Report CSP must use a script nonce instead of unsafe-inline');
    assert.ok(!reportCsp.includes("script-src 'unsafe-inline'"));
    assert.ok(reportRes.text.includes(`nonce="${nonceMatch[1]}"`));
    assert.ok(reportRes.text.includes('--accent: #3B82F6'));
    assert.ok(reportRes.text.includes('Chart.js'));
    assert.ok(!reportRes.text.includes('REPORT_CSS'));
    assert.ok(!reportRes.text.includes('CHART_JS_SOURCE'));
    assert.ok(!reportRes.text.includes('<script>alert(1)</script>'));
    assert.ok(reportRes.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(reportRes.text.includes('\\u003cscript\\u003ealert(1)\\u003c/script\\u003e'));
    assert.ok(reportRes.headers['permissions-policy']?.includes('camera=()'));

    // Update and delete expense
    const updRes = await agent
      .put(`/api/expenses/${expenseId}`)
      .set('x-csrf-token', csrfToken)
      .send({
        amount: 40000,
        description: 'Es kopi susu jumbo',
        categoryId: coffeeId,
        spentOn: '2026-11-08',
      });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.expense.amount, 40000);

    const delRes = await agent
      .delete(`/api/expenses/${expenseId}`)
      .set('x-csrf-token', csrfToken);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);
  });

  it('rate-limits repeated failed login attempts', async () => {
    for (let i = 0; i < 5; i += 1) {
      const r = await request(app)
        .post('/api/auth/login')
        .send({ username: 'rik', password: 'wrong-password' });
      assert.equal(r.status, 401);
    }
    const sixth = await request(app)
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'wrong-password' });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.error, 'rate_limited');
  });

  it('ignores spoofed CF-Connecting-IP from non-loopback peers and enforces DB lockout + session revocation', async () => {
    assert.equal(
      clientIp({
        headers: { 'cf-connecting-ip': '198.51.100.77' },
        socket: { remoteAddress: '203.0.113.5' },
        ip: '203.0.113.5',
      }),
      '203.0.113.5',
    );
    assert.equal(
      clientIp({
        headers: { 'cf-connecting-ip': '198.51.100.77' },
        socket: { remoteAddress: '::ffff:127.0.0.1' },
        ip: '127.0.0.1',
      }),
      '198.51.100.77',
    );

    const discordAlerts = [];
    let nowMs = Date.parse('2026-11-08T05:00:00Z');
    const secApp = () =>
      createApp({
        db,
        config: { ...makeTestConfig(), bcryptCost: 4 },
        fetchImpl: async (url, opts) => {
          if (String(url).startsWith('https://discord.com/api/webhooks/')) {
            discordAlerts.push(JSON.parse(opts.body));
          }
          return new Response('{}', { status: 200 });
        },
        getNow: () => nowMs,
      });

    let app1 = secApp();
    const userRow = db.prepare("SELECT handle FROM users WHERE username = 'rik'").get();

    // Split 3 attempts by username + 2 by @handle from rotating Cloudflare IPs
    for (let i = 0; i < 3; i += 1) {
      const r = await request(app1)
        .post('/api/auth/login')
        .set('cf-connecting-ip', `198.51.100.${i + 1}`)
        .send({ username: 'rik', password: 'bad' });
      assert.equal(r.status, 401);
    }
    for (let i = 0; i < 2; i += 1) {
      const r = await request(app1)
        .post('/api/auth/login')
        .set('cf-connecting-ip', `198.51.100.${i + 10}`)
        .send({ username: userRow.handle, password: 'bad' });
      assert.equal(r.status, 401);
    }
    assert.equal(discordAlerts.length, 1);
    assert.match(discordAlerts[0].embeds[0].title, /Account Locked/);

    // Recreate app (simulating restart): 6th attempt even with right password is still locked
    let app2 = secApp();
    const locked = await request(app2)
      .post('/api/auth/login')
      .set('cf-connecting-ip', '198.51.100.99')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(locked.status, 429);

    // Advance 16 minutes -> lock expires, login succeeds and resets count
    nowMs += 16 * 60 * 1000;
    const deviceA = request.agent(app2);
    const deviceB = request.agent(app2);
    const loginA = await deviceA
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(loginA.status, 200);
    const loginB = await deviceB
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(loginB.status, 200);

    // Device A changes password -> Device B is revoked, Device A stays signed in, Discord alerted
    const chRes = await deviceA
      .post('/api/auth/change-password')
      .set('x-csrf-token', loginA.body.csrfToken)
      .send({ currentPassword: 'correct-horse-battery', newPassword: 'new-strong-password' });
    assert.equal(chRes.status, 200);
    assert.equal(chRes.body.revokedSessions, 1);
    assert.ok(chRes.body.csrfToken);
    assert.equal(discordAlerts.length, 2);
    assert.match(discordAlerts[1].embeds[0].title, /Password Changed/);

    assert.equal((await deviceA.get('/api/auth/me')).status, 200);
    assert.equal((await deviceB.get('/api/auth/me')).status, 401);

    // Log out all devices revokes Device A too
    const outAll = await deviceA
      .post('/api/auth/logout-all')
      .set('x-csrf-token', chRes.body.csrfToken)
      .send({});
    assert.equal(outAll.status, 200);
    assert.equal((await deviceA.get('/api/auth/me')).status, 401);

    // CLI --force password reset also revokes active sessions
    const deviceC = request.agent(app2);
    const loginC = await deviceC
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'new-strong-password' });
    assert.equal(loginC.status, 200);
    await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'cli-reset-password',
      force: true,
      cost: 4,
    });
    assert.equal((await deviceC.get('/api/auth/me')).status, 401);
  });

  it('rate-limits workspace invites at 10 per hour', async () => {
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    const csrf = loginRes.body.csrfToken;

    for (let i = 0; i < 10; i += 1) {
      const r = await agent
        .post('/api/workspace/invites')
        .set('x-csrf-token', csrf)
        .send({ handle: `@nobody_${i}` });
      assert.equal(r.status, 404);
    }
    const eleventh = await agent
      .post('/api/workspace/invites')
      .set('x-csrf-token', csrf)
      .send({ handle: '@nobody_11' });
    assert.equal(eleventh.status, 429);
    assert.equal(eleventh.body.error, 'rate_limited');
  });

  it('pushes SSE live updates to same-workspace subscribers and isolates other workspaces', async () => {
    assert.equal((await request(app).get('/api/events')).status, 401);

    await createOrUpdateUser({
      db,
      username: 'other',
      password: 'other-password-123',
      add: true,
      cost: 4,
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const rikLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'rik', password: 'correct-horse-battery' }),
      });
      const rikCookie = rikLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const rikCsrf = (await rikLogin.json()).csrfToken;

      const otherLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'other', password: 'other-password-123' }),
      });
      const otherCookie = otherLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const otherCsrf = (await otherLogin.json()).csrfToken;

      const ac = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/events`, {
        headers: { Cookie: rikCookie },
        signal: ac.signal,
      });
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);

      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const readUntil = async (needle) => {
        while (!buf.includes(needle)) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
        }
      };

      await readUntil(': connected');

      // Other workspace expense mutation must NOT notify rik
      const otherCatsRes = await fetch(`${baseUrl}/api/categories`, {
        headers: { Cookie: otherCookie },
      });
      const otherCatId = (await otherCatsRes.json()).categories[0].id;
      await fetch(`${baseUrl}/api/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: otherCookie, 'x-csrf-token': otherCsrf },
        body: JSON.stringify({
          amount: 15000,
          description: 'Other workspace item',
          categoryId: otherCatId,
          spentOn: '2026-11-08',
        }),
      });

      // Rik workspace expense mutation MUST push event: update with topic: expenses
      const rikCatsRes = await fetch(`${baseUrl}/api/categories`, {
        headers: { Cookie: rikCookie },
      });
      const rikCatId = (await rikCatsRes.json()).categories[0].id;
      await fetch(`${baseUrl}/api/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rikCookie, 'x-csrf-token': rikCsrf },
        body: JSON.stringify({
          amount: 25000,
          description: 'Phone coffee',
          categoryId: rikCatId,
          spentOn: '2026-11-08',
        }),
      });

      await readUntil('data: {"topic":"expenses"}');
      assert.equal(buf.match(/event: update/g).length, 1);
      ac.abort();
      await reader.cancel().catch(() => {});
    } finally {
      app.locals.services.eventsHub.closeAll();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
