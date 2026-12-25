const { HttpError } = require('../middleware/errors');
const { today, addDays, parseISODate, diffDaysInclusive, formatDate } = require('../lib/dates');
const { cycleFor, previousCycle, presetsFor } = require('../lib/cycle');

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function buildReportHabits(start, end, days, count, total, dailyRows, byCategory) {
  const byDate = new Map();
  for (const r of dailyRows) byDate.set(r.date, Number(r.total || 0));

  const weekdayTotals = Array(7).fill(0);
  const weekdayDays = Array(7).fill(0);
  let activeSpendDays = 0;

  let cur = parseISODate(start);
  const endDt = parseISODate(end);
  while (cur && endDt && cur <= endDt) {
    const iso = cur.toISODate();
    const spent = byDate.get(iso) || 0;
    if (spent > 0) activeSpendDays += 1;
    const idx = cur.weekday - 1;
    weekdayTotals[idx] += spent;
    weekdayDays[idx] += 1;
    cur = cur.plus({ days: 1 });
  }

  let peakWeekday = null;
  for (let i = 0; i < 7; i += 1) {
    if (weekdayDays[i] === 0 || weekdayTotals[i] <= 0) continue;
    const avg = Math.round(weekdayTotals[i] / weekdayDays[i]);
    if (!peakWeekday || avg > peakWeekday.avgPerDay) {
      peakWeekday = { name: WEEKDAY_NAMES[i], avgPerDay: avg, total: weekdayTotals[i] };
    }
  }

  return {
    activeSpendDays,
    noSpendDays: Math.max(0, days - activeSpendDays),
    avgEntrySize: count > 0 ? Math.round(total / count) : 0,
    peakWeekday,
    topCategory: byCategory[0] || null,
  };
}

function buildTimeSeries(start, end, dailyRows) {
  const days = diffDaysInclusive(start, end);
  const byDate = new Map();
  for (const r of dailyRows) {
    byDate.set(r.date, Number(r.total || 0));
  }

  if (days <= 31) {
    const points = [];
    let cur = parseISODate(start);
    const endDt = parseISODate(end);
    while (cur <= endDt) {
      const iso = cur.toISODate();
      points.push({
        date: iso,
        label: formatDate(iso, { includeYear: false }),
        total: byDate.get(iso) || 0,
      });
      cur = cur.plus({ days: 1 });
    }
    return { granularity: 'daily', points };
  }

  const buckets = new Map();
  let cur = parseISODate(start);
  const endDt = parseISODate(end);
  while (cur <= endDt) {
    const iso = cur.toISODate();
    const weekStart = cur.startOf('week').toISODate();
    const weekEnd = cur.endOf('week').toISODate();
    const clampedStart = weekStart < start ? start : weekStart;
    const clampedEnd = weekEnd > end ? end : weekEnd;
    if (!buckets.has(weekStart)) {
      buckets.set(weekStart, {
        date: clampedStart,
        endDate: clampedEnd,
        label: `${formatDate(clampedStart, { includeYear: false })} – ${formatDate(clampedEnd, { includeYear: false })}`,
        total: 0,
      });
    }
    buckets.get(weekStart).total += byDate.get(iso) || 0;
    cur = cur.plus({ days: 1 });
  }

  return { granularity: 'weekly', points: Array.from(buckets.values()) };
}

