const { doubleCsrf } = require('csrf-csrf');

function buildCsrf(config) {
  const cookieName = config.isProd ? '__Host-csrf' : 'csrf';
  const { generateCsrfToken, doubleCsrfProtection } = doubleCsrf({
    getSecret: () => config.csrfSecret,
    getSessionIdentifier: (req) =>
      req.session && req.session.userId ? String(req.sessionID) : 'anon',
    cookieName,
    cookieOptions: {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: config.isProd,
    },
    ignoredMethods: ['GET', 'HEAD', 'OPTIONS'],
    getCsrfTokenFromRequest: (req) => req.headers['x-csrf-token'],
    skipCsrfProtection: (req) =>
      req.path === '/auth/login' || req.originalUrl === '/api/auth/login',
  });

  return { generateCsrfToken, doubleCsrfProtection, cookieName };
}

module.exports = { buildCsrf };
