const fs = require('node:fs');
const path = require('node:path');
const cron = require('node-cron');
const { DateTime } = require('luxon');
const { nowInZone, parseISODate } = require('../lib/dates');
const { cyclesEndedBetween } = require('../lib/cycle');
const { renderReport } = require('../report/renderReport');

const STALE_SENDING_MS = 15 * 60 * 1000;
const MAX_REPORT_ATTEMPTS = 5;
const MAX_CATCHUP_CYCLES = 3;
const SAVINGS_REPORT_HOUR = 19;
const SAVINGS_REPORT_MINUTE = 30;

function parseReportTime(hhmm = '23:55') {
  const [h, m] = String(hhmm)
    .split(':')
    .map((n) => Number(n));
  return { hour: Number.isFinite(h) ? h : 23, minute: Number.isFinite(m) ? m : 55 };
}

function cycleDueMillis(cycleEndStr, reportTimeStr, zone) {
  const { hour, minute } = parseReportTime(reportTimeStr);
  const dt = DateTime.fromISO(cycleEndStr, { zone }).set({
    hour,
    minute,
    second: 0,
    millisecond: 0,
  });
  return dt.toMillis();
}

function parseInstalledAt(rawValue, zone) {
  if (!rawValue) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) {
    const dt = parseISODate(rawValue, zone);
    return dt ? { date: rawValue, millis: dt.startOf('day').toMillis() } : null;
  }
  const dt = DateTime.fromISO(rawValue, { zone });
  if (!dt.isValid) return null;
  return { date: dt.toISODate(), millis: dt.toMillis() };
}

