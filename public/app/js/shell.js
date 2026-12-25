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

const QUICK_FILL_PRESETS = [
  { description: 'makan', amount: 20000, categoryName: 'Food' },
  { description: 'Kopi', amount: 15000, categoryName: 'Food' },
  { description: 'Bensin', amount: 40000, categoryName: 'Transport' },
  { description: 'Listrik', amount: 100000, categoryName: 'Bills' },
];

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
        <div class="preset-quick-wrap" id="expense-presets-wrap" hidden>
          <span class="field-label">Quick fill</span>
          <div class="preset-quick-row" id="expense-presets-row"></div>
        </div>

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

  const presetsWrap = backdrop.querySelector('#expense-presets-wrap');
  const presetsRow = backdrop.querySelector('#expense-presets-row');
  if (presetsWrap && presetsRow) {
    presetsWrap.hidden = true;
    presetsRow.replaceChildren();
    if (!existing && activeCategories.length > 0) {
      for (const item of QUICK_FILL_PRESETS) {
        const matchedCat =
          activeCategories.find(
            (c) => c.name.toLowerCase() === item.categoryName.toLowerCase(),
          ) || activeCategories[0];

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'preset-quick-chip';
        chip.title = `${item.description} · ${matchedCat.name} · ${formatRupiah(item.amount)}`;

        const dot = document.createElement('span');
        dot.className = 'chip-dot';
        dot.style.backgroundColor = matchedCat.color;

        const desc = document.createElement('span');
        desc.className = 'preset-quick-desc';
        desc.textContent = item.description;

        const amt = document.createElement('span');
        amt.className = 'preset-quick-amt';
        amt.textContent = formatRupiah(item.amount);

        chip.append(dot, desc, amt);
        chip.addEventListener('click', () => {
          amountInput.value = formatDigits(item.amount);
          descInput.value = item.description;
          selectedCategoryId = matchedCat.id;
          for (const c of chipsWrap.children) {
            c.setAttribute('aria-checked', String(Number(c.dataset.id) === matchedCat.id));
          }
          submitBtn.focus();
        });
        presetsRow.appendChild(chip);
      }
      presetsWrap.hidden = false;
    }
  }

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
  if (window.AppMotion) {
    window.AppMotion.animateModalOpen(backdrop.querySelector('.modal-panel'));
  }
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
  if (window.AppMotion) {
    window.AppMotion.animateModalOpen(backdrop.querySelector('.modal-panel'));
  }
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

const MORE_NAV_GROUPS = [
  {
    label: 'Money',
    items: [
      {
        href: '/reports',
        label: 'Spending Report',
        desc: 'Printable cycle reports & exports',
        icon: '<path d="M3 3v18h18"></path><path d="M7 16v-5M12 16V8M17 16v-3"></path>',
      },
    ],
  },
  {
    label: 'System',
    items: [
      {
        href: '/categories',
        label: 'Categories',
        desc: 'Manage colors, names & archives',
        icon: '<path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.42 0l8.58-8.58a1 1 0 0 0 0-1.42L12 2Z"></path><circle cx="7" cy="7" r="1.5"></circle>',
      },
      {
        href: '/workspace',
        label: 'Workspace & Security',
        desc: 'Members, invites, password & Colab AI token',
        icon: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>',
      },
    ],
  },
];

function ensureMoreNavSheet() {
  let backdrop = document.getElementById('more-nav-backdrop');
  if (backdrop) return backdrop;

  const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
  backdrop = document.createElement('div');
  backdrop.id = 'more-nav-backdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.hidden = true;

  const groupsHtml = MORE_NAV_GROUPS.map((group) => {
    const itemsHtml = group.items
      .map((item) => {
        const isCurrent = currentPath === item.href;
        return `
          <a class="more-nav-link" href="${item.href}"${isCurrent ? ' aria-current="page"' : ''}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${item.icon}</svg>
            <span class="more-nav-text">
              <span class="more-nav-title">${item.label}</span>
              <span class="more-nav-desc">${item.desc}</span>
            </span>
          </a>
        `;
      })
      .join('');
    return `
      <div class="more-nav-group">
        <div class="more-nav-label">${group.label}</div>
        ${itemsHtml}
      </div>
    `;
  }).join('');

  backdrop.innerHTML = `
    <div class="modal-panel more-nav-panel" role="dialog" aria-modal="true" aria-labelledby="more-nav-title">
      <div class="modal-header">
        <h2 class="modal-title" id="more-nav-title">More</h2>
        <button type="button" class="btn btn-ghost btn-icon" id="more-nav-close" aria-label="Close menu">&times;</button>
      </div>
      <nav class="more-nav-list" aria-label="More pages">${groupsHtml}</nav>
    </div>
  `;
  document.body.appendChild(backdrop);
  if (currentUserCache?.appRole === 'super_admin') {
    injectAdminNavLink(currentPath);
  }
  if (deferredInstallPrompt) {
    syncInstallButtons();
  }
  return backdrop;
}

function initMobileMoreNav() {
  const trigger = document.querySelector('[data-action="open-more-nav"]');
  if (!trigger) return;

  const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const isMoreRoute = MORE_NAV_GROUPS.some((g) => g.items.some((i) => i.href === currentPath));
  if (isMoreRoute) {
    trigger.setAttribute('aria-current', 'page');
  }

  let onKeyDown = null;

  const close = () => {
    const backdrop = document.getElementById('more-nav-backdrop');
    if (!backdrop || backdrop.hidden) return;
    backdrop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (onKeyDown) {
      document.removeEventListener('keydown', onKeyDown);
      onKeyDown = null;
    }
    trigger.focus();
  };

  trigger.addEventListener('click', () => {
    const backdrop = ensureMoreNavSheet();
    if (!backdrop.hidden) {
      close();
      return;
    }
    backdrop.hidden = false;
    if (window.AppMotion) {
      window.AppMotion.animateModalOpen(backdrop.querySelector('.modal-panel'));
    }
    trigger.setAttribute('aria-expanded', 'true');
    backdrop.querySelector('#more-nav-close').onclick = close;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) close();
    };
    onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const active = backdrop.querySelector('.more-nav-link[aria-current="page"]') || backdrop.querySelector('.more-nav-link');
    if (active) active.focus();
  });
}

