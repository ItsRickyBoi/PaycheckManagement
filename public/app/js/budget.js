import { api } from './api.js?v=4';
import {
  formatRupiah,
  formatDigits,
  parseRupiahInput,
  formatDate,
  createCategoryChip,
} from './format.js?v=4';
import {
  initShell,
  loadShellData,
  setOnExpenseSaved,
  showToast,
  subscribeLiveUpdates,
} from './shell.js?v=5';

let currentOverview = null;
let selectedCycleDate = null;
let historyChart = null;
let weekdayChart = null;

function readThemeTokens() {
  const s = getComputedStyle(document.documentElement);
  return {
    text: s.getPropertyValue('--text').trim() || '#E6EAF0',
    muted: s.getPropertyValue('--text-muted').trim() || '#9AA6B8',
    border: s.getPropertyValue('--border').trim() || '#263042',
    surface: s.getPropertyValue('--surface').trim() || '#121821',
    surface3: s.getPropertyValue('--surface-3').trim() || '#222C3D',
    accent: s.getPropertyValue('--accent').trim() || '#4F8CFF',
    success: s.getPropertyValue('--success').trim() || '#34D399',
    warning: s.getPropertyValue('--warning').trim() || '#F59E0B',
    danger: s.getPropertyValue('--danger').trim() || '#F87171',
  };
}

function formatInputZeroOrDigits(n) {
  if (n === null || n === undefined) return '';
  const num = Math.round(Number(n) || 0);
  if (num <= 0) return '0';
  return formatDigits(num);
}

function attachRupiahMask(inputEl, { allowEmpty = true } = {}) {
  inputEl.addEventListener('input', () => {
    const raw = inputEl.value.trim();
    if (!raw && allowEmpty) {
      inputEl.value = '';
      return;
    }
    const digitsOnly = raw.replace(/\D+/g, '');
    if (!digitsOnly) {
      inputEl.value = '';
      return;
    }
    if (/^0+$/.test(digitsOnly)) {
      inputEl.value = '0';
      return;
    }
    inputEl.value = formatDigits(digitsOnly);
  });
}

function getOtherMembersSalary() {
  const p = currentOverview?.profile;
  if (!p) return 0;
  return Math.max(0, Number(p.monthlySalary || 0) - Number(p.mySalary ?? p.monthlySalary ?? 0));
}

function updateSpendablePreview() {
  const mySalary = parseRupiahInput(document.getElementById('input-monthly-salary').value);
  const otherSalary = getOtherMembersSalary();
  const combinedSalary = mySalary + otherSalary;
  const savings = parseRupiahInput(document.getElementById('input-savings-target').value);
  const preview = document.getElementById('profile-spendable-preview');
  const noteEl = document.getElementById('member-salaries-note');
  const members = currentOverview?.profile?.memberSalaries || [];

  if (noteEl && members.length > 1) {
    noteEl.hidden = false;
    const parts = members.map((m) => `${m.displayName}: ${formatRupiah(m.monthlySalary)}`);
    noteEl.textContent = `Combined workspace salary: ${formatRupiah(combinedSalary)} (${parts.join(' + ')})`;
  } else if (noteEl) {
    noteEl.hidden = true;
  }

  if (combinedSalary <= 0) {
    preview.textContent = 'Enter your monthly salary to calculate your spendable budget.';
    return;
  }
  const spendable = Math.max(0, combinedSalary - savings);
  const savePct = Math.round((Math.min(savings, combinedSalary) / combinedSalary) * 1000) / 10;
  preview.textContent = `Spendable budget: ${formatRupiah(spendable)} (${savePct}% savings goal)`;
}

function setEditorOpen(open) {
  const card = document.getElementById('income-editor-card');
  const btn = document.getElementById('btn-toggle-income-editor');
  card.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  btn.textContent = open ? 'Hide salary settings' : 'Edit salary & goals';
}

