const express = require('express');
const { adminCreateUserSchema, adminResetPasswordSchema } = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');
const { clientIp } = require('../middleware/security');

function parseId(param) {
  const n = Number(param);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'validation', 'Invalid user ID');
  }
  return n;
}

function buildAdminRouter({ adminService, security }) {
  const router = express.Router();

  router.get('/users', (_req, res) => {
    res.json({ users: adminService.listUsers() });
  });

  router.post(
    '/users',
    security.adminLimiter,
    validate(adminCreateUserSchema),
    async (req, res, next) => {
      try {
        const result = await adminService.createUser(req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/users/:id/reset-password',
    security.adminLimiter,
    validate(adminResetPasswordSchema),
    async (req, res, next) => {
      try {
        const targetUserId = parseId(req.params.id);
        const result = await adminService.resetUserPassword({
          actorUserId: req.user.id,
          targetUserId,
          newPassword: req.body.newPassword,
          ip: clientIp(req),
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/users/:id/unlock', security.adminLimiter, (req, res) => {
    const targetUserId = parseId(req.params.id);
    res.json(adminService.unlockUser({ targetUserId }));
  });

  router.delete('/users/:id', security.adminLimiter, (req, res) => {
    const targetUserId = parseId(req.params.id);
    res.json(
      adminService.deleteUser({
        actorUserId: req.user.id,
        targetUserId,
        ip: clientIp(req),
      }),
    );
  });

  return router;
}

module.exports = { buildAdminRouter };
