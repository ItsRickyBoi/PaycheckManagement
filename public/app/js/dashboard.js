import { api } from './api.js?v=4';
import {
  formatRupiah,
  formatDate,
  createCategoryChip,
  unitFmt,
  lotFmt,
  cryptoQtyFmt,
  navFmt,
  stockPriceFmt as stockFmt,
  formatUsd,
  cryptoTicker,
} from './format.js?v=5';
import {
  initShell,
  loadShellData,
  openExpenseModal,
  confirmDeleteExpense,
  setOnExpenseSaved,
  subscribeLiveUpdates,
} from './shell.js?v=5';

let categoryChart = null;
let seriesChart = null;
let lastSummary = null;

function readThemeTokens() {
  const s = getComputedStyle(document.documentElement);
  return {
    text: s.getPropertyValue('--text').trim() || '#E6EAF0',
    muted: s.getPropertyValue('--text-muted').trim() || '#9AA6B8',
    border: s.getPropertyValue('--border').trim() || '#263042',
    surface: s.getPropertyValue('--surface').trim() || '#121821',
    surface3: s.getPropertyValue('--surface-3').trim() || '#222C3D',
    accent: s.getPropertyValue('--accent').trim() || '#4F8CFF',
  };
}

function renderCharts(summary) {
  if (typeof window.Chart === 'undefined') return;
  const tokens = readThemeTokens();
  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const catCanvas = document.getElementById('dash-category-chart');
  if (categoryChart) {
    categoryChart.destroy();
    categoryChart = null;
  }
  if (catCanvas && summary.byCategory.length > 0) {
    categoryChart = new window.Chart(catCanvas, {
      type: 'doughnut',
      data: {
        labels: summary.byCategory.map((c) => `${c.name} (${c.percentage}%)`),
        datasets: [
          {
            data: summary.byCategory.map((c) => c.total),
            backgroundColor: summary.byCategory.map((c) => c.color),
            borderColor: tokens.surface,
            borderWidth: 2,
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '68%',
        animation: reduceMotion ? false : { duration: 280 },
        plugins: {
          legend: {
            position: 'right',
            labels: {
              color: tokens.text,
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: 'circle',
              padding: 14,
              font: { size: 12 },
            },
          },
          tooltip: {
            backgroundColor: tokens.surface3,
            titleColor: tokens.text,
            bodyColor: tokens.text,
            borderColor: tokens.border,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: (ctx) => ` ${formatRupiah(ctx.raw)}`,
            },
          },
        },
      },
    });
  }

  const seriesCanvas = document.getElementById('dash-series-chart');
  if (seriesChart) {
    seriesChart.destroy();
    seriesChart = null;
  }
  if (seriesCanvas && summary.series && summary.series.points) {
    seriesChart = new window.Chart(seriesCanvas, {
      type: 'bar',
      data: {
        labels: summary.series.points.map((p) => p.label),
        datasets: [
          {
            label: 'Spent',
            data: summary.series.points.map((p) => p.total),
            backgroundColor: tokens.accent,
            borderRadius: 5,
            maxBarThickness: 28,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: reduceMotion ? false : { duration: 280 },
        scales: {
          x: {
            grid: { display: false },
            border: { color: tokens.border },
            ticks: { color: tokens.muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
          },
          y: {
            beginAtZero: true,
            border: { display: false, dash: [3, 3] },
            grid: { color: tokens.border },
            ticks: {
              color: tokens.muted,
              callback: (v) => formatRupiah(v),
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
            cornerRadius: 8,
            callbacks: {
              label: (ctx) => ` ${formatRupiah(ctx.raw)}`,
            },
          },
        },
      },
    });
  }
}

function renderBudgetPulse(budget) {
  const card = document.getElementById('dash-budget-card');
  if (!card) return;
  card.replaceChildren();

  if (!budget || !budget.configured) {
    const row = document.createElement('div');
    row.className = 'budget-cta-row';
    const text = document.createElement('span');
    text.className = 'muted small';
    text.textContent = 'No monthly salary or budget limits set yet.';
    const link = document.createElement('a');
    link.href = '/budget';
    link.className = 'btn btn-secondary';
    link.textContent = 'Set budget';
    row.append(text, link);
    card.appendChild(row);
    return;
  }

  const { income, spending, daysRemaining } = budget;
  const pct = spending.budgetUsedPct !== null ? spending.budgetUsedPct : 0;
  const clamped = Math.min(100, Math.max(0, pct));

  const header = document.createElement('div');
  header.className = 'card-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'budget-pulse-title-group';

  const h2 = document.createElement('h2');
  h2.className = 'h2';
  h2.textContent = 'Cycle Budget';

  const pill = document.createElement('span');
  pill.className = `status-pill status-${spending.paceStatus}`;
  pill.textContent =
    spending.paceStatus === 'over'
      ? 'OVER'
      : spending.paceStatus === 'warning'
        ? `${pct}%`
        : `${pct}%`;
  titleWrap.append(h2, pill);

  const manageLink = document.createElement('a');
  manageLink.href = '/budget';
  manageLink.className = 'small';
  manageLink.textContent = 'Details →';
  header.append(titleWrap, manageLink);

  const strip = document.createElement('div');
  strip.className = 'budget-strip-meta';

  const addStat = (label, value, tone = '') => {
    const item = document.createElement('div');
    item.className = 'budget-strip-item';
    const k = document.createElement('span');
    k.className = 'muted small';
    k.textContent = label;
    const v = document.createElement('strong');
    v.className = `tabular ${tone}`.trim();
    v.textContent = value;
    item.append(k, v);
    strip.appendChild(item);
  };

  addStat(
    spending.remainingBudget >= 0 ? 'Left:' : 'Over:',
    formatRupiah(Math.abs(spending.remainingBudget)),
    spending.remainingBudget < 0 ? 'text-danger' : pct >= 80 ? 'text-warning' : 'text-success',
  );
  addStat('Budget:', formatRupiah(income.effectiveBudget));
  if (daysRemaining > 0) {
    addStat('Safe/day:', formatRupiah(spending.safeDailySpend));
  }
  if (income.totalIncome > 0) {
    addStat(
      'Proj. saved:',
      `${formatRupiah(spending.projectedNetSavings)} (${spending.projectedSavingsRatePct}%)`,
      spending.projectedNetSavings < 0 ? 'text-danger' : '',
    );
  }

  const track = document.createElement('div');
  track.className = 'progress-track thick';
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuenow', String(Math.round(pct)));
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');

  const fill = document.createElement('div');
  fill.className = `progress-fill ${pct >= 100 ? 'over' : pct >= 80 ? 'warn' : ''}`.trim();
  fill.style.width = `${clamped}%`;
  track.appendChild(fill);

  card.append(header, strip, track);
}

const HOLDING_PALETTE = ['#3B82F6', '#22C55E', '#F59E0B', '#A78BFA', '#2DD4BF', '#F472B6'];

function renderSavingsPulse(savings, ihsg = null) {
  const card = document.getElementById('dash-savings-card');
  if (!card) return;
  card.replaceChildren();

  const header = document.createElement('div');
  header.className = 'card-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'budget-pulse-title-group';

  const h2 = document.createElement('h2');
  h2.className = 'h2';
  h2.textContent = 'Savings & Portfolio';
  titleWrap.appendChild(h2);

  if (ihsg && !ihsg.offline && ihsg.price) {
    const ihsgLink = document.createElement('a');
    ihsgLink.href = '/savings?holding=__IHSG__';
    ihsgLink.className = `status-pill ${ihsg.dayChangePct > 0 ? 'status-on_track' : ihsg.dayChangePct < 0 ? 'status-over' : ''}`.trim();
    const sign = ihsg.dayChangePct > 0 ? '+' : '';
    ihsgLink.textContent = `IHSG ${navFmt.format(ihsg.price)} (${sign}${ihsg.dayChangePct.toFixed(2)}%)`;
    titleWrap.appendChild(ihsgLink);
  }

  const link = document.createElement('a');
  link.href = '/savings';
  link.className = 'small';
  link.textContent = 'Charts & top-up →';
  header.append(titleWrap, link);
  card.appendChild(header);

  const holdings = savings?.holdings || [];
  if (!savings || holdings.length === 0) {
    const row = document.createElement('div');
    row.className = 'budget-cta-row';
    const text = document.createElement('span');
    text.className = 'muted small';
    text.textContent = 'Track your Pasar Uang mutual funds and IDX stocks in one live portfolio.';
    const cta = document.createElement('a');
    cta.href = '/savings';
    cta.className = 'btn btn-secondary';
    cta.textContent = '+ Add saving';
    row.append(text, cta);
    card.appendChild(row);
    return;
  }

  const strip = document.createElement('div');
  strip.className = 'budget-strip-meta';

  const addStat = (label, value, tone = '') => {
    const item = document.createElement('div');
    item.className = 'budget-strip-item';
    const k = document.createElement('span');
    k.className = 'muted small';
    k.textContent = label;
    const v = document.createElement('strong');
    v.className = `tabular ${tone}`.trim();
    v.textContent = value;
    item.append(k, v);
    strip.appendChild(item);
  };

  addStat('Total Value:', formatRupiah(savings.totalValueIdr));
  addStat('Modal:', formatRupiah(savings.totalInvestedIdr));
  const gainSign = savings.totalGainIdr > 0 ? '+' : '';
  addStat(
    'Total Gain:',
    `${gainSign}${formatRupiah(savings.totalGainIdr)} (${gainSign}${savings.totalGainPct.toFixed(2)}%)`,
    savings.totalGainIdr > 0 ? 'text-success' : savings.totalGainIdr < 0 ? 'text-danger' : '',
  );
  addStat('Holdings:', String(savings.holdingCount));
  card.appendChild(strip);

  if (savings.totalValueIdr > 0) {
    const bar = document.createElement('div');
    bar.className = 'allocation-bar';
    bar.setAttribute('aria-label', 'Portfolio allocation');

    const legend = document.createElement('div');
    legend.className = 'allocation-legend';
    legend.style.marginBottom = '12px';

    holdings.forEach((h, idx) => {
      const color = HOLDING_PALETTE[idx % HOLDING_PALETTE.length];
      if (h.allocationPct > 0) {
        const seg = document.createElement('div');
        seg.className = 'allocation-seg';
        seg.style.width = `${h.allocationPct}%`;
        seg.style.backgroundColor = color;
        seg.title = `${h.name}: ${h.allocationPct}%`;
        bar.appendChild(seg);
      }
      const leg = document.createElement('span');
      leg.className = 'legend-item';
      const dot = document.createElement('span');
      dot.className = 'chip-dot';
      dot.style.backgroundColor = color;
      const lbl = document.createElement('span');
      const shortLabel =
        h.assetKind === 'idx_stock'
          ? h.fundId.replace(/\.JK$/, '')
          : h.assetKind === 'crypto'
            ? cryptoTicker(h.fundId)
            : h.name;
      lbl.textContent = `${shortLabel} ${h.allocationPct}%`;
      leg.append(dot, lbl);
      legend.appendChild(leg);
    });

    card.append(bar, legend);
  }

  const tableWrap = document.createElement('div');
  tableWrap.className = 'table-wrap';
  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Holding</th>
        <th class="col-num">Units / Lots</th>
        <th class="col-num">Market Price</th>
        <th class="col-amount">Value</th>
        <th class="col-amount">Gain</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const h of holdings) {
    const tr = document.createElement('tr');
    tr.className = 'row-selectable';
    tr.title = 'Click to view holding chart';
    tr.addEventListener('click', () => {
      window.location.href = `/savings?holding=${encodeURIComponent(h.id)}`;
    });

    const tdName = document.createElement('td');
    const nameDiv = document.createElement('div');
    nameDiv.textContent = h.name;
    const subDiv = document.createElement('div');
    subDiv.className = 'muted small tabular';
    subDiv.textContent = `${h.fundId} · ${h.fundType}${h.sharia ? ' (Syariah)' : ''}`;
    tdName.append(nameDiv, subDiv);

    const tdUnits = document.createElement('td');
    tdUnits.className = 'col-num';
    tdUnits.textContent =
      h.assetKind === 'idx_stock'
        ? `${lotFmt.format(h.units)} lot`
        : h.assetKind === 'crypto'
          ? `${cryptoQtyFmt.format(h.units)} ${cryptoTicker(h.fundId)}`
          : `${unitFmt.format(h.units)} unit`;

    const tdPrice = document.createElement('td');
    tdPrice.className = 'col-num';
    if (h.assetKind === 'crypto') {
      const idrLine = document.createElement('div');
      idrLine.textContent = `Rp ${stockFmt.format(h.lastNav)}`;
      tdPrice.appendChild(idrLine);
      if (h.lastPriceUsd) {
        const usdLine = document.createElement('div');
        usdLine.className = 'muted small tabular';
        usdLine.textContent = formatUsd(h.lastPriceUsd);
        tdPrice.appendChild(usdLine);
      }
    } else {
      tdPrice.textContent =
        h.assetKind === 'idx_stock'
          ? `Rp ${stockFmt.format(h.lastNav)}`
          : navFmt.format(h.lastNav);
    }

    const tdVal = document.createElement('td');
    tdVal.className = 'col-amount';
    tdVal.textContent = formatRupiah(h.currentValueIdr);

    const tdGain = document.createElement('td');
    const gSign = h.gainIdr > 0 ? '+' : '';
    const pSign = h.gainPct > 0 ? '+' : '';
    tdGain.className = `col-amount ${h.gainIdr > 0 ? 'text-success' : h.gainIdr < 0 ? 'text-danger' : ''}`.trim();
    tdGain.textContent = `${gSign}${formatRupiah(h.gainIdr)} (${pSign}${h.gainPct.toFixed(2)}%)`;

    tr.append(tdName, tdUnits, tdPrice, tdVal, tdGain);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  card.appendChild(tableWrap);
}

function renderRecentTable(entries) {
  const wrap = document.getElementById('recent-table-wrap');
  wrap.replaceChildren();

  if (!entries || entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const text = document.createElement('div');
    text.textContent = 'No spending logged yet.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = '+ Add spending';
    btn.addEventListener('click', (e) => openExpenseModal(null, e.currentTarget));
    empty.append(text, btn);
    wrap.appendChild(empty);
    return;
  }

  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th class="col-date">Date</th>
        <th>Description</th>
        <th>Category</th>
        <th class="col-amount">Amount</th>
        <th class="col-actions">Actions</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const row of entries) {
    const tr = document.createElement('tr');

    const tdDate = document.createElement('td');
    tdDate.className = 'col-date';
    tdDate.textContent = formatDate(row.spentOn, { includeYear: false });

    const tdDesc = document.createElement('td');
    tdDesc.className = 'col-desc';
    tdDesc.title = row.description;
    tdDesc.textContent = row.description;
    if ((lastSummary?.memberCount || 1) > 1 && row.createdByName) {
      const by = document.createElement('span');
      by.className = 'muted small';
      by.textContent = ` · ${row.createdByName}`;
      tdDesc.appendChild(by);
    }

    const tdCat = document.createElement('td');
    tdCat.appendChild(createCategoryChip(row.categoryName, row.categoryColor));

    const tdAmt = document.createElement('td');
    tdAmt.className = 'col-amount';
    tdAmt.textContent = formatRupiah(row.amount);

    const tdActions = document.createElement('td');
    tdActions.className = 'col-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', (e) => openExpenseModal(row, e.currentTarget));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost';
    delBtn.textContent = 'Del';
    delBtn.addEventListener('click', (e) =>
      confirmDeleteExpense(row, () => refreshDashboard(), e.currentTarget),
    );

    tdActions.append(editBtn, delBtn);
    tr.append(tdDate, tdDesc, tdCat, tdAmt, tdActions);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

async function refreshDashboard() {
  const errBanner = document.getElementById('dashboard-error');
  errBanner.hidden = true;
  try {
    const [summary, ihsg] = await Promise.all([
      api.get('/api/summary'),
      api.get('/api/savings/ihsg?range=1m').catch(() => null),
    ]);
    lastSummary = summary;

    document.getElementById('stat-cycle-total').textContent = formatRupiah(
      summary.totals.cycleTotal,
    );
    document.getElementById('stat-cycle-range').textContent =
      `${formatDate(summary.cycle.start)} to ${formatDate(summary.cycle.end)}`;
    document.getElementById('stat-today-total').textContent = formatRupiah(
      summary.totals.todayTotal,
    );
    document.getElementById('stat-today-caption').textContent =
      `${summary.totals.todayCount} ${summary.totals.todayCount === 1 ? 'entry' : 'entries'} (${formatDate(summary.today, { includeYear: false })})`;
    document.getElementById('stat-daily-avg').textContent = formatRupiah(
      summary.totals.dailyAverage,
    );
    document.getElementById('stat-elapsed-days').textContent =
      `Across ${summary.elapsedDays} ${summary.elapsedDays === 1 ? 'day' : 'days'} so far`;
    document.getElementById('stat-entry-count').textContent = String(summary.totals.entryCount);
    document.getElementById('stat-largest-caption').textContent = summary.totals.largest
      ? `Largest: ${formatRupiah(summary.totals.largest.amount)} (${summary.totals.largest.description})`
      : 'No entries in this cycle';

    renderBudgetPulse(summary.budget);
    renderSavingsPulse(summary.savings, ihsg);
    renderCharts(summary);
    renderRecentTable(summary.recent);
  } catch (err) {
    errBanner.textContent = err.message || 'Could not load dashboard';
    errBanner.hidden = false;
  }
}

initShell();
setOnExpenseSaved(() => refreshDashboard());
window.addEventListener('themechange', () => {
  if (lastSummary) renderCharts(lastSummary);
});

loadShellData().catch(() => {});
refreshDashboard();
subscribeLiveUpdates(['expenses', 'categories', 'budget', 'savings', 'workspace'], (topic) => {
  if (topic === 'categories' || topic === 'resume') {
    loadShellData({ force: true }).catch(() => {});
  }
  return refreshDashboard();
});