function populateCycleSelect(selectableCycles, activeStart) {
  const sel = document.getElementById('budget-cycle-select');
  sel.replaceChildren();
  for (const c of selectableCycles) {
    const opt = document.createElement('option');
    opt.value = c.start;
    opt.textContent = c.label;
    if (c.start === activeStart) opt.selected = true;
    sel.appendChild(opt);
  }
}

function populateForms(data) {
  const salaryInput = document.getElementById('input-monthly-salary');
  const salaryLabel = document.getElementById('label-monthly-salary');
  const savingsInput = document.getElementById('input-savings-target');
  const members = data.profile.memberSalaries || [];
  const mySalary = data.profile.mySalary ?? data.profile.monthlySalary;

  if (salaryLabel) {
    salaryLabel.textContent =
      members.length > 1 ? 'Your Monthly Salary (IDR)' : 'Monthly Salary (IDR)';
  }
  salaryInput.value = mySalary > 0 ? formatDigits(mySalary) : '';
  savingsInput.value =
    data.profile.savingsTarget > 0
      ? formatDigits(data.profile.savingsTarget)
      : data.profile.monthlySalary > 0
        ? '0'
        : '';
  updateSpendablePreview();

  const heading = document.getElementById('cycle-override-heading');
  heading.textContent = `Cycle Adjustment (${formatDate(data.cycle.start, { includeYear: false })} – ${formatDate(data.cycle.end, { includeYear: false })})`;

  const extraInput = document.getElementById('input-extra-income');
  const overrideInput = document.getElementById('input-salary-override');
  const noteInput = document.getElementById('input-cycle-note');
  const clearBtn = document.getElementById('btn-clear-cycle-income');

  overrideInput.placeholder =
    data.profile.monthlySalary > 0
      ? `Default: ${formatRupiah(data.profile.monthlySalary)}`
      : 'Uses default salary';

  if (data.cycleOverride) {
    extraInput.value =
      data.cycleOverride.extraIncome > 0 ? formatDigits(data.cycleOverride.extraIncome) : '';
    overrideInput.value =
      data.cycleOverride.salaryOverride !== null
        ? formatInputZeroOrDigits(data.cycleOverride.salaryOverride)
        : '';
    noteInput.value = data.cycleOverride.note || '';
    clearBtn.hidden = false;
  } else {
    extraInput.value = '';
    overrideInput.value = '';
    noteInput.value = '';
    clearBtn.hidden = true;
  }
}

