import { api } from './api.js?v=4';
import { formatDigits, parseRupiahInput, formatRupiah, formatDate } from './format.js?v=5';
import { showToast, subscribeLiveUpdates } from './shell.js?v=10';

const GOAL_COLORS = ['#10B981', '#38BDF8', '#F59E0B', '#A78BFA', '#F472B6', '#2DD4BF'];
let goalsState = [];
let showArchived = false;
const expandedLedgers = new Set();
let editingGoal = null;
let entryGoal = null;
let entryType = 'add';

function getTodayIso() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(now);
}

function openGoalModal(existing = null) {
  editingGoal = existing;
  const backdrop = document.getElementById('goal-modal-backdrop');
  if (!backdrop) return;
  const title = document.getElementById('goal-modal-title');
  const nameInput = document.getElementById('goal-name');
  const targetInput = document.getElementById('goal-target');
  const startWrap = document.getElementById('goal-initial-wrap');
  const startInput = document.getElementById('goal-initial');
  const dateInput = document.getElementById('goal-target-date');
  const colorInput = document.getElementById('goal-color');
  const errEl = document.getElementById('goal-modal-error');

  errEl.hidden = true;
  errEl.textContent = '';
  title.textContent = existing ? 'Edit goal' : 'New savings goal';
  nameInput.value = existing ? existing.name : '';
  targetInput.value = existing ? formatDigits(existing.targetIdr) : '';
  startWrap.hidden = Boolean(existing);
  startInput.value = '';
  dateInput.value = existing?.targetDate || '';
  colorInput.value = existing?.color || GOAL_COLORS[goalsState.length % GOAL_COLORS.length];

  targetInput.oninput = () => { targetInput.value = formatDigits(targetInput.value); };
  startInput.oninput = () => { startInput.value = formatDigits(startInput.value); };

  backdrop.hidden = false;
  if (window.AppMotion) {
    window.AppMotion.animateModalOpen(backdrop.querySelector('.modal-panel'));
  }
  nameInput.focus();
}

function openEntryModal(goal, type = 'add') {
  entryGoal = goal;
  entryType = type;
  const backdrop = document.getElementById('goal-entry-backdrop');
  if (!backdrop) return;
  document.getElementById('goal-entry-title').textContent = goal.name;
  document.getElementById('goal-entry-balance').textContent =
    `Saved: ${formatRupiah(goal.savedIdr)} / ${formatRupiah(goal.targetIdr)}`;
  document.getElementById('goal-entry-amount').value = '';
  document.getElementById('goal-entry-note').value = '';
  document.getElementById('goal-entry-date').value = getTodayIso();
  document.getElementById('goal-entry-error').hidden = true;
  syncEntryTypeTabs();

  const amtEl = document.getElementById('goal-entry-amount');
  amtEl.oninput = () => { amtEl.value = formatDigits(amtEl.value); };

  backdrop.hidden = false;
  if (window.AppMotion) {
    window.AppMotion.animateModalOpen(backdrop.querySelector('.modal-panel'));
  }
  amtEl.focus();
}

