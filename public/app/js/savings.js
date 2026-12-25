import { api } from './api.js?v=4';
import {
  formatRupiah,
  formatDigits,
  parseRupiahInput,
  formatDate,
  unitFmt,
  lotFmt,
  cryptoQtyFmt,
  navFmt,
  stockPriceFmt,
  formatUsd,
  cryptoTicker,
} from './format.js?v=5';
import { initShell, showToast, subscribeLiveUpdates } from './shell.js?v=10';

const IHSG_TAB_KEY = '__IHSG__';
const IDX_LOT_SHARES = 100;

let currentHoldings = [];
let activeChartKey = new URLSearchParams(window.location.search).get('holding') || null;
let activeChartRange = '3m';
let holdingChart = null;
let lastChartRenderArgs = null;
let historyReqSeq = 0;

let editingHolding = null;
let exactAssetKind = 'reksadana';
let selectedApiNav = null;
let depositNewKind = 'reksadana';
let depositTarget = null; // { assetKind, fundId, name, nav, navDate, existingUnits }
let searchTimer = null;
let depositSearchTimer = null;

function readThemeTokens() {
  const s = getComputedStyle(document.documentElement);
  return {
    text: s.getPropertyValue('--text').trim() || '#E8ECF1',
    muted: s.getPropertyValue('--text-muted').trim() || '#93A1B4',
    border: s.getPropertyValue('--border').trim() || '#242F3D',
    surface3: s.getPropertyValue('--surface-3').trim() || '#1F2833',
    accent: s.getPropertyValue('--accent').trim() || '#3B82F6',
    success: s.getPropertyValue('--success').trim() || '#22C55E',
    danger: s.getPropertyValue('--danger').trim() || '#EF4444',
  };
}

function parseUnitsInput(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized = s;
  if (lastComma !== -1 && lastDot !== -1) {
    normalized =
      lastDot > lastComma
        ? s.replace(/,/g, '')
        : s.replace(/\./g, '').replace(',', '.');
  } else if (lastComma !== -1) {
    const parts = s.split(',');
    normalized =
      parts.length === 2 && parts[1].length !== 3
        ? s.replace(',', '.')
        : s.replace(/,/g, '');
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : NaN;
}

function formatSignedRupiah(n) {
  const rounded = Math.round(Number(n) || 0);
  return rounded > 0 ? `+${formatRupiah(rounded)}` : formatRupiah(rounded);
}

function formatSignedPct(n) {
  const val = Number(n) || 0;
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function formatHoldingUnits(h) {
  if (h.assetKind === 'idx_stock') {
    const shares = Math.round(h.units * IDX_LOT_SHARES);
    return `${lotFmt.format(h.units)} lot (${lotFmt.format(shares)} lbr)`;
  }
  if (h.assetKind === 'crypto') {
    return `${cryptoQtyFmt.format(h.units)} ${cryptoTicker(h.fundId)}`;
  }
  return `${unitFmt.format(h.units)} unit`;
}

function formatPriceByKind(assetKind, price) {
  if (assetKind === 'idx_stock' || assetKind === 'crypto') {
    return `Rp ${stockPriceFmt.format(price)}`;
  }
  return navFmt.format(price);
}

function getChartKeys() {
  const keys = currentHoldings.map((h) => String(h.id));
  keys.push(IHSG_TAB_KEY);
  return keys;
}

function syncSelectedUi() {
  const keys = getChartKeys();
  const tabsWrap = document.getElementById('chart-holding-tabs');
  for (const btn of tabsWrap.children) {
    btn.setAttribute('aria-checked', String(btn.dataset.key === activeChartKey));
  }
  for (const tr of document.querySelectorAll('#savings-table-wrap tbody tr')) {
    tr.classList.toggle('is-selected', tr.dataset.holdingId === activeChartKey);
  }
  const idx = keys.indexOf(activeChartKey);
  const idxEl = document.getElementById('chart-holding-index');
  if (idxEl && keys.length > 0) {
    idxEl.textContent = `${(idx === -1 ? 0 : idx) + 1} / ${keys.length}`;
  }
}

function selectChartKey(key, { scroll = false } = {}) {
  const keys = getChartKeys();
  if (!keys.includes(key)) return;
  activeChartKey = key;
  syncSelectedUi();
  loadActiveChart();
  if (scroll) {
    document.getElementById('holding-chart-card')?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }
}

function stepChart(delta) {
  const keys = getChartKeys();
  if (keys.length < 2) return;
  const idx = keys.indexOf(activeChartKey);
  const curIdx = idx === -1 ? 0 : idx;
  const nextIdx = (curIdx + delta + keys.length) % keys.length;
  selectChartKey(keys[nextIdx]);
}

function formatChartPrice(priceKind, val) {
  if (priceKind === 'idx_stock' || priceKind === 'crypto') return `Rp ${stockPriceFmt.format(val)}`;
  if (priceKind === 'reksadana') return `Rp ${navFmt.format(val)}`;
  return navFmt.format(val);
}

function drawChartCanvas({
  title,
  valueText,
  subText,
  changeText,
  isNegative,
  points,
  range,
  priceKind,
}) {
  lastChartRenderArgs = {
    title,
    valueText,
    subText,
    changeText,
    isNegative,
    points,
    range,
    priceKind,
  };

  document.getElementById('chart-holding-name').textContent = title;
  document.getElementById('chart-holding-value').textContent = valueText;
  document.getElementById('chart-holding-nav').textContent = subText;

  const changeEl = document.getElementById('chart-holding-change');
  changeEl.className =
    isNegative === true ? 'text-danger' : isNegative === false ? 'text-success' : 'muted';
  changeEl.textContent = changeText;

  if (typeof window.Chart === 'undefined') return;
  const canvas = document.getElementById('holding-history-canvas');
  if (!canvas) return;
  if (holdingChart) {
    holdingChart.destroy();
    holdingChart = null;
  }
  if (!points || points.length === 0) return;

  const tokens = readThemeTokens();
  const lineColor =
    isNegative === true ? tokens.danger : isNegative === false ? tokens.success : tokens.accent;
  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const includeYear = range === 'all' || range === '1y';

  holdingChart = new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: points.map((p) => formatDate(p.date, { includeYear })),
      datasets: [
        {
          label: title,
          data: points.map((p) => p.nav),
          borderColor: lineColor,
          backgroundColor: `${lineColor}1F`,
          borderWidth: 2,
          pointRadius: points.length <= 14 ? 3 : 0,
          pointHoverRadius: 4,
          fill: true,
          tension: 0.12,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: reduceMotion ? false : { duration: 220 },
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          grid: { display: false },
          border: { color: tokens.border },
          ticks: { color: tokens.muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 7 },
        },
        y: {
          beginAtZero: false,
          border: { display: false, dash: [3, 3] },
          grid: { color: tokens.border },
          ticks: {
            color: tokens.muted,
            maxTicksLimit: 5,
            callback: (v) => formatChartPrice(priceKind, v),
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tokens.surface3,
          titleColor: tokens.text,
          bodyColor: tokens.text,
          borderColor: tokens.border,
          borderWidth: 1,
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            title: (items) => {
              const pt = points[items[0]?.dataIndex];
              return pt ? formatDate(pt.date) : '';
            },
            label: (ctx) => {
              const pt = points[ctx.dataIndex];
              if (priceKind === 'index') return ` IHSG: ${navFmt.format(pt.nav)}`;
              if (priceKind === 'idx_stock') return ` Price: Rp ${stockPriceFmt.format(pt.nav)} / lbr`;
              if (priceKind === 'crypto') {
                const usdSuffix = pt.priceUsd ? ` (${formatUsd(pt.priceUsd)})` : '';
                return ` Price: Rp ${stockPriceFmt.format(pt.nav)}${usdSuffix}`;
              }
              return ` NAB: Rp ${navFmt.format(pt.nav)} / unit`;
            },
          },
        },
      },
    },
  });
}

