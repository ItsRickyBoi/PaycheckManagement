const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createOrUpdateUser } = require('../scripts/create-user');

function makeTestConfig() {
  return {
    nodeEnv: 'test',
    isProd: false,
    port: 0,
    sessionSecret: 'test-session-secret-0123456789abcdef0123456789abcdef0123456789',
    csrfSecret: 'test-csrf-secret-fedcba9876543210fedcba9876543210fedcba98765432',
    databasePath: ':memory:',
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    backupDir: './data/backups',
  };
}

describe('Colab AI token, export, insight ingestion, and SSE', () => {
  let db;
  let app;

  beforeEach(async () => {
    db = openDatabase(':memory:');
    await createOrUpdateUser({ db, username: 'alice', password: 'password-alice-1', cost: 4 });
    await createOrUpdateUser({ db, username: 'bob', password: 'password-bob-222', cost: 4, add: true });
    app = createApp({
      db,
      config: makeTestConfig(),
      fetchImpl: async () => new Response('{}', { status: 200 }),
      getNow: () => Date.parse('2026-11-08T05:00:00Z'),
    });
  });

  afterEach(() => {
    app.locals.services.eventsHub.closeAll();
    db.close();
  });

  async function loginAs(username, password) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ username, password });
    assert.equal(res.status, 200);
    return { agent, csrf: res.body.csrfToken };
  }

  it('manages hashed per-workspace AI token lifecycle and enforces owner-only mutation', async () => {
    const alice = await loginAs('alice', 'password-alice-1');

    // Initial state: unconfigured
    const initial = await alice.agent.get('/api/ai/token');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.configured, false);
    assert.equal(initial.body.canManage, true);

    // Generate token
    const created = await alice.agent.post('/api/ai/token').set('x-csrf-token', alice.csrf).send({});
    assert.equal(created.status, 201);
    assert.ok(created.body.token.startsWith('st_ai_'));
    const token1 = created.body.token;

    // DB stores hash only, never raw token
    const row = db.prepare('SELECT token_hash, token_prefix FROM workspace_ai_tokens').get();
    assert.ok(row.token_hash);
    assert.notEqual(row.token_hash, token1);
    assert.equal(row.token_prefix, token1.slice(0, 14));

    // Subsequent GET never exposes raw token
    const meta = await alice.agent.get('/api/ai/token');
    assert.equal(meta.status, 200);
    assert.equal(meta.body.configured, true);
    assert.equal(meta.body.token, undefined);

    // Invite Bob into Alice's workspace; Bob as member cannot rotate/revoke
    const bob = await loginAs('bob', 'password-bob-222');
    const bobWs = await bob.agent.get('/api/workspace');
    const inviteRes = await alice.agent
      .post('/api/workspace/invites')
      .set('x-csrf-token', alice.csrf)
      .send({ handle: bobWs.body.me.handle });
    assert.equal(inviteRes.status, 201);
    const bobCheck = await bob.agent.get('/api/workspace');
    const inviteId = bobCheck.body.incomingInvites[0].id;
    const acceptRes = await bob.agent
      .post(`/api/workspace/invites/${inviteId}/respond`)
      .set('x-csrf-token', bob.csrf)
      .send({ action: 'accept' });
    assert.equal(acceptRes.status, 200);

    const bobMeta = await bob.agent.get('/api/ai/token');
    assert.equal(bobMeta.status, 200);
    assert.equal(bobMeta.body.configured, true);
    assert.equal(bobMeta.body.canManage, false);

    const bobGen = await bob.agent.post('/api/ai/token').set('x-csrf-token', bob.csrf).send({});
    assert.equal(bobGen.status, 403);
    const bobDel = await bob.agent.delete('/api/ai/token').set('x-csrf-token', bob.csrf);
    assert.equal(bobDel.status, 403);

    // Rotate invalidates token1
    const rotated = await alice.agent.post('/api/ai/token').set('x-csrf-token', alice.csrf).send({});
    assert.equal(rotated.status, 201);
    const token2 = rotated.body.token;
    assert.notEqual(token2, token1);

    const oldExport = await request(app).get('/api/ai/export').set('Authorization', `Bearer ${token1}`);
    assert.equal(oldExport.status, 401);
    const newExport = await request(app).get('/api/ai/export').set('Authorization', `Bearer ${token2}`);
    assert.equal(newExport.status, 200);

    // Revoke disables token2
    const revoked = await alice.agent.delete('/api/ai/token').set('x-csrf-token', alice.csrf);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.configured, false);

    const afterRevoke = await request(app).get('/api/ai/export').set('Authorization', `Bearer ${token2}`);
    assert.equal(afterRevoke.status, 401);
  });

  it('exports workspace-isolated 6-cycle data, validates insights, and broadcasts SSE update', async () => {
    const alice = await loginAs('alice', 'password-alice-1');
    const bob = await loginAs('bob', 'password-bob-222');

    // Seed Alice expense + budget, and Bob separate expense
    const aliceCats = (await alice.agent.get('/api/categories')).body.categories;
    const bobCats = (await bob.agent.get('/api/categories')).body.categories;

    await alice.agent
      .put('/api/budget/profile')
      .set('x-csrf-token', alice.csrf)
      .send({ monthlySalary: 15000000, savingsTarget: 4000000 });
    await alice.agent
      .post('/api/expenses')
      .set('x-csrf-token', alice.csrf)
      .send({
        amount: 85000,
        description: 'Alice coffee beans',
        categoryId: aliceCats[0].id,
        spentOn: '2026-11-05',
      });
    await bob.agent
      .post('/api/expenses')
      .set('x-csrf-token', bob.csrf)
      .send({
        amount: 500000,
        description: 'Bob secret dinner',
        categoryId: bobCats[0].id,
        spentOn: '2026-11-05',
      });

    const tokRes = await alice.agent.post('/api/ai/token').set('x-csrf-token', alice.csrf).send({});
    const token = tokRes.body.token;

    // Missing Bearer rejected
    const unauth = await request(app).get('/api/ai/export');
    assert.equal(unauth.status, 401);

    // Export returns only Alice's workspace data
    const exp = await request(app).get('/api/ai/export').set('Authorization', `Bearer ${token}`);
    assert.equal(exp.status, 200);
    assert.equal(exp.body.period.cycleCount, 6);
    assert.equal(exp.body.currentCycle.totalIncome, 15000000);
    assert.equal(exp.body.currentCycle.spent, 85000);
    assert.equal(exp.body.expenses.length, 1);
    assert.equal(exp.body.expenses[0].description, 'Alice coffee beans');
    assert.ok(Array.isArray(exp.body.savings.holdings));

    // Invalid insight rejected with 400
    const badInsight = await request(app)
      .post('/api/ai/insights')
      .set('Authorization', `Bearer ${token}`)
      .send({
        periodStart: '2026-11-24',
        periodEnd: '2026-10-25',
        modelName: 'Qwen2.5-7B-Instruct-4bit',
        spendingScore: 150,
        savingScore: 80,
        summary: 'Invalid',
        findings: [],
        tips: [],
      });
    assert.equal(badInsight.status, 400);

    // Connect Alice to SSE on a live ephemeral port to verify 'ai' topic broadcast
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    let sseReq;
    try {
      const loginCookie = (
        await request(`http://127.0.0.1:${port}`)
          .post('/api/auth/login')
          .send({ username: 'alice', password: 'password-alice-1' })
      ).headers['set-cookie'];

      const received = await new Promise((resolve, reject) => {
        let buf = '';
        let posted = false;
        sseReq = http.get(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/events',
            headers: { Cookie: loginCookie.join('; ') },
          },
          (res) => {
            res.setEncoding('utf8');
            res.on('data', async (chunk) => {
              buf += chunk;
              if (!posted && buf.includes(': connected')) {
                posted = true;
                try {
                  const postRes = await request(`http://127.0.0.1:${port}`)
                    .post('/api/ai/insights')
                    .set('Authorization', `Bearer ${token}`)
                    .send({
                      periodStart: '2026-05-25',
                      periodEnd: '2026-11-24',
                      modelName: 'Qwen2.5-7B-Instruct-4bit',
                      spendingScore: 84,
                      savingScore: 78,
                      summary: 'Spending is well within budget and savings pace is healthy.',
                      findings: [
                        {
                          area: 'spending',
                          tone: 'positive',
                          title: 'On-track cycle pace',
                          detail: 'Spent Rp 85.000 against Rp 11.000.000 budget.',
                        },
                      ],
                      tips: ['Automate savings transfer on the 25th each month.'],
                      metrics: { expenseCount: 1, avgSavingsRatePct: 26.7 },
                    });
                  assert.equal(postRes.status, 201);
                } catch (err) {
                  reject(err);
                }
              }
              if (buf.includes('"topic":"ai"')) {
                resolve(buf);
              }
            });
          },
        );
        sseReq.on('error', reject);
        setTimeout(() => reject(new Error(`Timed out waiting for AI SSE event. Buffer: ${buf}`)), 4000);
      });

      assert.ok(received.includes('event: update'));
      assert.ok(received.includes('"topic":"ai"'));
    } finally {
      if (sseReq) sseReq.destroy();
      app.locals.services.eventsHub.closeAll();
      await new Promise((resolve) => server.close(resolve));
    }

    // Alice reads latest insight; Bob (separate workspace) sees null
    const aliceLatest = await alice.agent.get('/api/ai/latest');
    assert.equal(aliceLatest.status, 200);
    assert.equal(aliceLatest.body.colabUrl, 'https://colab.research.google.com/');
    assert.equal(aliceLatest.body.insight.spendingScore, 84);
    assert.equal(aliceLatest.body.insight.savingScore, 78);
    assert.equal(aliceLatest.body.insight.findings.length, 1);
    assert.equal(aliceLatest.body.insight.tips.length, 1);

    const bobLatest = await bob.agent.get('/api/ai/latest');
    assert.equal(bobLatest.status, 200);
    assert.equal(bobLatest.body.insight, null);

    // lastUsedAt was recorded on token
    const metaAfter = await alice.agent.get('/api/ai/token');
    assert.ok(metaAfter.body.lastUsedAt);
  });
});
