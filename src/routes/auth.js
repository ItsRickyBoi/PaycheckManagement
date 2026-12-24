const express = require('express');
const bcrypt = require('bcrypt');
const { loginSchema, changePasswordSchema } = require('../validation/schemas');
const { validate } = require('../middleware/errors');
const { requireAuthApi } = require('../middleware/requireAuth');
const { clientIp } = require('../middleware/security');
const { revokeUserSessions } = require('../middleware/session');

// Precomputed bcrypt hash (cost 12) used when a username does not exist to prevent timing side-channels.
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.6A7.w2uH6xJ6u5t0W8j6tG9W9iF3XLa';
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

function buildAuthRouter({ db, config, csrf, security, discordService, logger, getNow }) {
  const router = express.Router();
  const nowMs = () => (getNow ? getNow() : Date.now());

  router.get('/csrf', (req, res) => {
    const token = csrf.generateCsrfToken(req, res, { overwrite: true });
    res.json({ csrfToken: token });
  });

  router.get('/me', requireAuthApi, (req, res) => {
    const user = db
      .prepare(
        `
        SELECT id, username, COALESCE(display_name, username) AS displayName,
               handle, workspace_id AS workspaceId, workspace_role AS workspaceRole,
               app_role AS appRole, created_at AS createdAt
        FROM users
        WHERE id = ?
      `,
      )
      .get(req.session.userId);
    if (!user) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
    }
    return res.json({ user });
  });

  router.post(
    '/login',
    security.loginIpLimiter,
    validate(loginSchema),
    async (req, res, next) => {
      try {
        const { username, password } = req.body;
        const user = db
          .prepare(
            `
            SELECT id, username, COALESCE(display_name, username) AS displayName,
                   handle, workspace_id AS workspaceId, workspace_role AS workspaceRole,
                   app_role AS appRole, password_hash, failed_login_count, locked_until
            FROM users
            WHERE username = ? OR lower(handle) = lower(?)
          `,
          )
          .get(username, username.startsWith('@') ? username : `@${username}`);

        const now = nowMs();
        const lockedMs = user?.locked_until ? Date.parse(user.locked_until) : NaN;
        if (user && Number.isFinite(lockedMs) && now < lockedMs) {
          return res.status(429).json({
            error: 'rate_limited',
            message: 'Too many login attempts. Please try again in 15 minutes.',
          });
        }

        const hash = user ? user.password_hash : DUMMY_HASH;
        const ok = await bcrypt.compare(password, hash);

        if (!user || !ok) {
          const ip = clientIp(req);
          if (user) {
            const lockExpired = Number.isFinite(lockedMs) && now >= lockedMs;
            const nextCount = lockExpired ? 1 : Number(user.failed_login_count || 0) + 1;
            const hitLockout = nextCount >= MAX_LOGIN_ATTEMPTS;
            const nextLockedUntil = hitLockout ? new Date(now + LOCKOUT_MS).toISOString() : null;
            db.prepare('UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?').run(
              nextCount,
              nextLockedUntil,
              user.id,
            );
            if (hitLockout && discordService?.sendSecurityAlert) {
              discordService
                .sendSecurityAlert({
                  event: 'lockout',
                  username: user.username,
                  handle: user.handle,
                  ip,
                  publicUrl: config.publicUrl,
                })
                .catch(() => {});
            }
          }
          logger?.warn({ ip, username }, 'Login failed');
          return res.status(401).json({
            error: 'invalid_credentials',
            message: 'Invalid username or password',
          });
        }

        if (user.failed_login_count > 0 || user.locked_until) {
          db.prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?').run(
            user.id,
          );
        }

        req.session.regenerate((err) => {
          if (err) return next(err);
          req.session.userId = user.id;
          req.session.username = user.username;
          req.session.save((saveErr) => {
            if (saveErr) return next(saveErr);
            const csrfToken = csrf.generateCsrfToken(req, res, { overwrite: true });
            logger?.info({ ip: clientIp(req), userId: user.id }, 'Login succeeded');
            return res.json({
              user: {
                id: user.id,
                username: user.username,
                displayName: user.displayName,
                handle: user.handle,
                workspaceId: user.workspaceId,
                workspaceRole: user.workspaceRole,
                appRole: user.appRole,
              },
              csrfToken,
            });
          });
        });
      } catch (err) {
        return next(err);
      }
    },
  );

  router.post(
    '/change-password',
    requireAuthApi,
    validate(changePasswordSchema),
    async (req, res, next) => {
      try {
        const { currentPassword, newPassword } = req.body;
        const user = db
          .prepare('SELECT id, username, handle, password_hash FROM users WHERE id = ?')
          .get(req.session.userId);
        if (!user) {
          req.session.destroy(() => {});
          return res.status(401).json({ error: 'unauthorized', message: 'Authentication required' });
        }

        const ok = await bcrypt.compare(currentPassword, user.password_hash);
        if (!ok) {
          return res.status(401).json({
            error: 'invalid_credentials',
            message: 'Current password is incorrect',
            fields: { currentPassword: 'Current password is incorrect' },
          });
        }

        const nextHash = await bcrypt.hash(newPassword, config.bcryptCost || 12);
        db.prepare(
          'UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL WHERE id = ?',
        ).run(nextHash, user.id);

        req.session.regenerate((err) => {
          if (err) return next(err);
          req.session.userId = user.id;
          req.session.username = user.username;
          req.session.save((saveErr) => {
            if (saveErr) return next(saveErr);
            const revokedSessions = revokeUserSessions(db, user.id, { exceptSid: req.sessionID });
            const csrfToken = csrf.generateCsrfToken(req, res, { overwrite: true });
            const ip = clientIp(req);
            logger?.info({ ip, userId: user.id, revokedSessions }, 'Password changed');
            if (discordService?.sendSecurityAlert) {
              discordService
                .sendSecurityAlert({
                  event: 'password_changed',
                  username: user.username,
                  handle: user.handle,
                  ip,
                  publicUrl: config.publicUrl,
                })
                .catch(() => {});
            }
            return res.json({ ok: true, revokedSessions, csrfToken });
          });
        });
      } catch (err) {
        return next(err);
      }
    },
  );

  router.post('/logout-all', requireAuthApi, (req, res, next) => {
    const sessionCookie = config.isProd ? '__Host-sid' : 'sid';
    const userId = req.session.userId;
    const revokedSessions = revokeUserSessions(db, userId);
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie(sessionCookie, { path: '/' });
      res.clearCookie(csrf.cookieName, { path: '/' });
      return res.json({ ok: true, revokedSessions });
    });
  });

  router.post('/logout', requireAuthApi, (req, res, next) => {
    const sessionCookie = config.isProd ? '__Host-sid' : 'sid';
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie(sessionCookie, { path: '/' });
      res.clearCookie(csrf.cookieName, { path: '/' });
      return res.json({ ok: true });
    });
  });

  return router;
}

module.exports = { buildAuthRouter };
