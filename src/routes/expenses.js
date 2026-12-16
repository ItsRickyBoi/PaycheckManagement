const express = require('express');
const { buildExpenseSchema, expenseListQuerySchema } = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');

function parseId(param) {
  const n = Number(param);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'invalid_id', 'Invalid expense id');
  }
  return n;
}

function buildExpensesRouter({ expensesService, config, getNow }) {
  const router = express.Router();

  const validateBody = (req, res, next) => {
    const schema = buildExpenseSchema({
      zone: config.timezone,
      now: getNow ? getNow() : Date.now(),
    });
    return validate(schema, 'body')(req, res, next);
  };

  router.get('/', validate(expenseListQuerySchema, 'query'), (req, res) => {
    const result = expensesService.list(req.workspaceId, req.query);
    res.json(result);
  });

  router.post('/', validateBody, (req, res) => {
    const expense = expensesService.create(req.workspaceId, req.session.userId, req.body);
    res.status(201).json({ expense });
  });

  router.put('/:id', validateBody, (req, res) => {
    const id = parseId(req.params.id);
    const expense = expensesService.update(req.workspaceId, id, req.body);
    res.json({ expense });
  });

  router.delete('/:id', (req, res) => {
    const id = parseId(req.params.id);
    const result = expensesService.remove(req.workspaceId, id);
    res.json(result);
  });

  return router;
}

module.exports = { buildExpensesRouter };