function renderOverviewTiles(data) {
  const { income, spending, daysRemaining, isCurrentCycle, isPastCycle, cycleOverride } = data;
  const pill = document.getElementById('budget-pace-pill');
  pill.className = `status-pill status-${spending.paceStatus}`;
  pill.textContent =
    spending.paceStatus === 'over'
      ? 'Over budget'
      : spending.paceStatus === 'warning'
        ? 'Watch pace'
        : spending.paceStatus === 'on_track'
          ? 'On track'
          : 'Setup needed';

  const incomeVal = document.getElementById('bstat-income');
  const incomeCap = document.getElementById('bstat-income-caption');
  incomeVal.textContent = formatRupiah(income.totalIncome);
  if (income.totalIncome > 0) {
    if (income.extraIncome > 0) {
      incomeCap.textContent = `${formatRupiah(income.baseSalary)} + ${formatRupiah(income.extraIncome)} extra${cycleOverride?.note ? ` (${cycleOverride.note})` : ''}`;
    } else if (cycleOverride && cycleOverride.salaryOverride !== null) {
      incomeCap.textContent = cycleOverride.note
        ? `Custom cycle salary (${cycleOverride.note})`
        : 'Custom cycle salary override';
    } else {
      const members = data.profile?.memberSalaries || [];
      const contributors = members.filter((m) => m.monthlySalary > 0);
      if (members.length > 1 && contributors.length > 1) {
        incomeCap.textContent = contributors
          .map((m) => `${m.displayName} ${formatRupiah(m.monthlySalary)}`)
          .join(' + ');
      } else {
        incomeCap.textContent = `Savings goal: ${formatRupiah(income.savingsTarget)}`;
      }
    }
  } else {
    incomeCap.textContent = 'Click "Edit salary & goals" to set monthly salary';
  }

  const remEl = document.getElementById('bstat-remaining');
  const remCap = document.getElementById('bstat-budget-caption');
  remEl.className = 'stat-value';
  if (income.effectiveBudget > 0) {
    if (spending.remainingBudget >= 0) {
      remEl.textContent = `${formatRupiah(spending.remainingBudget)} left`;
      remEl.classList.add(spending.budgetUsedPct >= 80 ? 'text-warning' : 'text-success');
    } else {
      remEl.textContent = `Over ${formatRupiah(Math.abs(spending.remainingBudget))}`;
      remEl.classList.add('text-danger');
    }
    remCap.textContent = `${formatRupiah(spending.spent)} of ${formatRupiah(income.effectiveBudget)} (${spending.budgetUsedPct}% used)`;
  } else {
    remEl.textContent = formatRupiah(spending.spent);
    remCap.textContent = 'Spent in cycle (no budget cap set)';
  }

  const safeEl = document.getElementById('bstat-safe-daily');
  const safeCap = document.getElementById('bstat-safe-caption');
  if (income.effectiveBudget > 0 && isCurrentCycle) {
    safeEl.textContent = `${formatRupiah(spending.safeDailySpend)}/day`;
    safeCap.textContent = `Avg so far ${formatRupiah(spending.dailyAverage)}/day · ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'} left`;
  } else if (isPastCycle) {
    safeEl.textContent = `${formatRupiah(spending.dailyAverage)}/day`;
    safeCap.textContent = `Final daily average across ${data.totalDays} days`;
  } else {
    safeEl.textContent = `${formatRupiah(spending.dailyAverage)}/day`;
    safeCap.textContent = `Daily average across ${data.elapsedDays} ${data.elapsedDays === 1 ? 'day' : 'days'}`;
  }

  const savLabel = document.getElementById('bstat-savings-label');
  const savEl = document.getElementById('bstat-savings');
  const savCap = document.getElementById('bstat-savings-caption');
  savEl.className = 'stat-value';
  savLabel.textContent = isCurrentCycle ? 'Projected Savings' : 'Net Saved';

  if (income.totalIncome > 0) {
    const netVal = isCurrentCycle ? spending.projectedNetSavings : spending.currentNetSavings;
    const netPct = isCurrentCycle ? spending.projectedSavingsRatePct : spending.savingsRatePct;
    savEl.textContent = formatRupiah(netVal);
    savEl.classList.add(
      netVal < 0 ? 'text-danger' : netVal < income.savingsTarget ? 'text-warning' : 'text-success',
    );
    savCap.textContent = isCurrentCycle
      ? `${netPct}% of income (projected spend ${formatRupiah(spending.projectedSpend)})`
      : `${netPct}% of income kept`;
  } else {
    savEl.textContent = '—';
    savCap.textContent = 'Set monthly salary to track savings rate';
  }
}

