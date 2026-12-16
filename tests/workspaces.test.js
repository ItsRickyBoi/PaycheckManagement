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

describe('Workspaces, auto-generated handles, and partner collaboration', () => {
  let db;
  let app;
  let rikUser;
  let partnerUser;
  let discordPayloads;

  beforeEach(async () => {
    discordPayloads = [];
    db = openDatabase(':memory:');
    rikUser = await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'correct-horse-battery',
      displayName: 'Rik',
      cost: 4,
    });
    partnerUser = await createOrUpdateUser({
      db,
      username: 'sara',
      password: 'partner-secret-password',
      displayName: 'Sara',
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
      getNow: () => Date.parse('2026-12-10T05:00:00Z'),
    });
  });

  afterEach(() => {
    db.close();
  });

  it('auto-generates unique handles, isolates workspaces until invite accepted, shares with attribution, and revokes on removal', async () => {
    assert.match(rikUser.handle, /^@rik_[a-z0-9]{4}$/);
    assert.match(partnerUser.handle, /^@sara_[a-z0-9]{4}$/);
    assert.notEqual(rikUser.handle, partnerUser.handle);
    assert.notEqual(rikUser.workspaceId, partnerUser.workspaceId);

    const rikAgent = request.agent(app);
    const partnerAgent = request.agent(app);

    const rikLogin = await rikAgent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(rikLogin.status, 200);
    assert.equal(rikLogin.body.user.handle, rikUser.handle);
    const rikCsrf = rikLogin.body.csrfToken;

    // Partner can log in using their auto-generated @handle
    const partnerLogin = await partnerAgent
      .post('/api/auth/login')
      .send({ username: partnerUser.handle, password: 'partner-secret-password' });
    assert.equal(partnerLogin.status, 200);
    assert.equal(partnerLogin.body.user.handle, partnerUser.handle);
    const partnerCsrf = partnerLogin.body.csrfToken;

    // Rik logs an expense and sets a budget in his workspace
    const rikCats = (await rikAgent.get('/api/categories')).body.categories;
    const rikExp = await rikAgent
      .post('/api/expenses')
      .set('x-csrf-token', rikCsrf)
      .send({
        amount: 75_000,
        description: 'Groceries',
        categoryId: rikCats[0].id,
        spentOn: '2026-12-10',
      });
    assert.equal(rikExp.status, 201);

    await rikAgent
      .put('/api/budget/profile')
      .set('x-csrf-token', rikCsrf)
      .send({ monthlySalary: 12_000_000, savingsTarget: 3_000_000 });

    // Before accepting invite, Partner cannot see Rik's expense or budget
    const partnerExpBefore = await partnerAgent.get('/api/expenses');
    assert.equal(partnerExpBefore.body.items.length, 0);
    const partnerBudgetBefore = await partnerAgent.get('/api/budget');
    assert.equal(partnerBudgetBefore.body.profile.monthlySalary, 0);

    // Rik renames workspace and invites Partner by @handle
    const renamed = await rikAgent
      .put('/api/workspace/name')
      .set('x-csrf-token', rikCsrf)
      .send({ name: 'Rik & Sara Home' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.workspace.name, 'Rik & Sara Home');

    const invited = await rikAgent
      .post('/api/workspace/invites')
      .set('x-csrf-token', rikCsrf)
      .send({ handle: partnerUser.handle });
    assert.equal(invited.status, 201);
    assert.equal(invited.body.outgoingInvites.length, 1);

    // Partner sees pending invite and accepts it
    const partnerWs = await partnerAgent.get('/api/workspace');
    assert.equal(partnerWs.body.incomingInvites.length, 1);
    const inviteId = partnerWs.body.incomingInvites[0].id;

    const accepted = await partnerAgent
      .post(`/api/workspace/invites/${inviteId}/respond`)
      .set('x-csrf-token', partnerCsrf)
      .send({ action: 'accept' });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.workspace.name, 'Rik & Sara Home');
    assert.equal(accepted.body.me.workspaceRole, 'member');
    assert.equal(accepted.body.members.length, 2);

    // Partner now sees Rik's shared expense & budget, and can add her own salary to combine household income
    const sharedBudget = await partnerAgent.get('/api/budget');
    assert.equal(sharedBudget.body.profile.monthlySalary, 12_000_000);
    assert.equal(sharedBudget.body.profile.mySalary, 0);

    const partnerSavedSalary = await partnerAgent
      .put('/api/budget/profile')
      .set('x-csrf-token', partnerCsrf)
      .send({ monthlySalary: 8_000_000, savingsTarget: 5_000_000 });
    assert.equal(partnerSavedSalary.status, 200);
    assert.equal(partnerSavedSalary.body.profile.mySalary, 8_000_000);
    assert.equal(partnerSavedSalary.body.profile.monthlySalary, 20_000_000);
    assert.equal(partnerSavedSalary.body.income.totalIncome, 20_000_000);
    assert.equal(partnerSavedSalary.body.profile.memberSalaries.length, 2);

    const rikCombinedBudget = await rikAgent.get('/api/budget');
    assert.equal(rikCombinedBudget.body.profile.mySalary, 12_000_000);
    assert.equal(rikCombinedBudget.body.profile.monthlySalary, 20_000_000);

    const editedByPartner = await partnerAgent
      .put(`/api/expenses/${rikExp.body.expense.id}`)
      .set('x-csrf-token', partnerCsrf)
      .send({
        amount: 80_000,
        description: 'Groceries + fruit',
        categoryId: rikCats[0].id,
        spentOn: '2026-12-10',
      });
    assert.equal(editedByPartner.status, 200);
    assert.equal(editedByPartner.body.expense.amount, 80_000);

    // Partner cannot rename workspace (owner-only)
    const forbiddenRename = await partnerAgent
      .put('/api/workspace/name')
      .set('x-csrf-token', partnerCsrf)
      .send({ name: 'Hijacked' });
    assert.equal(forbiddenRename.status, 403);

    // Partner adds a new expense -> carries Sara's attribution in API & Discord embed
    const partnerExp = await partnerAgent
      .post('/api/expenses')
      .set('x-csrf-token', partnerCsrf)
      .send({
        amount: 45_000,
        description: 'Coffee together',
        categoryId: rikCats[0].id,
        spentOn: '2026-12-10',
      });
    assert.equal(partnerExp.status, 201);
    assert.equal(partnerExp.body.expense.createdByName, 'Sara');

    const sharedList = await rikAgent.get('/api/expenses');
    assert.equal(sharedList.body.memberCount, 2);
    assert.equal(sharedList.body.items.length, 2);

    // Accepting invite cleans up Sara's vacated solo Personal workspace
    assert.equal(
      db.prepare('SELECT id FROM workspaces WHERE id = ?').get(partnerUser.workspaceId),
      undefined,
    );

    // Shared HTML report shows By Member section, Added By column, and workspace name
    const sharedReport = await rikAgent.get('/reports/render?start=2026-11-25&end=2026-12-24');
    assert.equal(sharedReport.status, 200);
    assert.match(sharedReport.text, /Rik &amp; Sara Home/);
    assert.match(sharedReport.text, /By Member/);
    assert.match(sharedReport.text, /<th>Added By<\/th>/);
    assert.match(sharedReport.text, /Sara/);

    await app.locals.services.notificationsService.processDue();
    const coffeeEmbed = discordPayloads
      .map((p) => p.embeds?.[0])
      .find((e) => e && e.description === 'Coffee together');
    assert.ok(coffeeEmbed);
    assert.ok(coffeeEmbed.fields.some((f) => f.name === 'Added By' && f.value === 'Sara'));

    // Rik removes Partner -> Partner's very next request is immediately isolated to a fresh workspace
    const removed = await rikAgent
      .delete(`/api/workspace/members/${partnerUser.id}`)
      .set('x-csrf-token', rikCsrf);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.members.length, 1);

    const partnerAfterRemoval = await partnerAgent.get('/api/expenses');
    assert.equal(partnerAfterRemoval.status, 200);
    assert.equal(partnerAfterRemoval.body.items.length, 0);
    const partnerWsAfter = await partnerAgent.get('/api/workspace');
    assert.equal(partnerWsAfter.body.me.workspaceRole, 'owner');
    assert.notEqual(partnerWsAfter.body.workspace.id, rikUser.workspaceId);

    // Combined salary returns to Rik's own salary once Sara is removed, and Sara keeps her own salary
    const rikBudgetAfter = await rikAgent.get('/api/budget');
    assert.equal(rikBudgetAfter.body.profile.monthlySalary, 12_000_000);
    const partnerBudgetAfter = await partnerAgent.get('/api/budget');
    assert.equal(partnerBudgetAfter.body.profile.monthlySalary, 8_000_000);
  });
});
