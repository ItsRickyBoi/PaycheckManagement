const express = require('express');
const {
  goalCreateSchema,
  goalUpdateSchema,
  buildGoalEntrySchema,
} = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');
const { today } = require('../lib/dates');

function parseId(param, label = 'id') {
  const n = Number(param);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'invalid_id', `Invalid ${label}`);
  }
  return n;
}

function buildGoalsRouter({ goalsService, config, getNow }) {
  const router = express.Router();

  const validateEntryBody = (req, res, next) => {
    const schema = buildGoalEntrySchema({
      zone: config.timezone,
      now: getNow ? getNow() : Date.now(),
    });
    return validate(schema, 'body')(req, res, next);
  };

  router.get('/', (req, res) => {
    res.json(goalsService.list(req.workspaceId, { includeArchived: true }));
  });

  router.post('/', validate(goalCreateSchema, 'body'), (req, res) => {
    const entryDate = today(config.timezone, getNow ? getNow() : Date.now());
    const goal = goalsService.create(req.workspaceId, req.session.userId, {
      ...req.body,
      entryDate,
    });
    res.status(201).json({ goal });
  });

  router.put('/:id', validate(goalUpdateSchema, 'body'), (req, res) => {
    const id = parseId(req.params.id, 'goal id');
    const goal = goalsService.update(req.workspaceId, id, req.body);
    res.json({ goal });
  });

  router.delete('/:id', (req, res) => {
    const id = parseId(req.params.id, 'goal id');
    res.json(goalsService.remove(req.workspaceId, id));
  });

  router.post('/:id/entries', validateEntryBody, (req, res) => {
    const id = parseId(req.params.id, 'goal id');
    const goal = goalsService.addEntry(req.workspaceId, req.session.userId, id, req.body);
    res.status(201).json({ goal });
  });

  router.delete('/:id/entries/:entryId', (req, res) => {
    const id = parseId(req.params.id, 'goal id');
    const entryId = parseId(req.params.entryId, 'entry id');
    const goal = goalsService.removeEntry(req.workspaceId, id, entryId);
    res.json({ goal });
  });

  return router;
}

module.exports = { buildGoalsRouter };