function buildReportsService({ db, config, budgetsService, savingsService, goalsService, getNow }) {
  const nowMs = () => (getNow ? getNow() : Date.now());

  function getReportData(workspaceId, { start, end }) {
    const totalsRow = db
      .prepare(
        `
        SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?
      `,
      )
      .get(workspaceId, start, end);

    const total = Number(totalsRow.total || 0);
    const count = Number(totalsRow.count || 0);
    const days = diffDaysInclusive(start, end);
    const dailyAverage = days > 0 ? Math.round(total / days) : 0;

    const largestRow = db
      .prepare(
        `
        SELECT e.id, e.amount, e.description, e.spent_on AS spentOn,
               c.name AS categoryName, c.color AS categoryColor
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?
        ORDER BY e.amount DESC, e.spent_on DESC, e.id DESC
        LIMIT 1
      `,
      )
      .get(workspaceId, start, end);

    const catRows = db
      .prepare(
        `
        SELECT c.id, c.name, c.color,
               COUNT(e.id) AS count,
               COALESCE(SUM(e.amount), 0) AS total
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?
        GROUP BY c.id
        ORDER BY total DESC, c.sort_order ASC
      `,
      )
      .all(workspaceId, start, end);

    const budget = budgetsService
      ? budgetsService.getReportBudgetSummary(workspaceId, { start, end })
      : null;
    const catLimitMap = new Map();
    if (budget) {
      for (const c of budget.categories) {
        if (c.monthlyLimit) catLimitMap.set(c.id, c.monthlyLimit);
      }
    }

    const byCategory = catRows.map((c) => {
      const catTotal = Number(c.total);
      const monthlyLimit = catLimitMap.get(c.id) || null;
      return {
        id: c.id,
        name: c.name,
        color: c.color,
        count: Number(c.count),
        total: catTotal,
        percentage: total > 0 ? Math.round((catTotal / total) * 1000) / 10 : 0,
        monthlyLimit,
        limitPercentage: monthlyLimit ? Math.round((catTotal / monthlyLimit) * 1000) / 10 : null,
      };
    });

    const dailyRows = db
      .prepare(
        `
        SELECT spent_on AS date, COALESCE(SUM(amount), 0) AS total
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?
        GROUP BY spent_on
        ORDER BY spent_on ASC
      `,
      )
      .all(workspaceId, start, end);

    const series = buildTimeSeries(start, end, dailyRows);

    const rows = db
      .prepare(
        `
        SELECT e.id, e.amount, e.description, e.spent_on AS spentOn,
               c.id AS categoryId, c.name AS categoryName, c.color AS categoryColor,
               COALESCE(u.display_name, u.username) AS createdByName
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?
        ORDER BY e.spent_on DESC, e.id DESC
      `,
      )
      .all(workspaceId, start, end);

    const memberCount = Number(
      db.prepare('SELECT COUNT(*) AS c FROM users WHERE workspace_id = ?').get(workspaceId)?.c || 1,
    );
    const workspaceName =
      db.prepare('SELECT name FROM workspaces WHERE id = ?').get(workspaceId)?.name || 'Personal';

    const memberRows =
      memberCount > 1
        ? db
            .prepare(
              `
              SELECT u.id, COALESCE(u.display_name, u.username) AS name, u.handle,
                     COUNT(e.id) AS count, COALESCE(SUM(e.amount), 0) AS total
              FROM expenses e
              JOIN users u ON u.id = e.user_id
              WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?
              GROUP BY u.id
              ORDER BY total DESC, u.id ASC
            `,
            )
            .all(workspaceId, start, end)
        : [];
    const byMember = memberRows.map((m) => {
      const mTotal = Number(m.total || 0);
      return {
        id: m.id,
        name: m.name,
        handle: m.handle || null,
        count: Number(m.count || 0),
        total: mTotal,
        percentage: total > 0 ? Math.round((mTotal / total) * 1000) / 10 : 0,
      };
    });

    const habits = buildReportHabits(start, end, days, count, total, dailyRows, byCategory);
    const savingsSummary = savingsService ? savingsService.getSummary(workspaceId) : null;
    const savings =
      savingsSummary && savingsSummary.totals.holdingCount > 0
        ? { ...savingsSummary.totals, holdings: savingsSummary.holdings }
        : null;

    return {
      start,
      end,
      days,
      workspaceName,
      memberCount,
      generatedAt: new Date(nowMs()).toISOString(),
      totals: {
        total,
        count,
        dailyAverage,
        largest: largestRow || null,
      },
      byCategory,
      byMember,
      habits,
      savings,
      series,
      rows,
      budget,
    };
  }

  function getDashboardSummary(workspaceId, { memberId = null } = {}) {
    const todayStr = today(config.timezone, nowMs());
    const cycle = cycleFor(todayStr, config.cycleStartDay);

    const members = db
      .prepare(
        `
        SELECT id, COALESCE(display_name, username) AS displayName, handle, workspace_role AS role
        FROM users
        WHERE workspace_id = ?
        ORDER BY CASE workspace_role WHEN 'owner' THEN 0 ELSE 1 END, id ASC
      `,
      )
      .all(workspaceId);

    let activeMemberId = null;
    if (memberId) {
      const found = members.find((m) => m.id === memberId);
      if (!found) {
        throw new HttpError(404, 'not_found', 'Workspace member not found');
      }
      activeMemberId = found.id;
    }

    // Always compute workspace-wide per-member spend for the current cycle (includes 0-spend members)
    const memberAggRows = db
      .prepare(
        `
        SELECT u.id, COALESCE(u.display_name, u.username) AS name, u.handle,
               u.workspace_role AS role,
               COUNT(e.id) AS count, COALESCE(SUM(e.amount), 0) AS total
        FROM users u
        LEFT JOIN expenses e
          ON e.workspace_id = u.workspace_id
         AND e.user_id = u.id
         AND e.spent_on BETWEEN ? AND ?
        WHERE u.workspace_id = ?
        GROUP BY u.id
        ORDER BY total DESC, CASE u.workspace_role WHEN 'owner' THEN 0 ELSE 1 END, u.id ASC
      `,
      )
      .all(cycle.start, cycle.end, workspaceId);
    const workspaceCycleTotal = memberAggRows.reduce((acc, r) => acc + Number(r.total || 0), 0);
    const byMember = memberAggRows.map((m) => {
      const mTotal = Number(m.total || 0);
      return {
        id: m.id,
        name: m.name,
        handle: m.handle || null,
        role: m.role,
        count: Number(m.count || 0),
        total: mTotal,
        percentage:
          workspaceCycleTotal > 0 ? Math.round((mTotal / workspaceCycleTotal) * 1000) / 10 : 0,
      };
    });

    let cycleTotal;
    let entryCount;
    let largest;
    let byCategory;
    let series;

    if (!activeMemberId) {
      const data = getReportData(workspaceId, { start: cycle.start, end: cycle.end });
      cycleTotal = data.totals.total;
      entryCount = data.totals.count;
      largest = data.totals.largest;
      byCategory = data.byCategory;
      series = data.series;
    } else {
      const totalsRow = db
        .prepare(
          `
          SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
          FROM expenses
          WHERE workspace_id = ? AND user_id = ? AND spent_on BETWEEN ? AND ?
        `,
        )
        .get(workspaceId, activeMemberId, cycle.start, cycle.end);
      cycleTotal = Number(totalsRow.total || 0);
      entryCount = Number(totalsRow.count || 0);

      largest =
        db
          .prepare(
            `
            SELECT e.id, e.amount, e.description, e.spent_on AS spentOn,
                   c.name AS categoryName, c.color AS categoryColor
            FROM expenses e
            JOIN categories c ON c.id = e.category_id
            WHERE e.workspace_id = ? AND e.user_id = ? AND e.spent_on BETWEEN ? AND ?
            ORDER BY e.amount DESC, e.spent_on DESC, e.id DESC
            LIMIT 1
          `,
          )
          .get(workspaceId, activeMemberId, cycle.start, cycle.end) || null;

      const catRows = db
        .prepare(
          `
          SELECT c.id, c.name, c.color,
                 COUNT(e.id) AS count,
                 COALESCE(SUM(e.amount), 0) AS total
          FROM expenses e
          JOIN categories c ON c.id = e.category_id
          WHERE e.workspace_id = ? AND e.user_id = ? AND e.spent_on BETWEEN ? AND ?
          GROUP BY c.id
          ORDER BY total DESC, c.sort_order ASC
        `,
        )
        .all(workspaceId, activeMemberId, cycle.start, cycle.end);
      byCategory = catRows.map((c) => {
        const catTotal = Number(c.total);
        return {
          id: c.id,
          name: c.name,
          color: c.color,
          count: Number(c.count),
          total: catTotal,
          percentage: cycleTotal > 0 ? Math.round((catTotal / cycleTotal) * 1000) / 10 : 0,
        };
      });

      const dailyRows = db
        .prepare(
          `
          SELECT spent_on AS date, COALESCE(SUM(amount), 0) AS total
          FROM expenses
          WHERE workspace_id = ? AND user_id = ? AND spent_on BETWEEN ? AND ?
          GROUP BY spent_on
          ORDER BY spent_on ASC
        `,
        )
        .all(workspaceId, activeMemberId, cycle.start, cycle.end);
      series = buildTimeSeries(cycle.start, cycle.end, dailyRows);
    }

    const todayRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
         FROM expenses
         WHERE workspace_id = ? AND spent_on = ?${activeMemberId ? ' AND user_id = ?' : ''}`,
      )
      .get(...(activeMemberId ? [workspaceId, todayStr, activeMemberId] : [workspaceId, todayStr]));

    const elapsedEnd = todayStr < cycle.end ? todayStr : cycle.end;
    const elapsedDays = Math.max(1, diffDaysInclusive(cycle.start, elapsedEnd));
    const dailyAverage = Math.round(cycleTotal / elapsedDays);

    const prevCycle = previousCycle(todayStr, config.cycleStartDay);
    const prevEndRaw = addDays(prevCycle.start, elapsedDays - 1);
    const prevEnd = prevEndRaw < prevCycle.end ? prevEndRaw : prevCycle.end;
    const memberClause = activeMemberId ? ' AND user_id = ?' : '';
    const curWinRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM expenses
         WHERE workspace_id = ?${memberClause} AND spent_on BETWEEN ? AND ?`,
      )
      .get(
        ...(activeMemberId
          ? [workspaceId, activeMemberId, cycle.start, elapsedEnd]
          : [workspaceId, cycle.start, elapsedEnd]),
      );
    const prevWinRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM expenses
         WHERE workspace_id = ?${memberClause} AND spent_on BETWEEN ? AND ?`,
      )
      .get(
        ...(activeMemberId
          ? [workspaceId, activeMemberId, prevCycle.start, prevEnd]
          : [workspaceId, prevCycle.start, prevEnd]),
      );
    const curWinTotal = Number(curWinRow.total || 0);
    const prevWinTotal = Number(prevWinRow.total || 0);
    const deltaIdr = curWinTotal - prevWinTotal;
    const cycleComparison = {
      elapsedDays,
      currentStart: cycle.start,
      currentEnd: elapsedEnd,
      currentTotal: curWinTotal,
      prevStart: prevCycle.start,
      prevEnd,
      prevTotal: prevWinTotal,
      deltaIdr,
      deltaPct: prevWinTotal > 0 ? Math.round((deltaIdr / prevWinTotal) * 1000) / 10 : null,
    };

    const recent = db
      .prepare(
        `
        SELECT e.id, e.amount, e.description, e.spent_on AS spentOn,
               c.id AS categoryId, c.name AS categoryName, c.color AS categoryColor,
               e.user_id AS createdByUserId,
               COALESCE(u.display_name, u.username) AS createdByName
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.workspace_id = ?${activeMemberId ? ' AND e.user_id = ?' : ''}
        ORDER BY e.spent_on DESC, e.id DESC
        LIMIT 5
      `,
      )
      .all(...(activeMemberId ? [workspaceId, activeMemberId] : [workspaceId]));

    const budget = budgetsService
      ? budgetsService.getCycleSnapshot(workspaceId, todayStr, null, activeMemberId)
      : null;
    if (savingsService && typeof savingsService.ensureFreshNavs === 'function') {
      savingsService.ensureFreshNavs(workspaceId).catch(() => {});
    }
    const savingsSummary = savingsService ? savingsService.getSummary(workspaceId) : null;
    const savings = savingsSummary
      ? { ...savingsSummary.totals, holdings: savingsSummary.holdings }
      : null;
    const goals = goalsService ? goalsService.list(workspaceId, { includeArchived: false }) : null;

    return {
      today: todayStr,
      cycle,
      elapsedDays,
      cycleComparison,
      memberCount: members.length,
      members,
      selectedMemberId: activeMemberId,
      byMember,
      totals: {
        cycleTotal,
        todayTotal: Number(todayRow.total || 0),
        todayCount: Number(todayRow.count || 0),
        dailyAverage,
        entryCount,
        largest,
      },
      byCategory,
      series,
      recent,
      budget,
      savings,
      goals,
    };
  }

  function getPresets() {
    return presetsFor({
      zone: config.timezone,
      startDay: config.cycleStartDay,
      now: nowMs(),
    });
  }

  return {
    getReportData,
    getDashboardSummary,
    getPresets,
    buildTimeSeries,
  };
}

module.exports = { buildReportsService, buildTimeSeries };
