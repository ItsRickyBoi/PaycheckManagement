const { ZodError } = require('zod');

class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function formatZodError(err) {
  const fields = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      return next(
        new HttpError(400, 'validation', 'Invalid request data', formatZodError(parsed.error)),
      );
    }
    req[source] = parsed.data;
    return next();
  };
}

function buildErrorHandler(logger) {
  return (err, req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: 'validation',
        message: 'Invalid request data',
        fields: formatZodError(err),
      });
    }
    if (err instanceof HttpError) {
      const body = { error: err.code, message: err.message };
      if (err.fields) body.fields = err.fields;
      return res.status(err.status).json(body);
    }
    if (err && (err.code === 'EBADCSRFTOKEN' || err.message?.includes('csrf'))) {
      return res.status(403).json({
        error: 'csrf',
        message: 'Invalid or missing CSRF token',
      });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({
        error: 'payload_too_large',
        message: 'Request body is too large',
      });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({
        error: 'bad_json',
        message: 'Malformed JSON body',
      });
    }
    if (logger) {
      logger.error({ err: { message: err?.message, name: err?.name }, path: req.path }, 'Unhandled error');
    }
    return res.status(500).json({
      error: 'internal',
      message: 'An unexpected error occurred',
    });
  };
}

module.exports = { HttpError, validate, buildErrorHandler };
