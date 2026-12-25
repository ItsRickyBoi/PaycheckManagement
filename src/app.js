const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const { buildSecurityMiddleware } = require('./middleware/security');
const { buildSessionMiddleware } = require('./middleware/session');
const { buildCsrf } = require('./middleware/csrf');
const {
  requireAuthPage,
  buildRequireWorkspaceApi,
  buildRequireWorkspacePage,
  buildRequireSuperAdminApi,
  buildRequireSuperAdminPage,
} = require('./middleware/requireAuth');
const { buildErrorHandler } = require('./middleware/errors');

const { buildCategoriesService } = require('./services/categories');
const { buildExpensesService } = require('./services/expenses');
const { buildBudgetsService } = require('./services/budgets');
const { buildSavingsService } = require('./services/savings');
const { buildGoalsService } = require('./services/goals');
const { buildReportsService } = require('./services/reports');
const { buildWorkspacesService } = require('./services/workspaces');
const { buildAdminService } = require('./services/admin');
const { buildAiService } = require('./services/ai');
const { buildEventsHub } = require('./services/events');
const { buildDiscordService } = require('./services/discord');
const { buildNotificationsService } = require('./services/notifications');
const { buildScheduler } = require('./services/scheduler');

const { buildInternalRouter } = require('./routes/internal');
const { buildAuthRouter } = require('./routes/auth');
const { buildCategoriesRouter } = require('./routes/categories');
const { buildExpensesRouter } = require('./routes/expenses');
const { buildBudgetsRouter } = require('./routes/budgets');
const { buildSavingsRouter } = require('./routes/savings');
const { buildGoalsRouter } = require('./routes/goals');
const { buildReportsRouter } = require('./routes/reports');
const { buildWorkspacesRouter } = require('./routes/workspaces');
const { buildAdminRouter } = require('./routes/admin');
const { buildAiRouters } = require('./routes/ai');

