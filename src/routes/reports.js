const crypto = require('node:crypto');
const express = require('express');
const { reportQuerySchema, dashboardQuerySchema } = require('../validation/schemas');
const { validate } = require('../middleware/errors');
const { renderReport } = require('../report/renderReport');

function buildReportCsp(scriptSrc) {
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function buildReportsRouter({ reportsService, config }) {
  const apiRouter = express.Router();
  const pageRouter = express.Router();

  apiRouter.get('/summary', validate(dashboardQuerySchema, 'query'), (req, res) => {
    const summary = reportsService.getDashboardSummary(req.workspaceId, {
      memberId: req.query.memberId,
    });
    res.json(summary);
  });

  apiRouter.get('/cycles', (_req, res) => {
    res.json(reportsService.getPresets());
  });

  pageRouter.get('/render', validate(reportQuerySchema, 'query'), (req, res) => {
    const { start, end, theme } = req.query;
    const nonce = crypto.randomBytes(16).toString('base64');
    const data = reportsService.getReportData(req.workspaceId, { start, end });
    const html = renderReport(data, { theme, timezone: config.timezone, scriptNonce: nonce });
    res.setHeader('Content-Security-Policy', buildReportCsp(`'nonce-${nonce}'`));
    res.type('html').send(html);
  });

  pageRouter.get('/download', validate(reportQuerySchema, 'query'), (req, res) => {
    const { start, end, theme } = req.query;
    const data = reportsService.getReportData(req.workspaceId, { start, end });
    const html = renderReport(data, { theme, timezone: config.timezone });
    const filename = `spending_${start}_to_${end}.html`;
    res.setHeader('Content-Security-Policy', buildReportCsp("'unsafe-inline'"));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.type('html').send(html);
  });

  return { apiRouter, pageRouter };
}

module.exports = { buildReportsRouter };
