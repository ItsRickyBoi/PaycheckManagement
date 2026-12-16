const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createOrUpdateUser } = require('../scripts/create-user');
const {
  REKSADANA_BASE_URL,
  REKSADANA_FUNDS_URL,
  BIBIT_PRODUCT_BASE_URL,
  YAHOO_CHART_BASE,
  YAHOO_SEARCH_URL,
  AUTO_SYNC_MAX_AGE_MS,
  STOCK_AUTO_SYNC_MAX_AGE_MS,
} = require('../src/services/savings');

function makeTestConfig() {
  return {
    nodeEnv: 'test',
    isProd: false,
    port: 0,
    sessionSecret: 'test-session-secret-0123456789abcdef0123456789abcdef0123456789',
    csrfSecret: 'test-csrf-secret-fedcba9876543210fedcba9876543210fedcba98765432',
    databasePath: ':memory:',
    discordWebhookUrl: '',
    timezone: 'Asia/Jakarta',
    monthlyReportTime: '23:55',
    cycleStartDay: 25,
    publicUrl: 'https://spend.example.com',
    backupDir: './data/backups',
  };
}

describe('Savings (Pasar Uang / Reksa Dana public NAV tracking)', () => {
  let db;
  let app;
  let agent;
  let mockNav;
  let mockNavDate;
  let mockBibitLive;
  let mockBbcaPrice;
  let mockBtcUsd;
  let mockUsdIdr;
  let failUpstream;
  let currentNowMs;

  beforeEach(async () => {
    mockNav = 1511.7143;
    mockNavDate = '2026-12-09';
    mockBibitLive = null;
    mockBbcaPrice = 6025;
    mockBtcUsd = 100000;
    mockUsdIdr = 16000;
    failUpstream = false;
    currentNowMs = Date.parse('2026-12-10T11:00:00Z');
    db = openDatabase(':memory:');
    await createOrUpdateUser({
      db,
      username: 'rik',
      password: 'correct-horse-battery',
      cost: 4,
    });

    app = createApp({
      db,
      config: makeTestConfig(),
      fetchImpl: async (url) => {
        if (String(url).startsWith(`${BIBIT_PRODUCT_BASE_URL}/RD832`)) {
          if (failUpstream) return new Response('Upstream down', { status: 503 });
          if (!mockBibitLive) return new Response('<html></html>', { status: 200 });
          const nextData = JSON.stringify({
            props: {
              pageProps: {
                productDetail: {
                  symbol: 'RD832',
                  name: 'Majoris Pasar Uang Syariah Indonesia',
                  type: 'Pasar Uang',
                  sharia: true,
                  nav: mockBibitLive,
                },
              },
            },
          });
          return new Response(
            `<html><script id="__NEXT_DATA__" type="application/json">${nextData}</script></html>`,
            { status: 200, headers: { 'Content-Type': 'text/html' } },
          );
        }
        if (String(url).startsWith(REKSADANA_FUNDS_URL)) {
          if (failUpstream) {
            return new Response('Upstream down', { status: 503 });
          }
          return new Response(
            JSON.stringify([
              {
                id: 'RD832',
                name: 'Majoris Pasar Uang Syariah Indonesia',
                manager: 'Majoris Asset Management, PT',
                type: 'Pasar Uang',
                currency: 'IDR',
                sharia: true,
                active: true,
                nav: mockNav,
                nav_date: mockNavDate,
                return_1y: 0.04664255,
              },
              {
                id: 'RD500',
                name: 'Sucorinvest Sharia Money Market Fund',
                manager: 'Sucorinvest Asset Management, PT',
                type: 'Pasar Uang',
                currency: 'IDR',
                sharia: true,
                active: true,
                nav: 2000,
                nav_date: mockNavDate,
                return_1y: 0.051,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(`${REKSADANA_BASE_URL}/funds/RD832.json`)) {
          if (failUpstream) {
            return new Response('Upstream down', { status: 503 });
          }
          return new Response(
            JSON.stringify({
              nav: [
                { date: '2026-06-01', nav: 1470.0 },
                { date: '2026-10-01', nav: 1495.0 },
                { date: '2026-11-15', nav: 1505.5 },
                { date: mockNavDate, nav: mockNav },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(YAHOO_SEARCH_URL)) {
          return new Response(
            JSON.stringify({
              quotes: [
                {
                  symbol: 'BBCA.JK',
                  shortname: 'Bank Central Asia Tbk',
                  longname: 'PT Bank Central Asia Tbk',
                },
                {
                  symbol: 'BTC-USD',
                  quoteType: 'CRYPTOCURRENCY',
                  shortname: 'Bitcoin USD',
                  longname: 'Bitcoin USD',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(`${YAHOO_CHART_BASE}/IDR%3DX`)) {
          if (failUpstream) return new Response('Upstream down', { status: 503 });
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: 'IDR=X',
                      longName: 'USD/IDR',
                      regularMarketPrice: mockUsdIdr,
                      regularMarketTime: Math.floor(currentNowMs / 1000),
                    },
                    timestamp: [
                      Math.floor(Date.parse('2026-12-08T09:00:00Z') / 1000),
                      Math.floor(Date.parse('2026-12-09T09:00:00Z') / 1000),
                    ],
                    indicators: { quote: [{ close: [15950, mockUsdIdr] }] },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(`${YAHOO_CHART_BASE}/BTC-USD`)) {
          if (failUpstream) return new Response('Upstream down', { status: 503 });
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: 'BTC-USD',
                      longName: 'Bitcoin USD',
                      regularMarketPrice: mockBtcUsd,
                      regularMarketTime: Math.floor(currentNowMs / 1000),
                    },
                    timestamp: [
                      Math.floor(Date.parse('2026-11-01T09:00:00Z') / 1000),
                      Math.floor(Date.parse('2026-12-09T09:00:00Z') / 1000),
                    ],
                    indicators: { quote: [{ close: [90000, 95000] }] },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(`${YAHOO_CHART_BASE}/BBCA.JK`)) {
          if (failUpstream) return new Response('Upstream down', { status: 503 });
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: 'BBCA.JK',
                      longName: 'PT Bank Central Asia Tbk',
                      regularMarketPrice: mockBbcaPrice,
                      regularMarketTime: Math.floor(currentNowMs / 1000),
                    },
                    timestamp: [
                      Math.floor(Date.parse('2026-11-01T09:00:00Z') / 1000),
                      Math.floor(Date.parse('2026-12-09T09:00:00Z') / 1000),
                    ],
                    indicators: { quote: [{ close: [5800, 5950] }] },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (String(url).startsWith(`${YAHOO_CHART_BASE}/%5EJKSE`)) {
          if (failUpstream) return new Response('Upstream down', { status: 503 });
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^JKSE',
                      longName: 'IDX Composite',
                      regularMarketPrice: 7250.5,
                      regularMarketTime: Math.floor(currentNowMs / 1000),
                    },
                    timestamp: [
                      Math.floor(Date.parse('2026-12-08T09:00:00Z') / 1000),
                      Math.floor(Date.parse('2026-12-09T09:00:00Z') / 1000),
                    ],
                    indicators: { quote: [{ close: [7180.0, 7200.0] }] },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      },
      getNow: () => currentNowMs,
    });
    agent = request.agent(app);
  });

  afterEach(() => {
    db.close();
  });

  it('computes exact Bibit value + gain, auto-calculates market deposits, and auto-syncs daily NAV', async () => {
    assert.equal((await request(app).get('/savings')).status, 302);
    assert.equal((await request(app).get('/api/savings')).status, 401);

    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    const csrf = loginRes.body.csrfToken;

    const searchRes = await agent.get('/api/savings/funds?q=majoris');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.funds.length, 1);
    assert.equal(searchRes.body.funds[0].id, 'RD832');

    // 1. Import exact existing Majoris Pasar Uang Syariah Indonesia portfolio
    const created = await agent
      .post('/api/savings')
      .set('x-csrf-token', csrf)
      .send({
        fundId: 'RD832',
        units: 6675.424,
        investedIdr: 9_606_749,
      });
    assert.equal(created.status, 201);
    assert.equal(created.body.totals.totalValueIdr, 10_091_334);
    assert.equal(created.body.totals.totalInvestedIdr, 9_606_749);
    assert.equal(created.body.totals.totalGainIdr, 484_585);
    assert.equal(created.body.totals.totalGainPct, 5.04);

    // Dashboard /api/summary includes full holdings list and caps recent spending at 5
    const cats = (await agent.get('/api/categories')).body.categories;
    for (let i = 0; i < 7; i += 1) {
      await agent
        .post('/api/expenses')
        .set('x-csrf-token', csrf)
        .send({
          amount: 15_000 + i * 1000,
          description: `Snack ${i}`,
          categoryId: cats[0].id,
          spentOn: '2026-12-09',
        });
    }
    const dash = await agent.get('/api/summary');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.recent.length, 5);
    assert.equal(dash.body.savings.totalValueIdr, 10_091_334);
    assert.equal(dash.body.savings.holdings.length, 1);
    assert.equal(dash.body.savings.holdings[0].fundId, 'RD832');

    // Bibit live SSR NAV (2026-12-10: 1511.9498) beats 1-day-lagging static mirror -> exact Rp 10.092.906 & +Rp 486.157!
    mockBibitLive = { date: '2026-12-10', value: 1511.9498 };
    const bibitSynced = await agent.post('/api/savings/sync').set('x-csrf-token', csrf).send({});
    assert.equal(bibitSynced.status, 200);
    assert.equal(bibitSynced.body.totals.totalValueIdr, 10_092_906);
    assert.equal(bibitSynced.body.totals.totalGainIdr, 486_157);
    mockBibitLive = null;
    await agent.post('/api/savings/sync').set('x-csrf-token', csrf).send({});

    // 2. Add Rp 500.000 saving to EXISTING holding RD832 -> auto-calculates added units from market NAB
    const topupExisting = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({
        fundId: 'RD832',
        amountIdr: 500_000,
      });
    assert.equal(topupExisting.status, 201);
    const expectedAdded = Math.round((500_000 / 1511.7143) * 10000) / 10000;
    assert.equal(topupExisting.body.deposit.addedUnits, expectedAdded);
    assert.equal(topupExisting.body.holdings[0].investedIdr, 9_606_749 + 500_000);
    assert.equal(
      topupExisting.body.holdings[0].units,
      Math.round((6675.424 + 500_000 / 1511.7143) * 10000) / 10000,
    );

    // 3. Add Rp 1.000.000 saving to a NEW holding RD500 (NAB 2000 -> 500.0000 units)
    const topupNew = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({
        fundId: 'RD500',
        amountIdr: 1_000_000,
      });
    assert.equal(topupNew.status, 201);
    assert.equal(topupNew.body.deposit.addedUnits, 500);
    assert.equal(topupNew.body.totals.holdingCount, 2);

    // 4. Advance clock > 6 hours to next day with updated daily NAB -> GET /api/savings auto-syncs!
    currentNowMs += AUTO_SYNC_MAX_AGE_MS + 60_000;
    mockNav = 1512.2;
    mockNavDate = '2026-12-10';

    const autoSynced = await agent.get('/api/savings');
    assert.equal(autoSynced.status, 200);
    const rd832 = autoSynced.body.holdings.find((h) => h.fundId === 'RD832');
    assert.equal(rd832.lastNav, 1512.2);
    assert.equal(rd832.navDate, '2026-12-10');

    // HTML spending report includes Savings & Portfolio Snapshot when holdings exist
    const reportHtml = await agent.get('/reports/render?start=2026-11-25&end=2026-12-24');
    assert.equal(reportHtml.status, 200);
    assert.match(reportHtml.text, /Savings &amp; Portfolio Snapshot/);
    assert.match(reportHtml.text, /RD832/);

    // 4b. Fetch 3M chart history for RD832 -> filters out 2026-06-01 (>90d before 2026-12-10)
    const histRes = await agent.get(`/api/savings/${rd832.id}/history?range=3m`);
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.points.length, 3);
    assert.equal(histRes.body.points[0].date, '2026-10-01');
    assert.equal(
      histRes.body.points[2].valueIdr,
      Math.round(rd832.units * 1512.2),
    );
    assert.ok(histRes.body.stats.changeValueIdr > 0);

    // 5. Upstream outage preserves cached NAV instead of wiping value
    failUpstream = true;
    const offlineSync = await agent.post('/api/savings/sync').set('x-csrf-token', csrf).send({});
    assert.equal(offlineSync.status, 200);
    assert.equal(offlineSync.body.synced, false);
    assert.equal(
      offlineSync.body.holdings.find((h) => h.fundId === 'RD832').lastNav,
      1512.2,
    );

    // 6. Update & delete holding
    const rd500 = offlineSync.body.holdings.find((h) => h.fundId === 'RD500');
    const removed = await agent
      .delete(`/api/savings/${rd500.id}`)
      .set('x-csrf-token', csrf);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.totals.holdingCount, 1);
  });

  it('tracks IDX stocks in 100-share lots, syncs quotes, and serves live IHSG (^JKSE) chart', async () => {
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    const csrf = loginRes.body.csrfToken;

    // Live IHSG Composite endpoint
    const ihsgRes = await agent.get('/api/savings/ihsg?range=3m');
    assert.equal(ihsgRes.status, 200);
    assert.equal(ihsgRes.body.symbol, '^JKSE');
    assert.equal(ihsgRes.body.price, 7250.5);
    assert.ok(ihsgRes.body.points.length >= 2);

    // Search IDX stock
    const stockSearch = await agent.get('/api/savings/stocks?q=bbca');
    assert.equal(stockSearch.status, 200);
    assert.equal(stockSearch.body.stocks[0].id, 'BBCA.JK');
    assert.equal(stockSearch.body.stocks[0].lotPriceIdr, 602_500);

    // Buy 10 lots of BBCA at market price (10 * 100 * 6025 = Rp 6.025.000)
    const buyBbca = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({
        assetKind: 'idx_stock',
        fundId: 'bbca',
        units: 10,
      });
    assert.equal(buyBbca.status, 201);
    const bbca = buyBbca.body.holdings[0];
    assert.equal(bbca.fundId, 'BBCA.JK');
    assert.equal(bbca.assetKind, 'idx_stock');
    assert.equal(bbca.units, 10);
    assert.equal(bbca.investedIdr, 6_025_000);
    assert.equal(bbca.currentValueIdr, 6_025_000);

    // Top up 2 more lots with explicit cost including broker fee (Rp 1.207.000)
    const topupBbca = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({
        assetKind: 'idx_stock',
        fundId: 'BBCA.JK',
        units: 2,
        amountIdr: 1_207_000,
      });
    assert.equal(topupBbca.status, 201);
    assert.equal(topupBbca.body.holdings[0].units, 12);
    assert.equal(topupBbca.body.holdings[0].investedIdr, 7_232_000);
    assert.equal(topupBbca.body.holdings[0].currentValueIdr, 12 * 100 * 6025);

    // Advance clock > 15 minutes and bump BBCA market price to Rp 6.200 -> auto-refreshes!
    currentNowMs += STOCK_AUTO_SYNC_MAX_AGE_MS + 5_000;
    mockBbcaPrice = 6200;

    const refreshed = await agent.get('/api/savings');
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.holdings[0].lastNav, 6200);
    assert.equal(refreshed.body.holdings[0].currentValueIdr, 12 * 100 * 6200);
    assert.equal(refreshed.body.holdings[0].gainIdr, 12 * 100 * 6200 - 7_232_000);

    // Holding chart history multiplies lots * 100 * daily close
    const hist = await agent.get(`/api/savings/${bbca.id}/history?range=3m`);
    assert.equal(hist.status, 200);
    const lastPt = hist.body.points[hist.body.points.length - 1];
    assert.equal(lastPt.valueIdr, 12 * 100 * 6200);

    // Without DISCORD_SAVINGS_WEBHOOK_URL configured, /api/savings/notify rejects cleanly
    const unconfiguredNotify = await agent
      .post('/api/savings/notify')
      .set('x-csrf-token', csrf)
      .send({});
    assert.equal(unconfiguredNotify.status, 400);
    assert.equal(unconfiguredNotify.body.error, 'webhook_unconfigured');
  });

  it('sends daily per-instrument and total 1-day P&L to dedicated DISCORD_SAVINGS_WEBHOOK_URL', async () => {
    const sentRequests = [];
    const savingsHook = 'https://discord.com/api/webhooks/777/savings-channel';
    const spendingHook = 'https://discord.com/api/webhooks/888/spending-channel';
    mockBibitLive = { date: '2026-12-10', value: 1511.9498 };
    mockBbcaPrice = 6200;

    const customApp = createApp({
      db,
      config: {
        ...makeTestConfig(),
        discordWebhookUrl: spendingHook,
        discordSavingsWebhookUrl: savingsHook,
      },
      fetchImpl: async (url, opts) => {
        const u = String(url);
        if (u.startsWith('https://discord.com/api/webhooks/')) {
          sentRequests.push({ url: u, body: JSON.parse(opts.body) });
          return new Response('{}', { status: 200 });
        }
        if (u.startsWith(`${BIBIT_PRODUCT_BASE_URL}/RD832`)) {
          const nextData = JSON.stringify({
            props: {
              pageProps: {
                productDetail: {
                  symbol: 'RD832',
                  name: 'Majoris Pasar Uang Syariah Indonesia',
                  type: 'Pasar Uang',
                  sharia: true,
                  nav: mockBibitLive,
                },
              },
            },
          });
          return new Response(
            `<html><script id="__NEXT_DATA__" type="application/json">${nextData}</script></html>`,
            { status: 200, headers: { 'Content-Type': 'text/html' } },
          );
        }
        if (u.startsWith(`${REKSADANA_BASE_URL}/funds/RD832.json`)) {
          return new Response(
            JSON.stringify({
              nav: [
                { date: '2026-12-08', nav: 1511.5 },
                { date: '2026-12-09', nav: 1511.7143 },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.startsWith(`${YAHOO_CHART_BASE}/BBCA.JK`)) {
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: 'BBCA.JK',
                      longName: 'PT Bank Central Asia Tbk',
                      regularMarketPrice: mockBbcaPrice,
                      regularMarketTime: Math.floor(currentNowMs / 1000),
                    },
                    timestamp: [
                      Math.floor(Date.parse('2026-12-08T09:00:00Z') / 1000),
                      Math.floor(Date.parse('2026-12-09T09:00:00Z') / 1000),
                    ],
                    indicators: { quote: [{ close: [5800, 5950] }] },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
      getNow: () => currentNowMs,
    });

    const customAgent = request.agent(customApp);
    const loginRes = await customAgent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    const csrf = loginRes.body.csrfToken;

    // Seed RD832 (today 1511.9498 vs yesterday 1511.7143 -> 10,092,906 - 10,091,334 = +Rp 1,572)
    await customAgent
      .post('/api/savings')
      .set('x-csrf-token', csrf)
      .send({ fundId: 'RD832', units: 6675.424, investedIdr: 9_606_749 });

    // Seed BBCA.JK 10 lots (today 6200 vs yesterday 5950 -> 6,200,000 - 5,950,000 = +Rp 250,000)
    await customAgent
      .post('/api/savings')
      .set('x-csrf-token', csrf)
      .send({ assetKind: 'idx_stock', fundId: 'BBCA', units: 10, investedIdr: 6_000_000 });

    const notifyRes = await customAgent
      .post('/api/savings/notify')
      .set('x-csrf-token', csrf)
      .send({});
    assert.equal(notifyRes.status, 200);
    assert.equal(notifyRes.body.sent, true);
    assert.equal(notifyRes.body.report.totals.totalDayGainIdr, 251_572);

    assert.equal(sentRequests.length, 1);
    assert.ok(sentRequests[0].url.startsWith(savingsHook));
    const embed = sentRequests[0].body.embeds[0];
    assert.match(embed.title, /Daily Savings Report/);
    assert.match(embed.description, /RD832/);
    assert.match(embed.description, /\+Rp 1\.572/);
    assert.match(embed.description, /BBCA/);
    assert.match(embed.description, /\+Rp 250\.000/);
    assert.match(embed.fields[0].value, /\+Rp 251\.572/);
  });

  it('supports crypto holdings with USD->IDR FX conversion, 8-decimal precision, chart history, and sync', async () => {
    const loginRes = await agent
      .post('/api/auth/login')
      .send({ username: 'rik', password: 'correct-horse-battery' });
    const csrf = loginRes.body.csrfToken;

    const searchRes = await agent.get('/api/savings/crypto?q=btc');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.crypto.length, 1);
    assert.equal(searchRes.body.crypto[0].id, 'BTC-USD');
    assert.equal(searchRes.body.crypto[0].ticker, 'BTC');
    assert.equal(searchRes.body.crypto[0].name, 'Bitcoin');
    assert.equal(searchRes.body.crypto[0].priceUsd, 100000);
    assert.equal(searchRes.body.crypto[0].nav, 1_600_000_000);

    // Deposit by IDR amount -> satoshi-safe 8-decimal coin qty (1,000,000 / 1,600,000,000 = 0.000625 BTC)
    const dep1 = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({ assetKind: 'crypto', fundId: 'BTC', amountIdr: 1_000_000 });
    assert.equal(dep1.status, 201);
    assert.equal(dep1.body.deposit.fundId, 'BTC-USD');
    assert.equal(dep1.body.deposit.unitLabel, 'coin');
    assert.equal(dep1.body.deposit.addedUnits, 0.000625);

    // Deposit by explicit 8-decimal coin qty + IDR cost
    const dep2 = await agent
      .post('/api/savings/deposit')
      .set('x-csrf-token', csrf)
      .send({ assetKind: 'crypto', fundId: 'BTC-USD', units: 0.00012345, amountIdr: 200_000 });
    assert.equal(dep2.status, 201);
    const holding = dep2.body.holdings[0];
    assert.equal(holding.assetKind, 'crypto');
    assert.equal(holding.units, 0.00074845);
    assert.equal(holding.investedIdr, 1_200_000);
    assert.equal(holding.lastPriceUsd, 100000);
    assert.equal(holding.currentValueIdr, Math.round(0.00074845 * 1_600_000_000));

    // History returns IDR nav + USD priceUsd + usdIdrRate
    const histRes = await agent.get(`/api/savings/${holding.id}/history?range=3m`);
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.usdIdrRate, 16000);
    assert.ok(histRes.body.points.length >= 2);
    assert.equal(histRes.body.points[0].priceUsd, 90000);
    assert.equal(histRes.body.points[0].nav, 90000 * 16000);

    // Price moves up to $105,000 -> manual sync updates IDR value and lastPriceUsd
    mockBtcUsd = 105000;
    const syncRes = await agent
      .post('/api/savings/sync')
      .set('x-csrf-token', csrf)
      .send({});
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.body.updatedCount, 1);
    assert.equal(syncRes.body.holdings[0].lastNav, 105000 * 16000);
    assert.equal(syncRes.body.holdings[0].lastPriceUsd, 105000);
  });
});