function renderAllocationBar(data) {
  const bar = document.getElementById('allocation-bar');
  const legend = document.getElementById('allocation-legend');
  const summaryLabel = document.getElementById('allocation-summary-label');
  bar.replaceChildren();
  legend.replaceChildren();

  const { income, spending } = data;
  const baseTotal = income.totalIncome > 0 ? income.totalIncome : income.effectiveBudget;

  if (baseTotal <= 0) {
    summaryLabel.textContent = 'No salary or category limits configured yet';
    const emptySeg = document.createElement('div');
    emptySeg.className = 'allocation-seg seg-remaining';
    emptySeg.style.width = '100%';
    bar.appendChild(emptySeg);
    return;
  }

  summaryLabel.textContent =
    income.totalIncome > 0
      ? `${spending.salaryUsedPct}% of total cycle income spent so far`
      : `${spending.budgetUsedPct}% of allocated category limits spent`;

  const makeLegend = (colorVar, text) => {
    const item = document.createElement('span');
    item.className = 'legend-item';
    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.style.backgroundColor = colorVar;
    const lbl = document.createElement('span');
    lbl.textContent = text;
    item.append(dot, lbl);
    return item;
  };

  const tokens = readThemeTokens();

  if (spending.spent >= baseTotal) {
    const overSeg = document.createElement('div');
    overSeg.className = 'allocation-seg seg-spent-over';
    overSeg.style.width = '100%';
    bar.appendChild(overSeg);
    legend.append(
      makeLegend(
        tokens.danger,
        `Spent: ${formatRupiah(spending.spent)} (exceeds ${formatRupiah(baseTotal)} by ${formatRupiah(spending.spent - baseTotal)})`,
      ),
    );
    return;
  }

  const spentPct = Math.max(0, Math.min(100, (spending.spent / baseTotal) * 100));
  const remSpendable = Math.max(0, income.effectiveBudget - spending.spent);
  const remPct = Math.max(0, Math.min(100 - spentPct, (remSpendable / baseTotal) * 100));
  const savAmount = income.totalIncome > 0 ? Math.max(0, baseTotal - spending.spent - remSpendable) : 0;
  const savPct = Math.max(0, 100 - spentPct - remPct);

  const spentTone =
    spending.spent > income.effectiveBudget
      ? 'seg-spent-over'
      : spending.budgetUsedPct >= 80
        ? 'seg-spent-warn'
        : 'seg-spent';

  if (spentPct > 0) {
    const seg1 = document.createElement('div');
    seg1.className = `allocation-seg ${spentTone}`;
    seg1.style.width = `${spentPct}%`;
    bar.appendChild(seg1);
  }
  if (remPct > 0) {
    const seg2 = document.createElement('div');
    seg2.className = 'allocation-seg seg-remaining';
    seg2.style.width = `${remPct}%`;
    bar.appendChild(seg2);
  }
  if (savPct > 0) {
    const seg3 = document.createElement('div');
    seg3.className = 'allocation-seg seg-savings';
    seg3.style.width = `${savPct}%`;
    bar.appendChild(seg3);
  }

  const spentColor =
    spentTone === 'seg-spent-over'
      ? tokens.danger
      : spentTone === 'seg-spent-warn'
        ? tokens.warning
        : tokens.accent;

  legend.append(
    makeLegend(spentColor, `Spent: ${formatRupiah(spending.spent)}`),
    makeLegend(tokens.muted, `Remaining to spend: ${formatRupiah(remSpendable)}`),
  );
  if (income.totalIncome > 0) {
    legend.append(makeLegend(tokens.success, `Protected savings: ${formatRupiah(savAmount)}`));
  }
}