async function loadActiveChart() {
  const seq = ++historyReqSeq;
  try {
    if (activeChartKey === IHSG_TAB_KEY) {
      const ihsg = await api.get(`/api/savings/ihsg?range=${encodeURIComponent(activeChartRange)}`);
      if (seq !== historyReqSeq) return;
      renderIhsgTile(ihsg);
      if (ihsg.offline || !ihsg.stats) {
        drawChartCanvas({
          title: 'IHSG (IDX Composite)',
          valueText: 'Offline',
          subText: '^JKSE',
          changeText: 'Market feed unreachable',
          isNegative: null,
          points: [],
          range: activeChartRange,
          priceKind: 'index',
        });
        return;
      }
      const ptsSign = ihsg.stats.changePoints > 0 ? '+' : '';
      drawChartCanvas({
        title: `${ihsg.name} (^JKSE)`,
        valueText: navFmt.format(ihsg.price),
        subText: ihsg.marketDate ? formatDate(ihsg.marketDate) : '^JKSE',
        changeText: `${ptsSign}${navFmt.format(ihsg.stats.changePoints)} pts (${formatSignedPct(ihsg.stats.changeNavPct)}) · ${activeChartRange.toUpperCase()}`,
        isNegative: ihsg.stats.changePoints < 0 ? true : ihsg.stats.changePoints > 0 ? false : null,
        points: ihsg.points,
        range: activeChartRange,
        priceKind: 'index',
      });
      return;
    }

    const data = await api.get(
      `/api/savings/${encodeURIComponent(activeChartKey)}/history?range=${encodeURIComponent(activeChartRange)}`,
    );
    if (seq !== historyReqSeq) return;
    const { holding, stats, points, range } = data;
    const isStock = holding.assetKind === 'idx_stock';
    const isCrypto = holding.assetKind === 'crypto';
    const usdSuffix = isCrypto && holding.lastPriceUsd ? ` (${formatUsd(holding.lastPriceUsd)})` : '';
    const priceDisplay = isStock
      ? `Rp ${stockPriceFmt.format(holding.lastNav)}/lbr`
      : isCrypto
        ? `Rp ${stockPriceFmt.format(holding.lastNav)}${usdSuffix}`
        : `NAB Rp ${navFmt.format(holding.lastNav)}`;
    const diffVal = stats.changeNav ?? stats.endNav - stats.startNav;
    const diffSign = diffVal > 0 ? '+' : diffVal < 0 ? '-' : '';
    const diffFormatted =
      isStock || isCrypto
        ? `${diffSign}Rp ${stockPriceFmt.format(Math.abs(diffVal))}`
        : `${diffSign}Rp ${navFmt.format(Math.abs(diffVal))}`;

    drawChartCanvas({
      title: `${holding.name} (${holding.fundId})`,
      valueText: priceDisplay,
      subText: `${formatHoldingUnits(holding)} · Value ${formatRupiah(holding.currentValueIdr)}`,
      changeText: `${diffFormatted} (${formatSignedPct(stats.changeNavPct)}) · ${range.toUpperCase()}`,
      isNegative: diffVal < 0 ? true : diffVal > 0 ? false : null,
      points,
      range,
      priceKind: isStock ? 'idx_stock' : isCrypto ? 'crypto' : 'reksadana',
    });
  } catch (err) {
    if (seq !== historyReqSeq) return;
    showToast(err.message || 'Could not load chart', 'warning');
  }
}

function renderIhsgTile(ihsg) {
  const priceEl = document.getElementById('sstat-ihsg-price');
  const capEl = document.getElementById('sstat-ihsg-caption');
  if (!ihsg || ihsg.offline || !ihsg.price) {
    priceEl.textContent = '—';
    capEl.textContent = 'IHSG feed offline';
    return;
  }
  priceEl.textContent = navFmt.format(ihsg.price);
  capEl.className = `stat-caption ${ihsg.dayChangePct > 0 ? 'text-success' : ihsg.dayChangePct < 0 ? 'text-danger' : ''}`.trim();
  capEl.textContent = `${formatSignedPct(ihsg.dayChangePct)} today · Click for chart`;
}

