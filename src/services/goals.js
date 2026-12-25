const { HttpError } = require('../middleware/errors');

function round1(n) {
  return Math.round(n * 10) / 10;
}

function mapEntry(row) {
  return {
    id: row.id,
    goalId: row.goal_id,
    userId: row.user_id,
    authorName: row.author_name || 'Former member',
    deltaIdr: Number(row.delta_idr),
    note: row.note || '',
    entryDate: row.entry_date,
    createdAt: row.created_at,
  };
}

function mapGoal(row, entries = []) {
  const targetIdr = Number(row.target_idr);
  const savedIdr = Number(row.saved_idr);
  const progressPct = targetIdr > 0 ? round1((savedIdr / targetIdr) * 100) : 0;
  return {
    id: row.id,
    name: row.name,
    targetIdr,
    savedIdr,
    remainingIdr: Math.max(0, targetIdr - savedIdr),
    progressPct,
    completed: savedIdr >= targetIdr,
    targetDate: row.target_date || null,
    color: row.color || '#10B981',
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    entries,
  };
}

function buildGoalsService(db) {
  function getGoalRow(workspaceId, goalId) {
    return db
      .prepare('SELECT * FROM savings_goals WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, goalId);
  }

  function listEntries(goalId) {
    const rows = db
      .prepare(
        `
        SELECT e.id, e.goal_id, e.user_id, e.delta_idr, e.note, e.entry_date, e.created_at,
               COALESCE(u.display_name, u.username) AS author_name
        FROM savings_goal_entries e
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.goal_id = ?
        ORDER BY e.entry_date DESC, e.id DESC
        LIMIT 50
      `,
      )
      .all(goalId);
    return rows.map(mapEntry);
  }

  function list(workspaceId, { includeArchived = true } = {}) {
    const rows = db
      .prepare(
        `
        SELECT *
        FROM savings_goals
        WHERE workspace_id = ?${includeArchived ? '' : ' AND archived = 0'}
        ORDER BY archived ASC,
                 CASE WHEN saved_idr >= target_idr THEN 1 ELSE 0 END ASC,
                 COALESCE(target_date, '9999-12-31') ASC,
                 id DESC
      `,
      )
      .all(workspaceId);

    const goals = rows.map((r) => mapGoal(r, listEntries(r.id)));
    const active = goals.filter((g) => !g.archived);
    const totalTargetIdr = active.reduce((acc, g) => acc + g.targetIdr, 0);
    const totalSavedIdr = active.reduce((acc, g) => acc + g.savedIdr, 0);
    return {
      goals,
      totals: {
        activeCount: active.length,
        completedCount: active.filter((g) => g.completed).length,
        totalTargetIdr,
        totalSavedIdr,
        progressPct: totalTargetIdr > 0 ? round1((totalSavedIdr / totalTargetIdr) * 100) : 0,
      },
    };
  }

  function getById(workspaceId, goalId) {
    const row = getGoalRow(workspaceId, goalId);
    if (!row) throw new HttpError(404, 'not_found', 'Savings goal not found');
    return mapGoal(row, listEntries(row.id));
  }

  const createTx = db.transaction((workspaceId, userId, input) => {
    const initialSaved = Number(input.initialSavedIdr || 0);
    const info = db
      .prepare(
        `
        INSERT INTO savings_goals (workspace_id, name, target_idr, saved_idr, target_date, color)
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        workspaceId,
        input.name,
        input.targetIdr,
        initialSaved,
        input.targetDate || null,
        input.color || '#10B981',
      );
    const goalId = Number(info.lastInsertRowid);
    if (initialSaved > 0) {
      db.prepare(
        `
        INSERT INTO savings_goal_entries (goal_id, user_id, delta_idr, note, entry_date)
        VALUES (?, ?, ?, ?, ?)
      `,
      ).run(goalId, userId, initialSaved, 'Starting balance', input.entryDate);
    }
    return getById(workspaceId, goalId);
  });

  function create(workspaceId, userId, input) {
    return createTx(workspaceId, userId, input);
  }

  function update(workspaceId, goalId, input) {
    const row = getGoalRow(workspaceId, goalId);
    if (!row) throw new HttpError(404, 'not_found', 'Savings goal not found');

    const name = input.name !== undefined ? input.name : row.name;
    const targetIdr = input.targetIdr !== undefined ? input.targetIdr : Number(row.target_idr);
    const targetDate = input.targetDate !== undefined ? input.targetDate : row.target_date;
    const color = input.color !== undefined ? input.color : row.color;
    const archived = input.archived !== undefined ? (input.archived ? 1 : 0) : row.archived;

    db.prepare(
      `
      UPDATE savings_goals
      SET name = ?, target_idr = ?, target_date = ?, color = ?, archived = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ? AND id = ?
    `,
    ).run(name, targetIdr, targetDate || null, color, archived, workspaceId, goalId);

    return getById(workspaceId, goalId);
  }

  function remove(workspaceId, goalId) {
    const info = db
      .prepare('DELETE FROM savings_goals WHERE workspace_id = ? AND id = ?')
      .run(workspaceId, goalId);
    if (info.changes === 0) throw new HttpError(404, 'not_found', 'Savings goal not found');
    return { deleted: true, id: goalId };
  }

  const addEntryTx = db.transaction((workspaceId, userId, goalId, input) => {
    const row = getGoalRow(workspaceId, goalId);
    if (!row) throw new HttpError(404, 'not_found', 'Savings goal not found');

    const currentSaved = Number(row.saved_idr);
    const signedDelta = input.type === 'withdraw' ? -input.amount : input.amount;
    const nextSaved = currentSaved + signedDelta;

    if (nextSaved < 0) {
      throw new HttpError(
        400,
        'validation',
        `Cannot withdraw more than the current saved balance (${currentSaved})`,
        { amount: 'Withdrawal exceeds current saved balance' },
      );
    }

    db.prepare(
      `
      INSERT INTO savings_goal_entries (goal_id, user_id, delta_idr, note, entry_date)
      VALUES (?, ?, ?, ?, ?)
    `,
    ).run(goalId, userId, signedDelta, input.note || '', input.entryDate);

    db.prepare(
      `
      UPDATE savings_goals
      SET saved_idr = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ? AND id = ?
    `,
    ).run(nextSaved, workspaceId, goalId);

    return getById(workspaceId, goalId);
  });

  function addEntry(workspaceId, userId, goalId, input) {
    return addEntryTx(workspaceId, userId, goalId, input);
  }

  const removeEntryTx = db.transaction((workspaceId, goalId, entryId) => {
    const row = getGoalRow(workspaceId, goalId);
    if (!row) throw new HttpError(404, 'not_found', 'Savings goal not found');

    const entry = db
      .prepare('SELECT id, delta_idr FROM savings_goal_entries WHERE goal_id = ? AND id = ?')
      .get(goalId, entryId);
    if (!entry) throw new HttpError(404, 'not_found', 'Goal entry not found');

    const nextSaved = Number(row.saved_idr) - Number(entry.delta_idr);
    if (nextSaved < 0) {
      throw new HttpError(
        400,
        'validation',
        'Deleting this contribution would make the goal balance negative. Remove later withdrawals first.',
      );
    }

    db.prepare('DELETE FROM savings_goal_entries WHERE id = ? AND goal_id = ?').run(entryId, goalId);
    db.prepare(
      `
      UPDATE savings_goals
      SET saved_idr = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ? AND id = ?
    `,
    ).run(nextSaved, workspaceId, goalId);

    return getById(workspaceId, goalId);
  });

  function removeEntry(workspaceId, goalId, entryId) {
    return removeEntryTx(workspaceId, goalId, entryId);
  }

  return {
    list,
    getById,
    create,
    update,
    remove,
    addEntry,
    removeEntry,
  };
}

module.exports = { buildGoalsService };
