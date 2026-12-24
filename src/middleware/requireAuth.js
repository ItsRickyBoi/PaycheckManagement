function requireAuthApi(req, res, next) {
  if (req.session && req.session.userId) return next();
  return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
}

function requireAuthPage(req, res, next) {
  if (req.session && req.session.userId) return next();
  return res.redirect(302, '/login');
}

function loadSessionUser(db, userId) {
  return db
    .prepare(
      `
      SELECT id, username, COALESCE(display_name, username) AS displayName,
             handle, workspace_id AS workspaceId, workspace_role AS workspaceRole,
             app_role AS appRole
      FROM users
      WHERE id = ?
    `,
    )
    .get(userId);
}

function buildRequireWorkspaceApi(db) {
  return function requireWorkspaceApi(req, res, next) {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
    }
    const user = loadSessionUser(db, req.session.userId);
    if (!user || !user.workspaceId) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
    }
    req.user = user;
    req.workspaceId = user.workspaceId;
    return next();
  };
}

function buildRequireWorkspacePage(db) {
  return function requireWorkspacePage(req, res, next) {
    if (!req.session || !req.session.userId) {
      return res.redirect(302, '/login');
    }
    const user = loadSessionUser(db, req.session.userId);
    if (!user || !user.workspaceId) {
      req.session.destroy(() => {});
      return res.redirect(302, '/login');
    }
    req.user = user;
    req.workspaceId = user.workspaceId;
    return next();
  };
}

function buildRequireSuperAdminApi(db) {
  return function requireSuperAdminApi(req, res, next) {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
    }
    const user = loadSessionUser(db, req.session.userId);
    if (!user || !user.workspaceId) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
    }
    if (user.appRole !== 'super_admin') {
      return res.status(403).json({ error: 'forbidden', message: 'Super admin access required' });
    }
    req.user = user;
    req.workspaceId = user.workspaceId;
    return next();
  };
}

function buildRequireSuperAdminPage(db) {
  return function requireSuperAdminPage(req, res, next) {
    if (!req.session || !req.session.userId) {
      return res.redirect(302, '/login');
    }
    const user = loadSessionUser(db, req.session.userId);
    if (!user || !user.workspaceId) {
      req.session.destroy(() => {});
      return res.redirect(302, '/login');
    }
    if (user.appRole !== 'super_admin') {
      return res.status(403).type('text/plain').send('Forbidden: super admin access required');
    }
    req.user = user;
    req.workspaceId = user.workspaceId;
    return next();
  };
}

module.exports = {
  requireAuthApi,
  requireAuthPage,
  buildRequireWorkspaceApi,
  buildRequireWorkspacePage,
  buildRequireSuperAdminApi,
  buildRequireSuperAdminPage,
};