function renderChartTabs() {
  const tabsWrap = document.getElementById('chart-holding-tabs');
  const carouselControls = document.getElementById('chart-carousel-controls');
  tabsWrap.replaceChildren();

  const keys = getChartKeys();
  if (!keys.includes(activeChartKey)) {
    activeChartKey = keys[0];
  }

  for (const h of currentHoldings) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-option';
    btn.setAttribute('role', 'tab');
    btn.dataset.key = String(h.id);
    btn.textContent =
      h.assetKind === 'idx_stock'
        ? h.fundId.replace(/\.JK$/, '')
        : h.assetKind === 'crypto'
          ? cryptoTicker(h.fundId)
          : h.name;
    btn.addEventListener('click', () => selectChartKey(String(h.id)));
    tabsWrap.appendChild(btn);
  }

  const ihsgBtn = document.createElement('button');
  ihsgBtn.type = 'button';
  ihsgBtn.className = 'chip-option';
  ihsgBtn.setAttribute('role', 'tab');
  ihsgBtn.dataset.key = IHSG_TAB_KEY;
  ihsgBtn.textContent = 'IHSG (^JKSE)';
  ihsgBtn.addEventListener('click', () => selectChartKey(IHSG_TAB_KEY));
  tabsWrap.appendChild(ihsgBtn);

  carouselControls.hidden = keys.length < 2;
  syncSelectedUi();
  loadActiveChart();
}

function setPanelMode(mode) {
  const isDeposit = mode === 'deposit';
  document.getElementById('tab-mode-deposit').setAttribute('aria-checked', String(isDeposit));
  document.getElementById('tab-mode-exact').setAttribute('aria-checked', String(!isDeposit));
  document.getElementById('deposit-form').hidden = !isDeposit;
  document.getElementById('fund-form').hidden = isDeposit;
}

function syncDepositFieldsForKind(assetKind) {
  const isStock = assetKind === 'idx_stock';
  const isCrypto = assetKind === 'crypto';
  const lotsField = document.getElementById('deposit-lots-field');
  const lotsLabel = document.getElementById('deposit-lots-label');
  const lotsInput = document.getElementById('input-deposit-lots');
  lotsField.hidden = !isStock && !isCrypto;
  if (isCrypto) {
    lotsLabel.textContent = 'Coin Quantity (optional, auto-calc from Rp)';
    lotsInput.placeholder = 'e.g. 0.005';
    document.getElementById('deposit-amount-label').textContent = 'Saving Amount / Modal (IDR)';
  } else if (isStock) {
    lotsLabel.textContent = 'Lots Bought (1 lot = 100 lbr)';
    lotsInput.placeholder = 'e.g. 2';
    document.getElementById('deposit-amount-label').textContent =
      'Total Cost / Modal (IDR, auto-filled from lots)';
  } else {
    document.getElementById('deposit-amount-label').textContent = 'Saving Amount (IDR)';
  }
}

function renderDepositChips(preferredFundId = null) {
  const chipsWrap = document.getElementById('deposit-holding-chips');
  const newWrap = document.getElementById('deposit-new-search-wrap');
  const searchInput = document.getElementById('deposit-fund-search');
  chipsWrap.replaceChildren();

  const selectExisting = (h) => {
    depositTarget = {
      assetKind: h.assetKind,
      fundId: h.fundId,
      name: h.name,
      nav: h.lastNav,
      priceUsd: h.lastPriceUsd || null,
      navDate: h.navDate,
      existingUnits: h.units,
    };
    newWrap.hidden = true;
    syncDepositFieldsForKind(h.assetKind);
    for (const c of chipsWrap.children) {
      c.setAttribute('aria-checked', String(c.dataset.code === h.fundId));
    }
    updateDepositPreview();
  };

  const selectNewMode = (kind) => {
    depositNewKind = kind;
    depositTarget = null;
    newWrap.hidden = false;
    searchInput.value = '';
    document.getElementById('deposit-search-results').replaceChildren();
    document.getElementById('deposit-search-label').textContent =
      kind === 'idx_stock'
        ? 'Search Saham IDX / IHSG (Ticker or Company)'
        : kind === 'crypto'
          ? 'Search Crypto (Ticker or Coin Name)'
          : 'Search New Reksa Dana (Bibit / OJK)';
    searchInput.placeholder =
      kind === 'idx_stock'
        ? 'Type e.g. BBCA, BMRI, TLKM, Bank Central Asia...'
        : kind === 'crypto'
          ? 'Type e.g. BTC, ETH, SOL, Bitcoin...'
          : 'Type e.g. Sucorinvest, Majoris...';
    document.getElementById('deposit-selected-new-meta').textContent =
      'Search and click an asset above';
    syncDepositFieldsForKind(kind);
    const targetCode =
      kind === 'idx_stock'
        ? '__NEW_STOCK__'
        : kind === 'crypto'
          ? '__NEW_CRYPTO__'
          : '__NEW_FUND__';
    for (const c of chipsWrap.children) {
      c.setAttribute('aria-checked', String(c.dataset.code === targetCode));
    }
    updateDepositPreview();
    searchInput.focus();
  };

  for (const h of currentHoldings) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-option';
    btn.setAttribute('role', 'radio');
    btn.dataset.code = h.fundId;
    const priceTxt = formatPriceByKind(h.assetKind, h.lastNav);
    btn.textContent =
      h.assetKind === 'idx_stock'
        ? `${h.fundId.replace(/\.JK$/, '')} (${priceTxt}/lbr)`
        : h.assetKind === 'crypto'
          ? `${cryptoTicker(h.fundId)} (${h.lastPriceUsd ? formatUsd(h.lastPriceUsd) : priceTxt})`
          : `${h.name} (NAB ${priceTxt})`;
    btn.addEventListener('click', () => selectExisting(h));
    chipsWrap.appendChild(btn);
  }

  const newFundBtn = document.createElement('button');
  newFundBtn.type = 'button';
  newFundBtn.className = 'chip-option';
  newFundBtn.setAttribute('role', 'radio');
  newFundBtn.dataset.code = '__NEW_FUND__';
  newFundBtn.textContent = '+ New Reksa Dana';
  newFundBtn.addEventListener('click', () => selectNewMode('reksadana'));
  chipsWrap.appendChild(newFundBtn);

  const newStockBtn = document.createElement('button');
  newStockBtn.type = 'button';
  newStockBtn.className = 'chip-option';
  newStockBtn.setAttribute('role', 'radio');
  newStockBtn.dataset.code = '__NEW_STOCK__';
  newStockBtn.textContent = '+ New Saham IDX';
  newStockBtn.addEventListener('click', () => selectNewMode('idx_stock'));
  chipsWrap.appendChild(newStockBtn);

  const newCryptoBtn = document.createElement('button');
  newCryptoBtn.type = 'button';
  newCryptoBtn.className = 'chip-option';
  newCryptoBtn.setAttribute('role', 'radio');
  newCryptoBtn.dataset.code = '__NEW_CRYPTO__';
  newCryptoBtn.textContent = '+ New Crypto';
  newCryptoBtn.addEventListener('click', () => selectNewMode('crypto'));
  chipsWrap.appendChild(newCryptoBtn);

  const initial =
    (preferredFundId && currentHoldings.find((h) => h.fundId === preferredFundId)) ||
    currentHoldings.find((h) => String(h.id) === activeChartKey) ||
    currentHoldings[0] ||
    null;

  if (initial) {
    selectExisting(initial);
  } else {
    selectNewMode('reksadana');
  }
}

