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
} from './shell.js?v=10';

let currentOverview = null;
let selectedCycleDate = null;
let selectedMemberId = (() => {
  const raw = new URLSearchParams(window.location.search).get('memberId');
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
})();
let editingTargetUserId = null;
let historyChart = null;
let weekdayChart = null;

function syncMemberUrl(memberId) {
  const url = new URL(window.location.href);
  if (memberId) url.searchParams.set('memberId', String(memberId));
  else url.searchParams.delete('memberId');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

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

function getEditingMemberRow() {
  const list = currentOverview?.memberBreakdown || [];
  if (!list.length) return null;
  if (editingTargetUserId) {
    const match = list.find((m) => m.userId === editingTargetUserId);
    if (match) return match;
  }
  const me = currentOverview?.currentUserId
    ? list.find((m) => m.userId === currentOverview.currentUserId)
    : null;
  return me || list[0];
}

function getOtherMembersSalary() {
  const p = currentOverview?.profile;
  if (!p) return 0;
  const target = getEditingMemberRow();
  if (!target) {
    return Math.max(0, Number(p.monthlySalary || 0) - Number(p.mySalary ?? p.monthlySalary ?? 0));
  }
  return Math.max(0, Number(p.monthlySalary || 0) - Number(target.baseSalary || 0));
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
    const editing = getEditingMemberRow();
    const parts = members.map((m) => {
      const amt = editing && m.userId === editing.userId ? mySalary : m.monthlySalary;
      return `${m.displayName}: ${formatRupiah(amt)}`;
    });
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
  preview.textContent = `Workspace spendable budget: ${formatRupiah(spendable)} (${savePct}% savings goal)`;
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

function populateEditorFieldsForMember(data, memberRow) {
  const salaryInput = document.getElementById('input-monthly-salary');
  const salaryLabel = document.getElementById('label-monthly-salary');
  const savingsInput = document.getElementById('input-savings-target');
  const members = data.profile.memberSalaries || [];
  const isMe = memberRow && data.currentUserId === memberRow.userId;

  if (salaryLabel) {
    if (members.length <= 1) {
      salaryLabel.textContent = 'Monthly Salary (IDR)';
    } else if (isMe) {
      salaryLabel.textContent = 'Your Monthly Salary (IDR)';
    } else {
      salaryLabel.textContent = `${memberRow?.displayName || 'Member'}'s Monthly Salary (IDR)`;
    }
  }

  const targetSalary = memberRow ? memberRow.baseSalary : (data.profile.mySalary ?? data.profile.monthlySalary);
  salaryInput.value = targetSalary > 0 ? formatDigits(targetSalary) : '';
  savingsInput.value =
    data.profile.savingsTarget > 0
      ? formatDigits(data.profile.savingsTarget)
      : data.profile.monthlySalary > 0
        ? '0'
        : '';
  updateSpendablePreview();

  const heading = document.getElementById('cycle-override-heading');
  const whoSuffix = members.length > 1 && memberRow ? ` · ${memberRow.displayName}` : '';
  heading.textContent = `Cycle Adjustment (${formatDate(data.cycle.start, { includeYear: false })} – ${formatDate(data.cycle.end, { includeYear: false })}${whoSuffix})`;

  const extraInput = document.getElementById('input-extra-income');
  const overrideInput = document.getElementById('input-salary-override');
  const noteInput = document.getElementById('input-cycle-note');
  const clearBtn = document.getElementById('btn-clear-cycle-income');

  overrideInput.placeholder =
    targetSalary > 0
      ? `Default: ${formatRupiah(targetSalary)}`
      : 'Uses default salary';

  if (memberRow && memberRow.hasOverride) {
    extraInput.value =
      memberRow.extraIncome > 0 ? formatDigits(memberRow.extraIncome) : '';
    overrideInput.value =
      memberRow.salaryOverride !== null
        ? formatInputZeroOrDigits(memberRow.salaryOverride)
        : '';
    noteInput.value = memberRow.note || '';
    clearBtn.hidden = false;
  } else {
    extraInput.value = '';
    overrideInput.value = '';
    noteInput.value = '';
    clearBtn.hidden = true;
  }
}

function populateForms(data) {
  const members = data.memberBreakdown || [];
  const isShared = members.length > 1;
  const savingsTag = document.getElementById('savings-shared-tag');
  if (savingsTag) savingsTag.hidden = !isShared;

  const editorField = document.getElementById('editor-member-field');
  const editorSel = document.getElementById('input-editor-member');
  const canPickMember = isShared && Boolean(data.canEditAllMembers);

  if (editorField && editorSel) {
    editorField.hidden = !canPickMember;
    if (canPickMember) {
      if (
        !editingTargetUserId ||
        !members.some((m) => m.userId === editingTargetUserId)
      ) {
        editingTargetUserId = data.selectedMemberId || data.currentUserId || members[0]?.userId || null;
      }
      editorSel.replaceChildren();
      for (const m of members) {
        const opt = document.createElement('option');
        opt.value = String(m.userId);
        opt.textContent =
          m.userId === data.currentUserId ? `${m.displayName} (you)` : `${m.displayName} (${m.handle})`;
        if (m.userId === editingTargetUserId) opt.selected = true;
        editorSel.appendChild(opt);
      }
    } else {
      editingTargetUserId = data.currentUserId || members[0]?.userId || null;
    }
  }

  const targetRow = getEditingMemberRow();
  populateEditorFieldsForMember(data, targetRow);
}

function renderMemberFilterAndBreakdown(data) {
  const filterGroup = document.getElementById('budget-member-filter-group');
  const filterSel = document.getElementById('budget-member-select');
  const card = document.getElementById('budget-members-card');
  const wrap = document.getElementById('budget-members-wrap');
  const catSharedTag = document.getElementById('cat-limits-shared-tag');

  const breakdown = data.memberBreakdown || [];
  const isShared = breakdown.length > 1;

  if (filterGroup) filterGroup.hidden = !isShared;
  if (card) card.hidden = !isShared;
  if (catSharedTag) catSharedTag.hidden = !(isShared && data.isMemberFiltered);

  if (!isShared) return;

  if (filterSel) {
    filterSel.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = 'All members';
    filterSel.appendChild(allOpt);
    for (const m of breakdown) {
      const opt = document.createElement('option');
      opt.value = String(m.userId);
      opt.textContent = m.displayName;
      if (data.selectedMemberId === m.userId) opt.selected = true;
      filterSel.appendChild(opt);
    }
  }

  if (!wrap) return;
  wrap.replaceChildren();

  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Member</th>
        <th class="col-amount">Base Salary</th>
        <th class="col-amount">Extra / Adj</th>
        <th class="col-amount">Spent</th>
        <th class="col-amount">Net</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const m of breakdown) {
    const tr = document.createElement('tr');
    tr.className = `row-selectable ${data.selectedMemberId === m.userId ? 'is-active-member' : ''}`.trim();
    tr.title = 'Click to filter Budget & Habits to this member';
    tr.addEventListener('click', () => {
      selectedMemberId = selectedMemberId === m.userId ? null : m.userId;
      syncMemberUrl(selectedMemberId);
      refreshBudget(selectedCycleDate);
    });

    const tdName = document.createElement('td');
    const nm = document.createElement('div');
    nm.textContent = m.userId === data.currentUserId ? `${m.displayName} (you)` : m.displayName;
    const sub = document.createElement('div');
    sub.className = 'member-cell-sub tabular';
    sub.textContent = `${m.entryCount} ${m.entryCount === 1 ? 'entry' : 'entries'} · ${m.spendSharePct}% of spend`;
    tdName.append(nm, sub);

    const tdBase = document.createElement('td');
    tdBase.className = 'col-amount';
    tdBase.textContent = formatRupiah(m.baseSalary);
    if (m.salaryOverride !== null) {
      const ov = document.createElement('div');
      ov.className = 'member-cell-sub';
      ov.textContent = `Override: ${formatRupiah(m.salaryOverride)}`;
      tdBase.appendChild(ov);
    }

    const tdExtra = document.createElement('td');
    tdExtra.className = 'col-amount';
    if (m.extraIncome > 0) {
      tdExtra.textContent = `+${formatRupiah(m.extraIncome)}`;
    } else if (m.salaryOverride !== null) {
      tdExtra.textContent = 'Override';
    } else {
      tdExtra.textContent = '—';
      tdExtra.classList.add('muted');
    }
    if (m.note) {
      const noteDiv = document.createElement('div');
      noteDiv.className = 'member-cell-sub';
      noteDiv.textContent = m.note;
      tdExtra.appendChild(noteDiv);
    }

    const tdSpent = document.createElement('td');
    tdSpent.className = 'col-amount';
    tdSpent.textContent = formatRupiah(m.spent);

    const tdNet = document.createElement('td');
    tdNet.className = `col-amount ${m.net < 0 ? 'text-danger' : m.net > 0 ? 'text-success' : ''}`.trim();
    tdNet.textContent = formatRupiah(m.net);
    if (m.savingsRatePct !== null) {
      const pctDiv = document.createElement('div');
      pctDiv.className = 'member-cell-sub tabular';
      pctDiv.textContent = `${m.savingsRatePct}%`;
      tdNet.appendChild(pctDiv);
    }

    tr.append(tdName, tdBase, tdExtra, tdSpent, tdNet);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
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
    const goalForColor = data.isMemberFiltered ? 0 : income.savingsTarget;
    savEl.classList.add(
      netVal < 0 ? 'text-danger' : netVal < goalForColor ? 'text-warning' : 'text-success',
    );
    if (data.isMemberFiltered && income.workspaceSavingsTarget > 0) {
      savCap.textContent = `${netPct}% of member income (workspace goal: ${formatRupiah(income.workspaceSavingsTarget)})`;
    } else {
      savCap.textContent = isCurrentCycle
        ? `${netPct}% of income (projected spend ${formatRupiah(spending.projectedSpend)})`
        : `${netPct}% of income kept`;
    }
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
  if (income.totalIncome > 0 && !data.isMemberFiltered) {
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

function scorePillClass(score) {
  if (score >= 75) return 'status-pill status-on_track';
  if (score >= 50) return 'status-pill status-warning';
  return 'status-pill status-over';
}

function renderAiCoach(insight) {
  const body = document.getElementById('ai-coach-body');
  const meta = document.getElementById('ai-coach-meta');
  if (!body || !meta) return;
  body.replaceChildren();

  if (!insight) {
    meta.textContent = 'Powered by Google Colab';
    const row = document.createElement('div');
    row.className = 'budget-cta-row';
    const text = document.createElement('span');
    text.className = 'muted small';
    text.textContent =
      'No AI analysis yet. Generate a Colab AI token in Workspace, then run colab/habit_analyzer.ipynb in Google Colab.';
    const link = document.createElement('a');
    link.href = '/workspace#ai-token-section';
    link.className = 'btn btn-secondary';
    link.textContent = 'Set up Colab token';
    row.append(text, link);
    body.appendChild(row);
    return;
  }

  const when = new Date(insight.generatedAt);
  const whenLabel = Number.isNaN(when.getTime())
    ? insight.generatedAt
    : when.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  meta.textContent = `${formatDate(insight.periodStart, { includeYear: false })} – ${formatDate(insight.periodEnd)} · ${insight.modelName} · ${whenLabel}`;

  const scoresRow = document.createElement('div');
  scoresRow.className = 'ai-scores-row';

  const makeScoreBox = (label, score) => {
    const box = document.createElement('div');
    box.className = 'ai-score-box';
    const k = document.createElement('span');
    k.className = 'muted small';
    k.textContent = label;
    const pill = document.createElement('span');
    pill.className = scorePillClass(score);
    pill.textContent = `${score}/100`;
    box.append(k, pill);
    return box;
  };

  scoresRow.append(
    makeScoreBox('Spending Habit', insight.spendingScore),
    makeScoreBox('Saving Habit', insight.savingScore),
  );
  body.appendChild(scoresRow);

  const summaryEl = document.createElement('p');
  summaryEl.className = 'ai-summary';
  summaryEl.textContent = insight.summary;
  body.appendChild(summaryEl);

  if (Array.isArray(insight.findings) && insight.findings.length > 0) {
    const list = document.createElement('div');
    list.className = 'takeaways-list';
    for (const f of insight.findings) {
      const item = document.createElement('div');
      const tone = ['positive', 'warning', 'danger'].includes(f.tone) ? `tone-${f.tone}` : '';
      item.className = `takeaway-item ${tone}`.trim();

      const head = document.createElement('div');
      head.className = 'ai-finding-head';
      const tag = document.createElement('span');
      tag.className = 'status-pill';
      tag.textContent = f.area;
      const title = document.createElement('span');
      title.textContent = f.title;
      head.append(tag, title);

      const detail = document.createElement('div');
      detail.className = 'muted small';
      detail.textContent = f.detail;

      item.append(head, detail);
      list.appendChild(item);
    }
    body.appendChild(list);
  }

  if (Array.isArray(insight.tips) && insight.tips.length > 0) {
    const tipsWrap = document.createElement('div');
    tipsWrap.className = 'ai-tips-wrap';
    const label = document.createElement('div');
    label.className = 'overline';
    label.textContent = 'Next Actions';
    const ol = document.createElement('ol');
    ol.className = 'ai-tips-list';
    for (const tip of insight.tips) {
      const li = document.createElement('li');
      li.textContent = tip;
      ol.appendChild(li);
    }
    tipsWrap.append(label, ol);
    body.appendChild(tipsWrap);
  }
}

async function refreshAiCoach() {
  try {
    const res = await api.get('/api/ai/latest');
    const colabLink = document.getElementById('btn-open-colab');
    if (colabLink && res?.colabUrl) {
      colabLink.href = res.colabUrl;
    }
    renderAiCoach(res?.insight || null);
  } catch {
    renderAiCoach(null);
  }
}

function renderAll(data) {
  currentOverview = data;
  selectedCycleDate = data.cycle.start;
  populateCycleSelect(data.selectableCycles, data.cycle.start);
  populateForms(data);
  renderOverviewTiles(data);
  renderMemberFilterAndBreakdown(data);
  renderAllocationBar(data);
  renderHabits(data);
  renderHabitCharts(data);
  renderCategoryBudgets(data);
}

async function refreshBudget(dateParam = selectedCycleDate, { autoOpenIfUnconfigured = false } = {}) {
  const errBanner = document.getElementById('budget-error');
  errBanner.hidden = true;
  try {
    const params = new URLSearchParams();
    if (dateParam) params.set('date', dateParam);
    if (selectedMemberId) params.set('memberId', String(selectedMemberId));
    const qs = params.toString();
    const data = await api.get(`/api/budget${qs ? `?${qs}` : ''}`);
    renderAll(data);
    if (autoOpenIfUnconfigured && !data.configured) {
      setEditorOpen(true);
    }
  } catch (err) {
    if (selectedMemberId && err.status === 404) {
      selectedMemberId = null;
      syncMemberUrl(null);
      return refreshBudget(dateParam, { autoOpenIfUnconfigured });
    }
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

  const memberFilterSel = document.getElementById('budget-member-select');
  if (memberFilterSel) {
    memberFilterSel.addEventListener('change', (e) => {
      const val = Number(e.target.value);
      selectedMemberId = Number.isInteger(val) && val > 0 ? val : null;
      syncMemberUrl(selectedMemberId);
      refreshBudget(selectedCycleDate);
    });
  }

  const editorMemberSel = document.getElementById('input-editor-member');
  if (editorMemberSel) {
    editorMemberSel.addEventListener('change', (e) => {
      const val = Number(e.target.value);
      editingTargetUserId = Number.isInteger(val) && val > 0 ? val : null;
      const targetRow = getEditingMemberRow();
      if (currentOverview && targetRow) {
        populateEditorFieldsForMember(currentOverview, targetRow);
      }
    });
  }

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

    const payload = { monthlySalary, savingsTarget };
    if (
      currentOverview?.canEditAllMembers &&
      editingTargetUserId &&
      editingTargetUserId !== currentOverview.currentUserId
    ) {
      payload.targetUserId = editingTargetUserId;
    }

    const btn = document.getElementById('btn-save-profile');
    btn.disabled = true;
    try {
      await api.put('/api/budget/profile', payload);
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

    const payload = {
      cycleDate: selectedCycleDate || currentOverview.cycle.start,
      salaryOverride,
      extraIncome,
      note,
    };
    if (
      currentOverview?.canEditAllMembers &&
      editingTargetUserId &&
      editingTargetUserId !== currentOverview.currentUserId
    ) {
      payload.targetUserId = editingTargetUserId;
    }

    const btn = document.getElementById('btn-save-cycle-income');
    btn.disabled = true;
    try {
      await api.put('/api/budget/cycle', payload);
      await refreshBudget(selectedCycleDate);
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
    const params = new URLSearchParams({ date: cycleDate });
    if (
      currentOverview?.canEditAllMembers &&
      editingTargetUserId &&
      editingTargetUserId !== currentOverview.currentUserId
    ) {
      params.set('targetUserId', String(editingTargetUserId));
    }
    try {
      await api.del(`/api/budget/cycle?${params.toString()}`);
      await refreshBudget(selectedCycleDate);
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
refreshAiCoach();
subscribeLiveUpdates(
  ['expenses', 'categories', 'budget', 'workspace', 'ai'],
  (topic) => {
    if (topic === 'ai') return refreshAiCoach();
    if (topic === 'resume') refreshAiCoach();
    return refreshBudget(selectedCycleDate);
  },
  {
    isBusy: () =>
      !document.getElementById('salary-card')?.hidden ||
      !document.getElementById('cat-budgets-card')?.hidden,
  },
);
