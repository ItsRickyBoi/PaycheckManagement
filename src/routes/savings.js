const express = require('express');
const { nowInZone } = require('../lib/dates');
const {
  savingsFundSearchSchema,
  savingsCreateSchema,
  savingsUpdateSchema,
  savingsDepositSchema,
  savingsHistoryQuerySchema,
} = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');

function parseId(param) {
  const id = Number(param);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'validation', 'Invalid holding ID');
  }
  return id;
}

function buildSavingsRouter({ savingsService, discordService, config, getNow }) {
  const router = express.Router();

  router.get('/', async (req, res, next) => {
    try {
      const summary = await savingsService.ensureFreshNavs(req.workspaceId);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get('/funds', validate(savingsFundSearchSchema, 'query'), async (req, res, next) => {
    try {
      const funds = await savingsService.searchFunds(req.query);
      res.json({ funds });
    } catch (err) {
      next(new HttpError(502, 'upstream_error', err?.message || 'Could not load public fund list'));
    }
  });

  router.get('/stocks', validate(savingsFundSearchSchema, 'query'), async (req, res, next) => {
    try {
      const stocks = await savingsService.searchIdxStocks(req.query);
      res.json({ stocks });
    } catch (err) {
      next(new HttpError(502, 'upstream_error', err?.message || 'Could not search IDX stocks'));
    }
  });

  router.get('/crypto', validate(savingsFundSearchSchema, 'query'), async (req, res, next) => {
    try {
      const crypto = await savingsService.searchCrypto(req.query);
      res.json({ crypto });
    } catch (err) {
      next(new HttpError(502, 'upstream_error', err?.message || 'Could not search crypto assets'));
    }
  });

  router.get('/ihsg', validate(savingsHistoryQuerySchema, 'query'), async (req, res, next) => {
    try {
      const ihsg = await savingsService.getIhsgOverview(req.query);
      res.json(ihsg);
    } catch (err) {
      next(err);
    }
  });

  router.post('/deposit', validate(savingsDepositSchema), async (req, res, next) => {
    try {
      const result = await savingsService.addDeposit(req.workspaceId, req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', validate(savingsCreateSchema), async (req, res, next) => {
    try {
      const summary = await savingsService.upsertHolding(req.workspaceId, req.body);
      res.status(201).json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.post('/sync', async (req, res, next) => {
    try {
      const result = await savingsService.syncNavs(req.workspaceId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/notify', async (req, res, next) => {
    try {
      if (!config?.discordSavingsWebhookUrl) {
        throw new HttpError(
          400,
          'webhook_unconfigured',
          'Set DISCORD_SAVINGS_WEBHOOK_URL in .env to send savings reports',
        );
      }
      await savingsService.syncNavs(req.workspaceId);
      const todayStr = nowInZone(
        config.timezone || 'Asia/Jakarta',
        getNow ? getNow() : Date.now(),
      ).toISODate();
      const report = await savingsService.getDailyReport(req.workspaceId, {
        reportDate: todayStr,
      });
      if (!report.holdings || report.holdings.length === 0) {
        throw new HttpError(400, 'validation', 'Add at least one holding before sending a report');
      }
      const sendRes = await discordService.sendSavingsReport({
        ...report,
        publicUrl: config.publicUrl,
      });
      if (!sendRes.ok) {
        throw new HttpError(
          502,
          'upstream_error',
          sendRes.error || 'Discord webhook delivery failed',
        );
      }
      res.json({ sent: true, report });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/history', validate(savingsHistoryQuerySchema, 'query'), async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const history = await savingsService.getHoldingHistory(req.workspaceId, id, req.query);
      res.json(history);
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id', validate(savingsUpdateSchema), (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const summary = savingsService.updateHolding(req.workspaceId, id, req.body);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const summary = savingsService.removeHolding(req.workspaceId, id);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { buildSavingsRouter };