function syncEntryTypeTabs() {
  for (const btn of document.querySelectorAll('[data-goal-entry-type]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.goalEntryType === entryType));
  }
  const submitBtn = document.getElementById('goal-entry-submit');
  if (submitBtn) {
    submitBtn.textContent = entryType === 'withdraw' ? 'Withdraw' : 'Add funds';
    submitBtn.className = entryType === 'withdraw' ? 'btn btn-danger' : 'btn btn-primary';
  }
}

function renderGoals(payload) {
  const wrap = document.getElementById('goals-list-wrap');
  const summaryEl = document.getElementById('goals-summary-pill');
  if (!wrap) return;
  goalsState = payload?.goals || [];
  const totals = payload?.totals || { activeCount: 0, completedCount: 0, totalSavedIdr: 0, totalTargetIdr: 0, progressPct: 0 };

  if (summaryEl) {
    if (totals.activeCount === 0) {
      summaryEl.hidden = true;
    } else {
      summaryEl.hidden = false;
      summaryEl.textContent = `${formatRupiah(totals.totalSavedIdr)} / ${formatRupiah(totals.totalTargetIdr)} (${totals.progressPct}%)`;
    }
  }

  wrap.replaceChildren();
  const visible = goalsState.filter((g) => showArchived || !g.archived);
  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent =
      goalsState.length > 0 && !showArchived
        ? 'All goals are archived. Toggle "Show archived" to view them.'
        : 'Create standalone goals like Emergency Fund, Travel, or Laptop to track progress with your household.';
    empty.appendChild(p);
    wrap.appendChild(empty);
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'goals-grid';

  for (const g of visible) {
    const card = document.createElement('article');
    card.className = `goal-card${g.archived ? ' is-archived' : ''}`;

    const head = document.createElement('div');
    head.className = 'goal-card-head';

    const titleRow = document.createElement('div');
    titleRow.className = 'goal-title-row';
    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.style.backgroundColor = g.color;
    const name = document.createElement('span');
    name.className = 'goal-name';
    name.textContent = g.name;
    titleRow.append(dot, name);
    if (g.completed) {
      const donePill = document.createElement('span');
      donePill.className = 'status-pill status-on_track';
      donePill.textContent = 'Completed';
      titleRow.appendChild(donePill);
    }
    if (g.archived) {
      const archPill = document.createElement('span');
      archPill.className = 'status-pill';
      archPill.textContent = 'Archived';
      titleRow.appendChild(archPill);
    }

    const pctEl = document.createElement('span');
    pctEl.className = 'tabular small muted';
    pctEl.textContent = `${g.progressPct}%`;
    head.append(titleRow, pctEl);

    const amounts = document.createElement('div');
    amounts.className = 'goal-amounts';
    const saved = document.createElement('strong');
    saved.textContent = formatRupiah(g.savedIdr);
    const target = document.createElement('span');
    target.className = 'muted';
    target.textContent = `of ${formatRupiah(g.targetIdr)}`;
    amounts.append(saved, target);

    const track = document.createElement('div');
    track.className = 'progress-track thick';
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuenow', String(Math.round(Math.min(100, g.progressPct))));
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    fill.style.width = `${Math.min(100, Math.max(0, g.progressPct))}%`;
    fill.style.backgroundColor = g.color;
    track.appendChild(fill);

    const meta = document.createElement('div');
    meta.className = 'goal-meta-row';
    const leftMeta = document.createElement('span');
    leftMeta.textContent = g.completed
      ? 'Target reached'
      : `${formatRupiah(g.remainingIdr)} left`;
    const rightMeta = document.createElement('span');
    rightMeta.textContent = g.targetDate ? `Target ${formatDate(g.targetDate)}` : 'No deadline';
    meta.append(leftMeta, rightMeta);

    const actions = document.createElement('div');
    actions.className = 'goal-actions';
    if (!g.archived) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn btn-primary';
      addBtn.textContent = '+ Add';
      addBtn.addEventListener('click', () => openEntryModal(g, 'add'));

      const wdBtn = document.createElement('button');
      wdBtn.type = 'button';
      wdBtn.className = 'btn btn-secondary';
      wdBtn.textContent = 'Withdraw';
      wdBtn.disabled = g.savedIdr <= 0;
      wdBtn.addEventListener('click', () => openEntryModal(g, 'withdraw'));
      actions.append(addBtn, wdBtn);
    }

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => openGoalModal(g));

    const archBtn = document.createElement('button');
    archBtn.type = 'button';
    archBtn.className = 'btn btn-ghost';
    archBtn.textContent = g.archived ? 'Restore' : 'Archive';
    archBtn.addEventListener('click', async () => {
      try {
        await api.put(`/api/goals/${g.id}`, { archived: !g.archived });
        showToast(g.archived ? 'Goal restored' : 'Goal archived', 'success');
        await loadGoals();
      } catch (err) {
        showToast(err.message || 'Could not update goal', 'error');
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost text-danger';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      if (!window.confirm(`Delete goal "${g.name}" and its contribution history?`)) return;
      try {
        await api.del(`/api/goals/${g.id}`);
        showToast('Goal deleted', 'success');
        await loadGoals();
      } catch (err) {
        showToast(err.message || 'Could not delete goal', 'error');
      }
    });

    const histBtn = document.createElement('button');
    histBtn.type = 'button';
    histBtn.className = 'btn btn-ghost';
    const isOpen = expandedLedgers.has(g.id);
    histBtn.textContent = `Log (${g.entries.length})`;
    histBtn.setAttribute('aria-expanded', String(isOpen));

    const ledger = document.createElement('div');
    ledger.className = 'goal-ledger';
    ledger.hidden = !isOpen;
    if (g.entries.length === 0) {
      const none = document.createElement('span');
      none.className = 'muted small';
      none.textContent = 'No contributions yet.';
      ledger.appendChild(none);
    } else {
      for (const e of g.entries) {
        const row = document.createElement('div');
        row.className = 'goal-ledger-row';
        const left = document.createElement('div');
        left.className = 'goal-ledger-left';
        const topLine = document.createElement('span');
        topLine.textContent = e.note || (e.deltaIdr > 0 ? 'Contribution' : 'Withdrawal');
        const subLine = document.createElement('span');
        subLine.className = 'muted';
        subLine.textContent = `${formatDate(e.entryDate)} · ${e.authorName}`;
        left.append(topLine, subLine);

        const right = document.createElement('div');
        right.className = 'goal-ledger-right';
        const delta = document.createElement('span');
        delta.className = `tabular ${e.deltaIdr > 0 ? 'text-success' : 'text-danger'}`;
        delta.textContent = `${e.deltaIdr > 0 ? '+' : ''}${formatRupiah(e.deltaIdr)}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-ghost btn-xs';
        rm.textContent = '×';
        rm.setAttribute('aria-label', 'Delete entry');
        rm.addEventListener('click', async () => {
          try {
            await api.del(`/api/goals/${g.id}/entries/${e.id}`);
            showToast('Entry removed', 'success');
            await loadGoals();
          } catch (err) {
            showToast(err.message || 'Could not remove entry', 'error');
          }
        });
        right.append(delta, rm);
        row.append(left, right);
        ledger.appendChild(row);
      }
    }

    histBtn.addEventListener('click', () => {
      if (expandedLedgers.has(g.id)) {
        expandedLedgers.delete(g.id);
        ledger.hidden = true;
        histBtn.setAttribute('aria-expanded', 'false');
      } else {
        expandedLedgers.add(g.id);
        ledger.hidden = false;
        histBtn.setAttribute('aria-expanded', 'true');
      }
    });

    actions.append(histBtn, editBtn, archBtn, delBtn);
    card.append(head, amounts, track, meta, actions, ledger);
    grid.appendChild(card);
  }

  wrap.appendChild(grid);
}

async function loadGoals() {
  try {
    const res = await api.get('/api/goals');
    renderGoals(res);
  } catch (err) {
    showToast(err.message || 'Could not load savings goals', 'error');
  }
}

function wireGoalsEvents() {
  const newBtn = document.getElementById('btn-new-goal');
  if (newBtn) newBtn.addEventListener('click', () => openGoalModal(null));

  const archToggle = document.getElementById('toggle-archived-goals');
  if (archToggle) {
    archToggle.addEventListener('change', (e) => {
      showArchived = Boolean(e.target.checked);
      loadGoals();
    });
  }

  const goalBackdrop = document.getElementById('goal-modal-backdrop');
  const closeGoal = () => { if (goalBackdrop) goalBackdrop.hidden = true; };
  document.getElementById('goal-modal-close')?.addEventListener('click', closeGoal);
  document.getElementById('goal-modal-cancel')?.addEventListener('click', closeGoal);
  goalBackdrop?.addEventListener('click', (e) => { if (e.target === goalBackdrop) closeGoal(); });

  document.getElementById('goal-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('goal-modal-error');
    errEl.hidden = true;
    const name = document.getElementById('goal-name').value.trim();
    const targetIdr = parseRupiahInput(document.getElementById('goal-target').value);
    const initialSavedIdr = parseRupiahInput(document.getElementById('goal-initial').value) || 0;
    const targetDate = document.getElementById('goal-target-date').value || null;
    const color = document.getElementById('goal-color').value || '#10B981';

    if (!name || !targetIdr || targetIdr <= 0) {
      errEl.textContent = 'Enter a goal name and a target amount greater than 0.';
      errEl.hidden = false;
      return;
    }

    const submitBtn = document.getElementById('goal-modal-submit');
    submitBtn.disabled = true;
    try {
      if (editingGoal) {
        await api.put(`/api/goals/${editingGoal.id}`, { name, targetIdr, targetDate, color });
        showToast('Goal updated', 'success');
      } else {
        await api.post('/api/goals', { name, targetIdr, initialSavedIdr, targetDate, color });
        showToast('Goal created', 'success');
      }
      closeGoal();
      await loadGoals();
    } catch (err) {
      errEl.textContent = err.message || 'Could not save goal';
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  const entryBackdrop = document.getElementById('goal-entry-backdrop');
  const closeEntry = () => { if (entryBackdrop) entryBackdrop.hidden = true; };
  document.getElementById('goal-entry-close')?.addEventListener('click', closeEntry);
  document.getElementById('goal-entry-cancel')?.addEventListener('click', closeEntry);
  entryBackdrop?.addEventListener('click', (e) => { if (e.target === entryBackdrop) closeEntry(); });

  for (const btn of document.querySelectorAll('[data-goal-entry-type]')) {
    btn.addEventListener('click', () => {
      entryType = btn.dataset.goalEntryType === 'withdraw' ? 'withdraw' : 'add';
      syncEntryTypeTabs();
    });
  }

  document.getElementById('goal-entry-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!entryGoal) return;
    const errEl = document.getElementById('goal-entry-error');
    errEl.hidden = true;
    const amount = parseRupiahInput(document.getElementById('goal-entry-amount').value);
    const note = document.getElementById('goal-entry-note').value.trim();
    const entryDate = document.getElementById('goal-entry-date').value;
    if (!amount || amount <= 0) {
      errEl.textContent = 'Enter an amount greater than 0.';
      errEl.hidden = false;
      return;
    }
    const submitBtn = document.getElementById('goal-entry-submit');
    submitBtn.disabled = true;
    try {
      await api.post(`/api/goals/${entryGoal.id}/entries`, {
        type: entryType,
        amount,
        note,
        entryDate,
      });
      closeEntry();
      expandedLedgers.add(entryGoal.id);
      showToast(entryType === 'withdraw' ? 'Withdrawal recorded' : 'Contribution added', 'success');
      await loadGoals();
    } catch (err) {
      errEl.textContent = err.message || 'Could not record entry';
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

if (document.getElementById('goals-section')) {
  wireGoalsEvents();
  loadGoals();
  subscribeLiveUpdates(['savings'], () => loadGoals(), {
    isBusy: () =>
      !document.getElementById('goal-modal-backdrop')?.hidden ||
      !document.getElementById('goal-entry-backdrop')?.hidden,
  });
}
