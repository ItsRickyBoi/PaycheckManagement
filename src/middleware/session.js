const session = require('express-session');
const sqliteStoreFactory = require('better-sqlite3-session-store');

const SqliteStoreBase = sqliteStoreFactory(session);

class SqliteStore extends SqliteStoreBase {
  startInterval() {
    const timer = setInterval(this.clearExpiredSessions.bind(this), this.expired.intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

function buildSessionMiddleware(db, config) {
  const cookieName = config.isProd ? '__Host-sid' : 'sid';
  return session({
    name: cookieName,
    secret: config.sessionSecret,
    store: new SqliteStore({
      client: db,
      expired: { clear: true, intervalMs: 15 * 60 * 1000 },
    }),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: config.isProd,
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  });
}

function revokeUserSessions(db, userId, { exceptSid = null } = {}) {
  const tableExists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
    .get();
  if (!tableExists) return 0;

  const rows = db.prepare('SELECT sid, sess FROM sessions').all();
  const sidsToDelete = [];
  for (const row of rows) {
    if (exceptSid && row.sid === exceptSid) continue;
    try {
      const data = JSON.parse(row.sess);
      if (data && data.userId === userId) {
        sidsToDelete.push(row.sid);
      }
    } catch {
      // ignore malformed session payload
    }
  }
  if (sidsToDelete.length === 0) return 0;

  const del = db.prepare('DELETE FROM sessions WHERE sid = ?');
  db.transaction(() => {
    for (const sid of sidsToDelete) del.run(sid);
  })();
  return sidsToDelete.length;
}

module.exports = { buildSessionMiddleware, revokeUserSessions };
