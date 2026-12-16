const { HttpError } = require('../middleware/errors');

const FALLBACK_COLORS = ['#FB7185', '#FACC15', '#22D3EE', '#C084FC', '#F97316', '#84CC16'];

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    sortOrder: row.sort_order,
    archived: Boolean(row.archived),
    expenseCount: Number(row.expense_count || 0),
  };
}

function buildCategoriesService(db) {
  const selectOneSql = `
    SELECT c.id, c.name, c.color, c.sort_order, c.archived,
           (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
    FROM categories c
    WHERE c.workspace_id = ? AND c.id = ?
  `;

  function list(workspaceId) {
    const rows = db
      .prepare(
        `
        SELECT c.id, c.name, c.color, c.sort_order, c.archived,
               COUNT(e.id) AS expense_count
        FROM categories c
        LEFT JOIN expenses e ON e.category_id = c.id
        WHERE c.workspace_id = ?
        GROUP BY c.id
        ORDER BY c.archived ASC, c.sort_order ASC, c.id ASC
      `,
      )
      .all(workspaceId);
    return rows.map(mapRow);
  }

  function getById(workspaceId, id) {
    return mapRow(db.prepare(selectOneSql).get(workspaceId, id));
  }

  function create(workspaceId, { name, color }) {
    const existing = db
      .prepare('SELECT id FROM categories WHERE workspace_id = ? AND lower(name) = lower(?)')
      .get(workspaceId, name);
    if (existing) {
      throw new HttpError(409, 'duplicate_category', 'A category with that name already exists', {
        name: 'A category with that name already exists',
      });
    }

    const stats = db
      .prepare(
        'SELECT COUNT(*) AS count, COALESCE(MAX(sort_order), 0) AS max_sort FROM categories WHERE workspace_id = ?',
      )
      .get(workspaceId);
    const chosenColor = color || FALLBACK_COLORS[stats.count % FALLBACK_COLORS.length];
    const sortOrder = Number(stats.max_sort) + 1;

    const info = db
      .prepare('INSERT INTO categories (workspace_id, name, color, sort_order) VALUES (?, ?, ?, ?)')
      .run(workspaceId, name, chosenColor, sortOrder);
    return getById(workspaceId, Number(info.lastInsertRowid));
  }

  function update(workspaceId, id, patch) {
    const current = getById(workspaceId, id);
    if (!current) {
      throw new HttpError(404, 'not_found', 'Category not found');
    }

    const nextName = patch.name !== undefined ? patch.name : current.name;
    const nextColor = patch.color !== undefined ? patch.color : current.color;
    const nextArchived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : current.archived ? 1 : 0;

    const conflict = db
      .prepare(
        'SELECT id FROM categories WHERE workspace_id = ? AND lower(name) = lower(?) AND id != ?',
      )
      .get(workspaceId, nextName, id);
    if (conflict) {
      throw new HttpError(409, 'duplicate_category', 'A category with that name already exists', {
        name: 'A category with that name already exists',
      });
    }

    db.prepare(
      'UPDATE categories SET name = ?, color = ?, archived = ? WHERE workspace_id = ? AND id = ?',
    ).run(nextName, nextColor, nextArchived, workspaceId, id);

    return getById(workspaceId, id);
  }

  function remove(workspaceId, id) {
    const current = getById(workspaceId, id);
    if (!current) {
      throw new HttpError(404, 'not_found', 'Category not found');
    }
    if (current.expenseCount > 0) {
      db.prepare('UPDATE categories SET archived = 1 WHERE workspace_id = ? AND id = ?').run(
        workspaceId,
        id,
      );
      return { action: 'archived', category: getById(workspaceId, id) };
    }
    db.prepare('DELETE FROM categories WHERE workspace_id = ? AND id = ?').run(workspaceId, id);
    return { action: 'deleted', id };
  }

  return { list, getById, create, update, remove, FALLBACK_COLORS };
}

module.exports = { buildCategoriesService, FALLBACK_COLORS };
