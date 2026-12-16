const express = require('express');
const {
  workspaceProfileSchema,
  workspaceRenameSchema,
  workspaceInviteSchema,
  workspaceInviteRespondSchema,
} = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');

function parseId(param, label = 'ID') {
  const n = Number(param);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'validation', `Invalid ${label}`);
  }
  return n;
}

function buildWorkspacesRouter(workspacesService) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json(workspacesService.getOverview(req.session.userId));
  });

  router.put('/profile', validate(workspaceProfileSchema), (req, res) => {
    res.json(workspacesService.updateDisplayName(req.session.userId, req.body.displayName));
  });

  router.put('/name', validate(workspaceRenameSchema), (req, res) => {
    res.json(workspacesService.renameWorkspace(req.session.userId, req.body.name));
  });

  router.post('/invites', validate(workspaceInviteSchema), (req, res) => {
    res.status(201).json(workspacesService.createInvite(req.session.userId, req.body.handle));
  });

  router.delete('/invites/:id', (req, res) => {
    const id = parseId(req.params.id, 'invite ID');
    res.json(workspacesService.cancelInvite(req.session.userId, id));
  });

  router.post('/invites/:id/respond', validate(workspaceInviteRespondSchema), (req, res) => {
    const id = parseId(req.params.id, 'invite ID');
    res.json(workspacesService.respondInvite(req.session.userId, id, req.body.action));
  });

  router.delete('/members/:userId', (req, res) => {
    const targetUserId = parseId(req.params.userId, 'member ID');
    res.json(workspacesService.removeMember(req.session.userId, targetUserId));
  });

  return router;
}

module.exports = { buildWorkspacesRouter };