function updateDepositPreview() {
  const preview = document.getElementById('deposit-live-preview');
  const amount = parseRupiahInput(document.getElementById('input-deposit-amount').value);
  const lotsVal = parseUnitsInput(document.getElementById('input-deposit-lots').value);

  if (!depositTarget || !depositTarget.nav) {
    preview.textContent = 'Select an existing holding or search a new Reksa Dana / IDX stock / Crypto first.';
    return;
  }

  if (depositTarget.assetKind === 'idx_stock') {
    const lotPrice = Math.round(depositTarget.nav * IDX_LOT_SHARES);
    const lots = Number.isFinite(lotsVal) && lotsVal > 0 ? lotsVal : amount > 0 ? amount / lotPrice : 0;
    if (lots <= 0) {
      preview.textContent = `Market: Rp ${stockPriceFmt.format(depositTarget.nav)}/lbr (${formatRupiah(lotPrice)}/lot) — enter lots or Rp amount.`;
      return;
    }
    const cost = amount > 0 ? amount : Math.round(lots * lotPrice);
    const totalLots = (depositTarget.existingUnits || 0) + lots;
    const totalValue = Math.round(totalLots * IDX_LOT_SHARES * depositTarget.nav);
    preview.textContent = `+${lotFmt.format(lots)} lot (${formatRupiah(cost)}) → Total ${lotFmt.format(totalLots)} lot (${formatRupiah(totalValue)})`;
    return;
  }

  if (depositTarget.assetKind === 'crypto') {
    const ticker = cryptoTicker(depositTarget.fundId);
    const qty = Number.isFinite(lotsVal) && lotsVal > 0 ? lotsVal : amount > 0 ? amount / depositTarget.nav : 0;
    const usdPart = depositTarget.priceUsd ? ` (${formatUsd(depositTarget.priceUsd)})` : '';
    if (qty <= 0) {
      preview.textContent = `Market: Rp ${stockPriceFmt.format(depositTarget.nav)}${usdPart} — enter Rp amount or ${ticker} qty.`;
      return;
    }
    const cost = amount > 0 ? amount : Math.round(qty * depositTarget.nav);
    const totalQty = (depositTarget.existingUnits || 0) + qty;
    const totalValue = Math.round(totalQty * depositTarget.nav);
    preview.textContent = `+${cryptoQtyFmt.format(qty)} ${ticker} (${formatRupiah(cost)}) → Total ${cryptoQtyFmt.format(totalQty)} ${ticker} (${formatRupiah(totalValue)})`;
    return;
  }

  if (!amount || amount <= 0) {
    preview.textContent = `Market NAB: Rp ${navFmt.format(depositTarget.nav)}${depositTarget.navDate ? ` (${formatDate(depositTarget.navDate)})` : ''} — enter an amount to calculate units.`;
    return;
  }

  const addedUnits = amount / depositTarget.nav;
  const totalUnits = (depositTarget.existingUnits || 0) + addedUnits;
  const totalValue = Math.round(totalUnits * depositTarget.nav);
  preview.textContent = `+${unitFmt.format(addedUnits)} units @ NAB ${navFmt.format(depositTarget.nav)} → Total ${unitFmt.format(totalUnits)} units (${formatRupiah(totalValue)})`;
}

function openDepositPanel(preferredFundId = null) {
  const card = document.getElementById('deposit-card');
  document.getElementById('err-deposit-amount').textContent = '';
  document.getElementById('input-deposit-amount').value = '';
  document.getElementById('input-deposit-lots').value = '';
  document.getElementById('deposit-fund-search').value = '';
  document.getElementById('deposit-search-results').replaceChildren();

  setPanelMode('deposit');
  renderDepositChips(preferredFundId);
  card.hidden = false;
  if (depositTarget) {
    (depositTarget.assetKind === 'idx_stock'
      ? document.getElementById('input-deposit-lots')
      : document.getElementById('input-deposit-amount')
    ).focus();
  }
}

