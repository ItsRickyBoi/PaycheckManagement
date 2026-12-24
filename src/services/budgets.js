const { HttpError } = require('../middleware/errors');
const { today, parseISODate, addDays, diffDaysInclusive, formatDate } = require('../lib/dates');
const { cycleFor, previousCycle } = require('../lib/cycle');
const { formatRupiah } = require('../lib/money');

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function round1(val) {
  return Math.round(val * 10) / 10;
}

function buildBudgetsService({ db, config, notificationsService, getNow }) {
  const nowMs = () => (getNow ? getNow() : Date.now());

  function listWorkspaceMembers(workspaceId) {
    return db
      .prepare(
        `
        SELECT id, COALESCE(display_name, username) AS displayName, handle,
               workspace_role AS role, monthly_salary AS monthlySalary
        FROM users
        WHERE workspace_id = ?
        ORDER BY CASE workspace_role WHEN 'owner' THEN 0 ELSE 1 END, id ASC
      `,
      )
      .all(workspaceId)
      .map((m) => ({
        userId: m.id,
        displayName: m.displayName,
        handle: m.handle,
        role: m.role,
        monthlySalary: Number(m.monthlySalary || 0),
      }));
  }

  function resolveMemberFilter(workspaceId, memberId) {
    if (!memberId) return null;
    const target = db
      .prepare('SELECT id FROM users WHERE id = ? AND workspace_id = ?')
      .get(memberId, workspaceId);
    if (!target) {
      throw new HttpError(404, 'not_found', 'Workspace member not found');
    }
    return target.id;
  }

  function resolveEditableMemberId(workspaceId, actorUserId, targetUserId) {
    const actor = actorUserId
      ? db
          .prepare('SELECT id, workspace_role AS role FROM users WHERE id = ? AND workspace_id = ?')
          .get(actorUserId, workspaceId)
      : null;
    const resolvedId = targetUserId || actor?.id || null;

    if (targetUserId && actor && targetUserId !== actor.id) {
      const target = db
        .prepare('SELECT id FROM users WHERE id = ? AND workspace_id = ?')
        .get(targetUserId, workspaceId);
      if (!target) {
        throw new HttpError(404, 'not_found', 'Workspace member not found');
      }
      if (actor.role !== 'owner') {
        throw new HttpError(
          403,
          'forbidden',
          "Only the workspace owner can edit another member's salary or cycle income",
        );
      }
      return target.id;
    }

    if (resolvedId) {
      const exists = db
        .prepare('SELECT id FROM users WHERE id = ? AND workspace_id = ?')
        .get(resolvedId, workspaceId);
      if (!exists) {
        throw new HttpError(404, 'not_found', 'Workspace member not found');
      }
      return exists.id;
    }

    const fallback = db
      .prepare(
        "SELECT id FROM users WHERE workspace_id = ? ORDER BY CASE workspace_role WHEN 'owner' THEN 0 ELSE 1 END, id ASC LIMIT 1",
      )
      .get(workspaceId);
    return fallback ? fallback.id : null;
  }

  function getProfile(workspaceId, currentUserId = null) {
    const memberSalaries = listWorkspaceMembers(workspaceId);
    const combinedSalary = memberSalaries.reduce((acc, m) => acc + m.monthlySalary, 0);
    const me = currentUserId ? memberSalaries.find((m) => m.userId === currentUserId) : null;
    const mySalary = me ? me.monthlySalary : combinedSalary;

    const row = db
      .prepare(
        'SELECT monthly_salary, savings_target, updated_at FROM budget_profiles WHERE workspace_id = ?',
      )
      .get(workspaceId);

    return {
      monthlySalary: combinedSalary,
      mySalary,
      savingsTarget: Number(row?.savings_target || 0),
      memberSalaries,
      updatedAt: row?.updated_at || null,
    };
  }

  const updateProfileTx = db.transaction(
    (workspaceId, { monthlySalary, savingsTarget, userId, targetUserId }) => {
      const resolvedTargetId = resolveEditableMemberId(workspaceId, userId, targetUserId);
      if (resolvedTargetId) {
        db.prepare('UPDATE users SET monthly_salary = ? WHERE id = ?').run(
          monthlySalary,
          resolvedTargetId,
        );
      }

      const sumRow = db
        .prepare('SELECT COALESCE(SUM(monthly_salary), 0) AS total FROM users WHERE workspace_id = ?')
        .get(workspaceId);
      const combinedSalary = Number(sumRow?.total || 0);

      const existingProfile = db
        .prepare('SELECT savings_target FROM budget_profiles WHERE workspace_id = ?')
        .get(workspaceId);
      const effectiveSavingsTarget =
        savingsTarget !== undefined ? savingsTarget : Number(existingProfile?.savings_target || 0);

      if (combinedSalary > 0 && effectiveSavingsTarget > combinedSalary) {
        throw new HttpError(
          400,
          'validation',
          'Savings target cannot exceed combined monthly salary',
          {
            savingsTarget: 'Savings target cannot exceed combined monthly salary',
          },
        );
      }

      db.prepare(
        `
        INSERT INTO budget_profiles (workspace_id, monthly_salary, savings_target, updated_at)
        VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(workspace_id) DO UPDATE SET
          monthly_salary = excluded.monthly_salary,
          savings_target = excluded.savings_target,
          updated_at = excluded.updated_at
      `,
      ).run(workspaceId, combinedSalary, effectiveSavingsTarget);
    },
  );

  function updateProfile(workspaceId, { monthlySalary, savingsTarget, userId, targetUserId } = {}) {
    updateProfileTx(workspaceId, { monthlySalary, savingsTarget, userId, targetUserId });
    return getProfile(workspaceId, userId);
  }

  function getWorkspaceCycleSavingsOverride(workspaceId, cycleStart) {
    const row = db
      .prepare(
        `
        SELECT cycle_start, cycle_end, savings_override, updated_at
        FROM cycle_incomes
        WHERE workspace_id = ? AND cycle_start = ?
      `,
      )
      .get(workspaceId, cycleStart);
    if (!row || row.savings_override === null) return null;
    return {
      cycleStart: row.cycle_start,
      cycleEnd: row.cycle_end,
      savingsOverride: Number(row.savings_override),
      updatedAt: row.updated_at,
    };
  }

  function getMemberCycleIncomeMap(workspaceId, cycleStart) {
    const rows = db
      .prepare(
        `
        SELECT user_id, cycle_start, cycle_end, salary_override, extra_income, note, updated_at
        FROM member_cycle_incomes
        WHERE workspace_id = ? AND cycle_start = ?
      `,
      )
      .all(workspaceId, cycleStart);
    const map = new Map();
    for (const r of rows) {
      map.set(r.user_id, {
        userId: r.user_id,
        cycleStart: r.cycle_start,
        cycleEnd: r.cycle_end,
        salaryOverride: r.salary_override === null ? null : Number(r.salary_override),
        extraIncome: Number(r.extra_income || 0),
        note: r.note || '',
        updatedAt: r.updated_at,
      });
    }
    return map;
  }

  function getCycleIncome(workspaceId, cycleStart, userId = null) {
    const wsSav = getWorkspaceCycleSavingsOverride(workspaceId, cycleStart);
    const memberMap = getMemberCycleIncomeMap(workspaceId, cycleStart);
    const memberRow = userId
      ? memberMap.get(userId) || null
      : memberMap.values().next().value || null;
    if (!memberRow && !wsSav) return null;
    return {
      cycleStart,
      cycleEnd: memberRow?.cycleEnd || wsSav?.cycleEnd || null,
      userId: memberRow?.userId || null,
      salaryOverride: memberRow ? memberRow.salaryOverride : null,
      extraIncome: memberRow ? memberRow.extraIncome : 0,
      savingsOverride: wsSav ? wsSav.savingsOverride : null,
      note: memberRow ? memberRow.note : '',
      updatedAt: memberRow?.updatedAt || wsSav?.updatedAt || null,
    };
  }

  function computeCombinedCycleIncome(workspaceId, cycleStart, members, memberOverrides) {
    const memberList = members || listWorkspaceMembers(workspaceId);
    const overrides = memberOverrides || getMemberCycleIncomeMap(workspaceId, cycleStart);
    let combinedBaseSalary = 0;
    let combinedExtraIncome = 0;
    for (const m of memberList) {
      const ov = overrides.get(m.userId);
      combinedBaseSalary += ov && ov.salaryOverride !== null ? ov.salaryOverride : m.monthlySalary;
      combinedExtraIncome += ov ? ov.extraIncome : 0;
    }
    return {
      combinedBaseSalary,
      combinedExtraIncome,
      combinedTotalIncome: combinedBaseSalary + combinedExtraIncome,
    };
  }

  function upsertCycleIncome(
    workspaceId,
    { cycleDate, salaryOverride = null, extraIncome = 0, savingsOverride, note = '', userId, targetUserId },
  ) {
    const cycle = cycleFor(cycleDate, config.cycleStartDay);
    const resolvedTargetId = resolveEditableMemberId(workspaceId, userId, targetUserId);
    const cleanNote = String(note || '').trim();

    if (resolvedTargetId) {
      if (salaryOverride === null && extraIncome === 0 && !cleanNote) {
        db.prepare(
          'DELETE FROM member_cycle_incomes WHERE workspace_id = ? AND user_id = ? AND cycle_start = ?',
        ).run(workspaceId, resolvedTargetId, cycle.start);
      } else {
        db.prepare(
          `
          INSERT INTO member_cycle_incomes (
            workspace_id, user_id, cycle_start, cycle_end, salary_override, extra_income, note, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT(workspace_id, user_id, cycle_start) DO UPDATE SET
            cycle_end = excluded.cycle_end,
            salary_override = excluded.salary_override,
            extra_income = excluded.extra_income,
            note = excluded.note,
            updated_at = excluded.updated_at
        `,
        ).run(
          workspaceId,
          resolvedTargetId,
          cycle.start,
          cycle.end,
          salaryOverride,
          extraIncome,
          cleanNote,
        );
      }
    }

    if (savingsOverride !== undefined) {
      const { combinedTotalIncome } = computeCombinedCycleIncome(workspaceId, cycle.start);
      if (savingsOverride !== null && combinedTotalIncome > 0 && savingsOverride > combinedTotalIncome) {
        throw new HttpError(400, 'validation', 'Savings override cannot exceed cycle income', {
          savingsOverride: 'Savings override cannot exceed total cycle income',
        });
      }
      if (savingsOverride === null) {
        db.prepare('DELETE FROM cycle_incomes WHERE workspace_id = ? AND cycle_start = ?').run(
          workspaceId,
          cycle.start,
        );
      } else {
        db.prepare(
          `
          INSERT INTO cycle_incomes (
            workspace_id, cycle_start, cycle_end, salary_override, extra_income, savings_override, note, updated_at
          )
          VALUES (?, ?, ?, NULL, 0, ?, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT(workspace_id, cycle_start) DO UPDATE SET
            cycle_end = excluded.cycle_end,
            savings_override = excluded.savings_override,
            updated_at = excluded.updated_at
        `,
        ).run(workspaceId, cycle.start, cycle.end, savingsOverride);
      }
    }

    return getCycleIncome(workspaceId, cycle.start, resolvedTargetId);
  }

  function clearCycleIncome(workspaceId, cycleDate, { userId, targetUserId } = {}) {
    const targetDate = cycleDate || today(config.timezone, nowMs());
    const cycle = cycleFor(targetDate, config.cycleStartDay);
    const resolvedTargetId = resolveEditableMemberId(workspaceId, userId, targetUserId);
    if (resolvedTargetId) {
      db.prepare(
        'DELETE FROM member_cycle_incomes WHERE workspace_id = ? AND user_id = ? AND cycle_start = ?',
      ).run(workspaceId, resolvedTargetId, cycle.start);
    }
    return { cleared: true, cycle };
  }

  const saveCategoryBudgetsTx = db.transaction((workspaceId, budgets) => {
    const ownedRows = db.prepare('SELECT id FROM categories WHERE workspace_id = ?').all(workspaceId);
    const ownedIds = new Set(ownedRows.map((r) => r.id));

    const upsertStmt = db.prepare(
      `
      INSERT INTO category_budgets (workspace_id, category_id, monthly_limit, updated_at)
      VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT(workspace_id, category_id) DO UPDATE SET
        monthly_limit = excluded.monthly_limit,
        updated_at = excluded.updated_at
    `,
    );
    const deleteStmt = db.prepare(
      'DELETE FROM category_budgets WHERE workspace_id = ? AND category_id = ?',
    );

    for (const item of budgets) {
      if (!ownedIds.has(item.categoryId)) {
        throw new HttpError(400, 'validation', 'Invalid category ID', {
          budgets: 'One or more categories do not exist',
        });
      }
      if (item.monthlyLimit && item.monthlyLimit > 0) {
        upsertStmt.run(workspaceId, item.categoryId, item.monthlyLimit);
      } else {
        deleteStmt.run(workspaceId, item.categoryId);
      }
    }
  });

  function saveCategoryBudgets(workspaceId, budgets) {
    saveCategoryBudgetsTx(workspaceId, budgets);
    return getCategoryBudgetMap(workspaceId);
  }

  function getCategoryBudgetMap(workspaceId) {
    const rows = db
      .prepare('SELECT category_id, monthly_limit FROM category_budgets WHERE workspace_id = ?')
      .all(workspaceId);
    const map = new Map();
    for (const r of rows) {
      map.set(r.category_id, Number(r.monthly_limit));
    }
    return map;
  }

  function getCycleSnapshot(workspaceId, dateStr, currentUserId = null, memberId = null) {
    const todayStr = today(config.timezone, nowMs());
    const targetDate = dateStr || todayStr;
    const cycle = cycleFor(targetDate, config.cycleStartDay);
    const activeMemberId = resolveMemberFilter(workspaceId, memberId);
    const profile = getProfile(workspaceId, currentUserId);
    const memberOverrides = getMemberCycleIncomeMap(workspaceId, cycle.start);
    const wsSavingsOverride = getWorkspaceCycleSavingsOverride(workspaceId, cycle.start);

    // Spend per member across the entire workspace for this cycle
    const memberSpendRows = db
      .prepare(
        `
        SELECT user_id AS userId, COUNT(*) AS entryCount, COALESCE(SUM(amount), 0) AS spent
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?
        GROUP BY user_id
      `,
      )
      .all(workspaceId, cycle.start, cycle.end);
    const spendByMember = new Map();
    let workspaceTotalSpent = 0;
    for (const r of memberSpendRows) {
      const s = Number(r.spent || 0);
      workspaceTotalSpent += s;
      spendByMember.set(r.userId, { spent: s, entryCount: Number(r.entryCount || 0) });
    }

    const memberBreakdown = profile.memberSalaries.map((m) => {
      const ov = memberOverrides.get(m.userId) || null;
      const base = ov && ov.salaryOverride !== null ? ov.salaryOverride : m.monthlySalary;
      const extra = ov ? ov.extraIncome : 0;
      const effectiveIncome = base + extra;
      const sp = spendByMember.get(m.userId) || { spent: 0, entryCount: 0 };
      const net = effectiveIncome - sp.spent;
      return {
        userId: m.userId,
        displayName: m.displayName,
        handle: m.handle,
        role: m.role,
        baseSalary: m.monthlySalary,
        salaryOverride: ov ? ov.salaryOverride : null,
        extraIncome: extra,
        note: ov ? ov.note : '',
        hasOverride: Boolean(ov),
        effectiveIncome,
        spent: sp.spent,
        entryCount: sp.entryCount,
        spendSharePct:
          workspaceTotalSpent > 0 ? round1((sp.spent / workspaceTotalSpent) * 100) : 0,
        net,
        savingsRatePct: effectiveIncome > 0 ? round1((net / effectiveIncome) * 100) : null,
      };
    });

    const selectedMember = activeMemberId
      ? memberBreakdown.find((m) => m.userId === activeMemberId) || null
      : null;

    const combinedIncome = computeCombinedCycleIncome(
      workspaceId,
      cycle.start,
      profile.memberSalaries,
      memberOverrides,
    );
    const baseSalary = selectedMember
      ? selectedMember.salaryOverride !== null
        ? selectedMember.salaryOverride
        : selectedMember.baseSalary
      : combinedIncome.combinedBaseSalary;
    const extraIncome = selectedMember
      ? selectedMember.extraIncome
      : combinedIncome.combinedExtraIncome;
    const totalIncome = baseSalary + extraIncome;

    const rawSavingsTarget = wsSavingsOverride
      ? wsSavingsOverride.savingsOverride
      : profile.savingsTarget;
    const workspaceSavingsTarget =
      combinedIncome.combinedTotalIncome > 0
        ? Math.min(rawSavingsTarget, combinedIncome.combinedTotalIncome)
        : rawSavingsTarget;
    const savingsTarget = activeMemberId
      ? workspaceSavingsTarget
      : totalIncome > 0
        ? Math.min(rawSavingsTarget, totalIncome)
        : rawSavingsTarget;
    const workspaceSpendableBudget = Math.max(
      0,
      combinedIncome.combinedTotalIncome - workspaceSavingsTarget,
    );
    const spendableFromIncome = activeMemberId
      ? Math.max(0, totalIncome)
      : Math.max(0, totalIncome - savingsTarget);

    const catParams = [cycle.start, cycle.end];
    const memberClause = activeMemberId ? 'AND e.user_id = ?' : '';
    if (activeMemberId) catParams.push(activeMemberId);
    catParams.push(workspaceId);

    const catRows = db
      .prepare(
        `
        SELECT c.id, c.name, c.color, c.sort_order, c.archived,
               cb.monthly_limit,
               COUNT(e.id) AS entry_count,
               COALESCE(SUM(e.amount), 0) AS spent
        FROM categories c
        LEFT JOIN category_budgets cb
          ON cb.workspace_id = c.workspace_id AND cb.category_id = c.id
        LEFT JOIN expenses e
          ON e.category_id = c.id
         AND e.workspace_id = c.workspace_id
         AND e.spent_on BETWEEN ? AND ?
         ${memberClause}
        WHERE c.workspace_id = ?
        GROUP BY c.id
        ORDER BY c.archived ASC, c.sort_order ASC, c.id ASC
      `,
      )
      .all(...catParams);

    let spent = 0;
    let entryCount = 0;
    let allocatedCategoryTotal = 0;

    for (const r of catRows) {
      spent += Number(r.spent || 0);
      entryCount += Number(r.entry_count || 0);
      if (!r.archived && r.monthly_limit) {
        allocatedCategoryTotal += Number(r.monthly_limit);
      }
    }

    const effectiveBudget =
      totalIncome > 0 ? spendableFromIncome : allocatedCategoryTotal > 0 ? allocatedCategoryTotal : 0;
    const configured =
      combinedIncome.combinedTotalIncome > 0 || totalIncome > 0 || allocatedCategoryTotal > 0;

    const totalDays = diffDaysInclusive(cycle.start, cycle.end);
    const isCurrentCycle = todayStr >= cycle.start && todayStr <= cycle.end;
    const isPastCycle = todayStr > cycle.end;
    const elapsedDays = isPastCycle
      ? totalDays
      : isCurrentCycle
        ? Math.max(1, diffDaysInclusive(cycle.start, todayStr))
        : 1;
    const daysRemaining = isPastCycle
      ? 0
      : isCurrentCycle
        ? Math.max(0, diffDaysInclusive(todayStr, cycle.end))
        : totalDays;

    const remainingBudget = effectiveBudget - spent;
    const dailyAllowance = effectiveBudget > 0 ? Math.round(effectiveBudget / totalDays) : 0;
    const safeDailySpend =
      effectiveBudget > 0 && daysRemaining > 0
        ? Math.max(0, Math.floor(remainingBudget / daysRemaining))
        : 0;
    const dailyAverage = elapsedDays > 0 ? Math.round(spent / elapsedDays) : 0;
    const projectedSpend = isCurrentCycle ? Math.round((spent / elapsedDays) * totalDays) : spent;
    const expectedSpendByNow =
      effectiveBudget > 0 ? Math.round((effectiveBudget * elapsedDays) / totalDays) : 0;
    const paceDelta = spent - expectedSpendByNow;

    const budgetUsedPct = effectiveBudget > 0 ? round1((spent / effectiveBudget) * 100) : null;
    const salaryUsedPct = totalIncome > 0 ? round1((spent / totalIncome) * 100) : null;
    const currentNetSavings = totalIncome - spent;
    const projectedNetSavings = totalIncome - projectedSpend;
    const savingsRatePct = totalIncome > 0 ? round1((currentNetSavings / totalIncome) * 100) : null;
    const projectedSavingsRatePct =
      totalIncome > 0 ? round1((projectedNetSavings / totalIncome) * 100) : null;

    let paceStatus = 'unconfigured';
    if (configured) {
      if (effectiveBudget > 0 && spent > effectiveBudget) {
        paceStatus = 'over';
      } else if (
        effectiveBudget > 0 &&
        (spent >= effectiveBudget * 0.8 || (isCurrentCycle && spent > expectedSpendByNow * 1.1))
      ) {
        paceStatus = 'warning';
      } else {
        paceStatus = 'on_track';
      }
    }

    const categories = catRows
      .filter((r) => !r.archived || Number(r.spent || 0) > 0 || r.monthly_limit !== null)
      .map((r) => {
        const catSpent = Number(r.spent || 0);
        const limit = r.monthly_limit !== null ? Number(r.monthly_limit) : null;
        const pctUsed = limit && limit > 0 ? round1((catSpent / limit) * 100) : null;
        let status = 'unbudgeted';
        if (limit && limit > 0) {
          if (catSpent >= limit) status = 'over';
          else if (catSpent >= limit * 0.8) status = 'warning';
          else status = 'on_track';
        }
        return {
          id: r.id,
          name: r.name,
          color: r.color,
          archived: Boolean(r.archived),
          count: Number(r.entry_count || 0),
          spent: catSpent,
          monthlyLimit: limit,
          remaining: limit !== null ? limit - catSpent : null,
          percentUsed: pctUsed,
          shareOfSpent: spent > 0 ? round1((catSpent / spent) * 100) : 0,
          shareOfIncome: totalIncome > 0 ? round1((catSpent / totalIncome) * 100) : null,
          status,
        };
      });

    const cycleOverrideUserId = activeMemberId || currentUserId || profile.memberSalaries[0]?.userId || null;
    const cycleOverride = getCycleIncome(workspaceId, cycle.start, cycleOverrideUserId);

    return {
      configured,
      today: todayStr,
      cycle,
      isCurrentCycle,
      isPastCycle,
      totalDays,
      elapsedDays,
      daysRemaining,
      selectedMemberId: activeMemberId,
      isMemberFiltered: Boolean(activeMemberId),
      currentUserId: currentUserId || null,
      canEditAllMembers: Boolean(
        currentUserId &&
          profile.memberSalaries.some((m) => m.userId === currentUserId && m.role === 'owner'),
      ),
      members: profile.memberSalaries.map((m) => ({
        id: m.userId,
        displayName: m.displayName,
        handle: m.handle,
        role: m.role,
      })),
      memberBreakdown,
      profile,
      cycleOverride,
      income: {
        baseSalary,
        extraIncome,
        totalIncome,
        savingsTarget,
        workspaceSavingsTarget,
        workspaceSpendableBudget,
        spendableBudget: spendableFromIncome,
        effectiveBudget,
        allocatedCategoryTotal,
        unallocatedBudget: effectiveBudget - allocatedCategoryTotal,
      },
      spending: {
        spent,
        entryCount,
        remainingBudget,
        budgetUsedPct,
        salaryUsedPct,
        dailyAllowance,
        safeDailySpend,
        dailyAverage,
        projectedSpend,
        expectedSpendByNow,
        paceDelta,
        paceStatus,
        currentNetSavings,
        projectedNetSavings,
        savingsRatePct,
        projectedSavingsRatePct,
      },
      categories,
    };
  }

  function buildHabits(workspaceId, snapshot, memberId = null) {
    const { cycle, elapsedDays, isCurrentCycle, isPastCycle, today: todayStr } = snapshot;
    const effectiveEnd = isCurrentCycle ? todayStr : cycle.end;
    const userClause = memberId ? ' AND user_id = ?' : '';
    const baseFilterParams = (start, end) =>
      memberId ? [workspaceId, start, end, memberId] : [workspaceId, start, end];

    const dailyRows = db
      .prepare(
        `
        SELECT spent_on AS date, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?${userClause}
        GROUP BY spent_on
      `,
      )
      .all(...baseFilterParams(cycle.start, effectiveEnd));

    const byDate = new Map();
    for (const r of dailyRows) {
      byDate.set(r.date, { total: Number(r.total || 0), count: Number(r.count || 0) });
    }

    // Weekday breakdown (ISO weekday 1 = Monday .. 7 = Sunday)
    const weekdayBuckets = Array.from({ length: 7 }, (_, idx) => ({
      weekday: idx + 1,
      name: WEEKDAY_NAMES[idx],
      shortName: WEEKDAY_SHORT[idx],
      daysElapsed: 0,
      total: 0,
      avgPerDay: 0,
    }));

    let noSpendDays = 0;
    let activeSpendDays = 0;
    let cur = parseISODate(cycle.start);
    const endDt = parseISODate(effectiveEnd);
    while (cur && endDt && cur <= endDt) {
      const iso = cur.toISODate();
      const dayEntry = byDate.get(iso);
      const dayTotal = dayEntry ? dayEntry.total : 0;
      const bucket = weekdayBuckets[cur.weekday - 1];
      bucket.daysElapsed += 1;
      bucket.total += dayTotal;
      if (dayTotal === 0) {
        noSpendDays += 1;
      } else {
        activeSpendDays += 1;
      }
      cur = cur.plus({ days: 1 });
    }

    for (const b of weekdayBuckets) {
      b.avgPerDay = b.daysElapsed > 0 ? Math.round(b.total / b.daysElapsed) : 0;
    }

    const weekdayTotal = weekdayBuckets.slice(0, 5).reduce((acc, b) => acc + b.total, 0);
    const weekdayDays = weekdayBuckets.slice(0, 5).reduce((acc, b) => acc + b.daysElapsed, 0);
    const weekendTotal = weekdayBuckets.slice(5, 7).reduce((acc, b) => acc + b.total, 0);
    const weekendDays = weekdayBuckets.slice(5, 7).reduce((acc, b) => acc + b.daysElapsed, 0);

    const weekdayAvg = weekdayDays > 0 ? Math.round(weekdayTotal / weekdayDays) : 0;
    const weekendAvg = weekendDays > 0 ? Math.round(weekendTotal / weekendDays) : 0;
    const weekendMultiplier =
      weekdayAvg > 0 && weekendAvg > 0 ? round1(weekendAvg / weekdayAvg) : null;

    const peakBucket = weekdayBuckets.reduce(
      (best, b) => (b.avgPerDay > (best?.avgPerDay || 0) ? b : best),
      null,
    );

    // Same-pace comparison against previous cycle
    const prev = previousCycle(cycle.start, config.cycleStartDay);
    const prevTotalDays = diffDaysInclusive(prev.start, prev.end);
    const compareDays = Math.min(elapsedDays, prevTotalDays);
    const prevCompareEnd = addDays(prev.start, compareDays - 1);

    const prevSamePaceRow = db
      .prepare(
        `
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?${userClause}
      `,
      )
      .get(...baseFilterParams(prev.start, prevCompareEnd));
    const prevFullRow = db
      .prepare(
        `
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM expenses
        WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?${userClause}
      `,
      )
      .get(...baseFilterParams(prev.start, prev.end));

    const prevSamePaceSpent = Number(prevSamePaceRow.total || 0);
    const prevFullSpent = Number(prevFullRow.total || 0);
    const paceChangeAmount = snapshot.spending.spent - prevSamePaceSpent;
    const paceChangePct =
      prevSamePaceSpent > 0 ? round1((paceChangeAmount / prevSamePaceSpent) * 100) : null;

    // Largest single expense in cycle
    const largestExpense =
      db
        .prepare(
          `
          SELECT e.id, e.amount, e.description, e.spent_on AS spentOn,
                 c.name AS categoryName, c.color AS categoryColor
          FROM expenses e
          JOIN categories c ON c.id = e.category_id
          WHERE e.workspace_id = ? AND e.spent_on BETWEEN ? AND ?${memberId ? ' AND e.user_id = ?' : ''}
          ORDER BY e.amount DESC, e.spent_on DESC, e.id DESC
          LIMIT 1
        `,
        )
        .get(...baseFilterParams(cycle.start, cycle.end)) || null;

    // Top category by spend
    const sortedCats = [...snapshot.categories]
      .filter((c) => c.spent > 0)
      .sort((a, b) => b.spent - a.spent);
    const topCategory = sortedCats[0] || null;

    const avgTransactionSize =
      snapshot.spending.entryCount > 0
        ? Math.round(snapshot.spending.spent / snapshot.spending.entryCount)
        : 0;

    // Generate concise plain-English takeaways
    const takeaways = [];
    const { totalIncome, effectiveBudget, savingsTarget } = snapshot.income;
    const { spent, projectedSpend, safeDailySpend, projectedNetSavings, projectedSavingsRatePct } =
      snapshot.spending;

    if (totalIncome > 0) {
      if (isCurrentCycle) {
        if (projectedNetSavings >= savingsTarget) {
          takeaways.push({
            tone: 'positive',
            text: `At your current pace (${formatRupiah(snapshot.spending.dailyAverage)}/day), you're projected to spend ${formatRupiah(projectedSpend)} and keep ${formatRupiah(projectedNetSavings)} (${projectedSavingsRatePct}% of income).`,
          });
        } else if (projectedNetSavings >= 0) {
          takeaways.push({
            tone: 'warning',
            text: `Current pace projects ${formatRupiah(projectedSpend)} spent this cycle, leaving ${formatRupiah(projectedNetSavings)} saved (${formatRupiah(savingsTarget - projectedNetSavings)} short of your savings goal).`,
          });
        } else {
          takeaways.push({
            tone: 'danger',
            text: `Warning: at ${formatRupiah(snapshot.spending.dailyAverage)}/day, projected spending (${formatRupiah(projectedSpend)}) exceeds your cycle income by ${formatRupiah(Math.abs(projectedNetSavings))}.`,
          });
        }
      } else if (isPastCycle) {
        const net = totalIncome - spent;
        takeaways.push({
          tone: net >= savingsTarget ? 'positive' : net >= 0 ? 'warning' : 'danger',
          text:
            net >= 0
              ? `Finished cycle saving ${formatRupiah(net)} (${round1((net / totalIncome) * 100)}% of income).`
              : `Overspent cycle income by ${formatRupiah(Math.abs(net))}.`,
        });
      }
    } else if (effectiveBudget > 0 && isCurrentCycle) {
      takeaways.push({
        tone: spent <= effectiveBudget ? 'positive' : 'danger',
        text:
          spent <= effectiveBudget
            ? `Safe daily spend for the remaining ${snapshot.daysRemaining} days is ${formatRupiah(safeDailySpend)}/day.`
            : `Category budgets exceeded by ${formatRupiah(spent - effectiveBudget)}.`,
      });
    }

    if (topCategory) {
      const incomePart =
        topCategory.shareOfIncome !== null
          ? `${topCategory.shareOfIncome}% of your income and `
          : '';
      takeaways.push({
        tone: topCategory.status === 'over' ? 'danger' : 'neutral',
        text: `${topCategory.name} is your biggest habit at ${formatRupiah(topCategory.spent)} (${incomePart}${topCategory.shareOfSpent}% of spending).`,
      });
    }

    if (weekendMultiplier !== null && (weekendAvg > 0 || weekdayAvg > 0)) {
      if (weekendMultiplier >= 1.25) {
        takeaways.push({
          tone: 'warning',
          text: `Weekend habit: you spend ${weekendMultiplier}x more per day on weekends (${formatRupiah(weekendAvg)}/day) than weekdays (${formatRupiah(weekdayAvg)}/day).`,
        });
      } else if (weekendMultiplier <= 0.8) {
        takeaways.push({
          tone: 'positive',
          text: `Restrained weekends: weekend spending (${formatRupiah(weekendAvg)}/day) is lower than weekdays (${formatRupiah(weekdayAvg)}/day).`,
        });
      }
    }

    if (prevSamePaceSpent > 0 && paceChangePct !== null) {
      const dir = paceChangeAmount > 0 ? 'more' : 'less';
      takeaways.push({
        tone: paceChangeAmount <= 0 ? 'positive' : 'warning',
        text: `Through day ${compareDays}, you've spent ${Math.abs(paceChangePct)}% ${dir} (${formatRupiah(Math.abs(paceChangeAmount))}) than the same point last cycle.`,
      });
    } else if (elapsedDays >= 3) {
      takeaways.push({
        tone: noSpendDays > 0 ? 'positive' : 'neutral',
        text: `You have logged ${noSpendDays} no-spend ${noSpendDays === 1 ? 'day' : 'days'} out of ${elapsedDays} days (${Math.round((noSpendDays / elapsedDays) * 100)}%).`,
      });
    }

    return {
      byWeekday: weekdayBuckets,
      weekdayAvg,
      weekendAvg,
      weekendMultiplier,
      peakWeekday: peakBucket && peakBucket.avgPerDay > 0 ? peakBucket : null,
      noSpendDays,
      activeSpendDays,
      noSpendPct: elapsedDays > 0 ? round1((noSpendDays / elapsedDays) * 100) : 0,
      avgTransactionSize,
      previousCycleComparison: {
        previousCycle: prev,
        compareDays,
        prevSamePaceSpent,
        prevFullSpent,
        paceChangeAmount,
        paceChangePct,
      },
      topCategory,
      largestExpense,
      takeaways,
    };
  }

  function buildCycleHistory(workspaceId, anchorCycleStart, count = 6, memberId = null) {
    const cycles = [];
    let cur = cycleFor(anchorCycleStart, config.cycleStartDay);
    for (let i = 0; i < count; i += 1) {
      cycles.push(cur);
      cur = previousCycle(cur.start, config.cycleStartDay);
    }
    cycles.reverse();

    const profile = getProfile(workspaceId);
    const targetMembers = memberId
      ? profile.memberSalaries.filter((m) => m.userId === memberId)
      : profile.memberSalaries;

    return cycles.map((c) => {
      const overrides = getMemberCycleIncomeMap(workspaceId, c.start);
      const wsSav = getWorkspaceCycleSavingsOverride(workspaceId, c.start);
      let baseSalary = 0;
      let extraIncome = 0;
      for (const m of targetMembers) {
        const ov = overrides.get(m.userId);
        baseSalary += ov && ov.salaryOverride !== null ? ov.salaryOverride : m.monthlySalary;
        extraIncome += ov ? ov.extraIncome : 0;
      }
      const totalIncome = baseSalary + extraIncome;
      const rawSavings = wsSav ? wsSav.savingsOverride : profile.savingsTarget;
      const savingsTarget = memberId
        ? 0
        : totalIncome > 0
          ? Math.min(rawSavings, totalIncome)
          : rawSavings;
      const spendableBudget = Math.max(0, totalIncome - savingsTarget);

      const spentRow = db
        .prepare(
          `
          SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
          FROM expenses
          WHERE workspace_id = ? AND spent_on BETWEEN ? AND ?${memberId ? ' AND user_id = ?' : ''}
        `,
        )
        .get(...(memberId ? [workspaceId, c.start, c.end, memberId] : [workspaceId, c.start, c.end]));
      const spent = Number(spentRow.total || 0);
      const saved = totalIncome > 0 ? totalIncome - spent : 0;

      return {
        start: c.start,
        end: c.end,
        label: `${formatDate(c.start, { includeYear: false })} – ${formatDate(c.end, { includeYear: false })}`,
        fullLabel: `${formatDate(c.start)} to ${formatDate(c.end)}`,
        totalIncome,
        spendableBudget,
        savingsTarget,
        spent,
        saved,
        entryCount: Number(spentRow.count || 0),
        savingsRatePct: totalIncome > 0 ? round1((saved / totalIncome) * 100) : null,
      };
    });
  }

  function getSelectableCycles(count = 6) {
    const todayStr = today(config.timezone, nowMs());
    const out = [];
    let cur = cycleFor(todayStr, config.cycleStartDay);
    for (let i = 0; i < count; i += 1) {
      out.push({
        start: cur.start,
        end: cur.end,
        isCurrent: i === 0,
        label:
          i === 0
            ? `This cycle (${formatDate(cur.start, { includeYear: false })} – ${formatDate(cur.end, { includeYear: false })})`
            : i === 1
              ? `Last cycle (${formatDate(cur.start, { includeYear: false })} – ${formatDate(cur.end, { includeYear: false })})`
              : `${formatDate(cur.start)} – ${formatDate(cur.end)}`,
      });
      cur = previousCycle(cur.start, config.cycleStartDay);
    }
    return out;
  }

  function getBudgetOverview(workspaceId, { date, userId, memberId } = {}) {
    const snapshot = getCycleSnapshot(workspaceId, date, userId, memberId);
    const activeMemberId = snapshot.selectedMemberId;
    const habits = buildHabits(workspaceId, snapshot, activeMemberId);
    const history = buildCycleHistory(workspaceId, snapshot.cycle.start, 6, activeMemberId);
    const selectableCycles = getSelectableCycles(6);

    return {
      ...snapshot,
      habits,
      history,
      selectableCycles,
    };
  }

  function getReportBudgetSummary(userId, { start, end }) {
    const cycle = cycleFor(start, config.cycleStartDay);
    if (cycle.start !== start || cycle.end !== end) {
      return null;
    }
    const snap = getCycleSnapshot(userId, start);
    if (!snap.configured) return null;
    return snap;
  }

  const recordAlertTx = db.transaction((workspaceId, cycleStart, scope, threshold) => {
    const res = db
      .prepare(
        `
        INSERT INTO budget_alerts (workspace_id, cycle_start, scope, threshold)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(workspace_id, cycle_start, scope, threshold) DO NOTHING
      `,
      )
      .run(workspaceId, cycleStart, scope, threshold);

    if (res.changes === 1 && threshold === 100) {
      // Also mark 80% as seen so an edit downward later won't trigger a stale 80% warning
      db.prepare(
        `
        INSERT INTO budget_alerts (workspace_id, cycle_start, scope, threshold)
        VALUES (?, ?, ?, 80)
        ON CONFLICT(workspace_id, cycle_start, scope, threshold) DO NOTHING
      `,
      ).run(workspaceId, cycleStart, scope);
    }

    return res.changes === 1;
  });

  function evaluateAndEnqueueAlerts(userId, { spentOn, categoryId }) {
    if (!notificationsService || typeof notificationsService.enqueueBudgetAlert !== 'function') {
      return [];
    }

    const snap = getCycleSnapshot(userId, spentOn);
    if (!snap.configured) return [];

    const triggered = [];
    const { effectiveBudget } = snap.income;
    const { spent } = snap.spending;

    if (effectiveBudget > 0) {
      const pct = round1((spent / effectiveBudget) * 100);
      const threshold = spent >= effectiveBudget ? 100 : spent >= effectiveBudget * 0.8 ? 80 : null;
      if (threshold && recordAlertTx(userId, snap.cycle.start, 'overall', threshold)) {
        notificationsService.enqueueBudgetAlert({
          userId,
          scope: 'overall',
          threshold,
          cycle: snap.cycle,
          spent,
          limit: effectiveBudget,
          percentUsed: pct,
          remaining: effectiveBudget - spent,
        });
        triggered.push({ scope: 'overall', threshold });
      }
    }

    if (categoryId) {
      const cat = snap.categories.find((c) => c.id === categoryId);
      if (cat && cat.monthlyLimit && cat.monthlyLimit > 0) {
        const threshold =
          cat.spent >= cat.monthlyLimit ? 100 : cat.spent >= cat.monthlyLimit * 0.8 ? 80 : null;
        const scope = `category:${cat.id}`;
        if (threshold && recordAlertTx(userId, snap.cycle.start, scope, threshold)) {
          notificationsService.enqueueBudgetAlert({
            userId,
            scope,
            threshold,
            cycle: snap.cycle,
            category: { id: cat.id, name: cat.name, color: cat.color },
            spent: cat.spent,
            limit: cat.monthlyLimit,
            percentUsed: cat.percentUsed,
            remaining: cat.monthlyLimit - cat.spent,
          });
          triggered.push({ scope, threshold });
        }
      }
    }

    return triggered;
  }

  return {
    getProfile,
    updateProfile,
    getCycleIncome,
    upsertCycleIncome,
    clearCycleIncome,
    saveCategoryBudgets,
    getCategoryBudgetMap,
    getCycleSnapshot,
    getBudgetOverview,
    getReportBudgetSummary,
    evaluateAndEnqueueAlerts,
  };
}

module.exports = { buildBudgetsService };
