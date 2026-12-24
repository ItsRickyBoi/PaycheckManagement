const express = require('express');
const { aiInsightCreateSchema } = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function buildAiRouters({ aiService, eventsHub, security, config }) {
  // Mounted BEFORE CSRF middleware: authenticates strictly via Bearer token (never cookies).
  const bearerRouter = express.Router();

  function requireAiBearer(req, res, next) {
    const token = extractBearerToken(req);
    const workspaceId = token ? aiService.authenticateToken(token) : null;
    if (!workspaceId) {
      return res.status(401).json({
        error: 'unauthorized',
        message: 'Invalid or missing AI API token',
      });
    }
    req.aiWorkspaceId = workspaceId;
    return next();
  }

  bearerRouter.get('/export', security.aiLimiter, requireAiBearer, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(aiService.buildExportPayload(req.aiWorkspaceId));
  });

  bearerRouter.post(
    '/insights',
    security.aiLimiter,
    requireAiBearer,
    validate(aiInsightCreateSchema),
    (req, res) => {
      const insight = aiService.saveInsight(req.aiWorkspaceId, req.body);
      eventsHub.publish(req.aiWorkspaceId, 'ai');
      res.status(201).json({ insight });
    },
  );

  // Mounted AFTER CSRF + requireWorkspaceApi middleware: browser session routes.
  const sessionRouter = express.Router();

  sessionRouter.get('/latest', (req, res) => {
    res.json({
      insight: aiService.getLatestInsight(req.workspaceId),
      colabUrl: config?.colabNotebookUrl || 'https://colab.research.google.com/',
    });
  });

  sessionRouter.get('/token', (req, res) => {
    res.json({
      ...aiService.getTokenMeta(req.workspaceId),
      canManage: req.user.workspaceRole === 'owner',
    });
  });

  sessionRouter.post('/token', (req, res) => {
    if (req.user.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can manage the AI token');
    }
    const created = aiService.generateToken(req.workspaceId, req.user.id);
    res.status(201).json({ ...created, canManage: true });
  });

  sessionRouter.delete('/token', (req, res) => {
    if (req.user.workspaceRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the workspace owner can manage the AI token');
    }
    res.json({ ...aiService.revokeToken(req.workspaceId), canManage: true });
  });

  return { bearerRouter, sessionRouter };
}

module.exports = { buildAiRouters };