function syncExactFormLabels() {
  const isStock = exactAssetKind === 'idx_stock';
  const isCrypto = exactAssetKind === 'crypto';
  for (const btn of document.querySelectorAll('[data-exact-kind]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.exactKind === exactAssetKind));
  }
  document.getElementById('exact-search-label').textContent = isStock
    ? 'Search Saham IDX / IHSG'
    : isCrypto
      ? 'Search Crypto'
      : 'Search Reksa Dana (Bibit / OJK)';
  document.getElementById('input-fund-search').placeholder = isStock
    ? 'Type e.g. BBCA, BBRI, Telkom...'
    : isCrypto
      ? 'Type e.g. BTC, ETH, SOL, Bitcoin...'
      : 'Type e.g. Majoris Pasar Uang Syariah...';
  document.getElementById('exact-code-label').textContent = isStock
    ? 'IDX Ticker'
    : isCrypto
      ? 'Crypto Ticker'
      : 'Fund Code';
  document.getElementById('input-fund-id').placeholder = isStock
    ? 'e.g. BBCA.JK'
    : isCrypto
      ? 'e.g. BTC-USD'
      : 'e.g. RD832';
  document.getElementById('exact-units-label').textContent = isStock
    ? 'Exact Jumlah Lot (1 lot = 100 lbr)'
    : isCrypto
      ? 'Exact Coin Quantity'
      : 'Exact Jumlah Unit';
  document.getElementById('input-fund-units').placeholder = isStock
    ? 'e.g. 10'
    : isCrypto
      ? '0.00500000'
      : '6,675.4240';
}

function updateExactPreview() {
  const preview = document.getElementById('fund-live-preview');
  const units = parseUnitsInput(document.getElementById('input-fund-units').value);
  const invested = parseRupiahInput(document.getElementById('input-fund-invested').value);
  const nav = selectedApiNav || (editingHolding ? editingHolding.lastNav : null);

  if (!Number.isFinite(units) || units <= 0 || !nav) {
    preview.textContent = 'Select an asset and enter units/lots + modal to preview value.';
    return;
  }
  const mult = exactAssetKind === 'idx_stock' ? IDX_LOT_SHARES : 1;
  const value = Math.round(units * mult * nav);
  const gain = value - invested;
  const pct = invested > 0 ? ((gain / invested) * 100).toFixed(2) : '0.00';
  preview.textContent = `Value @ ${formatPriceByKind(exactAssetKind, nav)}: ${formatRupiah(value)} (${formatSignedRupiah(gain)} / ${gain >= 0 ? '+' : ''}${pct}%)`;
}

function openExactPanel(existing = null) {
  editingHolding = existing;
  exactAssetKind = existing ? existing.assetKind : 'reksadana';
  selectedApiNav = existing ? existing.lastNav : null;

  const card = document.getElementById('deposit-card');
  const kindWrap = document.getElementById('exact-kind-wrap');
  const searchWrap = document.getElementById('fund-search-wrap');
  const fundIdInput = document.getElementById('input-fund-id');
  const unitsInput = document.getElementById('input-fund-units');
  const investedInput = document.getElementById('input-fund-invested');
  const meta = document.getElementById('selected-fund-meta');

  for (const el of card.querySelectorAll('.field-error')) el.textContent = '';
  document.getElementById('fund-search-results').replaceChildren();
  document.getElementById('input-fund-search').value = '';
  syncExactFormLabels();

  if (existing) {
    kindWrap.hidden = true;
    searchWrap.hidden = true;
    fundIdInput.value = existing.fundId;
    fundIdInput.disabled = true;
    unitsInput.value =
      existing.assetKind === 'idx_stock' || existing.assetKind === 'crypto'
        ? String(existing.units)
        : unitFmt.format(existing.units);
    investedInput.value = existing.investedIdr > 0 ? formatDigits(existing.investedIdr) : '0';
    meta.textContent = `${existing.name} · ${formatPriceByKind(existing.assetKind, existing.lastNav)}`;
  } else {
    kindWrap.hidden = false;
    searchWrap.hidden = false;
    fundIdInput.value = '';
    fundIdInput.disabled = false;
    unitsInput.value = '';
    investedInput.value = '';
    meta.textContent = 'Search above or enter code/ticker';
  }

  setPanelMode('exact');
  updateExactPreview();
  card.hidden = false;
  (existing ? unitsInput : document.getElementById('input-fund-search')).focus();
}

function closePanel() {
  editingHolding = null;
  selectedApiNav = null;
  document.getElementById('deposit-card').hidden = true;
}

function renderSummary(data) {
  const { totals, holdings } = data;
  currentHoldings = holdings || [];

  document.getElementById('sstat-total-value').textContent = formatRupiah(totals.totalValueIdr);
  document.getElementById('sstat-count-caption').textContent =
    `${totals.holdingCount} ${totals.holdingCount === 1 ? 'holding' : 'holdings'} tracked`;
  document.getElementById('sstat-invested').textContent = formatRupiah(totals.totalInvestedIdr);

  const gainEl = document.getElementById('sstat-gain');
  const pctEl = document.getElementById('sstat-gain-pct');
  gainEl.className = 'stat-value';
  gainEl.textContent = formatSignedRupiah(totals.totalGainIdr);
  if (totals.totalGainIdr > 0) gainEl.classList.add('text-success');
  else if (totals.totalGainIdr < 0) gainEl.classList.add('text-danger');
  pctEl.textContent = `${formatSignedPct(totals.totalGainPct)} return on modal`;

  const wrap = document.getElementById('savings-table-wrap');
  wrap.replaceChildren();

  if (currentHoldings.length === 0) {
    renderChartTabs();
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const txt = document.createElement('div');
    txt.textContent = 'No Pasar Uang or IDX stock holdings added yet.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = '+ Add saving';
    btn.addEventListener('click', () => openDepositPanel(null));
    empty.append(txt, btn);
    wrap.appendChild(empty);
    return;
  }

  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Holding</th>
        <th class="col-num">Units / Lots</th>
        <th class="col-num">Avg Buy</th>
        <th class="col-num">Market Price</th>
        <th class="col-amount">Modal</th>
        <th class="col-amount">Current Value</th>
        <th class="col-amount">Gain</th>
        <th class="col-actions">Actions</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const h of currentHoldings) {
    const tr = document.createElement('tr');
    tr.className = 'row-selectable';
    tr.dataset.holdingId = String(h.id);
    tr.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectChartKey(String(h.id), { scroll: true });
    });

    const tdName = document.createElement('td');
    const nameStrong = document.createElement('div');
    nameStrong.textContent = h.name;
    const subMeta = document.createElement('div');
    subMeta.className = 'muted small tabular';
    subMeta.textContent = `${h.fundId} · ${h.fundType}${h.sharia ? ' (Syariah)' : ''}${h.return1yPct !== null ? ` · 1Y ${formatSignedPct(h.return1yPct)}` : ''}`;
    tdName.append(nameStrong, subMeta);

    const tdUnits = document.createElement('td');
    tdUnits.className = 'col-num';
    tdUnits.textContent = formatHoldingUnits(h);

    const tdAvgNav = document.createElement('td');
    tdAvgNav.className = 'col-num muted';
    tdAvgNav.textContent = formatPriceByKind(h.assetKind, h.avgBuyNav);

    const tdNav = document.createElement('td');
    tdNav.className = 'col-num';
    if (h.assetKind === 'crypto' && h.lastPriceUsd) {
      const idrLine = document.createElement('div');
      idrLine.textContent = formatPriceByKind(h.assetKind, h.lastNav);
      const usdLine = document.createElement('div');
      usdLine.className = 'muted small tabular';
      usdLine.textContent = formatUsd(h.lastPriceUsd);
      tdNav.append(idrLine, usdLine);
    } else {
      tdNav.textContent = formatPriceByKind(h.assetKind, h.lastNav);
    }
    if (h.navDate) tdNav.title = `Date: ${formatDate(h.navDate)}`;

    const tdModal = document.createElement('td');
    tdModal.className = 'col-amount muted';
    tdModal.textContent = formatRupiah(h.investedIdr);

    const tdVal = document.createElement('td');
    tdVal.className = 'col-amount';
    tdVal.textContent = formatRupiah(h.currentValueIdr);

    const tdGain = document.createElement('td');
    tdGain.className = `col-amount ${h.gainIdr > 0 ? 'text-success' : h.gainIdr < 0 ? 'text-danger' : ''}`.trim();
    tdGain.textContent = `${formatSignedRupiah(h.gainIdr)} (${formatSignedPct(h.gainPct)})`;

    const tdActions = document.createElement('td');
    tdActions.className = 'col-actions';

    const topupBtn = document.createElement('button');
    topupBtn.type = 'button';
    topupBtn.className = 'btn btn-ghost';
    topupBtn.textContent = '+ Save';
    topupBtn.title = `Add to ${h.name}`;
    topupBtn.addEventListener('click', () => openDepositPanel(h.fundId));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => openExactPanel(h));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost';
    delBtn.textContent = 'Del';
    delBtn.addEventListener('click', async () => {
      if (!window.confirm(`Remove ${h.name} from portfolio?`)) return;
      try {
        const next = await api.del(`/api/savings/${h.id}`);
        renderSummary(next);
        showToast('Holding removed', 'success');
      } catch (err) {
        showToast(err.message || 'Could not remove holding', 'error');
      }
    });

    tdActions.append(topupBtn, editBtn, delBtn);
    tr.append(tdName, tdUnits, tdAvgNav, tdNav, tdModal, tdVal, tdGain, tdActions);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
  renderChartTabs();
}