let currentUserCache = null;
let currentUserPromise = null;

export function fetchCurrentUser({ force = false } = {}) {
  if (!force && currentUserCache) return Promise.resolve(currentUserCache);
  if (!force && currentUserPromise) return currentUserPromise;
  currentUserPromise = api
    .get('/api/auth/me')
    .then((res) => {
      currentUserCache = res?.user || null;
      return currentUserCache;
    })
    .catch(() => null)
    .finally(() => {
      currentUserPromise = null;
    });
  return currentUserPromise;
}

const ADMIN_NAV_ITEM = {
  href: '/admin',
  label: 'Admin',
  desc: 'Create users, unlock & reset passwords',
  icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"></path><path d="m9 12 2 2 4-4"></path>',
};

function injectAdminNavLink(currentPath) {
  const navList =
    document.querySelector('.sidebar .nav-list[data-nav-section="system"]') ||
    document.querySelector('.sidebar .nav-list');
  if (navList && !navList.querySelector('a[href="/admin"]')) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.className = 'nav-link';
    a.href = '/admin';
    if (currentPath === '/admin') a.setAttribute('aria-current', 'page');
    a.innerHTML = `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ADMIN_NAV_ITEM.icon}</svg><span>${ADMIN_NAV_ITEM.label}</span>`;
    li.appendChild(a);
    navList.appendChild(li);
  }

  const moreNav = document.querySelector('#more-nav-backdrop .more-nav-list');
  if (moreNav && !moreNav.querySelector('a[href="/admin"]')) {
    const group = document.createElement('div');
    group.className = 'more-nav-group';
    const label = document.createElement('div');
    label.className = 'more-nav-label';
    label.textContent = 'Super Admin';
    const a = document.createElement('a');
    a.className = 'more-nav-link';
    a.href = ADMIN_NAV_ITEM.href;
    if (currentPath === ADMIN_NAV_ITEM.href) a.setAttribute('aria-current', 'page');
    a.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ADMIN_NAV_ITEM.icon}</svg>
      <span class="more-nav-text">
        <span class="more-nav-title">${ADMIN_NAV_ITEM.label}</span>
        <span class="more-nav-desc">${ADMIN_NAV_ITEM.desc}</span>
      </span>
    `;
    group.append(label, a);
    moreNav.appendChild(group);
  }

  if (currentPath === '/admin') {
    const moreBtn = document.querySelector('[data-action="open-more-nav"]');
    if (moreBtn) moreBtn.setAttribute('aria-current', 'page');
  }
}

let deferredInstallPrompt = null;

function isStandaloneMode() {
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

async function triggerInstallPrompt() {
  if (!deferredInstallPrompt) return;
  const evt = deferredInstallPrompt;
  deferredInstallPrompt = null;
  evt.prompt();
  try {
    await evt.userChoice;
  } catch {
    // ignore user cancel
  }
  syncInstallButtons();
}

function syncInstallButtons() {
  const show = Boolean(deferredInstallPrompt) && !isStandaloneMode();
  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    let wrap = sidebar.querySelector('#sidebar-install-wrap');
    if (show && !wrap) {
      wrap = document.createElement('div');
      wrap.id = 'sidebar-install-wrap';
      wrap.className = 'install-app-wrap';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-block';
      btn.id = 'btn-install-pwa-sidebar';
      btn.textContent = 'Install app';
      btn.addEventListener('click', triggerInstallPrompt);
      wrap.appendChild(btn);
      const footer = sidebar.querySelector('.sidebar-footer');
      if (footer) sidebar.insertBefore(wrap, footer);
      else sidebar.appendChild(wrap);
    }
    if (wrap) wrap.hidden = !show;
  }

  const moreNav = document.querySelector('#more-nav-backdrop .more-nav-list');
  if (moreNav) {
    let group = moreNav.querySelector('#more-nav-install-group');
    if (show && !group) {
      group = document.createElement('div');
      group.id = 'more-nav-install-group';
      group.className = 'more-nav-group';
      const label = document.createElement('div');
      label.className = 'more-nav-label';
      label.textContent = 'App';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'more-nav-link';
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M5 21h14"></path></svg>
        <span class="more-nav-text">
          <span class="more-nav-title">Install app</span>
          <span class="more-nav-desc">Add Spending Tracker to your home screen</span>
        </span>
      `;
      btn.addEventListener('click', () => {
        const backdrop = document.getElementById('more-nav-backdrop');
        if (backdrop) backdrop.hidden = true;
        triggerInstallPrompt();
      });
      group.append(label, btn);
      moreNav.appendChild(group);
    }
    if (group) group.hidden = !show;
  }
}

function initPwa() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    syncInstallButtons();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    syncInstallButtons();
    showToast('App installed', 'success');
  });
}

export function initShell() {
  initPwa();
  initMobileMoreNav();
  if (window.AppMotion) {
    window.AppMotion.animateEntrance(
      '.bento-hero-card, .bento-kpi-stack > .stat-tile, .stats-row > .card, .charts-row > .card, .content-wrap > .card',
      { y: 12, stagger: 0.04, duration: 0.36 },
    );
  }
  const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
  fetchCurrentUser().then((user) => {
    if (user && user.appRole === 'super_admin') {
      injectAdminNavLink(currentPath);
    }
  });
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