function resolveChartJsFile() {
  const distDir = path.dirname(require.resolve('chart.js'));
  const candidates = [
    path.join(distDir, 'chart.umd.js'),
    path.join(distDir, 'chart.umd.min.js'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  throw new Error('Chart.js UMD file not found');
}

const chartJsFilePath = resolveChartJsFile();
const gsapFilePath = require.resolve('gsap/dist/gsap.min.js');
const FONT_FILES = {
  'ibm-plex-sans-400.woff2': require.resolve(
    '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2',
  ),
  'ibm-plex-sans-500.woff2': require.resolve(
    '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2',
  ),
  'ibm-plex-sans-600.woff2': require.resolve(
    '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2',
  ),
  'ibm-plex-sans-700.woff2': require.resolve(
    '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff2',
  ),
  'ibm-plex-mono-400.woff2': require.resolve(
    '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
  ),
  'ibm-plex-mono-500.woff2': require.resolve(
    '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
  ),
  'ibm-plex-mono-600.woff2': require.resolve(
    '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2',
  ),
  'ibm-plex-mono-700.woff2': require.resolve(
    '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff2',
  ),
};

function createApp({ db, config, logger, fetchImpl, getNow } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const security = buildSecurityMiddleware(config);
  const sessionMiddleware = buildSessionMiddleware(db, config);
  const csrf = buildCsrf(config);
  const requireWorkspaceApi = buildRequireWorkspaceApi(db);
  const requireWorkspacePage = buildRequireWorkspacePage(db);
  const requireSuperAdminApi = buildRequireSuperAdminApi(db);
  const requireSuperAdminPage = buildRequireSuperAdminPage(db);

  const discordService = buildDiscordService({
    webhookUrl: config.discordWebhookUrl,
    savingsWebhookUrl: config.discordSavingsWebhookUrl,
    fetchImpl,
    logger,
  });
  const notificationsService = buildNotificationsService({
    db,
    discordService,
    config,
    logger,
    getNow,
  });
  const workspacesService = buildWorkspacesService(db);
  const adminService = buildAdminService({ db, config, discordService, logger, getNow });
  const eventsHub = buildEventsHub();
  const categoriesService = buildCategoriesService(db);
  const budgetsService = buildBudgetsService({
    db,
    config,
    notificationsService,
    getNow,
  });
  notificationsService.setBudgetsService(budgetsService);
  const savingsService = buildSavingsService({
    db,
    fetchImpl,
    logger,
    getNow,
  });
  const goalsService = buildGoalsService(db);
  const expensesService = buildExpensesService(db, notificationsService, budgetsService);
  const reportsService = buildReportsService({
    db,
    config,
    budgetsService,
    savingsService,
    goalsService,
    getNow,
  });
  const aiService = buildAiService({
    db,
    config,
    budgetsService,
    savingsService,
    getNow,
  });
  const scheduler = buildScheduler({
    db,
    config,
    reportsService,
    savingsService,
    discordService,
    notificationsService,
    logger,
    getNow,
  });

  app.use(security.helmetMiddleware);
  app.use(security.permissionsPolicy);

  // Health check before session/auth
  app.use(buildInternalRouter());

  app.use(express.json({ limit: '10kb' }));
  app.use(cookieParser());
  app.use(sessionMiddleware);

  const publicDir = path.join(__dirname, '..', 'public');
  const authPublicDir = path.join(publicDir, 'auth');
  const appPublicDir = path.join(publicDir, 'app');
  const pwaPublicDir = path.join(publicDir, 'pwa');

  const noStoreStaticOpts = {
    fallthrough: true,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    },
  };

  // Unauthenticated static assets for the login page and shared design tokens
  app.use('/auth', express.static(authPublicDir, noStoreStaticOpts));
  app.use('/css', express.static(path.join(appPublicDir, 'css'), noStoreStaticOpts));
  app.use('/js/theme.js', (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.sendFile(path.join(appPublicDir, 'js', 'theme.js'));
  });
  app.use('/js/motion.js', (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.sendFile(path.join(appPublicDir, 'js', 'motion.js'));
  });
  app.get('/vendor/gsap.min.js', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.type('application/javascript').sendFile(gsapFilePath);
  });
  app.get('/fonts/:file', (req, res) => {
    const filePath = Object.hasOwn(FONT_FILES, req.params.file)
      ? FONT_FILES[req.params.file]
      : null;
    if (!filePath) return res.status(404).type('text/plain').send('Not found');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.type('font/woff2').sendFile(filePath);
  });

  // Unauthenticated PWA manifest, service worker, icons, and offline shell
  app.get('/manifest.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('application/manifest+json').sendFile(path.join(pwaPublicDir, 'manifest.json'));
  });
  app.get('/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
    res.type('application/javascript').sendFile(path.join(pwaPublicDir, 'sw.js'));
  });
  app.get('/offline.html', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(pwaPublicDir, 'offline.html'));
  });
  app.use(
    '/icons',
    express.static(path.join(pwaPublicDir, 'icons'), {
      maxAge: '30d',
      immutable: true,
    }),
  );

  app.get('/login', (req, res) => {
    if (req.session && req.session.userId) {
      return res.redirect(302, '/');
    }
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    return res.sendFile(path.join(authPublicDir, 'login.html'));
  });

  // API routes
  const aiRouters = buildAiRouters({ aiService, eventsHub, security, config });
  app.use('/api', security.apiLimiter);
  app.use('/api/ai', aiRouters.bearerRouter);
  app.use('/api', csrf.doubleCsrfProtection);
  app.use('/api/auth', buildAuthRouter({ db, config, csrf, security, discordService, logger, getNow }));

  const broadcastOnMutation = (topic) => (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      res.on('finish', () => {
        if (res.statusCode < 400 && req.workspaceId) {
          eventsHub.publish(req.workspaceId, topic);
        }
      });
    }
    next();
  };

  app.get('/api/events', requireWorkspaceApi, eventsHub.subscribe);

  const reportsRouters = buildReportsRouter({ reportsService, config });
  app.post('/api/workspace/invites', requireWorkspaceApi, security.inviteLimiter);
  app.use(
    '/api/workspace',
    requireWorkspaceApi,
    broadcastOnMutation('workspace'),
    buildWorkspacesRouter(workspacesService),
  );
  app.use(
    '/api/categories',
    requireWorkspaceApi,
    broadcastOnMutation('categories'),
    buildCategoriesRouter(categoriesService),
  );
  app.use(
    '/api/expenses',
    requireWorkspaceApi,
    broadcastOnMutation('expenses'),
    buildExpensesRouter({ expensesService, config, getNow }),
  );
  app.use(
    '/api/budget',
    requireWorkspaceApi,
    broadcastOnMutation('budget'),
    buildBudgetsRouter({ budgetsService }),
  );
  app.use(
    '/api/savings',
    requireWorkspaceApi,
    broadcastOnMutation('savings'),
    buildSavingsRouter({ savingsService, discordService, config, getNow }),
  );
  app.use(
    '/api/goals',
    requireWorkspaceApi,
    broadcastOnMutation('savings'),
    buildGoalsRouter({ goalsService, config, getNow }),
  );
  app.use('/api/admin', requireSuperAdminApi, buildAdminRouter({ adminService, security }));
  app.use('/api/ai', requireWorkspaceApi, aiRouters.sessionRouter);
  app.use('/api', requireWorkspaceApi, reportsRouters.apiRouter);

  // Authenticated report HTML routes (iframe render and file download)
  app.use('/reports', requireWorkspacePage, reportsRouters.pageRouter);

  // Authenticated Chart.js bundle for dashboard charts
  app.get('/vendor/chart.umd.js', requireAuthPage, (_req, res) => {
    res.type('application/javascript').sendFile(chartJsFilePath);
  });

  // Authenticated multi-page front end
  const pageFiles = {
    '/': 'index.html',
    '/spending': 'spending.html',
    '/budget': 'budget.html',
    '/savings': 'savings.html',
    '/reports': 'reports.html',
    '/categories': 'categories.html',
    '/workspace': 'workspace.html',
  };
  for (const [routePath, fileName] of Object.entries(pageFiles)) {
    app.get(routePath, requireAuthPage, (_req, res) => {
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
      res.sendFile(path.join(appPublicDir, fileName));
    });
  }

  app.get('/admin', requireSuperAdminPage, (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.sendFile(path.join(appPublicDir, 'admin.html'));
  });
  app.get('/admin.html', requireSuperAdminPage, (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.sendFile(path.join(appPublicDir, 'admin.html'));
  });

  app.use(requireAuthPage, express.static(appPublicDir, noStoreStaticOpts));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'API route not found' });
  });

  app.use((_req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  app.use(buildErrorHandler(logger));

  app.locals.services = {
    discordService,
    notificationsService,
    workspacesService,
    adminService,
    eventsHub,
    categoriesService,
    budgetsService,
    savingsService,
    goalsService,
    expensesService,
    reportsService,
    aiService,
    scheduler,
  };

  return app;
}

module.exports = { createApp };
