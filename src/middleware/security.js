const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function clientIp(req) {
  if (isLoopbackIp(req.socket?.remoteAddress)) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf.trim()) return cf.trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function permissionsPolicy(_req, res, next) {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
}

function buildSecurityMiddleware(config) {
  const helmetMiddleware = helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        frameSrc: ["'self'"],
        frameAncestors: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        ...(config.isProd ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  const loginIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    validate: false,
    keyGenerator: (req) => `ip:${clientIp(req)}`,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many login attempts. Please try again in 15 minutes.',
      });
    },
  });

  const inviteLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => `invite:${req.session?.userId || clientIp(req)}`,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many workspace invitations sent. Please try again later.',
      });
    },
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => clientIp(req),
    handler: (_req, res) => {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many requests, please slow down.',
      });
    },
  });

  const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => `ai:${clientIp(req)}`,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many AI API requests. Please try again later.',
      });
    },
  });

  const adminLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => `admin:${clientIp(req)}`,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many admin requests. Please try again later.',
      });
    },
  });

  return {
    helmetMiddleware,
    permissionsPolicy,
    loginIpLimiter,
    inviteLimiter,
    apiLimiter,
    aiLimiter,
    adminLimiter,
    clientIp,
  };
}

module.exports = { buildSecurityMiddleware, clientIp };
