const fs = require('node:fs');
const path = require('node:path');
const { DateTime } = require('luxon');
const { formatRupiah } = require('../lib/money');
const { formatDate, nowInZone } = require('../lib/dates');

const templateHtml = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8');
const reportCss = fs.readFileSync(path.join(__dirname, 'report.css'), 'utf8');

function resolveChartJsSource() {
  const distDir = path.dirname(require.resolve('chart.js'));
  const candidates = [
    path.join(distDir, 'chart.umd.js'),
    path.join(distDir, 'chart.umd.min.js'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return fs.readFileSync(file, 'utf8').replace(/<\/script/gi, '<\\/script');
    }
  }
  throw new Error('Could not locate Chart.js UMD bundle in node_modules');
}

const chartJsSource = resolveChartJsSource();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeHexColor(hex) {
  return /^#[0-9A-Fa-f]{6}$/.test(String(hex || '')) ? hex : '#94A3B8';
}

function renderBudgetSection(budget) {
  if (!budget || !budget.configured) return '';
  const { income, spending } = budget;
  const pct = spending.budgetUsedPct !== null ? spending.budgetUsedPct : 0;
  const clampedWidth = Math.min(100, Math.max(0, pct));
  const barTone = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';

  const remLabel =
    spending.remainingBudget >= 0
      ? `${formatRupiah(spending.remainingBudget)} left`
      : `Over by ${formatRupiah(Math.abs(spending.remainingBudget))}`;
  const remTone =
    spending.remainingBudget < 0 ? 'text-danger' : pct >= 80 ? 'text-warning' : 'text-success';

  const netText =
    income.totalIncome > 0
      ? formatRupiah(spending.currentNetSavings)
      : `${pct}%`;
  const netCaption =
    income.totalIncome > 0
      ? `${spending.savingsRatePct}% of income (target ${formatRupiah(income.savingsTarget)})`
      : 'Of category budgets used';

  return `
    <section class="card" aria-label="Budget and savings summary">
      <h2>Budget &amp; Savings Summary</h2>
      <div class="stats-grid">
        <div>
          <div class="overline">Cycle Income</div>
          <div class="stat-value">${escapeHtml(income.totalIncome > 0 ? formatRupiah(income.totalIncome) : '—')}</div>
          <div class="stat-caption">${escapeHtml(income.extraIncome > 0 ? `Includes +${formatRupiah(income.extraIncome)} extra` : 'Monthly cycle income')}</div>
        </div>
        <div>
          <div class="overline">Spendable Budget</div>
          <div class="stat-value">${escapeHtml(formatRupiah(income.effectiveBudget))}</div>
          <div class="stat-caption">${escapeHtml(income.totalIncome > 0 ? `After ${formatRupiah(income.savingsTarget)} savings goal` : 'Sum of category limits')}</div>
        </div>
        <div>
          <div class="overline">Budget Balance</div>
          <div class="stat-value ${remTone}">${escapeHtml(remLabel)}</div>
          <div class="stat-caption">${escapeHtml(`${pct}% of spendable budget used`)}</div>
        </div>
        <div>
          <div class="overline">${income.totalIncome > 0 ? 'Net Saved' : 'Utilization'}</div>
          <div class="stat-value">${escapeHtml(netText)}</div>
          <div class="stat-caption">${escapeHtml(netCaption)}</div>
        </div>
      </div>
      <div class="budget-progress-track" role="progressbar" aria-valuenow="${escapeHtml(Math.round(pct))}" aria-valuemin="0" aria-valuemax="100">
        <div class="budget-progress-fill ${barTone}" style="width:${clampedWidth}%"></div>
      </div>
    </section>
  `;
}

