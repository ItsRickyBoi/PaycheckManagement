const { DateTime } = require('luxon');
const { HttpError } = require('../middleware/errors');
const { parseISODate } = require('../lib/dates');

const REKSADANA_BASE_URL = 'https://reksadana.risanb.com/api';
const REKSADANA_FUNDS_URL = `${REKSADANA_BASE_URL}/funds.json`;
const BIBIT_PRODUCT_BASE_URL = 'https://bibit.id/reksadana';
const YAHOO_CHART_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';
const YAHOO_SEARCH_URL = 'https://query1.finance.yahoo.com/v1/finance/search';
const BROWSER_HEADERS = { Accept: 'text/html,application/json', 'User-Agent': 'Mozilla/5.0' };
const YAHOO_HEADERS = { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' };

const IDX_LOT_SHARES = 100;
const USD_IDR_SYMBOL = 'IDR=X';
const CATALOG_TTL_MS = 60 * 60 * 1000;
const STOCK_CACHE_TTL_MS = 10 * 60 * 1000;
const AUTO_SYNC_MAX_AGE_MS = 30 * 60 * 1000;
const STOCK_AUTO_SYNC_MAX_AGE_MS = 15 * 60 * 1000;
const FAILED_SYNC_COOLDOWN_MS = 15 * 60 * 1000;

const RANGE_DAYS = { '1m': 30, '3m': 90, '6m': 180, '1y': 365 };
const YAHOO_RANGE_MAP = { '1m': '1mo', '3m': '3mo', '6m': '6mo', '1y': '1y', all: '5y' };

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round8(n) {
  return Math.round(n * 1e8) / 1e8;
}

function roundPrice(n) {
  return Math.abs(n) < 1 ? round8(n) : round4(n);
}

function roundUsd(n) {
  return Math.abs(n) >= 1 ? round2(n) : round8(n);
}

function roundUnits(assetKind, n) {
  return assetKind === 'crypto' ? round8(n) : round4(n);
}

function unitLabelFor(assetKind) {
  if (assetKind === 'idx_stock') return 'lot';
  if (assetKind === 'crypto') return 'coin';
  return 'unit';
}

function unitMultiplier(assetKind) {
  return assetKind === 'idx_stock' ? IDX_LOT_SHARES : 1;
}

function normalizeIdxSymbol(raw) {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\.JK$/i, '');
  if (!/^[A-Z]{2,8}$/.test(clean)) {
    throw new HttpError(400, 'validation', 'Invalid IDX stock ticker (e.g. BBCA or BBCA.JK)', {
      fundId: 'Enter a valid IDX ticker such as BBCA or BBCA.JK',
    });
  }
  return `${clean}.JK`;
}

function normalizeCryptoSymbol(raw) {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/-(?:USD|IDR)$/i, '');
  if (!/^[A-Z0-9]{2,12}$/.test(clean)) {
    throw new HttpError(400, 'validation', 'Invalid crypto ticker (e.g. BTC, ETH, SOL)', {
      fundId: 'Enter a valid crypto ticker such as BTC, ETH, or SOL',
    });
  }
  return `${clean}-USD`;
}

function cleanCryptoName(raw, fallback) {
  const base = String(raw || fallback || '')
    .replace(/\s+USD$/i, '')
    .trim();
  return base || String(fallback || '');
}

function downsamplePoints(list, maxPoints = 240) {
  if (list.length <= maxPoints) return list;
  const step = Math.ceil(list.length / maxPoints);
  const sampled = [];
  for (let i = 0; i < list.length - 1; i += step) {
    sampled.push(list[i]);
  }
  sampled.push(list[list.length - 1]);
  return sampled;
}

function mapHolding(row, usdIdrRate = null) {
  const assetKind = row.asset_kind || 'reksadana';
  const mult = unitMultiplier(assetKind);
  const units = Number(row.units || 0);
  const investedIdr = Number(row.invested_idr || 0);
  const lastNav = Number(row.last_nav || 0);
  const currentValueIdr = Math.round(units * mult * lastNav);
  const gainIdr = currentValueIdr - investedIdr;
  const gainPct = investedIdr > 0 ? round2((gainIdr / investedIdr) * 100) : 0;
  const avgBuyNav = units > 0 ? roundPrice(investedIdr / (units * mult)) : 0;
  const lastPriceUsd =
    assetKind === 'crypto' && usdIdrRate > 0 && lastNav > 0
      ? roundUsd(lastNav / usdIdrRate)
      : null;

  return {
    id: row.id,
    assetKind,
    unitLabel: unitLabelFor(assetKind),
    unitMultiplier: mult,
    fundId: row.fund_id,
    name: row.name,
    fundType: row.fund_type,
    sharia: Boolean(row.sharia),
    units: roundUnits(assetKind, units),
    investedIdr,
    avgBuyNav,
    lastNav: roundPrice(lastNav),
    lastPriceUsd,
    navDate: row.nav_date || null,
    return1yPct:
      row.return_1y !== null && row.return_1y !== undefined
        ? round2(Number(row.return_1y) * 100)
        : null,
    currentValueIdr,
    gainIdr,
    gainPct,
    syncedAt: row.synced_at || null,
  };
}

