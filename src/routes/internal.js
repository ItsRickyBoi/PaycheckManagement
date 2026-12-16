const express = require('express');

function buildInternalRouter() {
  const router = express.Router();
  router.get('/healthz', (_req, res) => {
    res.status(200).type('text/plain').send('ok');
  });
  return router;
}

module.exports = { buildInternalRouter };