function renderCategoryTable(byCategory, total, budget) {
  if (!byCategory || byCategory.length === 0) {
    return '<div class="empty-note">No spending recorded in this date range.</div>';
  }
  const showLimits = Boolean(budget && budget.income && budget.income.allocatedCategoryTotal > 0);
  const rowsHtml = byCategory
    .map((c) => {
      const limitCell = showLimits
        ? `<td class="num">${
            c.monthlyLimit
              ? `${escapeHtml(formatRupiah(c.monthlyLimit))} (${escapeHtml(c.limitPercentage)}%)`
              : '&mdash;'
          }</td>`
        : '';
      return `
      <tr>
        <td>
          <span class="chip">
            <span class="dot" style="background:${sanitizeHexColor(c.color)}"></span>
            ${escapeHtml(c.name)}
          </span>
        </td>
        <td class="num">${escapeHtml(c.count)}</td>
        <td class="num">${escapeHtml(c.percentage)}%</td>
        ${limitCell}
        <td class="num strong">${escapeHtml(formatRupiah(c.total))}</td>
      </tr>`;
    })
    .join('');

  return `
    <table>
      <thead>
        <tr>
          <th>Category</th>
          <th class="num">Entries</th>
          <th class="num">Share</th>
          ${showLimits ? '<th class="num">Budget Limit</th>' : ''}
          <th class="num">Subtotal</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
      <tfoot>
        <tr>
          <th>Total</th>
          <th class="num"></th>
          <th class="num">100%</th>
          ${showLimits ? `<th class="num">${escapeHtml(formatRupiah(budget.income.allocatedCategoryTotal))}</th>` : ''}
          <th class="num">${escapeHtml(formatRupiah(total))}</th>
        </tr>
      </tfoot>
    </table>
  `;
}

function formatSignedRupiah(amount) {
  const n = Math.round(Number(amount) || 0);
  return n > 0 ? `+${formatRupiah(n)}` : formatRupiah(n);
}

function formatHoldingUnits(h) {
  if (h.assetKind === 'idx_stock') {
    return `${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 }).format(h.units)} lot`;
  }
  if (h.assetKind === 'crypto') {
    const qty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 }).format(h.units);
    return `${qty} ${String(h.fundId || '').replace(/-USD$/i, '')}`;
  }
  return `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(h.units)} unit`;
}

function formatHoldingPrice(h) {
  if (h.assetKind === 'idx_stock' || h.assetKind === 'crypto') {
    return formatRupiah(h.lastNav);
  }
  return `Rp ${new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(h.lastNav)}`;
}

function renderHabitsSection(habits, count) {
  if (!habits || !count) return '';
  const peak = habits.peakWeekday
    ? `${habits.peakWeekday.name} (${formatRupiah(habits.peakWeekday.avgPerDay)}/day)`
    : '—';
  const topCat = habits.topCategory
    ? `${habits.topCategory.name} (${habits.topCategory.percentage}%)`
    : '—';
  return `
    <section class="card" aria-label="Spending habits">
      <h2>Spending Habits</h2>
      <div class="stats-grid">
        <div>
          <div class="overline">Active Spend Days</div>
          <div class="stat-value">${escapeHtml(habits.activeSpendDays)}</div>
          <div class="stat-caption">${escapeHtml(`${habits.noSpendDays} no-spend days`)}</div>
        </div>
        <div>
          <div class="overline">Average Entry</div>
          <div class="stat-value">${escapeHtml(formatRupiah(habits.avgEntrySize))}</div>
          <div class="stat-caption">Per transaction</div>
        </div>
        <div>
          <div class="overline">Peak Weekday</div>
          <div class="stat-value">${escapeHtml(habits.peakWeekday ? habits.peakWeekday.name : '—')}</div>
          <div class="stat-caption">${escapeHtml(peak)}</div>
        </div>
        <div>
          <div class="overline">Top Category</div>
          <div class="stat-value">${escapeHtml(habits.topCategory ? habits.topCategory.name : '—')}</div>
          <div class="stat-caption">${escapeHtml(topCat)}</div>
        </div>
      </div>
    </section>
  `;
}

