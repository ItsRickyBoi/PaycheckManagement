let cachedCsrfToken = null;

export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message || 'Request failed');
    this.status = status;
    this.code = code;
    this.fields = fields || null;
  }
}

export function setCsrfToken(token) {
  cachedCsrfToken = token || null;
}

export async function ensureCsrfToken(force = false) {
  if (cachedCsrfToken && !force) return cachedCsrfToken;
  const res = await fetch('/api/auth/csrf', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error('Could not initialize CSRF protection');
  const data = await res.json();
  cachedCsrfToken = data.csrfToken;
  return cachedCsrfToken;
}

async function request(method, url, body, { retryCsrf = true } = {}) {
  const headers = { Accept: 'application/json' };
  const isMutating = method !== 'GET' && method !== 'HEAD';

  if (isMutating && url !== '/api/auth/login') {
    headers['x-csrf-token'] = await ensureCsrfToken();
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && !url.startsWith('/api/auth/login')) {
    window.location.href = '/login';
    throw new ApiError(401, 'unauthorized', 'Session expired');
  }

  if (res.status === 403 && isMutating && retryCsrf) {
    await ensureCsrfToken(true);
    return request(method, url, body, { retryCsrf: false });
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      payload.error || 'error',
      payload.message || `Request failed (${res.status})`,
      payload.fields,
    );
  }
  return payload;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
};
