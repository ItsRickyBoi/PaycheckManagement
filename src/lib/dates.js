const { DateTime } = require('luxon');

const DEFAULT_ZONE = 'Asia/Jakarta';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function nowInZone(zone = DEFAULT_ZONE, now = Date.now()) {
  const ms = typeof now === 'number' ? now : now.getTime();
  return DateTime.fromMillis(ms, { zone });
}

function today(zone = DEFAULT_ZONE, now = Date.now()) {
  return nowInZone(zone, now).toISODate();
}

function parseISODate(str, zone = DEFAULT_ZONE) {
  if (typeof str !== 'string' || !ISO_DATE_RE.test(str)) return null;
  const dt = DateTime.fromISO(str, { zone });
  return dt.isValid && dt.toISODate() === str ? dt : null;
}

function isValidISODate(str) {
  return parseISODate(str) !== null;
}

function addDays(dateStr, days) {
  const dt = parseISODate(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  return dt.plus({ days }).toISODate();
}

function diffDaysInclusive(startStr, endStr) {
  const s = parseISODate(startStr);
  const e = parseISODate(endStr);
  if (!s || !e) throw new Error('Invalid date range');
  return Math.round(e.diff(s, 'days').days) + 1;
}

function formatDate(dateStr, { includeYear = true } = {}) {
  const dt = parseISODate(dateStr);
  if (!dt) return String(dateStr || '');
  return dt.setLocale('en-GB').toFormat(includeYear ? 'dd LLL yyyy' : 'dd LLL');
}

module.exports = {
  DEFAULT_ZONE,
  nowInZone,
  today,
  parseISODate,
  isValidISODate,
  addDays,
  diffDaysInclusive,
  formatDate,
};
