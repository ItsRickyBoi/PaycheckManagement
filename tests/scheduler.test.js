const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const { createOrUpdateUser } = require('../scripts/create-user');
const { buildReportsService } = require('../src/services/reports');
const { buildSavingsService } = require('../src/services/savings');
const { buildDiscordService } = require('../src/services/discord');
const { buildNotificationsService } = require('../src/services/notifications');
const { buildScheduler, runDatabaseBackup } = require('../src/services/scheduler');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function makeTestEnv({ installedAtIso, nowIso, fetchImpl }) {
  const db = openDatabase(':memory:');
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('installed_at', ?)").run(
    installedAtIso,
  );

  let currentMs = Date.parse(nowIso);
  const getNow = () => currentMs;
  const setNow = (iso) => {
    currentMs = Date.parse(iso);
  };

  const config = {
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    discordWebhookUrl: 'https://discord.com/api/webhooks/123/abc',
    backupDir: './data/backups',
  };

  const discordService = buildDiscordService({
    webhookUrl: config.discordWebhookUrl,
    fetchImpl,
  });
  const notificationsService = buildNotificationsService({
    db,
    discordService,
    config,
    getNow,
  });
  const reportsService = buildReportsService({ db, config, getNow });
  const scheduler = buildScheduler({
    db,
    config,
    reportsService,
    discordService,
    notificationsService,
    getNow,
  });

  return { db, config, scheduler, notificationsService, setNow, getNow };
}

