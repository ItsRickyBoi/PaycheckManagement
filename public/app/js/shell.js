import { api } from './api.js?v=4';
import { formatDigits, parseRupiahInput, formatRupiah } from './format.js?v=4';

let categoriesCache = [];
let presetsCache = null;
let onExpenseSavedCallback = null;

export function showToast(message, type = 'success') {
  let stack = document.getElementById('toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'toast-stack';
    stack.className = 'toast-stack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  const item = document.createElement('div');
  item.className = `toast toast-${type}`;
  item.textContent = message;
  stack.appendChild(item);
  setTimeout(() => {
    item.remove();
  }, 4000);
}

export async function loadShellData({ force = false } = {}) {
  if (!categoriesCache.length || force) {
    const { categories } = await api.get('/api/categories');
    categoriesCache = categories;
  }
  if (!presetsCache || force) {
    presetsCache = await api.get('/api/cycles');
  }
  return { categories: categoriesCache, presets: presetsCache };
}

export function getCachedCategories() {
  return categoriesCache;
}

export function setOnExpenseSaved(fn) {
  onExpenseSavedCallback = fn;
}

function renderCategoryPicker(container, activeCategories, selectedId, onSelect) {
  container.replaceChildren();
  for (const cat of activeCategories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-option';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(cat.id === selectedId));
    btn.dataset.id = String(cat.id);

    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.style.backgroundColor = cat.color;

    const label = document.createElement('span');
    label.textContent = cat.name;

    btn.append(dot, label);
    btn.addEventListener('click', () => {
      onSelect(cat.id);
      for (const child of container.children) {
        child.setAttribute('aria-checked', String(Number(child.dataset.id) === cat.id));
      }
    });
    container.appendChild(btn);
  }
}

function ensureExpenseModal() {
  let backdrop = document.getElementById('expense-modal-backdrop');
  if (backdrop) return backdrop;

  backdrop = document.createElement('div');
  backdrop.id = 'expense-modal-backdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.hidden = true;
  backdrop.innerHTML = `
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="expense-modal-title">
      <div class="modal-header">
        <h2 class="modal-title" id="expense-modal-title">Add spending</h2>
        <button type="button" class="btn btn-ghost btn-icon" id="expense-modal-close" aria-label="Close modal">&times;</button>
      </div>
      <div class="banner-error" id="expense-modal-banner" role="alert" hidden></div>
      <form id="expense-form" class="form-stack" novalidate>
        <div class="field">
          <label class="field-label" for="expense-amount">Amount (IDR)</label>
          <div class="amount-wrap">
            <span class="amount-prefix">Rp</span>
            <input class="input" id="expense-amount" name="amount" type="text" inputmode="numeric" autocomplete="off" placeholder="25.000" required aria-describedby="err-amount">
          </div>
          <div class="field-error" id="err-amount" aria-live="polite"></div>
        </div>

        <div class="field">
          <label class="field-label" for="expense-description">Description</label>
          <input class="input" id="expense-description" name="description" type="text" maxlength="200" placeholder="Lunch at warung" required aria-describedby="err-description">
          <div class="field-error" id="err-description" aria-live="polite"></div>
        </div>

        <div class="field">
          <span class="field-label" id="expense-category-label">Category</span>
          <div class="chip-picker" id="expense-category-chips" role="radiogroup" aria-labelledby="expense-category-label"></div>
          <div class="field-error" id="err-categoryId" aria-live="polite"></div>
        </div>

        <div class="field">
          <label class="field-label" for="expense-date">Date (Asia/Jakarta)</label>
          <input class="input" id="expense-date" name="spentOn" type="date" required aria-describedby="err-spentOn">
          <div class="field-error" id="err-spentOn" aria-live="polite"></div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="expense-modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="expense-modal-submit">Save</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);
  return backdrop;
}

export async function openExpenseModal(existing = null, triggerEl = null) {
  const backdrop = ensureExpenseModal();
  const { categories, presets } = await loadShellData();

  const titleEl = backdrop.querySelector('#expense-modal-title');
  const form = backdrop.querySelector('#expense-form');
  const amountInput = backdrop.querySelector('#expense-amount');
  const descInput = backdrop.querySelector('#expense-description');
  const dateInput = backdrop.querySelector('#expense-date');
  const chipsWrap = backdrop.querySelector('#expense-category-chips');
  const banner = backdrop.querySelector('#expense-modal-banner');
  const submitBtn = backdrop.querySelector('#expense-modal-submit');

  const clearErrors = () => {
    banner.hidden = true;
    banner.textContent = '';
    for (const el of backdrop.querySelectorAll('.field-error')) el.textContent = '';
    for (const el of backdrop.querySelectorAll('[aria-invalid="true"]')) {
      el.removeAttribute('aria-invalid');
    }
  };
  clearErrors();

  const activeCategories = categories.filter(
    (c) => !c.archived || (existing && c.id === existing.categoryId),
  );
  let selectedCategoryId = existing
    ? existing.categoryId
    : activeCategories[0]
      ? activeCategories[0].id
      : null;

  renderCategoryPicker(chipsWrap, activeCategories, selectedCategoryId, (id) => {
    selectedCategoryId = id;
  });

  titleEl.textContent = existing ? 'Edit spending' : 'Add spending';
  submitBtn.textContent = existing ? 'Save changes' : 'Save';
  amountInput.value = existing ? formatDigits(existing.amount) : '';
  descInput.value = existing ? existing.description : '';
  dateInput.max = presets.maxDate;
  dateInput.value = existing ? existing.spentOn : presets.today;

  amountInput.oninput = () => {
    amountInput.value = formatDigits(amountInput.value);
  };

  function close() {
    backdrop.hidden = true;
    document.removeEventListener('keydown', onKeyDown);
    if (triggerEl && typeof triggerEl.focus === 'function') triggerEl.focus();
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  backdrop.querySelector('#expense-modal-close').onclick = close;
  backdrop.querySelector('#expense-modal-cancel').onclick = close;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  document.addEventListener('keydown', onKeyDown);

  form.onsubmit = async (e) => {
    e.preventDefault();
    clearErrors();
    const amount = parseRupiahInput(amountInput.value);
    const description = descInput.value.trim();
    const spentOn = dateInput.value;

    let hasClientError = false;
    if (!amount || amount <= 0) {
      backdrop.querySelector('#err-amount').textContent = 'Enter an amount greater than 0';
      amountInput.setAttribute('aria-invalid', 'true');
      hasClientError = true;
    }
    if (!description) {
      backdrop.querySelector('#err-description').textContent = 'Enter a description';
      descInput.setAttribute('aria-invalid', 'true');
      hasClientError = true;
    }
    if (!selectedCategoryId) {
      backdrop.querySelector('#err-categoryId').textContent = 'Select a category';
      hasClientError = true;
    }
    if (!spentOn) {
      backdrop.querySelector('#err-spentOn').textContent = 'Pick a valid date';
      dateInput.setAttribute('aria-invalid', 'true');
      hasClientError = true;
    }
    if (hasClientError) return;

    submitBtn.disabled = true;
    try {
      const payload = {
        amount,
        description,
        categoryId: selectedCategoryId,
        spentOn,
      };
      const saved = existing
        ? await api.put(`/api/expenses/${existing.id}`, payload)
        : await api.post('/api/expenses', payload);

      close();
      showToast(existing ? 'Spending updated' : 'Spending saved', 'success');
      if (onExpenseSavedCallback) await onExpenseSavedCallback(saved.expense);
    } catch (err) {
      if (err.fields) {
        for (const [k, msg] of Object.entries(err.fields)) {
          const errEl = backdrop.querySelector(`#err-${k}`);
          if (errEl) errEl.textContent = msg;
        }
      } else {
        banner.textContent = err.message || 'Could not save spending';
        banner.hidden = false;
      }
    } finally {
      submitBtn.disabled = false;
    }
  };

  backdrop.hidden = false;
  amountInput.focus();
}