async function runDatabaseBackup(db, backupDir, { keep = 14, now = Date.now() } = {}) {
  const resolvedDir = path.resolve(backupDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const stamp = DateTime.fromMillis(typeof now === 'number' ? now : now.getTime())
    .toUTC()
    .toFormat('yyyyLLdd-HHmmss');
  const dest = path.join(resolvedDir, `app-${stamp}.db`);
  await db.backup(dest);

  const files = fs
    .readdirSync(resolvedDir)
    .filter((f) => /^app-\d{8}-\d{6}\.db$/.test(f))
    .sort()
    .reverse();

  for (const oldFile of files.slice(keep)) {
    try {
      fs.unlinkSync(path.join(resolvedDir, oldFile));
    } catch {
      // ignore cleanup failure
    }
  }
  return dest;
}

function buildScheduler({
  db,
  config,
  reportsService,
  savingsService,
  discordService,
  notificationsService,
  logger,
  getNow,
}) {
  const nowMs = () => (getNow ? getNow() : Date.now());

  function getDueCycles(atMs = nowMs()) {
    const metaRow = db.prepare("SELECT value FROM meta WHERE key = 'installed_at'").get();
    const installed = parseInstalledAt(metaRow?.value, config.timezone);
    const nowDt = nowInZone(config.timezone, atMs);
    const todayStr = nowDt.toISODate();

    const fromDate = installed ? installed.date : todayStr;
    const candidates = cyclesEndedBetween(fromDate, todayStr, config.cycleStartDay);

    const eligible = candidates.filter((cycle) => {
      const dueMs = cycleDueMillis(cycle.end, config.monthlyReportTime, config.timezone);
      if (atMs < dueMs) return false;
      if (installed && dueMs <= installed.millis) return false;
      return true;
    });

    return eligible.slice(-MAX_CATCHUP_CYCLES);
  }

  const claimRunTx = db.transaction((periodStart, periodEnd, trigger, atMs) => {
    const nowIso = new Date(atMs).toISOString();
    const inserted = db
      .prepare(
        `
        INSERT INTO report_runs (period_start, period_end, status, trigger, attempts, started_at)
        VALUES (?, ?, 'sending', ?, 1, ?)
        ON CONFLICT(period_start, period_end) DO NOTHING
      `,
      )
      .run(periodStart, periodEnd, trigger, nowIso);

    if (inserted.changes === 1) {
      return { claimed: true, attempts: 1 };
    }

    const existing = db
      .prepare(
        'SELECT id, status, attempts, started_at FROM report_runs WHERE period_start = ? AND period_end = ?',
      )
      .get(periodStart, periodEnd);

    if (!existing) return { claimed: false, reason: 'missing' };
    if (existing.status === 'sent') return { claimed: false, reason: 'already_sent' };
    if (existing.attempts >= MAX_REPORT_ATTEMPTS) {
      return { claimed: false, reason: 'max_attempts' };
    }

    if (existing.status === 'sending') {
      const startedMs = Date.parse(existing.started_at);
      const isStale = Number.isFinite(startedMs) && atMs - startedMs >= STALE_SENDING_MS;
      if (!isStale) return { claimed: false, reason: 'in_progress' };
    }

    const nextAttempts = existing.attempts + 1;
    db.prepare(
      `
      UPDATE report_runs
      SET status = 'sending', trigger = ?, attempts = ?, started_at = ?
      WHERE id = ?
    `,
    ).run(trigger, nextAttempts, nowIso, existing.id);

    return { claimed: true, attempts: nextAttempts };
  });

  function getPrimaryWorkspace() {
    return db
      .prepare(
        `
        SELECT w.id
        FROM workspaces w
        WHERE EXISTS (SELECT 1 FROM users u WHERE u.workspace_id = w.id)
        ORDER BY w.id ASC
        LIMIT 1
      `,
      )
      .get();
  }

  async function runCycleReport(cycle, { trigger = 'catchup', atMs = nowMs() } = {}) {
    const workspace = getPrimaryWorkspace();
    if (!workspace) {
      return { periodStart: cycle.start, periodEnd: cycle.end, status: 'skipped_no_user' };
    }

    const claim = claimRunTx(cycle.start, cycle.end, trigger, atMs);
    if (!claim.claimed) {
      return {
        periodStart: cycle.start,
        periodEnd: cycle.end,
        status: 'skipped',
        reason: claim.reason,
      };
    }

    try {
      const reportData = reportsService.getReportData(workspace.id, {
        start: cycle.start,
        end: cycle.end,
      });
      const html = renderReport(reportData, { timezone: config.timezone });
      const sendRes = await discordService.sendMonthlyReport({
        start: cycle.start,
        end: cycle.end,
        total: reportData.totals.total,
        count: reportData.totals.count,
        dailyAverage: reportData.totals.dailyAverage,
        byCategory: reportData.byCategory,
        budget: reportData.budget,
        html,
        publicUrl: config.publicUrl,
      });

      const finishedIso = new Date(nowMs()).toISOString();
      if (sendRes.ok) {
        db.prepare(
          `
          UPDATE report_runs
          SET status = 'sent', sent_at = ?, last_error = NULL
          WHERE period_start = ? AND period_end = ?
        `,
        ).run(finishedIso, cycle.start, cycle.end);
        logger?.info({ cycle, trigger }, 'Monthly report sent to Discord');
        return { periodStart: cycle.start, periodEnd: cycle.end, status: 'sent' };
      }

      if (sendRes.rateLimited) {
        const errMsg = 'Discord rate limited (429)';
        db.prepare(
          `
          UPDATE report_runs
          SET status = 'failed', attempts = MAX(0, attempts - 1), last_error = ?
          WHERE period_start = ? AND period_end = ?
        `,
        ).run(errMsg, cycle.start, cycle.end);
        logger?.warn({ cycle, trigger, retryAfterMs: sendRes.retryAfterMs }, 'Monthly report rate-limited by Discord');
        return { periodStart: cycle.start, periodEnd: cycle.end, status: 'rate_limited', error: errMsg };
      }

      const errMsg = sendRes.error || 'Discord send failed';
      db.prepare(
        `
        UPDATE report_runs
        SET status = 'failed', last_error = ?
        WHERE period_start = ? AND period_end = ?
      `,
      ).run(errMsg, cycle.start, cycle.end);
      logger?.warn({ cycle, trigger, error: errMsg }, 'Monthly report failed to send');
      return { periodStart: cycle.start, periodEnd: cycle.end, status: 'failed', error: errMsg };
    } catch (err) {
      const errMsg = err?.message || 'Unexpected report error';
      db.prepare(
        `
        UPDATE report_runs
        SET status = 'failed', last_error = ?
        WHERE period_start = ? AND period_end = ?
      `,
      ).run(errMsg, cycle.start, cycle.end);
      logger?.error({ cycle, trigger, err: { message: errMsg } }, 'Monthly report crashed');
      return { periodStart: cycle.start, periodEnd: cycle.end, status: 'failed', error: errMsg };
    }
  }

  async function runDueReports({ trigger = 'catchup', atMs = nowMs() } = {}) {
    const due = getDueCycles(atMs);
    const results = [];
    for (const cycle of due) {
      results.push(await runCycleReport(cycle, { trigger, atMs }));
    }
    return results;
  }

  const claimSavingsDayTx = db.transaction((todayStr, report) => {
    const sentMeta = db
      .prepare("SELECT value FROM meta WHERE key = 'last_savings_report_date'")
      .get();
    if (sentMeta?.value === todayStr) return false;
    db.prepare(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_savings_report_date', ?)",
    ).run(todayStr);
    notificationsService.enqueueSavingsReport(report);
    return true;
  });

  async function runDailySavingsReport({ trigger = 'scheduled', atMs = nowMs() } = {}) {
    if (!savingsService || !config.discordSavingsWebhookUrl) {
      return { status: 'skipped', reason: 'webhook_unconfigured' };
    }

    const nowDt = nowInZone(config.timezone, atMs);
    const todayStr = nowDt.toISODate();
    if (nowDt.weekday > 5) {
      return { date: todayStr, status: 'skipped', reason: 'weekend' };
    }

    const dueMs = nowDt
      .set({
        hour: SAVINGS_REPORT_HOUR,
        minute: SAVINGS_REPORT_MINUTE,
        second: 0,
        millisecond: 0,
      })
      .toMillis();
    if (atMs < dueMs) {
      return { date: todayStr, status: 'skipped', reason: 'not_due' };
    }

    const metaRow = db.prepare("SELECT value FROM meta WHERE key = 'installed_at'").get();
    const installed = parseInstalledAt(metaRow?.value, config.timezone);
    if (installed && dueMs <= installed.millis) {
      return { date: todayStr, status: 'skipped', reason: 'before_install' };
    }

    const sentMeta = db
      .prepare("SELECT value FROM meta WHERE key = 'last_savings_report_date'")
      .get();
    if (sentMeta?.value === todayStr) {
      return { date: todayStr, status: 'skipped', reason: 'already_sent' };
    }

    const workspace = getPrimaryWorkspace();
    if (!workspace) {
      return { date: todayStr, status: 'skipped_no_user' };
    }

    await savingsService.syncNavs(workspace.id);
    const report = await savingsService.getDailyReport(workspace.id, { reportDate: todayStr });
    if (!report.holdings || report.holdings.length === 0) {
      return { date: todayStr, status: 'skipped', reason: 'no_holdings' };
    }

    const claimed = claimSavingsDayTx(todayStr, report);
    if (!claimed) {
      return { date: todayStr, status: 'skipped', reason: 'already_sent' };
    }

    logger?.info({ date: todayStr, trigger }, 'Daily savings report queued for Discord');
    return { date: todayStr, status: 'queued' };
  }

  function start() {
    if (typeof notificationsService.setAutoFlush === 'function') {
      notificationsService.setAutoFlush(true);
    }
    const { hour, minute } = parseReportTime(config.monthlyReportTime);
    const endDay = config.cycleStartDay === 1 ? 28 : config.cycleStartDay - 1;

    const scheduledReportTask = cron.schedule(
      `${minute} ${hour} ${endDay} * *`,
      () => {
        runDueReports({ trigger: 'scheduled' }).catch((err) =>
          logger?.error({ err: { message: err?.message } }, 'Scheduled report job error'),
        );
      },
      { timezone: config.timezone },
    );

    const hourlyCatchupTask = cron.schedule(
      '5 * * * *',
      () => {
        runDueReports({ trigger: 'catchup' }).catch((err) =>
          logger?.error({ err: { message: err?.message } }, 'Hourly catch-up job error'),
        );
        if (savingsService) {
          savingsService
            .syncAllUsers({ force: false })
            .catch(() => {})
            .then(() => runDailySavingsReport({ trigger: 'catchup' }))
            .catch((err) =>
              logger?.error({ err: { message: err?.message } }, 'Savings catch-up job error'),
            );
        }
      },
      { timezone: config.timezone },
    );

    const dailyNavTask = cron.schedule(
      '30 8,19 * * *',
      () => {
        if (savingsService) {
          savingsService
            .syncAllUsers({ force: true })
            .catch(() => {})
            .then(() => runDailySavingsReport({ trigger: 'scheduled' }))
            .catch((err) =>
              logger?.error({ err: { message: err?.message } }, 'Daily savings report job error'),
            );
        }
      },
      { timezone: config.timezone },
    );

    const backupTask = cron.schedule(
      '0 3 * * *',
      () => {
        runDatabaseBackup(db, config.backupDir)
          .then((file) => logger?.info({ file }, 'Nightly database backup completed'))
          .catch((err) =>
            logger?.error({ err: { message: err?.message } }, 'Nightly database backup failed'),
          );
      },
      { timezone: config.timezone },
    );

    const outboxTimer = setInterval(() => {
      notificationsService.processDue().catch((err) =>
        logger?.error({ err: { message: err?.message } }, 'Outbox worker error'),
      );
    }, 15 * 1000);
    if (typeof outboxTimer.unref === 'function') outboxTimer.unref();

    // Initial catch-up and outbox flush on boot
    setImmediate(() => {
      notificationsService.processDue().catch(() => {});
      runDueReports({ trigger: 'catchup' }).catch(() => {});
      if (savingsService) {
        savingsService
          .syncAllUsers({ force: false })
          .catch(() => {})
          .then(() => runDailySavingsReport({ trigger: 'catchup' }))
          .catch(() => {});
      }
    });

    return {
      stop() {
        if (typeof notificationsService.setAutoFlush === 'function') {
          notificationsService.setAutoFlush(false);
        }
        scheduledReportTask.stop();
        hourlyCatchupTask.stop();
        dailyNavTask.stop();
        backupTask.stop();
        clearInterval(outboxTimer);
      },
    };
  }

  return {
    getDueCycles,
    runCycleReport,
    runDueReports,
    runDailySavingsReport,
    start,
  };
}

module.exports = {
  buildScheduler,
  runDatabaseBackup,
  STALE_SENDING_MS,
  MAX_REPORT_ATTEMPTS,
  MAX_CATCHUP_CYCLES,
};
