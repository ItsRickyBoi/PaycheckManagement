const pino = require('pino');
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');

function startServer() {
  const config = loadConfig(process.env);
  const logger = pino({
    level: process.env.LOG_LEVEL || (config.isProd ? 'info' : 'debug'),
    redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]', 'password', 'webhookUrl'],
  });

  const db = openDatabase(config.databasePath);
  const app = createApp({ db, config, logger });
  const schedulerHandle = app.locals.services.scheduler.start();

  const host = process.env.HOST || '127.0.0.1';
  const server = app.listen(config.port, host, () => {
    logger.info(
      { host, port: config.port, env: config.nodeEnv, timezone: config.timezone },
      `Spending Tracker listening on http://${host}:${config.port}`,
    );
  });

  function shutdown(signal) {
    logger.info({ signal }, 'Shutting down gracefully');
    schedulerHandle.stop();
    app.locals.services.eventsHub?.closeAll();
    server.close(() => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, server, db, schedulerHandle };
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