export function confirmDeleteExpense(expense, onConfirm, triggerEl = null) {
  let backdrop = document.getElementById('delete-modal-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'delete-modal-backdrop';
    backdrop.className = 'modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
        <div class="modal-header">
          <h2 class="modal-title" id="delete-modal-title">Delete spending entry?</h2>
        </div>
        <p id="delete-modal-desc" class="muted"></p>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="delete-modal-cancel">Cancel</button>
          <button type="button" class="btn btn-danger" id="delete-modal-confirm">Delete</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
  }

  const desc = backdrop.querySelector('#delete-modal-desc');
  desc.textContent = `Delete "${expense.description}" (${formatRupiah(expense.amount)} on ${expense.spentOn})? This cannot be undone.`;

  function close() {
    backdrop.hidden = true;
    if (triggerEl && typeof triggerEl.focus === 'function') triggerEl.focus();
  }

  backdrop.querySelector('#delete-modal-cancel').onclick = close;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  const confirmBtn = backdrop.querySelector('#delete-modal-confirm');
  confirmBtn.onclick = async () => {
    confirmBtn.disabled = true;
    try {
      await api.del(`/api/expenses/${expense.id}`);
      close();
      showToast('Entry deleted', 'success');
      if (onConfirm) await onConfirm();
    } catch (err) {
      showToast(err.message || 'Could not delete entry', 'error');
    } finally {
      confirmBtn.disabled = false;
    }
  };

  backdrop.hidden = false;
  confirmBtn.focus();
}