async function runAssetSearch(assetKind, q, resultsEl, onPick) {
  resultsEl.replaceChildren();
  if (!q || q.length < 2) return;

  try {
    const items =
      assetKind === 'idx_stock'
        ? (await api.get(`/api/savings/stocks?q=${encodeURIComponent(q)}`)).stocks
        : assetKind === 'crypto'
          ? (await api.get(`/api/savings/crypto?q=${encodeURIComponent(q)}`)).crypto
          : (await api.get(`/api/savings/funds?q=${encodeURIComponent(q)}`)).funds;

    for (const f of (items || []).slice(0, 10)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fund-option';
      btn.setAttribute('role', 'option');

      const left = document.createElement('span');
      left.textContent =
        assetKind === 'idx_stock' || assetKind === 'crypto'
          ? `${f.ticker} · ${f.name}`
          : `${f.name}${f.sharia ? ' (Syariah)' : ''}`;

      const right = document.createElement('span');
      right.className = 'muted small tabular';
      right.textContent =
        assetKind === 'idx_stock'
          ? `Rp ${stockPriceFmt.format(f.nav)}/lbr (${formatRupiah(f.lotPriceIdr)}/lot)`
          : assetKind === 'crypto'
            ? `Rp ${stockPriceFmt.format(f.nav)} (${formatUsd(f.priceUsd)})`
            : `${f.id} · ${f.type} · NAB ${navFmt.format(f.nav)}`;

      btn.append(left, right);
      btn.addEventListener('click', () => {
        resultsEl.replaceChildren();
        onPick(f);
      });
      resultsEl.appendChild(btn);
    }
  } catch (err) {
    showToast(err.message || 'Could not search market catalog', 'warning');
  }
}

async function loadSavings() {
  const errEl = document.getElementById('savings-error');
  errEl.hidden = true;
  try {
    const [data, ihsg] = await Promise.all([
      api.get('/api/savings'),
      api.get('/api/savings/ihsg?range=3m').catch(() => null),
    ]);
    if (ihsg) renderIhsgTile(ihsg);
    renderSummary(data);
  } catch (err) {
    errEl.textContent = err.message || 'Could not load savings';
    errEl.hidden = false;
  }
}

