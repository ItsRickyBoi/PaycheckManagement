const { HttpError } = require('../middleware/errors');
const { seedDefaultCategories } = require('../db/migrate');

function buildWorkspacesService(db) {
  function getUserRow(userId) {
    return db
      .prepare(
        `
        SELECT id, username, COALESCE(display_name, username) AS displayName,
               handle, workspace_id AS workspaceId, workspace_role AS workspaceRole
        FROM users
        WHERE id = ?
      `,
      )
      .get(userId);
  }

  function getOverview(userId) {
    const me = getUserRow(userId);
    if (!me) {
      throw new HttpError(401, 'unauthorized', 'Authentication required');
    }

    const workspace = db
      .prepare(
        `
        SELECT id, name, owner_user_id AS ownerUserId, created_at AS createdAt
        FROM workspaces
        WHERE id = ?
      `,
      )
      .get(me.workspaceId);

    const members = db
      .prepare(
        `
        SELECT id, username, COALESCE(display_name, username) AS displayName,
               handle, workspace_role AS role
        FROM users
        WHERE workspace_id = ?
        ORDER BY CASE workspace_role WHEN 'owner' THEN 0 ELSE 1 END, id ASC
      `,
      )
      .all(me.workspaceId);

    const outgoingInvites =
      me.workspaceRole === 'owner'
        ? db
            .prepare(
              `
              SELECT i.id, i.created_at AS createdAt,
                     u.id AS invitedUserId, COALESCE(u.display_name, u.username) AS invitedDisplayName,
                     u.handle AS invitedHandle
              FROM workspace_invites i
              JOIN users u ON u.id = i.invited_user_id
              WHERE i.workspace_id = ? AND i.status = 'pending'
              ORDER BY i.id DESC
            `,
            )
            .all(me.workspaceId)
        : [];

    const incomingInvites = db
      .prepare(
        `
        SELECT i.id, i.workspace_id AS workspaceId, i.created_at AS createdAt,
               w.name AS workspaceName,
               COALESCE(u.display_name, u.username) AS invitedByName,
               u.handle AS invitedByHandle
        FROM workspace_invites i
        JOIN workspaces w ON w.id = i.workspace_id
        JOIN users u ON u.id = i.invited_by_user_id
        WHERE i.invited_user_id = ? AND i.status = 'pending'
        ORDER BY i.id DESC
      `,
      )
      .all(userId);

    let personalDataSummary = null;
    if (incomingInvites.length > 0 && me.workspaceId) {
      const expenseCount = Number(
        db.prepare('SELECT COUNT(*) AS c FROM expenses WHERE workspace_id = ?').get(me.workspaceId)?.c || 0,
      );
      const holdingCount = Number(
        db
          .prepare('SELECT COUNT(*) AS c FROM savings_holdings WHERE workspace_id = ?')
          .get(me.workspaceId)?.c || 0,
      );
      const goalCount = Number(
        db
          .prepare('SELECT COUNT(*) AS c FROM savings_goals WHERE workspace_id = ?')
          .get(me.workspaceId)?.c || 0,
      );
      personalDataSummary = {
        expenseCount,
        holdingCount,
        goalCount,
        memberCount: members.length,
        hasData: expenseCount > 0 || holdingCount > 0 || goalCount > 0,
      };
    }

    return {
      me,
      workspace,
      members,
      outgoingInvites,
      incomingInvites,
      personalDataSummary,
    };
  }

  function syncWorkspaceCombinedSalary(workspaceId) {
    if (!workspaceId) return;
    const sumRow = db
      .prepare('SELECT COALESCE(SUM(monthly_salary), 0) AS total FROM users WHERE workspace_id = ?')
      .get(workspaceId);
    const combinedSalary = Number(sumRow?.total || 0);
    const existing = db
      .prepare('SELECT workspace_id FROM budget_profiles WHERE workspace_id = ?')
      .get(workspaceId);
    if (existing) {
      db.prepare(
        `
        UPDATE budget_profiles
        SET monthly_salary = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE workspace_id = ?
      `,
      ).run(combinedSalary, workspaceId);
    } else if (combinedSalary > 0) {
      db.prepare(
        `
        INSERT INTO budget_profiles (workspace_id, monthly_salary, savings_target, updated_at)
        VALUES (?, ?, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      `,
      ).run(workspaceId, combinedSalary);
    }
  }

  function updateDisplayName(userId, displayName) {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, userId);
    return getOverview(userId);
  }

  function renameWorkspace(userId, name) {
    const me = getUserRow(userId);
    if (!me || me.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can rename the workspace');
    }
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, me.workspaceId);
    return getOverview(userId);
  }

  function createInvite(ownerUserId, handle) {
    const owner = getUserRow(ownerUserId);
    if (!owner || owner.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can invite members');
    }

    const target = db
      .prepare('SELECT id, workspace_id AS workspaceId FROM users WHERE lower(handle) = lower(?)')
      .get(handle);
    if (!target) {
      throw new HttpError(404, 'not_found', 'No user found with that handle', {
        handle: 'No user found with that handle',
      });
    }
    if (target.id === ownerUserId) {
      throw new HttpError(400, 'validation', 'You cannot invite yourself', {
        handle: 'You cannot invite yourself',
      });
    }
    if (target.workspaceId === owner.workspaceId) {
      throw new HttpError(409, 'already_member', 'This user is already in your workspace', {
        handle: 'This user is already in your workspace',
      });
    }

    const dup = db
      .prepare(
        `
        SELECT id FROM workspace_invites
        WHERE workspace_id = ? AND invited_user_id = ? AND status = 'pending'
      `,
      )
      .get(owner.workspaceId, target.id);
    if (dup) {
      throw new HttpError(409, 'invite_exists', 'An invite is already pending for this user', {
        handle: 'An invite is already pending for this user',
      });
    }

    db.prepare(
      `
      INSERT INTO workspace_invites (workspace_id, invited_by_user_id, invited_user_id, status)
      VALUES (?, ?, ?, 'pending')
    `,
    ).run(owner.workspaceId, ownerUserId, target.id);

    return getOverview(ownerUserId);
  }

  function cancelInvite(ownerUserId, inviteId) {
    const owner = getUserRow(ownerUserId);
    if (!owner || owner.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can cancel invites');
    }
    const info = db
      .prepare(
        "DELETE FROM workspace_invites WHERE id = ? AND workspace_id = ? AND status = 'pending'",
      )
      .run(inviteId, owner.workspaceId);
    if (info.changes === 0) {
      throw new HttpError(404, 'not_found', 'Pending invite not found');
    }
    return getOverview(ownerUserId);
  }

  const respondInviteTx = db.transaction((userId, inviteId, action) => {
    const invite = db
      .prepare(
        `
        SELECT id, workspace_id AS workspaceId
        FROM workspace_invites
        WHERE id = ? AND invited_user_id = ? AND status = 'pending'
      `,
      )
      .get(inviteId, userId);
    if (!invite) {
      throw new HttpError(404, 'not_found', 'Pending invite not found');
    }

    const nowIso = new Date().toISOString();
    if (action === 'decline') {
      db.prepare(
        "UPDATE workspace_invites SET status = 'declined', responded_at = ? WHERE id = ?",
      ).run(nowIso, inviteId);
      return;
    }

    const me = getUserRow(userId);
    if (me.workspaceRole === 'owner') {
      const others = Number(
        db
          .prepare('SELECT COUNT(*) AS c FROM users WHERE workspace_id = ? AND id != ?')
          .get(me.workspaceId, userId)?.c || 0,
      );
      if (others > 0) {
        throw new HttpError(
          400,
          'validation',
          'Remove other members from your current workspace before joining another',
        );
      }
    }

    db.prepare(
      "UPDATE workspace_invites SET status = 'accepted', responded_at = ? WHERE id = ?",
    ).run(nowIso, inviteId);
    db.prepare(
      "UPDATE users SET workspace_id = ?, workspace_role = 'member' WHERE id = ?",
    ).run(invite.workspaceId, userId);
    syncWorkspaceCombinedSalary(invite.workspaceId);

    if (me.workspaceId && me.workspaceId !== invite.workspaceId) {
      const remaining = Number(
        db
          .prepare('SELECT COUNT(*) AS c FROM users WHERE workspace_id = ?')
          .get(me.workspaceId)?.c || 0,
      );
      if (remaining === 0) {
        // Delete expenses first because expenses.workspace_id lacks ON DELETE CASCADE
        db.prepare('DELETE FROM expenses WHERE workspace_id = ?').run(me.workspaceId);
        db.prepare('DELETE FROM workspaces WHERE id = ?').run(me.workspaceId);
      }
    }
  });

  function respondInvite(userId, inviteId, action) {
    respondInviteTx(userId, inviteId, action);
    return getOverview(userId);
  }

  const detachMemberTx = db.transaction((actorUserId, targetUserId) => {
    const actor = getUserRow(actorUserId);
    const target = getUserRow(targetUserId);
    if (!actor || !target || target.workspaceId !== actor.workspaceId) {
      throw new HttpError(404, 'not_found', 'Workspace member not found');
    }

    if (actorUserId === targetUserId) {
      if (actor.workspaceRole === 'owner') {
        throw new HttpError(
          400,
          'validation',
          'Workspace owners cannot leave; remove other members instead',
        );
      }
    } else if (actor.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can remove members');
    }

    // Create a fresh Personal workspace for the detached member so they are never orphaned
    const wsInfo = db
      .prepare("INSERT INTO workspaces (name, owner_user_id) VALUES ('Personal', ?)")
      .run(targetUserId);
    const newWorkspaceId = Number(wsInfo.lastInsertRowid);
    db.prepare(
      "UPDATE users SET workspace_id = ?, workspace_role = 'owner' WHERE id = ?",
    ).run(newWorkspaceId, targetUserId);
    seedDefaultCategories(db, newWorkspaceId);
    syncWorkspaceCombinedSalary(actor.workspaceId);
    syncWorkspaceCombinedSalary(newWorkspaceId);
  });

  function removeMember(actorUserId, targetUserId) {
    detachMemberTx(actorUserId, targetUserId);
    return getOverview(actorUserId);
  }

  return {
    getOverview,
    updateDisplayName,
    renameWorkspace,
    createInvite,
    cancelInvite,
    respondInvite,
    removeMember,
  };
}

module.exports = { buildWorkspacesService };