const SUN_ICON_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="4"></circle>
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>
  </svg>
`;

const MOON_ICON_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"></path>
  </svg>
`;

function syncThemeToggleIcon(themeBtn) {
  if (!themeBtn || !window.AppTheme) return;
  const cur = window.AppTheme.get();
  themeBtn.innerHTML = cur === 'dark' ? SUN_ICON_SVG : MOON_ICON_SVG;
  themeBtn.setAttribute(
    'aria-label',
    cur === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
  );
  themeBtn.title = cur === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
}

export function initShell() {
  const themeBtn = document.getElementById('btn-theme-toggle');
  if (themeBtn) {
    syncThemeToggleIcon(themeBtn);
    themeBtn.addEventListener('click', () => {
      window.AppTheme.toggle();
    });
    window.addEventListener('themechange', () => {
      syncThemeToggleIcon(themeBtn);
    });
  }

  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await api.post('/api/auth/logout', {});
      } finally {
        window.location.href = '/login';
      }
    });
  }

  for (const btn of document.querySelectorAll('[data-action="add-spending"]')) {
    btn.addEventListener('click', (e) => {
      openExpenseModal(null, e.currentTarget);
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'n' && e.key !== 'N') return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
      return;
    }
    const modal = document.getElementById('expense-modal-backdrop');
    if (modal && !modal.hidden) return;
    e.preventDefault();
    const addBtn = document.querySelector('[data-action="add-spending"]');
    openExpenseModal(null, addBtn || null);
  });
}

export function subscribeLiveUpdates(topics, onUpdate, { isBusy } = {}) {
  if (typeof window.EventSource !== 'function') return () => {};
  const topicSet = new Set(Array.isArray(topics) ? topics : [topics]);
  let timer = null;
  let retryTimer = null;
  let pendingTopic = null;
  let hiddenAt = 0;

  const isModalOpen = () => {
    const exp = document.getElementById('expense-modal-backdrop');
    const del = document.getElementById('delete-modal-backdrop');
    return Boolean((exp && !exp.hidden) || (del && !del.hidden));
  };

  const isEditing = () => {
    const active = document.activeElement;
    const tag = (active?.tagName || '').toLowerCase();
    const inputFocused =
      tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(active?.isContentEditable);
    return isModalOpen() || inputFocused || Boolean(isBusy && isBusy());
  };

  const flush = (topic) => {
    if (document.visibilityState === 'hidden' || isEditing()) {
      pendingTopic = topic;
      clearTimeout(retryTimer);
      if (document.visibilityState === 'visible') {
        retryTimer = setTimeout(() => {
          if (pendingTopic) {
            const t = pendingTopic;
            pendingTopic = null;
            flush(t);
          }
        }, 2000);
      }
      return;
    }
    pendingTopic = null;
    clearTimeout(retryTimer);
    Promise.resolve(onUpdate(topic)).catch(() => {});
  };

  const schedule = (topic) => {
    pendingTopic = topic;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const t = pendingTopic;
      pendingTopic = null;
      flush(t);
    }, 300);
  };

  const es = new window.EventSource('/api/events');
  es.addEventListener('update', (e) => {
    try {
      const payload = JSON.parse(e.data || '{}');
      if (payload.topic && topicSet.has(payload.topic)) {
        schedule(payload.topic);
      }
    } catch {
      // ignore malformed event payload
    }
  });

  const onVis = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    if (pendingTopic) {
      const t = pendingTopic;
      pendingTopic = null;
      flush(t);
    } else if (hiddenAt && Date.now() - hiddenAt > 30000) {
      schedule('resume');
    }
    hiddenAt = 0;
  };
  document.addEventListener('visibilitychange', onVis);

  const close = () => {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    document.removeEventListener('visibilitychange', onVis);
    es.close();
  };
  window.addEventListener('pagehide', close);
  return close;
}
