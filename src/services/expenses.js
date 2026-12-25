const { HttpError } = require('../middleware/errors');
const { addDays } = require('../lib/dates');

function mapExpense(row) {
  if (!row) return null;
  return {
    id: row.id,
    amount: row.amount,
    description: row.description,
    categoryId: row.category_id,
    categoryName: row.category_name,
    categoryColor: row.category_color,
    spentOn: row.spent_on,
    createdByUserId: row.user_id,
    createdByName: row.created_by_name || null,
    createdByHandle: row.created_by_handle || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildExpensesService(db, notificationsService, budgetsService) {
  const selectByIdSql = `
    SELECT e.id, e.user_id, e.amount, e.description, e.category_id, e.spent_on, e.created_at, e.updated_at,
           c.name AS category_name, c.color AS category_color,
           COALESCE(u.display_name, u.username) AS created_by_name, u.handle AS created_by_handle
    FROM expenses e
    JOIN categories c ON c.id = e.category_id
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.workspace_id = ? AND e.id = ?
  `;

  function getById(workspaceId, id) {
    return mapExpense(db.prepare(selectByIdSql).get(workspaceId, id));
  }

  function list(workspaceId, { start, end, categoryId, memberId, q, page = 1, pageSize = 25 } = {}) {
    const clauses = ['e.workspace_id = ?'];
    const params = [workspaceId];

    if (start) {
      clauses.push('e.spent_on >= ?');
      params.push(start);
    }
    if (end) {
      clauses.push('e.spent_on <= ?');
      params.push(end);
    }
    if (categoryId) {
      clauses.push('e.category_id = ?');
      params.push(categoryId);
    }
    if (memberId) {
      clauses.push('e.user_id = ?');
      params.push(memberId);
    }
    if (q) {
      const escaped = String(q).replace(/[\\%_]/g, '\\$&');
      clauses.push("e.description LIKE ? ESCAPE '\\'");
      params.push(`%${escaped}%`);
    }

    const where = clauses.join(' AND ');
    const agg = db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(e.amount), 0) AS sum FROM expenses e WHERE ${where}`,
      )
      .get(...params);

    const offset = (page - 1) * pageSize;
    const rows = db
      .prepare(
        `
        SELECT e.id, e.user_id, e.amount, e.description, e.category_id, e.spent_on, e.created_at, e.updated_at,
               c.name AS category_name, c.color AS category_color,
               COALESCE(u.display_name, u.username) AS created_by_name, u.handle AS created_by_handle
        FROM expenses e
        JOIN categories c ON c.id = e.category_id
        LEFT JOIN users u ON u.id = e.user_id
        WHERE ${where}
        ORDER BY e.spent_on DESC, e.id DESC
        LIMIT ? OFFSET ?
      `,
      )
      .all(...params, pageSize, offset);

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

    const total = Number(agg.total || 0);
    return {
      items: rows.map(mapExpense),
      total,
      filteredSum: Number(agg.sum || 0),
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      memberCount: members.length,
      members,
    };
  }

  const createTx = db.transaction(
    (workspaceId, authorUserId, { amount, description, categoryId, spentOn }) => {
      const category = db
        .prepare('SELECT id, name, color, archived FROM categories WHERE workspace_id = ? AND id = ?')
        .get(workspaceId, categoryId);
      if (!category || category.archived) {
        throw new HttpError(400, 'validation', 'Invalid or archived category', {
          categoryId: 'Please choose an active category',
        });
      }

      const info = db
        .prepare(
          'INSERT INTO expenses (workspace_id, user_id, amount, description, category_id, spent_on) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(workspaceId, authorUserId, amount, description, categoryId, spentOn);
      const expenseId = Number(info.lastInsertRowid);
      const created = getById(workspaceId, expenseId);

      if (notificationsService) {
        const memberCount = Number(
          db.prepare('SELECT COUNT(*) AS c FROM users WHERE workspace_id = ?').get(workspaceId)?.c || 1,
        );
        notificationsService.enqueueExpenseCreated({
          expenseId,
          workspaceId,
          userId: authorUserId,
          addedBy: memberCount > 1 ? created.createdByName : undefined,
          amount,
          description,
          spentOn,
          category: { id: category.id, name: category.name, color: category.color },
        });
      }

      return created;
    },
  );

  function create(workspaceId, authorUserId, input) {
    const created = createTx(workspaceId, authorUserId, input);
    if (budgetsService) {
      budgetsService.evaluateAndEnqueueAlerts(workspaceId, {
        spentOn: created.spentOn,
        categoryId: created.categoryId,
      });
    }
    return created;
  }

  function update(workspaceId, id, { amount, description, categoryId, spentOn }) {
    const existing = db
      .prepare('SELECT id, category_id FROM expenses WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, id);
    if (!existing) {
      throw new HttpError(404, 'not_found', 'Expense not found');
    }

    const category = db
      .prepare('SELECT id, archived FROM categories WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, categoryId);
    if (!category || (category.archived && category.id !== existing.category_id)) {
      throw new HttpError(400, 'validation', 'Invalid or archived category', {
        categoryId: 'Please choose an active category',
      });
    }

    db.prepare(
      `
      UPDATE expenses
      SET amount = ?, description = ?, category_id = ?, spent_on = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ? AND id = ?
    `,
    ).run(amount, description, categoryId, spentOn, workspaceId, id);

    const updated = getById(workspaceId, id);
    if (budgetsService) {
      budgetsService.evaluateAndEnqueueAlerts(workspaceId, {
        spentOn: updated.spentOn,
        categoryId: updated.categoryId,
      });
    }
    return updated;
  }

  function remove(workspaceId, id) {
    const info = db
      .prepare('DELETE FROM expenses WHERE workspace_id = ? AND id = ?')
      .run(workspaceId, id);
    if (info.changes === 0) {
      throw new HttpError(404, 'not_found', 'Expense not found');
    }
    return { deleted: true, id };
  }

  function listPresets(workspaceId, userId, { todayStr, days = 90, limit = 5 } = {}) {
    const cutoff = addDays(todayStr, -(Math.max(1, days) - 1));
    const rows = db
      .prepare(
        `
        SELECT e.amount, e.description, e.category_id AS categoryId,
               c.name AS categoryName, c.color AS categoryColor,
               g.cnt AS count
        FROM (
          SELECT LOWER(TRIM(e2.description)) AS norm_desc,
                 e2.category_id,
                 COUNT(*) AS cnt,
                 MAX(e2.id) AS last_id
          FROM expenses e2
          JOIN categories c2 ON c2.id = e2.category_id
          WHERE e2.workspace_id = ?
            AND e2.user_id = ?
            AND e2.spent_on >= ?
            AND e2.spent_on <= ?
            AND c2.archived = 0
          GROUP BY LOWER(TRIM(e2.description)), e2.category_id
          ORDER BY cnt DESC, last_id DESC
          LIMIT ?
        ) g
        JOIN expenses e ON e.id = g.last_id
        JOIN categories c ON c.id = e.category_id
        ORDER BY g.cnt DESC, g.last_id DESC
      `,
      )
      .all(workspaceId, userId, cutoff, todayStr, limit);

    return rows.map((r) => ({
      amount: Number(r.amount),
      description: r.description,
      categoryId: Number(r.categoryId),
      categoryName: r.categoryName,
      categoryColor: r.categoryColor,
      count: Number(r.count),
    }));
  }

  return { list, listPresets, getById, create, update, remove };
}

module.exports = { buildExpensesService };
