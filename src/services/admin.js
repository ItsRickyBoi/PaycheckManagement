const bcrypt = require('bcrypt');
const { HttpError } = require('../middleware/errors');
const { revokeUserSessions } = require('../middleware/session');
const { createOrUpdateUser } = require('../../scripts/create-user');

function buildAdminService({ db, config, discordService, logger, getNow }) {
  const nowMs = () => (getNow ? getNow() : Date.now());

  function listUsers() {
    const now = nowMs();
    const rows = db
      .prepare(
        `
        SELECT u.id, u.username, COALESCE(u.display_name, u.username) AS displayName,
               u.handle, u.app_role AS appRole,
               u.workspace_id AS workspaceId, u.workspace_role AS workspaceRole,
               w.name AS workspaceName,
               u.failed_login_count AS failedLoginCount,
               u.locked_until AS lockedUntil,
               u.created_at AS createdAt
        FROM users u
        LEFT JOIN workspaces w ON w.id = u.workspace_id
        ORDER BY CASE u.app_role WHEN 'super_admin' THEN 0 ELSE 1 END, u.id ASC
      `,
      )
      .all();

    return rows.map((r) => {
      const lockedMs = r.lockedUntil ? Date.parse(r.lockedUntil) : NaN;
      const locked = Number.isFinite(lockedMs) && now < lockedMs;
      return {
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        handle: r.handle,
        appRole: r.appRole,
        workspaceId: r.workspaceId,
        workspaceName: r.workspaceName || 'Personal',
        workspaceRole: r.workspaceRole,
        failedLoginCount: Number(r.failedLoginCount || 0),
        locked,
        lockedUntil: locked ? r.lockedUntil : null,
        createdAt: r.createdAt,
      };
    });
  }

  async function createUser({ username, displayName, password }) {
    const existing = db
      .prepare('SELECT id FROM users WHERE lower(username) = lower(?)')
      .get(username);
    if (existing) {
      throw new HttpError(409, 'duplicate', 'Username already exists', {
        username: 'Username already exists',
      });
    }

    const created = await createOrUpdateUser({
      db,
      username,
      displayName,
      password,
      add: true,
      cost: config.bcryptCost || 12,
    });

    const user = listUsers().find((u) => u.id === created.id);
    return { user, initialPassword: password };
  }

  async function resetUserPassword({ actorUserId, targetUserId, newPassword, ip }) {
    if (actorUserId === targetUserId) {
      throw new HttpError(
        400,
        'validation',
        'Use Workspace & Security to change your own password',
      );
    }

    const target = db
      .prepare('SELECT id, username, handle FROM users WHERE id = ?')
      .get(targetUserId);
    if (!target) {
      throw new HttpError(404, 'not_found', 'User not found');
    }

    const nextHash = await bcrypt.hash(newPassword, config.bcryptCost || 12);
    db.prepare(
      'UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL WHERE id = ?',
    ).run(nextHash, target.id);
    const revokedSessions = revokeUserSessions(db, target.id);

    logger?.info({ ip, actorUserId, targetUserId: target.id, revokedSessions }, 'Admin reset password');
    if (discordService?.sendSecurityAlert) {
      discordService
        .sendSecurityAlert({
          event: 'admin_password_reset',
          username: target.username,
          handle: target.handle,
          ip,
          publicUrl: config.publicUrl,
        })
        .catch(() => {});
    }

    return {
      user: listUsers().find((u) => u.id === target.id),
      revokedSessions,
    };
  }

  function unlockUser({ targetUserId }) {
    const info = db
      .prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?')
      .run(targetUserId);
    if (info.changes === 0) {
      throw new HttpError(404, 'not_found', 'User not found');
    }
    return { user: listUsers().find((u) => u.id === targetUserId) };
  }

  function syncWorkspaceSalary(workspaceId) {
    const sumRow = db
      .prepare('SELECT COALESCE(SUM(monthly_salary), 0) AS total FROM users WHERE workspace_id = ?')
      .get(workspaceId);
    db.prepare(
      `
      UPDATE budget_profiles
      SET monthly_salary = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ?
    `,
    ).run(Number(sumRow?.total || 0), workspaceId);
  }

  const deleteUserTx = db.transaction((actorUserId, targetUserId) => {
    if (actorUserId === targetUserId) {
      throw new HttpError(400, 'validation', 'Cannot delete your own super admin account');
    }
    const target = db
      .prepare('SELECT id, username, handle, app_role AS appRole, workspace_id AS workspaceId FROM users WHERE id = ?')
      .get(targetUserId);
    if (!target) {
      throw new HttpError(404, 'not_found', 'User not found');
    }
    if (target.appRole === 'super_admin') {
      throw new HttpError(400, 'validation', 'Cannot delete the super admin account');
    }

    const survivingWorkspaces = new Set();
    const ownedWorkspaces = db
      .prepare('SELECT id FROM workspaces WHERE owner_user_id = ?')
      .all(target.id);

    for (const ws of ownedWorkspaces) {
      const nextOwner = db
        .prepare('SELECT id FROM users WHERE workspace_id = ? AND id != ? ORDER BY id ASC LIMIT 1')
        .get(ws.id, target.id);
      if (nextOwner) {
        db.prepare('UPDATE workspaces SET owner_user_id = ? WHERE id = ?').run(nextOwner.id, ws.id);
        db.prepare("UPDATE users SET workspace_role = 'owner' WHERE id = ?").run(nextOwner.id);
        db.prepare('UPDATE expenses SET user_id = ? WHERE workspace_id = ? AND user_id = ?').run(
          nextOwner.id,
          ws.id,
          target.id,
        );
        survivingWorkspaces.add(ws.id);
      } else {
        // Clear FK pointers before deleting workspace (expenses.workspace_id & users.workspace_id lack ON DELETE CASCADE)
        db.prepare('DELETE FROM expenses WHERE workspace_id = ?').run(ws.id);
        db.prepare('UPDATE users SET workspace_id = NULL WHERE id = ? AND workspace_id = ?').run(
          target.id,
          ws.id,
        );
        db.prepare('DELETE FROM workspaces WHERE id = ?').run(ws.id);
      }
    }

    // If user belongs to another owner's shared workspace, preserve shared expenses under that owner
    if (target.workspaceId) {
      const memberWs = db
        .prepare('SELECT id, owner_user_id AS ownerUserId FROM workspaces WHERE id = ?')
        .get(target.workspaceId);
      if (memberWs && memberWs.ownerUserId !== target.id) {
        db.prepare('UPDATE expenses SET user_id = ? WHERE workspace_id = ? AND user_id = ?').run(
          memberWs.ownerUserId,
          memberWs.id,
          target.id,
        );
        survivingWorkspaces.add(memberWs.id);
      }
    }

    // Safety net for any stray expense rows authored by target before dropping user
    db.prepare('DELETE FROM expenses WHERE user_id = ?').run(target.id);
    const revokedSessions = revokeUserSessions(db, target.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(target.id);

    for (const wsId of survivingWorkspaces) {
      syncWorkspaceSalary(wsId);
    }

    return {
      deleted: true,
      id: target.id,
      username: target.username,
      handle: target.handle,
      revokedSessions,
    };
  });

  function deleteUser({ actorUserId, targetUserId, ip }) {
    const result = deleteUserTx(actorUserId, targetUserId);
    logger?.info({ ip, actorUserId, targetUserId: result.id }, 'Admin deleted user');
    if (discordService?.sendSecurityAlert) {
      discordService
        .sendSecurityAlert({
          event: 'admin_user_deleted',
          username: result.username,
          handle: result.handle,
          ip,
          publicUrl: config.publicUrl,
        })
        .catch(() => {});
    }
    return {
      deleted: result.deleted,
      id: result.id,
      revokedSessions: result.revokedSessions,
    };
  }

  return {
    listUsers,
    createUser,
    resetUserPassword,
    unlockUser,
    deleteUser,
  };
}

module.exports = { buildAdminService };
