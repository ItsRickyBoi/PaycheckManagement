const { cycleFor } = require('../lib/cycle');

// Exponential backoff schedule per ARCHITECTURE.md section 9.1: 30s, 2m, 10m, 1h, 6h, up to 8 attempts.
const BACKOFF_MS = [
  30 * 1000,
  2 * 60 * 1000,
  10 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];
const MAX_ATTEMPTS = 8;

function backoffDelayMs(attemptNumber) {
  const idx = Math.max(0, Math.min(BACKOFF_MS.length - 1, attemptNumber - 1));
  return BACKOFF_MS[idx];
}

function buildNotificationsService({ db, discordService, budgetsService = null, config, logger, getNow }) {
  const nowMs = () => (getNow ? getNow() : Date.now());
  let running = false;
  let autoFlush = false;
  let linkedBudgetsService = budgetsService;

  function setAutoFlush(enabled) {
    autoFlush = Boolean(enabled);
  }

  function setBudgetsService(svc) {
    linkedBudgetsService = svc || null;
  }

  function enqueueNotification(kind, payload) {
    const nowIso = new Date(nowMs()).toISOString();
    const info = db
      .prepare(
        `
        INSERT INTO notifications (kind, payload, status, attempts, next_attempt_at, created_at)
        VALUES (?, ?, 'pending', 0, ?, ?)
      `,
      )
      .run(kind, JSON.stringify(payload), nowIso, nowIso);
    if (autoFlush) {
      setImmediate(() => {
        processDue().catch(() => {});
      });
    }
    return Number(info.lastInsertRowid);
  }

  const enqueueExpenseCreated = (payload) => enqueueNotification('expense_created', payload);
  const enqueueBudgetAlert = (payload) => enqueueNotification('budget_alert', payload);
  const enqueueSavingsReport = (payload) => enqueueNotification('savings_report', payload);

  function computeCycleContext(workspaceId, spentOn, categoryId) {
    if (linkedBudgetsService) {
      const snap = linkedBudgetsService.getCycleSnapshot(workspaceId, spentOn);
      const cat = categoryId ? snap.categories.find((c) => c.id === categoryId) : null;
      const categoryLimit = cat?.monthlyLimit || 0;
      const categorySpent = cat?.spent || 0;
      const budget =
        snap.income.effectiveBudget > 0 || categoryLimit > 0
          ? {
              effectiveBudget: snap.income.effectiveBudget,
              categoryLimit,
              categorySpent,
            }
          : null;
      return { cycle: snap.cycle, cycleTotal: snap.spending.spent, budget };
    }

    const cycle = cycleFor(spentOn, config.cycleStartDay);
    const row = db
      .prepare(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?',
      )
      .get(workspaceId, cycle.start, cycle.end);
    return { cycle, cycleTotal: Number(row?.total || 0), budget: null };
  }

  async function processOne(row) {
    const data = JSON.parse(row.payload);
    let res;
    if (row.kind === 'budget_alert') {
      res = await discordService.sendBudgetAlert({
        ...data,
        publicUrl: config.publicUrl,
      });
    } else if (row.kind === 'savings_report') {
      res = await discordService.sendSavingsReport({
        ...data,
        publicUrl: config.publicUrl,
      });
    } else {
      const scopeId = data.workspaceId || data.userId;
      const { cycle, cycleTotal, budget } = computeCycleContext(
        scopeId,
        data.spentOn,
        data.category?.id,
      );
      res = await discordService.sendExpenseNotification({
        amount: data.amount,
        description: data.description,
        spentOn: data.spentOn,
        category: data.category,
        addedBy: data.addedBy,
        cycle,
        cycleTotal,
        budget,
        publicUrl: config.publicUrl,
      });
    }

    const currentIso = new Date(nowMs()).toISOString();

    if (res.ok) {
      db.prepare(
        "UPDATE notifications SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?",
      ).run(currentIso, row.id);
      return { id: row.id, status: 'sent' };
    }

    if (res.skipped) {
      db.prepare(
        "UPDATE notifications SET status = 'sent', sent_at = ?, last_error = ? WHERE id = ?",
      ).run(currentIso, res.error || 'Skipped: webhook unconfigured', row.id);
      return { id: row.id, status: 'skipped' };
    }

    if (res.rateLimited) {
      const nextIso = new Date(nowMs() + (res.retryAfterMs || 5000)).toISOString();
      db.prepare(
        'UPDATE notifications SET next_attempt_at = ?, last_error = ? WHERE id = ?',
      ).run(nextIso, 'Discord rate limited (429)', row.id);
      return { id: row.id, status: 'rate_limited' };
    }

    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      db.prepare(
        "UPDATE notifications SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
      ).run(attempts, res.error || 'Failed', row.id);
      logger?.error({ notificationId: row.id, error: res.error }, 'Notification permanently failed');
      return { id: row.id, status: 'failed', attempts };
    }

    const nextIso = new Date(nowMs() + backoffDelayMs(attempts)).toISOString();
    db.prepare(
      'UPDATE notifications SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
    ).run(attempts, nextIso, res.error || 'Transient error', row.id);
    logger?.warn(
      { notificationId: row.id, attempts, nextAttemptAt: nextIso, error: res.error },
      'Notification delivery failed, scheduled retry',
    );
    return { id: row.id, status: 'pending', attempts };
  }

  async function processDue({ limit = 20 } = {}) {
    if (running) return [];
    running = true;
    try {
      const nowIso = new Date(nowMs()).toISOString();
      const due = db
        .prepare(
          `
          SELECT id, kind, payload, status, attempts, next_attempt_at
          FROM notifications
          WHERE status = 'pending' AND next_attempt_at <= ?
          ORDER BY id ASC
          LIMIT ?
        `,
        )
        .all(nowIso, limit);

      const results = [];
      for (const row of due) {
        results.push(await processOne(row));
      }
      return results;
    } finally {
      running = false;
    }
  }

  return {
    enqueueExpenseCreated,
    enqueueBudgetAlert,
    enqueueSavingsReport,
    processDue,
    setAutoFlush,
    setBudgetsService,
  };
}

module.exports = {
  buildNotificationsService,
  backoffDelayMs,
  BACKOFF_MS,
  MAX_ATTEMPTS,
};