describe('Monthly report scheduler & catch-up', () => {
  it('does not send historical reports on first install', async () => {
    let calls = 0;
    const { db, scheduler } = makeTestEnv({
      installedAtIso: '2026-11-08T05:00:00Z',
      nowIso: '2026-11-08T05:05:00Z',
      fetchImpl: async () => {
        calls += 1;
        return new Response('{}', { status: 200 });
      },
    });
    await createOrUpdateUser({ db, username: 'rik', password: 'password123', cost: 4 });

    const due = scheduler.getDueCycles();
    assert.equal(due.length, 0);
    const res = await scheduler.runDueReports();
    assert.equal(res.length, 0);
    assert.equal(calls, 0);
    db.close();
  });

  it('sends on the 24th at/after 23:55 Jakarta time and prevents duplicate runs', async () => {
    const sentFiles = [];
    // 2026-11-24 23:56 Jakarta == 2026-11-24T16:56:00Z
    const { db, scheduler, setNow } = makeTestEnv({
      installedAtIso: '2026-10-26T00:00:00Z',
      nowIso: '2026-11-24T16:50:00Z', // 23:50 Jakarta (5 mins before report time)
      fetchImpl: async (_url, opts) => {
        const file = opts.body.get('files[0]');
        sentFiles.push(file.name);
        return new Response('{}', { status: 200 });
      },
    });
    await createOrUpdateUser({ db, username: 'rik', password: 'password123', cost: 4 });

    // 23:50 Jakarta: not due yet
    assert.equal(scheduler.getDueCycles().length, 0);

    // 23:55 Jakarta: now due!
    setNow('2026-11-24T16:55:00Z');
    const firstRun = await scheduler.runDueReports({ trigger: 'scheduled' });
    assert.equal(firstRun.length, 1);
    assert.equal(firstRun[0].status, 'sent');
    assert.deepEqual(sentFiles, ['spending_2026-10-25_to_2026-11-24.html']);

    // Duplicate trigger for the same cycle must be skipped
    const secondRun = await scheduler.runDueReports({ trigger: 'catchup' });
    assert.equal(secondRun.length, 1);
    assert.equal(secondRun[0].status, 'skipped');
    assert.equal(secondRun[0].reason, 'already_sent');
    assert.equal(sentFiles.length, 1);
    db.close();
  });

  it('caps catch-up after a long outage to the 3 most recent due cycles, oldest first', async () => {
    const sentPeriods = [];
    const { db, scheduler } = makeTestEnv({
      installedAtIso: '2026-01-01T00:00:00Z',
      // 2026-07-01: 6 cycles have ended since install (Jan, Feb, Mar, Apr, May, Jun)
      nowIso: '2026-07-01T02:00:00Z',
      fetchImpl: async (_url, opts) => {
        const file = opts.body.get('files[0]');
        sentPeriods.push(file.name);
        return new Response('{}', { status: 200 });
      },
    });
    await createOrUpdateUser({ db, username: 'rik', password: 'password123', cost: 4 });

    const results = await scheduler.runDueReports({ trigger: 'catchup' });
    assert.equal(results.length, 3);
    assert.deepEqual(sentPeriods, [
      'spending_2026-03-25_to_2026-04-24.html',
      'spending_2026-04-25_to_2026-05-24.html',
      'spending_2026-05-25_to_2026-06-24.html',
    ]);
    db.close();
  });

  it('retries stale sending rows older than 15 minutes', async () => {
    const { db, scheduler, setNow } = makeTestEnv({
      installedAtIso: '2026-10-26T00:00:00Z',
      nowIso: '2026-11-25T01:00:00Z',
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    await createOrUpdateUser({ db, username: 'rik', password: 'password123', cost: 4 });

    // Insert a sending row from 5 minutes ago -> should NOT retry yet
    db.prepare(
      `
      INSERT INTO report_runs (period_start, period_end, status, trigger, attempts, started_at)
      VALUES ('2026-10-25', '2026-11-24', 'sending', 'scheduled', 1, '2026-11-25T00:55:00.000Z')
    `,
    ).run();

    const early = await scheduler.runDueReports();
    assert.equal(early[0].status, 'skipped');
    assert.equal(early[0].reason, 'in_progress');

    // Advance clock past 15 minutes -> stale row is retried and marked sent
    setNow('2026-11-25T01:15:00Z');
    const retried = await scheduler.runDueReports();
    assert.equal(retried[0].status, 'sent');
    db.close();
  });

  it('honors Discord 429 retry_after in outbox without counting as a failed attempt', async () => {
    let callCount = 0;
    const { db, notificationsService, setNow } = makeTestEnv({
      installedAtIso: '2026-10-01T00:00:00Z',
      nowIso: '2026-11-08T10:00:00Z',
      fetchImpl: async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response(JSON.stringify({ retry_after: 10 }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 200 });
      },
    });
    const user = await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'password123',
      cost: 4,
    });

    notificationsService.enqueueExpenseCreated({
      expenseId: 1,
      userId: user.id,
      amount: 50000,
      description: 'Nasi padang',
      spentOn: '2026-11-08',
      category: { id: 1, name: 'Food', color: '#F59E0B' },
    });

    const first = await notificationsService.processDue();
    assert.equal(first[0].status, 'rate_limited');
    const rowAfter429 = db.prepare('SELECT attempts, status FROM notifications WHERE id = 1').get();
    assert.equal(rowAfter429.attempts, 0);
    assert.equal(rowAfter429.status, 'pending');

    // Advance 11 seconds -> retry succeeds
    setNow('2026-11-08T10:00:11Z');
    const second = await notificationsService.processDue();
    assert.equal(second[0].status, 'sent');
    db.close();
  });

  it('writes online SQLite backups and retains only the newest copies', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spending-backup-test-'));
    const db = openDatabase(':memory:');
    try {
      for (let i = 0; i < 4; i += 1) {
        await runDatabaseBackup(db, tmpDir, {
          keep: 2,
          now: Date.parse(`2026-11-0${i + 1}T03:00:00Z`),
        });
      }
      const files = fs.readdirSync(tmpDir).sort();
      assert.equal(files.length, 2);
      assert.deepEqual(files, ['app-20261103-030000.db', 'app-20261104-030000.db']);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('queues daily savings report on weekdays at/after 19:30 WIB, deduplicates per day, and skips weekends', async () => {
    const db = openDatabase(':memory:');
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('installed_at', ?)").run(
      '2026-12-01T00:00:00Z',
    );
    const user = await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'password123',
      cost: 4,
    });

    const delivered = [];
    // Thu 2026-12-10 19:20 WIB == 2026-12-10T12:20:00Z (10m before 19:30)
    let currentMs = Date.parse('2026-12-10T12:20:00Z');
    const getNow = () => currentMs;

    const config = {
      timezone: 'Asia/Jakarta',
      monthlyReportTime: '23:55',
      cycleStartDay: 25,
      publicUrl: 'https://spend.example.com',
      discordWebhookUrl: 'https://discord.com/api/webhooks/123/spending',
      discordSavingsWebhookUrl: 'https://discord.com/api/webhooks/456/savings',
      backupDir: './data/backups',
    };

    const fetchImpl = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('https://discord.com/api/webhooks/')) {
        delivered.push({ url: u, body: JSON.parse(opts.body) });
        return new Response('{}', { status: 200 });
      }
      if (u.includes('/funds/RD832.json')) {
        return new Response(
          JSON.stringify({ nav: [{ date: '2026-12-09', nav: 1511.0 }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/funds.json')) {
        return new Response(
          JSON.stringify([
            {
              id: 'RD832',
              name: 'Majoris Pasar Uang Syariah Indonesia',
              type: 'Pasar Uang',
              currency: 'IDR',
              sharia: true,
              active: true,
              nav: 1512.0,
              nav_date: '2026-12-10',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('<html></html>', { status: 200 });
    };

    const discordService = buildDiscordService({
      webhookUrl: config.discordWebhookUrl,
      savingsWebhookUrl: config.discordSavingsWebhookUrl,
      fetchImpl,
    });
    const notificationsService = buildNotificationsService({
      db,
      discordService,
      config,
      getNow,
    });
    const savingsService = buildSavingsService({ db, fetchImpl, getNow });
    const reportsService = buildReportsService({ db, config, savingsService, getNow });
    const scheduler = buildScheduler({
      db,
      config,
      reportsService,
      savingsService,
      discordService,
      notificationsService,
      getNow,
    });

    await savingsService.upsertHolding(user.id, {
      fundId: 'RD832',
      units: 1000,
      investedIdr: 1_500_000,
    });

    // 1. Before 19:30 WIB on Thursday -> not due
    const early = await scheduler.runDailySavingsReport();
    assert.equal(early.status, 'skipped');
    assert.equal(early.reason, 'not_due');

    // 2. At 19:30 WIB on Thursday -> queued & sent to savings webhook
    currentMs = Date.parse('2026-12-10T12:30:00Z');
    const dueRes = await scheduler.runDailySavingsReport();
    assert.equal(dueRes.status, 'queued');
    await notificationsService.processDue();
    assert.equal(delivered.length, 1);
    assert.ok(delivered[0].url.startsWith(config.discordSavingsWebhookUrl));
    assert.match(delivered[0].body.embeds[0].fields[0].value, /\+Rp 1\.000/);

    // 3. Duplicate call same evening -> skipped already_sent
    const dup = await scheduler.runDailySavingsReport();
    assert.equal(dup.status, 'skipped');
    assert.equal(dup.reason, 'already_sent');
    assert.equal(delivered.length, 1);

    // 4. Saturday 19:35 WIB (2026-12-12T12:35:00Z) -> skipped weekend
    currentMs = Date.parse('2026-12-12T12:35:00Z');
    const sat = await scheduler.runDailySavingsReport();
    assert.equal(sat.status, 'skipped');
    assert.equal(sat.reason, 'weekend');

    db.close();
  });

  it('drains skipped expense notifications without clogging savings_report and selects active workspace + preserves 429 retry budget', async () => {
    const db = openDatabase(':memory:');
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('installed_at', ?)").run(
      '2026-10-01T00:00:00Z',
    );
    const u1 = await createOrUpdateUser({ db, username: 'rik', password: 'password123', cost: 4 });
    const u2 = await createOrUpdateUser({
      db,
      username: 'sara',
      password: 'password123',
      add: true,
      cost: 4,
    });
    // Move u1 into u2's workspace and delete u1's empty workspace (simulating vacated id=1)
    db.prepare("UPDATE users SET workspace_id = ?, workspace_role = 'member' WHERE id = ?").run(
      u2.workspaceId,
      u1.id,
    );
    db.prepare('DELETE FROM workspaces WHERE id = ?').run(u1.workspaceId);

    const delivered = [];
    let force429 = true;
    let currentMs = Date.parse('2026-11-24T17:00:00Z');
    const getNow = () => currentMs;

    // 1. Outbox: 25 pending expense rows when DISCORD_WEBHOOK_URL is empty must NOT block savings_report #26
    const cfgNoSpendHook = {
      timezone: 'Asia/Jakarta',
      monthlyReportTime: '23:55',
      cycleStartDay: 25,
      discordWebhookUrl: '',
      discordSavingsWebhookUrl: 'https://discord.com/api/webhooks/456/savings',
    };
    const disc1 = buildDiscordService({
      webhookUrl: '',
      savingsWebhookUrl: cfgNoSpendHook.discordSavingsWebhookUrl,
      fetchImpl: async (url, opts) => {
        delivered.push({ url, body: JSON.parse(opts.body) });
        return new Response('{}', { status: 200 });
      },
    });
    const notif1 = buildNotificationsService({ db, discordService: disc1, config: cfgNoSpendHook, getNow });
    for (let i = 0; i < 25; i += 1) {
      notif1.enqueueExpenseCreated({
        expenseId: i + 1,
        workspaceId: u2.workspaceId,
        amount: 1000,
        description: `Item ${i}`,
        spentOn: '2026-11-24',
        category: { id: 1, name: 'Food', color: '#F59E0B' },
      });
    }
    notif1.enqueueSavingsReport({
      reportDate: '2026-11-24',
      totals: { holdingCount: 1, totalValueIdr: 1000, totalInvestedIdr: 900, totalGainIdr: 100, totalGainPct: 11.11, totalDayGainIdr: 10, totalDayGainPct: 1 },
      holdings: [],
    });
    await notif1.processDue({ limit: 20 });
    await notif1.processDue({ limit: 20 });
    assert.equal(delivered.length, 1);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE status = 'pending'").get().c,
      0,
    );

    // 2. Scheduler picks active workspace (u2) and does not burn attempts on Discord 429
    const cfgWithHook = {
      ...cfgNoSpendHook,
      discordWebhookUrl: 'https://discord.com/api/webhooks/123/spending',
    };
    const disc2 = buildDiscordService({
      webhookUrl: cfgWithHook.discordWebhookUrl,
      fetchImpl: async () => {
        if (force429) {
          return new Response(JSON.stringify({ retry_after: 2 }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 200 });
      },
    });
    const notif2 = buildNotificationsService({ db, discordService: disc2, config: cfgWithHook, getNow });
    const reportsSvc = buildReportsService({ db, config: cfgWithHook, getNow });
    const sched = buildScheduler({
      db,
      config: cfgWithHook,
      reportsService: reportsSvc,
      discordService: disc2,
      notificationsService: notif2,
      getNow,
    });
    const r429 = await sched.runCycleReport(
      { start: '2026-10-25', end: '2026-11-24' },
      { trigger: 'scheduled', atMs: currentMs },
    );
    assert.equal(r429.status, 'rate_limited');
    const runRow = db
      .prepare("SELECT status, attempts FROM report_runs WHERE period_start = '2026-10-25'")
      .get();
    assert.equal(runRow.attempts, 0);

    force429 = false;
    const rSent = await sched.runCycleReport(
      { start: '2026-10-25', end: '2026-11-24' },
      { trigger: 'catchup', atMs: currentMs },
    );
    assert.equal(rSent.status, 'sent');
    db.close();
  });
});
