const { DateTime } = require('luxon');
const { DEFAULT_ZONE, today, parseISODate } = require('./dates');

function cycleFor(dateStr, startDay = 25) {
  const dt = parseISODate(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  const start =
    dt.day >= startDay
      ? dt.set({ day: startDay })
      : dt.minus({ months: 1 }).set({ day: startDay });
  const end = start.plus({ months: 1 }).minus({ days: 1 });
  return { start: start.toISODate(), end: end.toISODate() };
}

function previousCycle(dateStr, startDay = 25) {
  const cur = cycleFor(dateStr, startDay);
  const dayBefore = parseISODate(cur.start).minus({ days: 1 }).toISODate();
  return cycleFor(dayBefore, startDay);
}

function currentCycle({ zone = DEFAULT_ZONE, startDay = 25, now = Date.now() } = {}) {
  return cycleFor(today(zone, now), startDay);
}

// All cycles whose end date falls in [fromDate, toDate] inclusive, oldest first.
function cyclesEndedBetween(fromDate, toDate, startDay = 25) {
  if (!parseISODate(fromDate) || !parseISODate(toDate) || fromDate > toDate) return [];
  const out = [];
  let cur = cycleFor(fromDate, startDay);
  while (cur.end <= toDate) {
    if (cur.end >= fromDate) out.push(cur);
    const nextDay = DateTime.fromISO(cur.end, { zone: DEFAULT_ZONE }).plus({ days: 1 }).toISODate();
    cur = cycleFor(nextDay, startDay);
  }
  return out;
}

function presetsFor({ zone = DEFAULT_ZONE, startDay = 25, now = Date.now() } = {}) {
  const todayStr = today(zone, now);
  const dt = parseISODate(todayStr, zone);
  const cur = cycleFor(todayStr, startDay);
  const prev = previousCycle(todayStr, startDay);
  return {
    today: todayStr,
    maxDate: dt.plus({ days: 1 }).toISODate(),
    currentCycle: cur,
    lastCycle: prev,
    last30Days: { start: dt.minus({ days: 29 }).toISODate(), end: todayStr },
    thisMonth: {
      start: dt.startOf('month').toISODate(),
      end: dt.endOf('month').toISODate(),
    },
  };
}

module.exports = {
  cycleFor,
  previousCycle,
  currentCycle,
  cyclesEndedBetween,
  presetsFor,
};
