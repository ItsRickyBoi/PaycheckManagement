const express = require('express');
const { categoryCreateSchema, categoryUpdateSchema } = require('../validation/schemas');
const { validate, HttpError } = require('../middleware/errors');

function parseId(param) {
  const n = Number(param);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, 'invalid_id', 'Invalid category id');
  }
  return n;
}

function buildCategoriesRouter(categoriesService) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const categories = categoriesService.list(req.workspaceId);
    res.json({ categories });
  });

  router.post('/', validate(categoryCreateSchema), (req, res) => {
    const category = categoriesService.create(req.workspaceId, req.body);
    res.status(201).json({ category });
  });

  router.put('/:id', validate(categoryUpdateSchema), (req, res) => {
    const id = parseId(req.params.id);
    const category = categoriesService.update(req.workspaceId, id, req.body);
    res.json({ category });
  });

  router.delete('/:id', (req, res) => {
    const id = parseId(req.params.id);
    const result = categoriesService.remove(req.workspaceId, id);
    res.json(result);
  });

  return router;
}

module.exports = { buildCategoriesRouter };