function wireChartGestures() {
  const chartCard = document.getElementById('holding-chart-card');
  const ihsgTile = document.getElementById('ihsg-stat-tile');

  ihsgTile.style.cursor = 'pointer';
  ihsgTile.addEventListener('click', () => selectChartKey(IHSG_TAB_KEY, { scroll: true }));
  ihsgTile.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectChartKey(IHSG_TAB_KEY, { scroll: true });
    }
  });

  document.getElementById('btn-chart-prev').addEventListener('click', () => stepChart(-1));
  document.getElementById('btn-chart-next').addEventListener('click', () => stepChart(1));

  for (const btn of document.querySelectorAll('#chart-range-chips [data-range]')) {
    btn.addEventListener('click', () => {
      activeChartRange = btn.dataset.range;
      for (const b of document.querySelectorAll('#chart-range-chips [data-range]')) {
        b.setAttribute('aria-checked', String(b === btn));
      }
      loadActiveChart();
    });
  }

  chartCard.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepChart(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepChart(1);
    }
  });

  let touchStartX = null;
  let touchStartY = null;
  chartCard.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true },
  );

  chartCard.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;
      if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepChart(dx < 0 ? 1 : -1);
      }
    },
    { passive: true },
  );

  window.addEventListener('themechange', () => {
    if (lastChartRenderArgs) drawChartCanvas(lastChartRenderArgs);
  });
}