function buildSavingsService({ db, fetchImpl = global.fetch, logger, getNow } = {}) {
  const nowMs = () => (getNow ? getNow() : Date.now());
  // shortcut: process-memory catalog/quote caches, sufficient for single-user self-hosted server
  let catalogCache = null;
  let catalogFetchedAt = 0;
  let lastFailedAttemptAt = 0;
  const seriesCache = new Map();
  const yahooCache = new Map();

  async function fetchBibitLiveQuote(fundCode) {
    const code = String(fundCode || '').trim().toUpperCase();
    if (!/^RD\d+$/.test(code)) return null;
    const res = await fetchImpl(`${BIBIT_PRODUCT_BASE_URL}/${encodeURIComponent(code)}`, {
      method: 'GET',
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      throw new Error(`Bibit page HTTP ${res.status} for ${code}`);
    }
    const html = await res.text();
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return null;
    const parsed = JSON.parse(match[1]);
    const detail = parsed?.props?.pageProps?.productDetail;
    const navVal = Number(detail?.nav?.value);
    if (!detail || !Number.isFinite(navVal) || navVal <= 0) return null;
    return {
      id: String(detail.symbol || code).toUpperCase(),
      name: detail.name ? String(detail.name).trim() : null,
      type: detail.type ? String(detail.type).trim() : null,
      sharia: detail.sharia !== undefined ? Boolean(detail.sharia) : null,
      nav: round4(navVal),
      nav_date: detail.nav?.date || null,
      return_1y:
        typeof detail.simplereturn?.['1y'] === 'number' ? detail.simplereturn['1y'] : undefined,
    };
  }

  async function loadCatalog({ force = false } = {}) {
    if (!force && catalogCache && nowMs() - catalogFetchedAt < CATALOG_TTL_MS) {
      return catalogCache;
    }
    const res = await fetchImpl(REKSADANA_FUNDS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      throw new Error(`Public NAV feed HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      throw new Error('Invalid NAV catalog payload');
    }
    catalogCache = data;
    catalogFetchedAt = nowMs();
    lastFailedAttemptAt = 0;
    return catalogCache;
  }

  async function loadFundSeries(fundCode) {
    const key = String(fundCode).toUpperCase();
    const cached = seriesCache.get(key);
    if (cached && nowMs() - cached.fetchedAt < CATALOG_TTL_MS) {
      return cached.points;
    }
    const url = `${REKSADANA_BASE_URL}/funds/${encodeURIComponent(key)}.json`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      throw new Error(`Public fund series HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawNav = Array.isArray(data?.nav) ? data.nav : [];
    const points = rawNav
      .filter((p) => p && typeof p.date === 'string' && Number(p.nav) > 0)
      .map((p) => ({ date: p.date, nav: round4(Number(p.nav)) }));

    if (seriesCache.size >= 30) {
      seriesCache.delete(seriesCache.keys().next().value);
    }
    seriesCache.set(key, { fetchedAt: nowMs(), points });
    return points;
  }

  async function fetchYahooSeries(symbol, yahooRange = '3mo', { force = false } = {}) {
    const cacheKey = `${symbol}:${yahooRange}`;
    const cached = yahooCache.get(cacheKey);
    if (!force && cached && nowMs() - cached.fetchedAt < STOCK_CACHE_TTL_MS) {
      return cached.value;
    }

    const url = `${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}?interval=1d&range=${encodeURIComponent(yahooRange)}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: YAHOO_HEADERS,
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      throw new Error(`Yahoo Finance HTTP ${res.status} for ${symbol}`);
    }
    const data = await res.json();
    const result = data?.chart?.result?.[0];
    if (!result || !result.meta) {
      throw new Error(`No market data returned for ${symbol}`);
    }

    const meta = result.meta;
    const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
    const closes = result.indicators?.quote?.[0]?.close || [];
    const byDate = new Map();

    for (let i = 0; i < timestamps.length; i += 1) {
      const close = Number(closes[i]);
      if (!Number.isFinite(close) || close <= 0) continue;
      const iso = DateTime.fromSeconds(Number(timestamps[i]), { zone: 'Asia/Jakarta' }).toISODate();
      if (iso) byDate.set(iso, roundPrice(close));
    }

    const livePrice = Number(meta.regularMarketPrice);
    if (Number.isFinite(livePrice) && livePrice > 0) {
      const marketIso = meta.regularMarketTime
        ? DateTime.fromSeconds(Number(meta.regularMarketTime), { zone: 'Asia/Jakarta' }).toISODate()
        : DateTime.fromMillis(nowMs(), { zone: 'Asia/Jakarta' }).toISODate();
      if (marketIso) byDate.set(marketIso, roundPrice(livePrice));
    }

    const points = Array.from(byDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, nav]) => ({ date, nav }));

    const lastPt = points[points.length - 1];
    const price = Number.isFinite(livePrice) && livePrice > 0 ? roundPrice(livePrice) : lastPt?.nav || 0;
    const prevClose =
      points.length >= 2
        ? points[points.length - 2].nav
        : Number(meta.chartPreviousClose || price || 0);
    const dayChangePct = prevClose > 0 ? round2(((price - prevClose) / prevClose) * 100) : 0;

    const cleanName = String(meta.longName || meta.shortName || symbol).trim();
    const value = {
      symbol: String(meta.symbol || symbol).toUpperCase(),
      name: cleanName,
      price,
      prevClose: roundPrice(prevClose),
      dayChangePct,
      marketDate: lastPt?.date || null,
      points,
    };

    if (yahooCache.size >= 60) {
      yahooCache.delete(yahooCache.keys().next().value);
    }
    yahooCache.set(cacheKey, { fetchedAt: nowMs(), value });
    return value;
  }

  function getCachedUsdIdrRate() {
    const cached = yahooCache.get(`${USD_IDR_SYMBOL}:5d`);
    const rate = Number(cached?.value?.price);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }

  async function fetchUsdIdrRate({ force = false } = {}) {
    const fx = await fetchYahooSeries(USD_IDR_SYMBOL, '5d', { force });
    if (!fx || !Number.isFinite(fx.price) || fx.price <= 0) {
      throw new Error('Could not resolve USD/IDR exchange rate');
    }
    return fx.price;
  }

  async function searchFunds({ q = '', type } = {}) {
    const catalog = await loadCatalog();
    const needle = q.toLowerCase();
    const matches = [];

    for (const f of catalog) {
      if (!f || f.active === false || !f.nav || (f.currency && f.currency !== 'IDR')) continue;
      if (type && f.type !== type) continue;
      if (needle) {
        const hay = `${f.id} ${f.name} ${(f.other_names || []).join(' ')}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      matches.push(f);
    }

    matches.sort((a, b) => {
      const aMM = a.type === 'Pasar Uang' ? 0 : 1;
      const bMM = b.type === 'Pasar Uang' ? 0 : 1;
      if (aMM !== bMM) return aMM - bMM;
      return String(a.name).localeCompare(String(b.name));
    });

    return matches.slice(0, 25).map((f) => ({
      assetKind: 'reksadana',
      id: String(f.id),
      name: String(f.name),
      manager: f.manager || null,
      type: f.type || 'Reksa Dana',
      sharia: Boolean(f.sharia),
      nav: round4(Number(f.nav)),
      navDate: f.nav_date || null,
      return1yPct:
        f.return_1y !== null && f.return_1y !== undefined
          ? round2(Number(f.return_1y) * 100)
          : null,
    }));
  }

  async function searchIdxStocks({ q = '' } = {}) {
    const trimmed = q.trim();
    if (!trimmed) return [];

    const candidateSymbols = [];
    const seen = new Set();
    const addSym = (sym, fallbackName = null) => {
      const upper = String(sym || '').toUpperCase();
      if (!upper.endsWith('.JK') || seen.has(upper)) return;
      seen.add(upper);
      candidateSymbols.push({ symbol: upper, fallbackName });
    };

    const directMatch = trimmed.match(/^([A-Za-z]{4})(?:\.JK)?$/i);
    if (directMatch) {
      addSym(`${directMatch[1].toUpperCase()}.JK`, null);
    }

    try {
      const searchUrl = `${YAHOO_SEARCH_URL}?q=${encodeURIComponent(trimmed)}&quotesCount=12&newsCount=0`;
      const res = await fetchImpl(searchUrl, {
        method: 'GET',
        headers: YAHOO_HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = await res.json();
        for (const item of data?.quotes || []) {
          if (item && typeof item.symbol === 'string' && item.symbol.toUpperCase().endsWith('.JK')) {
            addSym(item.symbol, item.longname || item.shortname || null);
          }
        }
      }
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Yahoo IDX search failed');
    }

    const topCandidates = candidateSymbols.slice(0, 6);
    const enriched = await Promise.all(
      topCandidates.map(async (c) => {
        try {
          const quote = await fetchYahooSeries(c.symbol, '5d');
          if (!quote || quote.price <= 0) return null;
          return {
            assetKind: 'idx_stock',
            id: quote.symbol,
            ticker: quote.symbol.replace(/\.JK$/, ''),
            name: c.fallbackName || quote.name,
            type: 'Saham IDX',
            sharia: false,
            nav: quote.price,
            lotPriceIdr: Math.round(quote.price * IDX_LOT_SHARES),
            navDate: quote.marketDate,
            dayChangePct: quote.dayChangePct,
          };
        } catch {
          return null;
        }
      }),
    );

    return enriched.filter(Boolean);
  }

  async function searchCrypto({ q = '' } = {}) {
    const trimmed = q.trim();
    if (!trimmed) return [];

    const candidateSymbols = [];
    const seen = new Set();
    const addSym = (sym, fallbackName = null) => {
      const upper = String(sym || '').toUpperCase().replace(/-IDR$/, '-USD');
      if (!upper.endsWith('-USD') || seen.has(upper)) return;
      seen.add(upper);
      candidateSymbols.push({ symbol: upper, fallbackName });
    };

    const directMatch = trimmed.match(/^([A-Za-z0-9]{2,10})(?:-(?:USD|IDR))?$/i);
    if (directMatch) {
      addSym(`${directMatch[1].toUpperCase()}-USD`, null);
    }

    try {
      const searchUrl = `${YAHOO_SEARCH_URL}?q=${encodeURIComponent(trimmed)}&quotesCount=12&newsCount=0`;
      const res = await fetchImpl(searchUrl, {
        method: 'GET',
        headers: YAHOO_HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = await res.json();
        for (const item of data?.quotes || []) {
          if (
            item &&
            typeof item.symbol === 'string' &&
            (item.quoteType === 'CRYPTOCURRENCY' || /-(?:USD|IDR)$/i.test(item.symbol))
          ) {
            addSym(item.symbol, item.longname || item.shortname || null);
          }
        }
      }
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Yahoo crypto search failed');
    }

    const topCandidates = candidateSymbols.slice(0, 6);
    const usdIdrRate = await fetchUsdIdrRate();
    const enriched = await Promise.all(
      topCandidates.map(async (c) => {
        try {
          const quote = await fetchYahooSeries(c.symbol, '5d');
          if (!quote || quote.price <= 0) return null;
          return {
            assetKind: 'crypto',
            id: quote.symbol,
            ticker: quote.symbol.replace(/-USD$/, ''),
            name: cleanCryptoName(c.fallbackName || quote.name, quote.symbol.replace(/-USD$/, '')),
            type: 'Crypto',
            sharia: false,
            nav: roundPrice(quote.price * usdIdrRate),
            priceUsd: roundUsd(quote.price),
            usdIdrRate,
            navDate: quote.marketDate,
            dayChangePct: quote.dayChangePct,
          };
        } catch {
          return null;
        }
      }),
    );

    return enriched.filter(Boolean);
  }

  async function getIhsgOverview({ range = '3m' } = {}) {
    const yahooRange = YAHOO_RANGE_MAP[range] || '3mo';
    try {
      const quote = await fetchYahooSeries('^JKSE', yahooRange);
      const sampled = downsamplePoints(quote.points, 240);
      const points = sampled.map((p) => ({
        date: p.date,
        nav: p.nav,
        valueIdr: round2(p.nav),
      }));
      const first = points[0] || { nav: quote.price, date: quote.marketDate };
      const last = points[points.length - 1] || first;
      const changePoints = round2(last.nav - first.nav);
      const changePct = first.nav > 0 ? round2(((last.nav - first.nav) / first.nav) * 100) : 0;

      return {
        symbol: '^JKSE',
        name: 'IHSG (IDX Composite)',
        range,
        offline: false,
        price: quote.price,
        dayChangePct: quote.dayChangePct,
        marketDate: quote.marketDate,
        stats: {
          startDate: first.date,
          endDate: last.date,
          startNav: first.nav,
          endNav: last.nav,
          changePoints,
          changeNavPct: changePct,
        },
        points,
      };
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Could not load IHSG overview');
      return {
        symbol: '^JKSE',
        name: 'IHSG (IDX Composite)',
        range,
        offline: true,
        price: null,
        dayChangePct: null,
        marketDate: null,
        stats: null,
        points: [],
      };
    }
  }

  function getSummary(workspaceId) {
    const rows = db
      .prepare(
        `
        SELECT id, asset_kind, fund_id, name, fund_type, sharia, units, invested_idr,
               last_nav, nav_date, return_1y, synced_at
        FROM savings_holdings
        WHERE workspace_id = ?
        ORDER BY id ASC
      `,
      )
      .all(workspaceId);

    const usdIdrRate = getCachedUsdIdrRate();
    const holdings = rows
      .map((r) => mapHolding(r, usdIdrRate))
      .sort((a, b) => b.currentValueIdr - a.currentValueIdr || a.id - b.id);

    let totalValueIdr = 0;
    let totalInvestedIdr = 0;
    let latestNavDate = null;
    let lastSyncedAt = null;

    for (const h of holdings) {
      totalValueIdr += h.currentValueIdr;
      totalInvestedIdr += h.investedIdr;
      if (h.navDate && (!latestNavDate || h.navDate > latestNavDate)) {
        latestNavDate = h.navDate;
      }
      if (h.syncedAt && (!lastSyncedAt || h.syncedAt > lastSyncedAt)) {
        lastSyncedAt = h.syncedAt;
      }
    }

    const totalGainIdr = totalValueIdr - totalInvestedIdr;
    const totalGainPct = totalInvestedIdr > 0 ? round2((totalGainIdr / totalInvestedIdr) * 100) : 0;

    return {
      totals: {
        holdingCount: holdings.length,
        totalValueIdr,
        totalInvestedIdr,
        totalGainIdr,
        totalGainPct,
        latestNavDate,
        lastSyncedAt,
      },
      holdings: holdings.map((h) => ({
        ...h,
        allocationPct: totalValueIdr > 0 ? round2((h.currentValueIdr / totalValueIdr) * 100) : 0,
      })),
    };
  }

  async function resolveMarketQuote(assetKind, rawCode, existing) {
    if (assetKind === 'crypto') {
      const code = normalizeCryptoSymbol(rawCode);
      let quote = null;
      let usdIdrRate = getCachedUsdIdrRate();
      try {
        const [q, fx] = await Promise.all([fetchYahooSeries(code, '5d'), fetchUsdIdrRate()]);
        quote = q;
        usdIdrRate = fx;
      } catch (err) {
        logger?.warn({ err: { message: err?.message }, code }, 'Yahoo crypto quote lookup failed');
      }
      const priceIdr =
        quote?.price > 0 && usdIdrRate > 0
          ? roundPrice(quote.price * usdIdrRate)
          : existing
            ? Number(existing.last_nav)
            : null;
      return {
        code,
        nav: priceIdr,
        name: cleanCryptoName(quote?.name || existing?.name, code.replace(/-USD$/, '')),
        fundType: 'Crypto',
        sharia: 0,
        navDate: quote?.marketDate || existing?.nav_date || null,
        return1y: existing?.return_1y ?? null,
        syncedIso: quote && usdIdrRate > 0 ? new Date(nowMs()).toISOString() : existing?.synced_at || null,
      };
    }

    if (assetKind === 'idx_stock') {
      const code = normalizeIdxSymbol(rawCode);
      let quote = null;
      try {
        quote = await fetchYahooSeries(code, '5d');
      } catch (err) {
        logger?.warn({ err: { message: err?.message }, code }, 'Yahoo quote lookup failed');
      }
      return {
        code,
        nav: quote?.price || (existing ? Number(existing.last_nav) : null),
        name: quote?.name || existing?.name || code,
        fundType: 'Saham IDX',
        sharia: 0,
        navDate: quote?.marketDate || existing?.nav_date || null,
        return1y: existing?.return_1y ?? null,
        syncedIso: quote ? new Date(nowMs()).toISOString() : existing?.synced_at || null,
      };
    }

    const code = String(rawCode).trim().toUpperCase();
    let bibitLive = null;
    try {
      bibitLive = await fetchBibitLiveQuote(code);
    } catch (err) {
      logger?.warn({ err: { message: err?.message }, code }, 'Bibit live NAV lookup failed');
    }

    let apiFund = null;
    try {
      const catalog = await loadCatalog();
      apiFund = catalog.find((f) => String(f.id).toUpperCase() === code) || null;
    } catch (err) {
      logger?.warn({ err: { message: err?.message } }, 'Public NAV feed lookup failed');
    }

    // Prefer whichever source has the newer nav_date (Bibit SSR updates ahead of static mirror)
    const useBibit =
      bibitLive &&
      (!apiFund?.nav_date || !bibitLive.nav_date || bibitLive.nav_date >= apiFund.nav_date);
    const chosen = useBibit ? bibitLive : apiFund || bibitLive;

    return {
      code,
      nav: chosen?.nav ? Number(chosen.nav) : existing ? Number(existing.last_nav) : null,
      name: chosen?.name || apiFund?.name || existing?.name || code,
      fundType: chosen?.type || apiFund?.type || existing?.fund_type || 'Pasar Uang',
      sharia:
        chosen?.sharia !== null && chosen?.sharia !== undefined
          ? chosen.sharia
            ? 1
            : 0
          : apiFund
            ? apiFund.sharia
              ? 1
              : 0
            : existing?.sharia || 0,
      navDate: chosen?.nav_date || apiFund?.nav_date || existing?.nav_date || null,
      return1y:
        chosen?.return_1y !== undefined
          ? chosen.return_1y
          : apiFund?.return_1y !== undefined
            ? apiFund.return_1y
            : existing?.return_1y ?? null,
      syncedIso: chosen ? new Date(nowMs()).toISOString() : existing?.synced_at || null,
    };
  }

  async function addDeposit(workspaceId, { assetKind = 'reksadana', fundId, amountIdr, units }) {
    const preCode =
      assetKind === 'idx_stock'
        ? normalizeIdxSymbol(fundId)
        : assetKind === 'crypto'
          ? normalizeCryptoSymbol(fundId)
          : fundId.toUpperCase();
    const existing = db
      .prepare('SELECT * FROM savings_holdings WHERE workspace_id = ? AND fund_id = ?')
      .get(workspaceId, preCode);

    const effectiveKind = existing?.asset_kind || assetKind;
    const mult = unitMultiplier(effectiveKind);
    const quote = await resolveMarketQuote(effectiveKind, preCode, existing);

    if (!quote.nav || quote.nav <= 0) {
      throw new HttpError(400, 'validation', 'Could not resolve live market price for this code', {
        fundId: 'Select a valid Reksa Dana, IDX stock, or crypto ticker',
      });
    }

    const perUnitMarketIdr = quote.nav * mult;
    let addedUnits;
    let resolvedAmountIdr;

    if (units && units > 0) {
      addedUnits = units;
      resolvedAmountIdr =
        amountIdr && amountIdr > 0 ? amountIdr : Math.round(addedUnits * perUnitMarketIdr);
    } else if (amountIdr && amountIdr > 0) {
      resolvedAmountIdr = amountIdr;
      addedUnits = amountIdr / perUnitMarketIdr;
    } else {
      throw new HttpError(400, 'validation', 'Enter an amount or unit/lot count', {
        amountIdr: 'Amount is required',
      });
    }

    const nextUnits = roundUnits(effectiveKind, (existing ? Number(existing.units) : 0) + addedUnits);
    const nextInvested = (existing ? Number(existing.invested_idr) : 0) + resolvedAmountIdr;

    db.prepare(
      `
      INSERT INTO savings_holdings (
        workspace_id, asset_kind, fund_id, name, fund_type, sharia, units, invested_idr,
        last_nav, nav_date, return_1y, synced_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT(workspace_id, fund_id) DO UPDATE SET
        asset_kind = excluded.asset_kind,
        name = excluded.name,
        fund_type = excluded.fund_type,
        sharia = excluded.sharia,
        units = excluded.units,
        invested_idr = excluded.invested_idr,
        last_nav = excluded.last_nav,
        nav_date = excluded.nav_date,
        return_1y = excluded.return_1y,
        synced_at = COALESCE(excluded.synced_at, savings_holdings.synced_at),
        updated_at = excluded.updated_at
    `,
    ).run(
      workspaceId,
      effectiveKind,
      quote.code,
      quote.name,
      quote.fundType,
      quote.sharia,
      nextUnits,
      nextInvested,
      quote.nav,
      quote.navDate,
      quote.return1y,
      quote.syncedIso,
    );

    return {
      deposit: {
        assetKind: effectiveKind,
        unitLabel: unitLabelFor(effectiveKind),
        fundId: quote.code,
        name: quote.name,
        amountIdr: resolvedAmountIdr,
        navUsed: roundPrice(quote.nav),
        addedUnits: roundUnits(effectiveKind, addedUnits),
      },
      ...getSummary(workspaceId),
    };
  }

  async function upsertHolding(
    workspaceId,
    { assetKind = 'reksadana', fundId, units, investedIdr, manualNav, manualName },
  ) {
    const preCode =
      assetKind === 'idx_stock'
        ? normalizeIdxSymbol(fundId)
        : assetKind === 'crypto'
          ? normalizeCryptoSymbol(fundId)
          : fundId.toUpperCase();
    const existing = db
      .prepare('SELECT * FROM savings_holdings WHERE workspace_id = ? AND fund_id = ?')
      .get(workspaceId, preCode);

    const effectiveKind = existing?.asset_kind || assetKind;
    const quote = await resolveMarketQuote(effectiveKind, preCode, existing);
    const resolvedNav = manualNav !== undefined ? manualNav : quote.nav;

    if (!resolvedNav || resolvedNav <= 0) {
      throw new HttpError(
        400,
        'validation',
        'Asset not found in public API (provide a valid ticker/code or manual price)',
        { fundId: 'Could not resolve market price for this code' },
      );
    }

    db.prepare(
      `
      INSERT INTO savings_holdings (
        workspace_id, asset_kind, fund_id, name, fund_type, sharia, units, invested_idr,
        last_nav, nav_date, return_1y, synced_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT(workspace_id, fund_id) DO UPDATE SET
        asset_kind = excluded.asset_kind,
        name = excluded.name,
        fund_type = excluded.fund_type,
        sharia = excluded.sharia,
        units = excluded.units,
        invested_idr = excluded.invested_idr,
        last_nav = excluded.last_nav,
        nav_date = excluded.nav_date,
        return_1y = excluded.return_1y,
        synced_at = COALESCE(excluded.synced_at, savings_holdings.synced_at),
        updated_at = excluded.updated_at
    `,
    ).run(
      workspaceId,
      effectiveKind,
      quote.code,
      manualName || quote.name,
      quote.fundType,
      quote.sharia,
      units,
      investedIdr,
      resolvedNav,
      manualNav !== undefined ? existing?.nav_date || null : quote.navDate,
      quote.return1y,
      quote.syncedIso,
    );

    return getSummary(workspaceId);
  }

  function updateHolding(workspaceId, id, { units, investedIdr, manualNav }) {
    const existing = db
      .prepare('SELECT id, last_nav FROM savings_holdings WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, id);
    if (!existing) {
      throw new HttpError(404, 'not_found', 'Holding not found');
    }

    const nextNav = manualNav !== undefined ? manualNav : Number(existing.last_nav);
    db.prepare(
      `
      UPDATE savings_holdings
      SET units = ?, invested_idr = ?, last_nav = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE workspace_id = ? AND id = ?
    `,
    ).run(units, investedIdr, nextNav, workspaceId, id);

    return getSummary(workspaceId);
  }

  function removeHolding(workspaceId, id) {
    const info = db
      .prepare('DELETE FROM savings_holdings WHERE workspace_id = ? AND id = ?')
      .run(workspaceId, id);
    if (info.changes === 0) {
      throw new HttpError(404, 'not_found', 'Holding not found');
    }
    return getSummary(workspaceId);
  }

  async function syncRows(rows, { force = true } = {}) {
    const rdRows = rows.filter((r) => (r.asset_kind || 'reksadana') === 'reksadana');
    const stockRows = rows.filter((r) => r.asset_kind === 'idx_stock');
    const cryptoRows = rows.filter((r) => r.asset_kind === 'crypto');
    const nowIso = new Date(nowMs()).toISOString();
    const errors = [];
    let updatedCount = 0;

    const stmt = db.prepare(
      `
      UPDATE savings_holdings
      SET last_nav = ?, nav_date = ?, return_1y = COALESCE(?, return_1y), synced_at = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?
    `,
    );

    if (rdRows.length > 0) {
      const uniqueCodes = [...new Set(rdRows.map((r) => String(r.fund_id).toUpperCase()))];
      const bibitByCode = new Map();
      await Promise.all(
        uniqueCodes.map(async (code) => {
          try {
            const live = await fetchBibitLiveQuote(code);
            if (live && live.nav > 0) bibitByCode.set(code, live);
          } catch (err) {
            errors.push(err?.message || `Bibit sync failed for ${code}`);
          }
        }),
      );

      let catalogByCode = new Map();
      if (bibitByCode.size < uniqueCodes.length) {
        try {
          const catalog = await loadCatalog({ force });
          for (const f of catalog) {
            if (f && f.id && f.nav) catalogByCode.set(String(f.id).toUpperCase(), f);
          }
        } catch (err) {
          errors.push(err?.message || 'Reksa Dana NAV sync failed');
        }
      }

      const tx = db.transaction(() => {
        for (const r of rdRows) {
          const code = String(r.fund_id).toUpperCase();
          const live = bibitByCode.get(code);
          const cat = catalogByCode.get(code);
          const hit =
            live && (!cat?.nav_date || !live.nav_date || live.nav_date >= cat.nav_date)
              ? live
              : cat || live;
          if (hit && hit.nav > 0) {
            stmt.run(Number(hit.nav), hit.nav_date || null, hit.return_1y ?? null, nowIso, r.id);
            updatedCount += 1;
          }
        }
      });
      tx();
    }

    if (stockRows.length > 0) {
      const uniqueSymbols = [...new Set(stockRows.map((r) => String(r.fund_id).toUpperCase()))];
      const quotesBySym = new Map();
      await Promise.all(
        uniqueSymbols.map(async (sym) => {
          try {
            const q = await fetchYahooSeries(sym, '5d', { force });
            if (q && q.price > 0) quotesBySym.set(sym, q);
          } catch (err) {
            errors.push(err?.message || `Yahoo sync failed for ${sym}`);
          }
        }),
      );

      const tx = db.transaction(() => {
        for (const r of stockRows) {
          const hit = quotesBySym.get(String(r.fund_id).toUpperCase());
          if (hit) {
            stmt.run(hit.price, hit.marketDate, null, nowIso, r.id);
            updatedCount += 1;
          }
        }
      });
      tx();
    }

    if (cryptoRows.length > 0) {
      let usdIdrRate = null;
      try {
        usdIdrRate = await fetchUsdIdrRate({ force });
      } catch (err) {
        errors.push(err?.message || 'USD/IDR FX rate sync failed');
      }

      if (usdIdrRate > 0) {
        const uniqueSymbols = [...new Set(cryptoRows.map((r) => String(r.fund_id).toUpperCase()))];
        const quotesBySym = new Map();
        await Promise.all(
          uniqueSymbols.map(async (sym) => {
            try {
              const q = await fetchYahooSeries(sym, '5d', { force });
              if (q && q.price > 0) quotesBySym.set(sym, q);
            } catch (err) {
              errors.push(err?.message || `Yahoo crypto sync failed for ${sym}`);
            }
          }),
        );

        const tx = db.transaction(() => {
          for (const r of cryptoRows) {
            const hit = quotesBySym.get(String(r.fund_id).toUpperCase());
            if (hit) {
              stmt.run(roundPrice(hit.price * usdIdrRate), hit.marketDate, null, nowIso, r.id);
              updatedCount += 1;
            }
          }
        });
        tx();
      }
    }

    if (errors.length > 0 && updatedCount === 0) {
      lastFailedAttemptAt = nowMs();
      return { synced: false, updatedCount: 0, error: errors[0] };
    }
    return { synced: true, updatedCount };
  }

  function isRowStale(row) {
    const ts = row.synced_at ? Date.parse(row.synced_at) : 0;
    const maxAge =
      row.asset_kind === 'idx_stock' || row.asset_kind === 'crypto'
        ? STOCK_AUTO_SYNC_MAX_AGE_MS
        : AUTO_SYNC_MAX_AGE_MS;
    return !Number.isFinite(ts) || nowMs() - ts >= maxAge;
  }

  async function syncNavs(workspaceId) {
    const rows = db
      .prepare('SELECT id, asset_kind, fund_id, synced_at FROM savings_holdings WHERE workspace_id = ?')
      .all(workspaceId);
    if (rows.length === 0) {
      return { synced: true, updatedCount: 0, ...getSummary(workspaceId) };
    }
    const res = await syncRows(rows, { force: true });
    return { ...res, ...getSummary(workspaceId) };
  }

  async function syncAllUsers({ force = true } = {}) {
    const rows = db
      .prepare('SELECT id, asset_kind, fund_id, synced_at FROM savings_holdings')
      .all();
    if (rows.length === 0) return { synced: true, updatedCount: 0 };

    const targetRows = force ? rows : rows.filter(isRowStale);
    if (targetRows.length === 0) {
      return { synced: true, skippedFresh: true, updatedCount: 0 };
    }
    if (!force && lastFailedAttemptAt && nowMs() - lastFailedAttemptAt < FAILED_SYNC_COOLDOWN_MS) {
      return { synced: false, skippedCooldown: true, updatedCount: 0 };
    }

    return syncRows(targetRows, { force });
  }

  async function ensureFreshNavs(workspaceId) {
    const rows = db
      .prepare('SELECT id, asset_kind, fund_id, synced_at FROM savings_holdings WHERE workspace_id = ?')
      .all(workspaceId);
    if (rows.length === 0) return getSummary(workspaceId);

    const staleRows = rows.filter(isRowStale);
    if (staleRows.length === 0) {
      if (rows.some((r) => r.asset_kind === 'crypto') && !getCachedUsdIdrRate()) {
        await fetchUsdIdrRate().catch(() => null);
      }
      return getSummary(workspaceId);
    }
    if (lastFailedAttemptAt && nowMs() - lastFailedAttemptAt < FAILED_SYNC_COOLDOWN_MS) {
      return getSummary(workspaceId);
    }

    await syncRows(staleRows, { force: true });
    return getSummary(workspaceId);
  }

  async function getHoldingHistory(workspaceId, id, { range = '3m' } = {}) {
    const row = db
      .prepare(
        `
        SELECT id, asset_kind, fund_id, name, fund_type, sharia, units, invested_idr,
               last_nav, nav_date, return_1y, synced_at
        FROM savings_holdings
        WHERE workspace_id = ? AND id = ?
      `,
      )
      .get(workspaceId, id);
    if (!row) {
      throw new HttpError(404, 'not_found', 'Holding not found');
    }

    let usdIdrRate = row.asset_kind === 'crypto' ? getCachedUsdIdrRate() : null;
    if (row.asset_kind === 'crypto' && !usdIdrRate) {
      usdIdrRate = await fetchUsdIdrRate().catch(() => null);
    }

    const holding = mapHolding(row, usdIdrRate);
    let filtered = [];
    let offline = false;

    if (holding.assetKind === 'idx_stock') {
      try {
        const yahooRange = YAHOO_RANGE_MAP[range] || '3mo';
        const series = await fetchYahooSeries(holding.fundId, yahooRange);
        filtered = series.points;
      } catch (err) {
        offline = true;
        logger?.warn(
          { err: { message: err?.message }, fundId: holding.fundId },
          'Could not load Yahoo stock history',
        );
      }
    } else if (holding.assetKind === 'crypto') {
      try {
        const yahooRange = YAHOO_RANGE_MAP[range] || '3mo';
        const [series, fx] = await Promise.all([
          fetchYahooSeries(holding.fundId, yahooRange),
          usdIdrRate ? Promise.resolve(usdIdrRate) : fetchUsdIdrRate(),
        ]);
        usdIdrRate = fx;
        filtered = series.points.map((p) => ({
          date: p.date,
          nav: roundPrice(p.nav * fx),
          priceUsd: roundUsd(p.nav),
        }));
      } catch (err) {
        offline = true;
        logger?.warn(
          { err: { message: err?.message }, fundId: holding.fundId },
          'Could not load Yahoo crypto history',
        );
      }
    } else {
      try {
        const allPoints = [...(await loadFundSeries(holding.fundId))];
        // Append today's live Bibit NAV if newer than the static historical mirror
        if (
          holding.navDate &&
          holding.lastNav > 0 &&
          (allPoints.length === 0 || holding.navDate > allPoints[allPoints.length - 1].date)
        ) {
          allPoints.push({ date: holding.navDate, nav: holding.lastNav });
        } else if (
          holding.navDate &&
          holding.lastNav > 0 &&
          allPoints.length > 0 &&
          holding.navDate === allPoints[allPoints.length - 1].date
        ) {
          allPoints[allPoints.length - 1] = { date: holding.navDate, nav: holding.lastNav };
        }
        filtered = allPoints;
        const days = RANGE_DAYS[range];
        if (days && allPoints.length > 1) {
          const latestDt = parseISODate(allPoints[allPoints.length - 1].date);
          if (latestDt) {
            const cutoff = latestDt.minus({ days }).toISODate();
            const sliced = allPoints.filter((p) => p.date >= cutoff);
            if (sliced.length > 0) filtered = sliced;
          }
        }
      } catch (err) {
        offline = true;
        logger?.warn(
          { err: { message: err?.message }, fundId: holding.fundId },
          'Could not load fund NAV history',
        );
      }
    }

    if (filtered.length === 0 && holding.lastNav > 0) {
      filtered = [
        {
          date: holding.navDate || new Date(nowMs()).toISOString().slice(0, 10),
          nav: holding.lastNav,
        },
      ];
    }

    filtered = downsamplePoints(filtered, 240);
    const mult = holding.unitMultiplier;
    const points = filtered.map((p) => ({
      date: p.date,
      nav: p.nav,
      valueIdr: Math.round(holding.units * mult * p.nav),
      ...(p.priceUsd !== undefined ? { priceUsd: p.priceUsd } : {}),
    }));

    const first = points[0] || {
      nav: holding.lastNav,
      valueIdr: holding.currentValueIdr,
      date: holding.navDate,
    };
    const last = points[points.length - 1] || first;
    const changeNav = roundPrice(last.nav - first.nav);
    const changeValueIdr = last.valueIdr - first.valueIdr;
    const changeNavPct = first.nav > 0 ? round2(((last.nav - first.nav) / first.nav) * 100) : 0;

    return {
      holding,
      range,
      offline,
      ...(usdIdrRate ? { usdIdrRate } : {}),
      stats: {
        startDate: first.date,
        endDate: last.date,
        startNav: first.nav,
        endNav: last.nav,
        changeNav,
        changeNavPct,
        startValueIdr: first.valueIdr,
        endValueIdr: last.valueIdr,
        changeValueIdr,
      },
      points,
    };
  }

  async function resolvePreviousClose(holding) {
    if (holding.assetKind === 'crypto') {
      try {
        const [series, fx] = await Promise.all([
          fetchYahooSeries(holding.fundId, '5d'),
          fetchUsdIdrRate(),
        ]);
        const refDate = holding.navDate || series.marketDate;
        const prior = refDate
          ? [...series.points].reverse().find((p) => p.date < refDate)
          : series.points[series.points.length - 2];
        if (prior && prior.nav > 0) {
          return { prevNav: roundPrice(prior.nav * fx), prevNavDate: prior.date };
        }
        if (series.prevClose > 0) {
          return { prevNav: roundPrice(series.prevClose * fx), prevNavDate: null };
        }
      } catch (err) {
        logger?.warn(
          { err: { message: err?.message }, fundId: holding.fundId },
          'Could not resolve previous crypto close for daily report',
        );
      }
      return { prevNav: holding.lastNav, prevNavDate: holding.navDate };
    }

    if (holding.assetKind === 'idx_stock') {
      try {
        const series = await fetchYahooSeries(holding.fundId, '5d');
        const refDate = holding.navDate || series.marketDate;
        const prior = refDate
          ? [...series.points].reverse().find((p) => p.date < refDate)
          : series.points[series.points.length - 2];
        if (prior && prior.nav > 0) return { prevNav: prior.nav, prevNavDate: prior.date };
        if (series.prevClose > 0) return { prevNav: series.prevClose, prevNavDate: null };
      } catch (err) {
        logger?.warn(
          { err: { message: err?.message }, fundId: holding.fundId },
          'Could not resolve previous stock close for daily report',
        );
      }
      return { prevNav: holding.lastNav, prevNavDate: holding.navDate };
    }

    try {
      const points = await loadFundSeries(holding.fundId);
      const prior = holding.navDate
        ? [...points].reverse().find((p) => p.date < holding.navDate)
        : points[points.length - 2];
      if (prior && prior.nav > 0) return { prevNav: prior.nav, prevNavDate: prior.date };
    } catch (err) {
      logger?.warn(
        { err: { message: err?.message }, fundId: holding.fundId },
        'Could not load fund series for daily report',
      );
    }

    if (catalogCache && holding.navDate) {
      const code = String(holding.fundId).toUpperCase();
      const cat = catalogCache.find((f) => f && String(f.id).toUpperCase() === code);
      if (cat && Number(cat.nav) > 0 && cat.nav_date && cat.nav_date < holding.navDate) {
        return { prevNav: round4(Number(cat.nav)), prevNavDate: cat.nav_date };
      }
    }

    return { prevNav: holding.lastNav, prevNavDate: holding.navDate };
  }

  // shortcut: 1-day delta applies (lastNav - prevNav) to current units held; upgrade to a dated lot ledger if intraday deposit attribution is needed
  async function getDailyReport(userId, { reportDate } = {}) {
    const summary = getSummary(userId);
    const resolvedDate =
      reportDate ||
      DateTime.fromMillis(nowMs(), { zone: 'Asia/Jakarta' }).toISODate();

    const holdings = await Promise.all(
      summary.holdings.map(async (h) => {
        const { prevNav, prevNavDate } = await resolvePreviousClose(h);
        const prevValueIdr = Math.round(h.units * h.unitMultiplier * prevNav);
        const dayGainIdr = h.currentValueIdr - prevValueIdr;
        const dayGainPct = prevNav > 0 ? round2(((h.lastNav - prevNav) / prevNav) * 100) : 0;
        return {
          ...h,
          prevNav,
          prevNavDate,
          prevValueIdr,
          dayGainIdr,
          dayGainPct,
        };
      }),
    );

    const totalPrevValueIdr = holdings.reduce((acc, h) => acc + h.prevValueIdr, 0);
    const totalDayGainIdr = summary.totals.totalValueIdr - totalPrevValueIdr;
    const totalDayGainPct =
      totalPrevValueIdr > 0 ? round2((totalDayGainIdr / totalPrevValueIdr) * 100) : 0;

    return {
      reportDate: resolvedDate,
      totals: {
        ...summary.totals,
        totalPrevValueIdr,
        totalDayGainIdr,
        totalDayGainPct,
      },
      holdings,
    };
  }

  return {
    searchFunds,
    searchIdxStocks,
    searchCrypto,
    getIhsgOverview,
    getSummary,
    getDailyReport,
    addDeposit,
    upsertHolding,
    updateHolding,
    removeHolding,
    syncNavs,
    syncAllUsers,
    ensureFreshNavs,
    getHoldingHistory,
  };
}

module.exports = {
  buildSavingsService,
  REKSADANA_BASE_URL,
  REKSADANA_FUNDS_URL,
  BIBIT_PRODUCT_BASE_URL,
  YAHOO_CHART_BASE,
  YAHOO_SEARCH_URL,
  IDX_LOT_SHARES,
  USD_IDR_SYMBOL,
  AUTO_SYNC_MAX_AGE_MS,
  STOCK_AUTO_SYNC_MAX_AGE_MS,
};