function renderMemberSection(byMember, memberCount) {
  if (!memberCount || memberCount <= 1 || !byMember || byMember.length === 0) return '';
  const rowsHtml = byMember
    .map(
      (m) => `
      <tr>
        <td>
          <strong>${escapeHtml(m.name)}</strong>
          ${m.handle ? `<span class="muted small tabular"> ${escapeHtml(m.handle)}</span>` : ''}
        </td>
        <td class="num">${escapeHtml(m.count)}</td>
        <td class="num">${escapeHtml(m.percentage)}%</td>
        <td class="num strong">${escapeHtml(formatRupiah(m.total))}</td>
      </tr>`,
    )
    .join('');

  return `
    <section class="card card-flow" aria-label="Spending by member">
      <h2>By Member</h2>
      <table>
        <thead>
          <tr>
            <th>Member</th>
            <th class="num">Entries</th>
            <th class="num">Share</th>
            <th class="num">Subtotal</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </section>
  `;
}

function renderSavingsSection(savings) {
  if (!savings || !savings.holdingCount || !savings.holdings || savings.holdings.length === 0) {
    return '';
  }
  const gainTone =
    savings.totalGainIdr > 0 ? 'text-success' : savings.totalGainIdr < 0 ? 'text-danger' : '';
  const gainSign = savings.totalGainIdr > 0 ? '+' : '';
  const rowsHtml = savings.holdings
    .map((h) => {
      const hTone = h.gainIdr > 0 ? 'text-success' : h.gainIdr < 0 ? 'text-danger' : '';
      const hSign = h.gainPct > 0 ? '+' : '';
      return `
      <tr>
        <td>
          <div><strong>${escapeHtml(h.name)}</strong></div>
          <div class="muted small tabular">${escapeHtml(h.fundId)} &middot; ${escapeHtml(h.fundType)}</div>
        </td>
        <td class="num">${escapeHtml(formatHoldingUnits(h))}</td>
        <td class="num muted">${escapeHtml(formatHoldingPrice(h))}</td>
        <td class="num muted">${escapeHtml(formatRupiah(h.investedIdr))}</td>
        <td class="num strong">${escapeHtml(formatRupiah(h.currentValueIdr))}</td>
        <td class="num ${hTone}">${escapeHtml(formatSignedRupiah(h.gainIdr))} (${escapeHtml(`${hSign}${h.gainPct.toFixed(2)}%`)})</td>
      </tr>`;
    })
    .join('');

  return `
    <section class="card card-flow" aria-label="Savings and portfolio snapshot">
      <h2>Savings &amp; Portfolio Snapshot</h2>
      <div class="stats-grid">
        <div>
          <div class="overline">Portfolio Value</div>
          <div class="stat-value">${escapeHtml(formatRupiah(savings.totalValueIdr))}</div>
          <div class="stat-caption">${escapeHtml(`${savings.holdingCount} holdings`)}</div>
        </div>
        <div>
          <div class="overline">Modal Investasi</div>
          <div class="stat-value">${escapeHtml(formatRupiah(savings.totalInvestedIdr))}</div>
          <div class="stat-caption">Principal cost</div>
        </div>
        <div>
          <div class="overline">Total Gain</div>
          <div class="stat-value ${gainTone}">${escapeHtml(formatSignedRupiah(savings.totalGainIdr))}</div>
          <div class="stat-caption">${escapeHtml(`${gainSign}${savings.totalGainPct.toFixed(2)}% return`)}</div>
        </div>
        <div>
          <div class="overline">Latest Price Date</div>
          <div class="stat-value">${escapeHtml(savings.latestNavDate ? formatDate(savings.latestNavDate) : '—')}</div>
          <div class="stat-caption">Live / last synced</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Holding</th>
            <th class="num">Units / Lots</th>
            <th class="num">Price</th>
            <th class="num">Modal</th>
            <th class="num">Value</th>
            <th class="num">Gain</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </section>
  `;
}