function renderHabits(data) {
  const { habits, cycle, elapsedDays } = data;
  document.getElementById('habits-range-caption').textContent =
    `${formatDate(cycle.start)} to ${formatDate(cycle.end)} (${elapsedDays} ${elapsedDays === 1 ? 'day' : 'days'} analyzed)`;

  const takeawaysWrap = document.getElementById('habits-takeaways');
  takeawaysWrap.replaceChildren();
  if (!habits.takeaways || habits.takeaways.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted small';
    empty.textContent = 'Log a few expenses and set your monthly salary to unlock personalized habit insights.';
    takeawaysWrap.appendChild(empty);
  } else {
    for (const item of habits.takeaways) {
      const box = document.createElement('div');
      box.className = `takeaway-item tone-${item.tone || 'neutral'}`;
      box.textContent = item.text;
      takeawaysWrap.appendChild(box);
    }
  }

  // Metric 1: vs Previous Cycle
  const paceEl = document.getElementById('hstat-pace-diff');
  const paceCap = document.getElementById('hstat-pace-caption');
  paceEl.className = 'stat-value';
  const cmp = habits.previousCycleComparison;
  if (cmp && cmp.prevSamePaceSpent > 0 && cmp.paceChangePct !== null) {
    const sign = cmp.paceChangePct > 0 ? '+' : '';
    paceEl.textContent = `${sign}${cmp.paceChangePct}%`;
    paceEl.classList.add(cmp.paceChangeAmount <= 0 ? 'text-success' : 'text-warning');
    paceCap.textContent = `Day 1–${cmp.compareDays} vs ${formatRupiah(cmp.prevSamePaceSpent)} last cycle`;
  } else {
    paceEl.textContent = formatRupiah(data.spending.spent);
    paceCap.textContent = 'No prior cycle entries to compare';
  }

  // Metric 2: Weekend vs Weekday
  const wkndEl = document.getElementById('hstat-weekend');
  const wkndCap = document.getElementById('hstat-weekend-caption');
  if (habits.weekendMultiplier !== null) {
    wkndEl.textContent = `${habits.weekendMultiplier}x weekends`;
    wkndCap.textContent = `Sat–Sun ${formatRupiah(habits.weekendAvg)}/d vs Mon–Fri ${formatRupiah(habits.weekdayAvg)}/d`;
  } else if (habits.peakWeekday) {
    wkndEl.textContent = habits.peakWeekday.name;
    wkndCap.textContent = `Peak day avg ${formatRupiah(habits.peakWeekday.avgPerDay)}/day`;
  } else {
    wkndEl.textContent = '—';
    wkndCap.textContent = 'Not enough daily data yet';
  }

  // Metric 3: No-spend days
  document.getElementById('hstat-nospend').textContent =
    `${habits.noSpendDays} / ${elapsedDays}`;
  document.getElementById('hstat-nospend-caption').textContent =
    habits.avgTransactionSize > 0
      ? `${habits.noSpendPct}% zero-spend days · Avg entry ${formatRupiah(habits.avgTransactionSize)}`
      : `${habits.noSpendPct}% zero-spend days`;

  // Metric 4: Top category
  const topEl = document.getElementById('hstat-top-cat');
  const topCap = document.getElementById('hstat-top-caption');
  if (habits.topCategory) {
    topEl.textContent = habits.topCategory.name;
    topCap.textContent =
      habits.topCategory.shareOfIncome !== null
        ? `${formatRupiah(habits.topCategory.spent)} (${habits.topCategory.shareOfIncome}% of income)`
        : `${formatRupiah(habits.topCategory.spent)} (${habits.topCategory.shareOfSpent}% of spend)`;
  } else {
    topEl.textContent = '—';
    topCap.textContent = 'No spending in this cycle';
  }
}

function renderHabitCharts(data) {
  if (typeof window.Chart === 'undefined') return;
  const tokens = readThemeTokens();
  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const histCanvas = document.getElementById('budget-history-chart');
  if (historyChart) {
    historyChart.destroy();
    historyChart = null;
  }
  if (histCanvas && data.history && data.history.length > 0) {
    const hasAnyIncome = data.history.some((h) => h.totalIncome > 0);
    const datasets = [
      {
        label: 'Spent',
        data: data.history.map((h) => h.spent),
        backgroundColor: tokens.accent,
        borderRadius: 5,
        maxBarThickness: 24,
      },
    ];
    if (hasAnyIncome) {
      datasets.push({
        label: 'Spendable Budget',
        data: data.history.map((h) => h.spendableBudget),
        backgroundColor: tokens.surface3,
        borderColor: tokens.border,
        borderWidth: 1,
        borderRadius: 5,
        maxBarThickness: 24,
      });
      datasets.push({
        label: 'Net Saved',
        data: data.history.map((h) => Math.max(0, h.saved)),
        backgroundColor: tokens.success,
        borderRadius: 5,
        maxBarThickness: 24,
      });
    }

    historyChart = new window.Chart(histCanvas, {
      type: 'bar',
      data: {
        labels: data.history.map((h) => h.label),
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: reduceMotion ? false : { duration: 280 },
        scales: {
          x: {
            grid: { display: false },
            border: { color: tokens.border },
            ticks: { color: tokens.muted, maxRotation: 0 },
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
          legend: {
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
              label: (ctx) => ` ${ctx.dataset.label}: ${formatRupiah(ctx.raw)}`,
            },
          },
        },
      },
    });
  }

  const wkCanvas = document.getElementById('budget-weekday-chart');
  if (weekdayChart) {
    weekdayChart.destroy();
    weekdayChart = null;
  }
  if (wkCanvas && data.habits && data.habits.byWeekday) {
    weekdayChart = new window.Chart(wkCanvas, {
      type: 'bar',
      data: {
        labels: data.habits.byWeekday.map((b) => b.shortName),
        datasets: [
          {
            label: 'Avg / day',
            data: data.habits.byWeekday.map((b) => b.avgPerDay),
            backgroundColor: data.habits.byWeekday.map((b) =>
              b.weekday >= 6 ? tokens.warning : tokens.accent,
            ),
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
            ticks: { color: tokens.muted },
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
              label: (ctx) => {
                const bucket = data.habits.byWeekday[ctx.dataIndex];
                return ` Avg ${formatRupiah(ctx.raw)}/day (Total ${formatRupiah(bucket.total)})`;
              },
            },
          },
        },
      },
    });
  }
}