function wireEvents() {
  wireChartGestures();

  const depositAmountInput = document.getElementById('input-deposit-amount');
  const depositLotsInput = document.getElementById('input-deposit-lots');
  const investedInput = document.getElementById('input-fund-invested');
  const unitsInput = document.getElementById('input-fund-units');

  depositLotsInput.addEventListener('input', () => {
    const qty = parseUnitsInput(depositLotsInput.value);
    if (depositTarget?.assetKind === 'idx_stock' && Number.isFinite(qty) && qty > 0) {
      const estCost = Math.round(qty * IDX_LOT_SHARES * depositTarget.nav);
      depositAmountInput.value = formatDigits(estCost);
    } else if (depositTarget?.assetKind === 'crypto' && Number.isFinite(qty) && qty > 0) {
      const estCost = Math.round(qty * depositTarget.nav);
      depositAmountInput.value = formatDigits(estCost);
    }
    updateDepositPreview();
  });

  depositAmountInput.addEventListener('input', () => {
    depositAmountInput.value = formatDigits(depositAmountInput.value);
    updateDepositPreview();
  });

  investedInput.addEventListener('input', () => {
    const raw = investedInput.value.replace(/\D+/g, '');
    investedInput.value = !raw ? '' : /^0+$/.test(raw) ? '0' : formatDigits(raw);
    updateExactPreview();
  });
  unitsInput.addEventListener('input', updateExactPreview);

  for (const btn of document.querySelectorAll('[data-exact-kind]')) {
    btn.addEventListener('click', () => {
      exactAssetKind = btn.dataset.exactKind;
      selectedApiNav = null;
      document.getElementById('input-fund-id').value = '';
      document.getElementById('fund-search-results').replaceChildren();
      document.getElementById('selected-fund-meta').textContent = 'Search above or enter code';
      syncExactFormLabels();
      updateExactPreview();
    });
  }

  document.getElementById('btn-open-deposit').addEventListener('click', () => {
    const card = document.getElementById('deposit-card');
    if (card.hidden) openDepositPanel(null);
    else closePanel();
  });
  document.getElementById('btn-close-panel').addEventListener('click', closePanel);

  document.getElementById('tab-mode-deposit').addEventListener('click', () => {
    openDepositPanel(editingHolding ? editingHolding.fundId : null);
  });
  document.getElementById('tab-mode-exact').addEventListener('click', () => {
    openExactPanel(null);
  });

  document.getElementById('deposit-fund-search').addEventListener('input', (e) => {
    clearTimeout(depositSearchTimer);
    const val = e.target.value.trim();
    const resultsEl = document.getElementById('deposit-search-results');
    depositSearchTimer = setTimeout(() => {
      runAssetSearch(depositNewKind, val, resultsEl, (f) => {
        const existing = currentHoldings.find((h) => h.fundId === f.id);
        depositTarget = {
          assetKind: depositNewKind,
          fundId: f.id,
          name: f.name,
          nav: f.nav,
          priceUsd: f.priceUsd || null,
          navDate: f.navDate,
          existingUnits: existing ? existing.units : 0,
        };
        document.getElementById('deposit-selected-new-meta').textContent =
          depositNewKind === 'idx_stock'
            ? `Selected: ${f.name} (${f.id}) · Rp ${stockPriceFmt.format(f.nav)}/lbr (${formatRupiah(f.lotPriceIdr)}/lot)`
            : depositNewKind === 'crypto'
              ? `Selected: ${f.name} (${f.id}) · Rp ${stockPriceFmt.format(f.nav)} (${formatUsd(f.priceUsd)})`
              : `Selected: ${f.name} (${f.id}) · Market NAB ${navFmt.format(f.nav)}`;
        if (depositNewKind === 'idx_stock') {
          const lots = parseUnitsInput(depositLotsInput.value);
          if (Number.isFinite(lots) && lots > 0) {
            depositAmountInput.value = formatDigits(Math.round(lots * f.lotPriceIdr));
          }
          depositLotsInput.focus();
        } else {
          depositAmountInput.focus();
        }
        updateDepositPreview();
      });
    }, 220);
  });

  document.getElementById('input-fund-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const val = e.target.value.trim();
    const resultsEl = document.getElementById('fund-search-results');
    searchTimer = setTimeout(() => {
      runAssetSearch(exactAssetKind, val, resultsEl, (f) => {
        selectedApiNav = f.nav;
        document.getElementById('input-fund-id').value = f.id;
        document.getElementById('selected-fund-meta').textContent =
          exactAssetKind === 'idx_stock'
            ? `${f.name} · Rp ${stockPriceFmt.format(f.nav)}/lbr`
            : exactAssetKind === 'crypto'
              ? `${f.name} · Rp ${stockPriceFmt.format(f.nav)} (${formatUsd(f.priceUsd)})`
              : `${f.name} · NAB ${navFmt.format(f.nav)}`;
        updateExactPreview();
        unitsInput.focus();
      });
    }, 220);
  });

  document.getElementById('deposit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('err-deposit-amount');
    errEl.textContent = '';

    if (!depositTarget || !depositTarget.fundId) {
      errEl.textContent = 'Select an existing holding or search a new Reksa Dana / IDX stock';
      return;
    }

    const amountIdr = parseRupiahInput(depositAmountInput.value);
    const lotsVal = parseUnitsInput(depositLotsInput.value);
    const isStock = depositTarget.assetKind === 'idx_stock';
    const isCrypto = depositTarget.assetKind === 'crypto';
    const units = (isStock || isCrypto) && Number.isFinite(lotsVal) && lotsVal > 0 ? lotsVal : undefined;

    if (!units && (!amountIdr || amountIdr <= 0)) {
      errEl.textContent = isStock
        ? 'Enter number of lots or Rupiah cost'
        : isCrypto
          ? 'Enter Rupiah amount or coin quantity'
          : 'Enter a saving amount > Rp 0';
      return;
    }

    const btn = document.getElementById('btn-submit-deposit');
    btn.disabled = true;
    try {
      const payload = {
        assetKind: depositTarget.assetKind,
        fundId: depositTarget.fundId,
      };
      if (amountIdr > 0) payload.amountIdr = amountIdr;
      if (units) payload.units = units;

      const res = await api.post('/api/savings/deposit', payload);
      const targetHolding = res.holdings.find((h) => h.fundId === res.deposit.fundId);
      if (targetHolding) activeChartKey = String(targetHolding.id);
      renderSummary(res);
      closePanel();
      const addedTxt =
        res.deposit.unitLabel === 'lot'
          ? `${lotFmt.format(res.deposit.addedUnits)} lot`
          : res.deposit.unitLabel === 'coin'
            ? `${cryptoQtyFmt.format(res.deposit.addedUnits)} ${cryptoTicker(res.deposit.fundId)}`
            : `${unitFmt.format(res.deposit.addedUnits)} units`;
      showToast(`Added ${formatRupiah(res.deposit.amountIdr)} (+${addedTxt})`, 'success');
    } catch (err) {
      errEl.textContent = err.message || 'Could not add saving';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-sync-nav').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Syncing...';
    try {
      const [res, ihsg] = await Promise.all([
        api.post('/api/savings/sync', {}),
        api.get(`/api/savings/ihsg?range=${encodeURIComponent(activeChartRange)}`).catch(() => null),
      ]);
      if (ihsg) renderIhsgTile(ihsg);
      renderSummary(res);
      if (res.synced) {
        showToast(`Synced latest prices (${res.updatedCount} updated)`, 'success');
      } else {
        showToast(res.error || 'Upstream unreachable, showing cached prices', 'warning');
      }
    } catch (err) {
      showToast(err.message || 'Sync failed', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sync prices';
    }
  });

  document.getElementById('btn-send-discord').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Sending...';
    try {
      const res = await api.post('/api/savings/notify', {});
      if (res.report) renderSummary(res.report);
      showToast(
        `Sent to Discord (${formatSignedRupiah(res.report?.totals?.totalDayGainIdr || 0)} today)`,
        'success',
      );
    } catch (err) {
      showToast(err.message || 'Could not send Discord report', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send report';
    }
  });

  document.getElementById('fund-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    for (const el of e.currentTarget.querySelectorAll('.field-error')) el.textContent = '';

    const fundId = document.getElementById('input-fund-id').value.trim().toUpperCase();
    const units = parseUnitsInput(unitsInput.value);
    const investedIdr = parseRupiahInput(investedInput.value);

    let hasErr = false;
    if (!fundId) {
      document.getElementById('err-fundId').textContent = 'Select or enter a code/ticker';
      hasErr = true;
    }
    if (!Number.isFinite(units) || units <= 0) {
      document.getElementById('err-units').textContent = 'Enter a valid amount > 0';
      hasErr = true;
    }
    if (investedIdr < 0) {
      document.getElementById('err-investedIdr').textContent = 'Enter a valid modal amount';
      hasErr = true;
    }
    if (hasErr) return;

    const btn = document.getElementById('btn-save-fund');
    btn.disabled = true;
    try {
      const summary = editingHolding
        ? await api.put(`/api/savings/${editingHolding.id}`, { units, investedIdr })
        : await api.post('/api/savings', {
            assetKind: exactAssetKind,
            fundId,
            units,
            investedIdr,
          });
      const expectedCode =
        exactAssetKind === 'idx_stock' && !fundId.endsWith('.JK')
          ? `${fundId}.JK`
          : exactAssetKind === 'crypto' && !fundId.endsWith('-USD')
            ? `${fundId.replace(/-IDR$/i, '')}-USD`
            : fundId;
      const saved = summary.holdings.find((h) => h.fundId === expectedCode);
      if (saved) activeChartKey = String(saved.id);
      renderSummary(summary);
      closePanel();
      showToast(editingHolding ? 'Holding updated' : 'Holding saved', 'success');
    } catch (err) {
      if (err.fields) {
        for (const [k, msg] of Object.entries(err.fields)) {
          const el = document.getElementById(`err-${k}`);
          if (el) el.textContent = msg;
        }
      } else {
        showToast(err.message || 'Could not save holding', 'error');
      }
    } finally {
      btn.disabled = false;
    }
  });
}

initShell();
wireEvents();
loadSavings();
subscribeLiveUpdates(['savings', 'workspace'], () => loadSavings(), {
  isBusy: () => !document.getElementById('deposit-card')?.hidden,
});