function renderEntriesTable(rows, { showMember = false } = {}) {
  if (!rows || rows.length === 0) {
    return '<div class="empty-note">No entries in this date range.</div>';
  }
  const rowsHtml = rows
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(formatDate(r.spentOn))}</td>
        <td>${escapeHtml(r.description)}</td>
        ${showMember ? `<td class="muted">${escapeHtml(r.createdByName || '—')}</td>` : ''}
        <td>
          <span class="chip">
            <span class="dot" style="background:${sanitizeHexColor(r.categoryColor)}"></span>
            ${escapeHtml(r.categoryName)}
          </span>
        </td>
        <td class="num strong">${escapeHtml(formatRupiah(r.amount))}</td>
      </tr>`,
    )
    .join('');

  return `
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Description</th>
          ${showMember ? '<th>Added By</th>' : ''}
          <th>Category</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function renderReport(reportData, { theme, timezone = 'Asia/Jakarta', scriptNonce } = {}) {
  const {
    start,
    end,
    days,
    workspaceName,
    memberCount = 1,
    generatedAt,
    totals,
    byCategory,
    byMember,
    habits,
    savings,
    series,
    rows,
    budget,
  } = reportData;
  const rangeText = `${formatDate(start)} to ${formatDate(end)}`;
  const rangeShort = `${formatDate(start, { includeYear: false })} – ${formatDate(end, { includeYear: false })}`;
  const genDt = generatedAt
    ? DateTime.fromISO(generatedAt, { zone: timezone })
    : nowInZone(timezone);
  const generatedText = `${(genDt.isValid ? genDt : nowInZone(timezone)).setLocale('en-GB').toFormat('dd LLL yyyy HH:mm')} (${timezone})`;

  const largestAmount = totals.largest ? formatRupiah(totals.largest.amount) : formatRupiah(0);
  const largestCaption = totals.largest
    ? `${totals.largest.description} (${totals.largest.categoryName})`
    : 'No entries';

  const summarySentence =
    byCategory && byCategory.length > 0
      ? `Top category is ${byCategory[0].name} at ${formatRupiah(byCategory[0].total)} (${byCategory[0].percentage}%).`
      : 'No category spending in this range.';

  const showMember = memberCount > 1;
  const wsPrefix = workspaceName && workspaceName !== 'Personal' ? `${workspaceName} · ` : '';

  const replacements = {
    HTML_THEME_ATTR:
      theme === 'light' || theme === 'dark' ? `data-theme="${escapeHtml(theme)}"` : '',
    SCRIPT_NONCE_ATTR: scriptNonce ? `nonce="${escapeHtml(scriptNonce)}"` : '',
    REPORT_CSS: reportCss,
    WORKSPACE_PREFIX: escapeHtml(wsPrefix),
    RANGE_TEXT: escapeHtml(rangeText),
    RANGE_SHORT_TEXT: escapeHtml(rangeShort),
    GENERATED_AT_TEXT: escapeHtml(generatedText),
    DAYS_COUNT: escapeHtml(days),
    TOTAL_FORMATTED: escapeHtml(formatRupiah(totals.total)),
    ENTRY_COUNT: escapeHtml(totals.count),
    DAILY_AVG_FORMATTED: escapeHtml(formatRupiah(totals.dailyAverage)),
    LARGEST_AMOUNT_FORMATTED: escapeHtml(largestAmount),
    LARGEST_CAPTION: escapeHtml(largestCaption),
    CATEGORY_SUMMARY_SENTENCE: escapeHtml(summarySentence),
    SERIES_GRANULARITY_LABEL: series.granularity === 'weekly' ? 'Weekly' : 'Daily',
    BUDGET_SECTION_HTML: renderBudgetSection(budget),
    HABITS_SECTION_HTML: renderHabitsSection(habits, totals.count),
    MEMBER_SECTION_HTML: renderMemberSection(byMember, memberCount),
    SAVINGS_SECTION_HTML: renderSavingsSection(savings),
    CATEGORY_TABLE_HTML: renderCategoryTable(byCategory, totals.total, budget),
    ENTRIES_TABLE_HTML: renderEntriesTable(rows, { showMember }),
    REPORT_JSON: safeJson({
      start,
      end,
      totals,
      byCategory,
      series,
    }),
    CHART_JS_SOURCE: chartJsSource,
  };

  return templateHtml.replace(/\/\*\s*\{\{([A-Z0-9_]+)\}\}\s*\*\/|\{\{([A-Z0-9_]+)\}\}/g, (_, k1, k2) => {
    const key = k1 || k2;
    return Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : '';
  });
}

module.exports = { renderReport, escapeHtml, safeJson };