function updateCategoryAllocationCaption() {
  if (!currentOverview) return;
  const inputs = document.querySelectorAll('[data-cat-limit-input]');
  let allocated = 0;
  for (const inp of inputs) {
    allocated += parseRupiahInput(inp.value);
  }
  const cap = document.getElementById('cat-allocation-caption');
  const spendable = currentOverview.income.spendableBudget;
  if (currentOverview.income.totalIncome > 0) {
    const diff = spendable - allocated;
    cap.textContent =
      diff >= 0
        ? `Allocated ${formatRupiah(allocated)} of ${formatRupiah(spendable)} spendable budget (${formatRupiah(diff)} unallocated buffer).`
        : `Allocated ${formatRupiah(allocated)} — exceeds your ${formatRupiah(spendable)} spendable budget by ${formatRupiah(Math.abs(diff))}.`;
  } else if (allocated > 0) {
    cap.textContent = `Total category limits: ${formatRupiah(allocated)} per cycle.`;
  } else {
    cap.textContent =
      'Set optional limits per category to receive 80% and 100% Discord alerts.';
  }
}

function renderCategoryBudgets(data) {
  const wrap = document.getElementById('cat-budget-list');
  wrap.replaceChildren();

  for (const cat of data.categories) {
    const row = document.createElement('div');
    row.className = 'cat-budget-row';

    const meta = document.createElement('div');
    meta.className = 'cat-budget-meta';
    const chipLine = document.createElement('div');
    chipLine.appendChild(
      createCategoryChip(cat.archived ? `${cat.name} (archived)` : cat.name, cat.color),
    );
    const sub = document.createElement('div');
    sub.className = 'muted small tabular';
    const incPart = cat.shareOfIncome !== null ? `${cat.shareOfIncome}% of income · ` : '';
    sub.textContent = `${incPart}${cat.count} ${cat.count === 1 ? 'entry' : 'entries'}`;
    meta.append(chipLine, sub);

    const progWrap = document.createElement('div');
    progWrap.className = 'cat-budget-progress';
    const topLine = document.createElement('div');
    topLine.className = 'cat-budget-progress-top';

    const spentSpan = document.createElement('span');
    spentSpan.textContent = formatRupiah(cat.spent);

    const rightSpan = document.createElement('span');
    if (cat.monthlyLimit && cat.monthlyLimit > 0) {
      rightSpan.textContent =
        cat.remaining >= 0
          ? `${formatRupiah(cat.remaining)} left (${cat.percentUsed}%)`
          : `Over by ${formatRupiah(Math.abs(cat.remaining))} (${cat.percentUsed}%)`;
      rightSpan.className =
        cat.status === 'over'
          ? 'text-danger'
          : cat.status === 'warning'
            ? 'text-warning'
            : 'muted';
    } else {
      rightSpan.className = 'muted';
      rightSpan.textContent =
        cat.spent > 0 ? `${cat.shareOfSpent}% of total spend (no limit)` : 'No limit set';
    }
    topLine.append(spentSpan, rightSpan);

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    if (cat.monthlyLimit && cat.monthlyLimit > 0) {
      const w = Math.min(100, Math.max(0, cat.percentUsed || 0));
      fill.className = `progress-fill ${cat.status === 'over' ? 'over' : cat.status === 'warning' ? 'warn' : ''}`.trim();
      fill.style.width = `${w}%`;
    } else {
      fill.className = 'progress-fill';
      fill.style.width = `${Math.min(100, cat.shareOfSpent || 0)}%`;
      fill.style.opacity = '0.45';
    }
    track.appendChild(fill);
    progWrap.append(topLine, track);

    const inputCol = document.createElement('div');
    inputCol.className = 'cat-budget-input-wrap';

    const amountWrap = document.createElement('div');
    amountWrap.className = 'amount-wrap';
    amountWrap.style.flex = '1';
    const prefix = document.createElement('span');
    prefix.className = 'amount-prefix';
    prefix.textContent = 'Rp';
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.className = 'input';
    input.placeholder = 'No limit';
    input.setAttribute('aria-label', `Monthly budget limit for ${cat.name}`);
    input.dataset.catLimitInput = String(cat.id);
    input.value = cat.monthlyLimit ? formatDigits(cat.monthlyLimit) : '';
    attachRupiahMask(input, { allowEmpty: true });
    input.addEventListener('input', updateCategoryAllocationCaption);
    amountWrap.append(prefix, input);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-ghost';
    clearBtn.textContent = 'Clear';
    clearBtn.setAttribute('aria-label', `Clear budget limit for ${cat.name}`);
    clearBtn.addEventListener('click', () => {
      input.value = '';
      updateCategoryAllocationCaption();
    });

    inputCol.append(amountWrap, clearBtn);
    row.append(meta, progWrap, inputCol);
    wrap.appendChild(row);
  }

  updateCategoryAllocationCaption();
}

