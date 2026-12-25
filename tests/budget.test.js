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
    discordWebhookUrl: 'https://discord.com/api/webhooks/999/test-token',
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    backupDir: './data/backups',
  };
}

describe('Budgeting, salary overrides, habits, and Discord alerts', () => {
  let db;
  let app;
  let agent;
  let discordPayloads;

  beforeEach(async () => {
    discordPayloads = [];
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
      fetchImpl: async (_url, opts) => {
        if (typeof opts.body === 'string') {
          discordPayloads.push(JSON.parse(opts.body));
        } else if (opts.body && typeof opts.body.get === 'function') {
          discordPayloads.push(JSON.parse(opts.body.get('payload_json')));
        }
        return new Response('{}', { status: 200 });
      },
      // 2026-11-08 in Asia/Jakarta -> cycle is 2026-10-25 to 2026-11-24 (elapsedDays = 15)
      getNow: () => Date.parse('2026-11-08T05:00:00Z'),
    });
    agent = request.agent(app);
  });

  afterEach(() => {
    db.close();
  });

  it('protects /budget and /api/budget behind session authentication', async () => {
    const pageRes = await request(app).get('/budget');
    assert.equal(pageRes.status, 302);
    assert.equal(pageRes.headers.location, '/login');

    const apiRes = await request(app).get('/api/budget');
    assert.equal(apiRes.status, 401);
  });

  it('manages salary profile, cycle overrides, category budgets, habits, HTML report, and 80%/100% alerts', async () => {
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    assert.equal(loginRes.status, 200);
    const csrf = loginRes.body.csrfToken;

    // Authenticated /budget page loads cleanly
    const budgetPage = await agent.get('/budget');
    assert.equal(budgetPage.status, 200);
    assert.match(budgetPage.text, /Budget &amp; Habits/);

    // Initial state is unconfigured
    const initial = await agent.get('/api/budget');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.configured, false);
    assert.equal(initial.body.cycle.start, '2026-10-25');
    assert.equal(initial.body.cycle.end, '2026-11-24');

    // Rejects savingsTarget > monthlySalary
    const invalidProfile = await agent
      .put('/api/budget/profile')
      .set('x-csrf-token', csrf)
      .send({ monthlySalary: 5_000_000, savingsTarget: 6_000_000 });
    assert.equal(invalidProfile.status, 400);

    // Save default monthly salary Rp 10.000.000 and savings goal Rp 2.000.000 -> spendable Rp 8.000.000
    const savedProfile = await agent
      .put('/api/budget/profile')
      .set('x-csrf-token', csrf)
      .send({ monthlySalary: 10_000_000, savingsTarget: 2_000_000 });
    assert.equal(savedProfile.status, 200);
    assert.equal(savedProfile.body.configured, true);
    assert.equal(savedProfile.body.income.totalIncome, 10_000_000);
    assert.equal(savedProfile.body.income.spendableBudget, 8_000_000);
    assert.equal(savedProfile.body.income.effectiveBudget, 8_000_000);

    // Add extra bonus income of Rp 2.000.000 for this cycle -> totalIncome Rp 12M, spendable Rp 10M
    const cycleAdjusted = await agent
      .put('/api/budget/cycle')
      .set('x-csrf-token', csrf)
      .send({
        cycleDate: '2026-11-08',
        extraIncome: 2_000_000,
        note: 'Project bonus',
      });
    assert.equal(cycleAdjusted.status, 200);
    assert.equal(cycleAdjusted.body.income.totalIncome, 12_000_000);
    assert.equal(cycleAdjusted.body.income.effectiveBudget, 10_000_000);
    assert.equal(cycleAdjusted.body.cycleOverride.note, 'Project bonus');

    // Clear cycle override -> reverts to Rp 10M income, Rp 8M spendable
    const cleared = await agent
      .delete('/api/budget/cycle?date=2026-11-08')
      .set('x-csrf-token', csrf);
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.income.totalIncome, 10_000_000);
    assert.equal(cleared.body.income.effectiveBudget, 8_000_000);

    // Set Food category monthly limit to Rp 1.000.000
    const catsRes = await agent.get('/api/categories');
    const foodCat = catsRes.body.categories.find((c) => c.name === 'Food');
    const shoppingCat = catsRes.body.categories.find((c) => c.name === 'Shopping');
    assert.ok(foodCat && shoppingCat);

    const catBudgetsRes = await agent
      .put('/api/budget/categories')
      .set('x-csrf-token', csrf)
      .send({
        budgets: [
          { categoryId: foodCat.id, monthlyLimit: 1_000_000 },
          { categoryId: shoppingCat.id, monthlyLimit: 2_000_000 },
        ],
      });
    assert.equal(catBudgetsRes.status, 200);
    assert.equal(catBudgetsRes.body.income.allocatedCategoryTotal, 3_000_000);
    assert.equal(catBudgetsRes.body.income.unallocatedBudget, 5_000_000);

    // Log a prior-cycle expense so same-pace comparison works
    await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrf)
      .send({
        amount: 500_000,
        description: 'Prior cycle groceries',
        categoryId: foodCat.id,
        spentOn: '2026-09-28',
      });

    // Log weekday Food expense Rp 850.000 -> crosses 80% of Food Rp 1.000.000 limit!
    await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrf)
      .send({
        amount: 850_000,
        description: 'Weekly meal prep',
        categoryId: foodCat.id,
        spentOn: '2026-11-04', // Wednesday
      });

    // Another small Food expense Rp 50.000 (now 90% of Food limit) -> must NOT duplicate 80% alert
    await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrf)
      .send({
        amount: 50_000,
        description: 'Coffee and snack',
        categoryId: foodCat.id,
        spentOn: '2026-11-05', // Thursday
      });

    // Weekend Shopping expense Rp 5.600.000 -> total cycle spend = 6.500.000 (81.25% of Rp 8M overall budget -> overall 80% alert!)
    await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrf)
      .send({
        amount: 5_600_000,
        description: 'New monitor on weekend',
        categoryId: shoppingCat.id,
        spentOn: '2026-11-07', // Saturday -> also crosses Shopping 100% limit!
      });

    // Food expense Rp 150.000 -> Food reaches Rp 1.050.000 (105% -> triggers Food 100% alert!)
    await agent
      .post('/api/expenses')
      .set('x-csrf-token', csrf)
      .send({
        amount: 150_000,
        description: 'Sunday brunch',
        categoryId: foodCat.id,
        spentOn: '2026-11-08', // Sunday
      });

    const alertRows = db
      .prepare("SELECT payload FROM notifications WHERE kind = 'budget_alert' ORDER BY id ASC")
      .all()
      .map((r) => JSON.parse(r.payload));

    const alertKeys = alertRows.map((a) => `${a.scope}@${a.threshold}`);
    assert.deepEqual(alertKeys, [
      `category:${foodCat.id}@80`,
      'overall@80',
      `category:${shoppingCat.id}@100`,
      `category:${foodCat.id}@100`,
    ]);

    // Process outbox and verify Discord embeds include Budget Left and alert embeds
    await app.locals.services.notificationsService.processDue({ limit: 50 });
    assert.ok(discordPayloads.length >= 9);
    const expenseEmbedWithBudget = discordPayloads.find(
      (p) => p.embeds?.[0]?.description === 'Sunday brunch',
    );
    assert.ok(expenseEmbedWithBudget);
    const budgetLeftField = expenseEmbedWithBudget.embeds[0].fields.find(
      (f) => f.name === 'Budget Left',
    );
    assert.ok(budgetLeftField);
    assert.match(budgetLeftField.value, /Rp 1\.350\.000/);

    // Check habits & summary endpoints
    const overviewRes = await agent.get('/api/budget');
    assert.equal(overviewRes.status, 200);
    const ov = overviewRes.body;
    assert.equal(ov.spending.spent, 6_650_000);
    assert.equal(ov.spending.remainingBudget, 1_350_000);
    assert.equal(ov.habits.noSpendDays, 11); // 15 elapsed days minus 4 active spend days
    assert.ok(ov.habits.weekendMultiplier > 1.5); // Weekend spend is much higher than weekday
    assert.equal(ov.habits.previousCycleComparison.prevSamePaceSpent, 500_000);
    assert.equal(ov.history.length, 6);

    const dashRes = await agent.get('/api/summary');
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.body.budget);
    assert.equal(dashRes.body.budget.configured, true);

    // Check standalone HTML report includes Budget & Savings Summary, Spending Habits, and Category Budget Limits
    const htmlRes = await agent.get('/reports/render?start=2026-10-25&end=2026-11-24');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.text, /Budget &amp; Savings Summary/);
    assert.match(htmlRes.text, /Spending Habits/);
    assert.match(htmlRes.text, /Peak Weekday/);
    assert.match(htmlRes.text, /Budget Limit/);
    assert.match(htmlRes.text, /Rp 10\.000\.000/);
    assert.match(htmlRes.text, /@page\s*\{\s*size:\s*A4 portrait/);
    assert.match(htmlRes.text, /print-color-adjust:\s*exact/);
    assert.match(htmlRes.text, /card-flow/);
    assert.match(htmlRes.text, /beforeprint/);

    // DELETE /api/budget/cycle works even when ?date= is omitted
    const clearDefault = await agent
      .delete('/api/budget/cycle')
      .set('x-csrf-token', csrf);
    assert.equal(clearDefault.status, 200);
    assert.equal(clearDefault.body.cycleOverride, null);
  });
});
