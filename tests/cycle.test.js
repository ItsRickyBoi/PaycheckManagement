const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  cycleFor,
  previousCycle,
  currentCycle,
  cyclesEndedBetween,
} = require('../src/lib/cycle');
const { today, formatDate } = require('../src/lib/dates');
const { formatRupiah } = require('../src/lib/money');
const { buildTimeSeries } = require('../src/services/reports');
const { backoffDelayMs, BACKOFF_MS } = require('../src/services/notifications');

describe('Billing cycle logic (cycle.js)', () => {
  it('places the 24th at the end of the previous-month cycle', () => {
    assert.deepEqual(cycleFor('2026-11-24'), {
      start: '2026-10-25',
      end: '2026-11-24',
    });
  });

  it('places the 25th at the start of the new cycle', () => {
    assert.deepEqual(cycleFor('2026-11-25'), {
      start: '2026-11-25',
      end: '2026-12-24',
    });
  });

  it('handles 31-day months and year rollover (Dec 31 -> Jan 24)', () => {
    assert.deepEqual(cycleFor('2026-12-31'), {
      start: '2026-12-25',
      end: '2027-01-24',
    });
  });

  it('handles January 1st (belongs to Dec 25 .. Jan 24 cycle)', () => {
    assert.deepEqual(cycleFor('2027-01-01'), {
      start: '2026-12-25',
      end: '2027-01-24',
    });
  });

  it('handles February in a non-leap year (28 days)', () => {
    assert.deepEqual(cycleFor('2026-02-28'), {
      start: '2026-02-25',
      end: '2026-03-24',
    });
    assert.deepEqual(cycleFor('2026-03-01'), {
      start: '2026-02-25',
      end: '2026-03-24',
    });
  });

  it('handles February in a leap year (29 days)', () => {
    assert.deepEqual(cycleFor('2028-02-29'), {
      start: '2028-02-25',
      end: '2028-03-24',
    });
    assert.deepEqual(cycleFor('2028-02-24'), {
      start: '2028-01-25',
      end: '2028-02-24',
    });
  });

  it('computes Jakarta midnight boundary accurately from UTC instants', () => {
    // 2026-11-24T16:59:59Z is 2026-11-24 23:59:59 in Asia/Jakarta (UTC+7)
    const beforeMidnightJakarta = Date.parse('2026-11-24T16:59:59Z');
    assert.equal(today('Asia/Jakarta', beforeMidnightJakarta), '2026-11-24');
    assert.deepEqual(currentCycle({ zone: 'Asia/Jakarta', now: beforeMidnightJakarta }), {
      start: '2026-10-25',
      end: '2026-11-24',
    });

    // 1 second later: 2026-11-24T17:00:00Z is 2026-11-25 00:00:00 in Asia/Jakarta -> new cycle!
    const atMidnightJakarta = Date.parse('2026-11-24T17:00:00Z');
    assert.equal(today('Asia/Jakarta', atMidnightJakarta), '2026-11-25');
    assert.deepEqual(currentCycle({ zone: 'Asia/Jakarta', now: atMidnightJakarta }), {
      start: '2026-11-25',
      end: '2026-12-24',
    });
  });

  it('computes previousCycle and cyclesEndedBetween', () => {
    assert.deepEqual(previousCycle('2026-11-25'), {
      start: '2026-10-25',
      end: '2026-11-24',
    });

    const list = cyclesEndedBetween('2026-09-01', '2026-12-01');
    assert.deepEqual(list, [
      { start: '2026-08-25', end: '2026-09-24' },
      { start: '2026-09-25', end: '2026-10-24' },
      { start: '2026-10-25', end: '2026-11-24' },
    ]);
  });
});

describe('Formatting, series bucketing, and backoff helpers', () => {
  it('formats Rupiah with id-ID thousands separators and no decimals', () => {
    assert.equal(formatRupiah(0), 'Rp 0');
    assert.equal(formatRupiah(25000), 'Rp 25.000');
    assert.equal(formatRupiah(1500000), 'Rp 1.500.000');
  });

  it('formats dates as DD MMM YYYY', () => {
    assert.equal(formatDate('2026-11-24'), '24 Nov 2026');
    assert.equal(formatDate('2026-11-05', { includeYear: false }), '05 Nov');
  });

  it('buckets daily for <= 31 days and weekly for > 31 days', () => {
    const daily = buildTimeSeries('2026-10-25', '2026-11-24', [
      { date: '2026-10-25', total: 10000 },
      { date: '2026-11-24', total: 25000 },
    ]);
    assert.equal(daily.granularity, 'daily');
    assert.equal(daily.points.length, 31);
    assert.equal(daily.points[0].total, 10000);
    assert.equal(daily.points[30].total, 25000);

    const weekly = buildTimeSeries('2026-09-01', '2026-11-24', [
      { date: '2026-09-02', total: 40000 },
      { date: '2026-11-20', total: 60000 },
    ]);
    assert.equal(weekly.granularity, 'weekly');
    const sumWeekly = weekly.points.reduce((acc, p) => acc + p.total, 0);
    assert.equal(sumWeekly, 100000);
  });

  it('follows exponential backoff schedule', () => {
    assert.equal(backoffDelayMs(1), 30 * 1000);
    assert.equal(backoffDelayMs(2), 2 * 60 * 1000);
    assert.equal(backoffDelayMs(3), 10 * 60 * 1000);
    assert.equal(backoffDelayMs(4), 60 * 60 * 1000);
    assert.equal(backoffDelayMs(5), 6 * 60 * 60 * 1000);
    assert.equal(backoffDelayMs(99), BACKOFF_MS[BACKOFF_MS.length - 1]);
  });
});