function renderAll(data) {
  currentOverview = data;
  selectedCycleDate = data.cycle.start;
  populateCycleSelect(data.selectableCycles, data.cycle.start);
  populateForms(data);
  renderOverviewTiles(data);
  renderAllocationBar(data);
  renderHabits(data);
  renderHabitCharts(data);
  renderCategoryBudgets(data);
}

async function refreshBudget(dateParam = selectedCycleDate, { autoOpenIfUnconfigured = false } = {}) {
  const errBanner = document.getElementById('budget-error');
  errBanner.hidden = true;
  try {
    const query = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
    const data = await api.get(`/api/budget${query}`);
    renderAll(data);
    if (autoOpenIfUnconfigured && !data.configured) {
      setEditorOpen(true);
    }
  } catch (err) {
    errBanner.textContent = err.message || 'Could not load budget overview';
    errBanner.hidden = false;
  }
}

function wireInteractions() {
  const salaryInput = document.getElementById('input-monthly-salary');
  const savingsInput = document.getElementById('input-savings-target');
  const extraInput = document.getElementById('input-extra-income');
  const overrideInput = document.getElementById('input-salary-override');

  attachRupiahMask(salaryInput, { allowEmpty: true });
  attachRupiahMask(savingsInput, { allowEmpty: true });
  attachRupiahMask(extraInput, { allowEmpty: true });
  attachRupiahMask(overrideInput, { allowEmpty: true });

  salaryInput.addEventListener('input', updateSpendablePreview);
  savingsInput.addEventListener('input', updateSpendablePreview);

  for (const btn of document.querySelectorAll('[data-savings-pct]')) {
    btn.addEventListener('click', () => {
      const pct = Number(btn.dataset.savingsPct || 0);
      const salary = parseRupiahInput(salaryInput.value) + getOtherMembersSalary();
      if (salary <= 0) {
        showToast('Enter your monthly salary first', 'warning');
        salaryInput.focus();
        return;
      }
      const target = Math.round((salary * pct) / 100);
      savingsInput.value = target > 0 ? formatDigits(target) : '0';
      updateSpendablePreview();
    });
  }

  document.getElementById('btn-toggle-income-editor').addEventListener('click', () => {
    const card = document.getElementById('income-editor-card');
    setEditorOpen(card.hidden);
  });

  document.getElementById('budget-cycle-select').addEventListener('change', (e) => {
    selectedCycleDate = e.target.value;
    refreshBudget(selectedCycleDate);
  });

  document.getElementById('profile-budget-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('err-monthlySalary').textContent = '';
    document.getElementById('err-savingsTarget').textContent = '';

    const monthlySalary = parseRupiahInput(salaryInput.value);
    const combinedSalary = monthlySalary + getOtherMembersSalary();
    const savingsTarget = parseRupiahInput(savingsInput.value);

    if (combinedSalary > 0 && savingsTarget > combinedSalary) {
      document.getElementById('err-savingsTarget').textContent =
        'Savings target cannot exceed combined monthly salary';
      return;
    }

    const btn = document.getElementById('btn-save-profile');
    btn.disabled = true;
    try {
      await api.put('/api/budget/profile', { monthlySalary, savingsTarget });
      showToast('Monthly salary & savings goal saved', 'success');
      await refreshBudget(selectedCycleDate);
    } catch (err) {
      if (err.fields) {
        for (const [k, msg] of Object.entries(err.fields)) {
          const el = document.getElementById(`err-${k}`);
          if (el) el.textContent = msg;
        }
      } else {
        showToast(err.message || 'Could not save salary settings', 'error');
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('cycle-income-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('err-extraIncome').textContent = '';
    document.getElementById('err-salaryOverride').textContent = '';

    const extraIncome = parseRupiahInput(extraInput.value);
    const rawOverride = overrideInput.value.trim();
    const salaryOverride = rawOverride === '' ? null : parseRupiahInput(rawOverride);
    const note = document.getElementById('input-cycle-note').value.trim();

    const btn = document.getElementById('btn-save-cycle-income');
    btn.disabled = true;
    try {
      const updated = await api.put('/api/budget/cycle', {
        cycleDate: selectedCycleDate || currentOverview.cycle.start,
        salaryOverride,
        extraIncome,
        note,
      });
      renderAll(updated);
      showToast('Cycle income adjustment saved', 'success');
    } catch (err) {
      if (err.fields) {
        for (const [k, msg] of Object.entries(err.fields)) {
          const el = document.getElementById(`err-${k}`);
          if (el) el.textContent = msg;
        }
      } else {
        showToast(err.message || 'Could not save cycle adjustment', 'error');
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-clear-cycle-income').addEventListener('click', async () => {
    const cycleDate = selectedCycleDate || currentOverview?.cycle?.start;
    if (!cycleDate) return;
    try {
      const updated = await api.del(`/api/budget/cycle?date=${encodeURIComponent(cycleDate)}`);
      renderAll(updated);
      showToast('Cycle override cleared', 'success');
    } catch (err) {
      showToast(err.message || 'Could not clear override', 'error');
    }
  });

  document.getElementById('btn-save-cat-budgets').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const inputs = document.querySelectorAll('[data-cat-limit-input]');
    const budgets = [];
    for (const inp of inputs) {
      const categoryId = Number(inp.dataset.catLimitInput);
      const val = parseRupiahInput(inp.value);
      budgets.push({
        categoryId,
        monthlyLimit: val > 0 ? val : null,
      });
    }
    btn.disabled = true;
    try {
      await api.put('/api/budget/categories', { budgets });
      showToast('Category budgets saved', 'success');
      await refreshBudget(selectedCycleDate);
    } catch (err) {
      showToast(err.message || 'Could not save category budgets', 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

initShell();
wireInteractions();
setOnExpenseSaved(() => refreshBudget(selectedCycleDate));
window.addEventListener('themechange', () => {
  if (currentOverview) {
    renderAllocationBar(currentOverview);
    renderHabitCharts(currentOverview);
  }
});

loadShellData().catch(() => {});
refreshBudget(null, { autoOpenIfUnconfigured: true });
subscribeLiveUpdates(
  ['expenses', 'categories', 'budget', 'workspace'],
  () => refreshBudget(selectedCycleDate),
  {
    isBusy: () =>
      !document.getElementById('salary-card')?.hidden ||
      !document.getElementById('cat-budgets-card')?.hidden,
  },
);
