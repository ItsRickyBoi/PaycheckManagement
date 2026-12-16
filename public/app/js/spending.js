import { api } from './api.js?v=4';
import { formatRupiah, formatDate, createCategoryChip } from './format.js?v=4';
import {
  initShell,
  loadShellData,
  openExpenseModal,
  confirmDeleteExpense,
  setOnExpenseSaved,
  subscribeLiveUpdates,
} from './shell.js?v=5';

let currentPage = 1;
const pageSize = 25;

function buildQuery() {
  const params = new URLSearchParams();
  params.set('page', String(currentPage));
  params.set('pageSize', String(pageSize));
  const q = document.getElementById('filter-q').value.trim();
  const cat = document.getElementById('filter-category').value;
  const start = document.getElementById('filter-start').value;
  const end = document.getElementById('filter-end').value;
  if (q) params.set('q', q);
  if (cat) params.set('categoryId', cat);
  if (start) params.set('start', start);
  if (end) params.set('end', end);
  return params.toString();
}

function renderTable(data) {
  const wrap = document.getElementById('spending-table-wrap');
  wrap.replaceChildren();

  document.getElementById('spending-summary-text').textContent =
    `${data.total} ${data.total === 1 ? 'entry' : 'entries'} · Filtered total: ${formatRupiah(data.filteredSum)}`;
  document.getElementById('page-indicator').textContent =
    `Page ${data.page} of ${data.totalPages}`;
  document.getElementById('page-prev').disabled = data.page <= 1;
  document.getElementById('page-next').disabled = data.page >= data.totalPages;

  if (!data.items || data.items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const text = document.createElement('div');
    text.textContent = 'No spending entries match this filter.';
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

  for (const row of data.items) {
    const tr = document.createElement('tr');

    const tdDate = document.createElement('td');
    tdDate.className = 'col-date';
    tdDate.textContent = formatDate(row.spentOn);

    const tdDesc = document.createElement('td');
    tdDesc.className = 'col-desc';
    tdDesc.title = row.description;
    tdDesc.textContent = row.description;
    if (data.memberCount > 1 && row.createdByName) {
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
      confirmDeleteExpense(row, () => loadExpenses(), e.currentTarget),
    );

    tdActions.append(editBtn, delBtn);
    tr.append(tdDate, tdDesc, tdCat, tdAmt, tdActions);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

async function loadExpenses() {
  const errEl = document.getElementById('spending-error');
  errEl.hidden = true;
  try {
    const data = await api.get(`/api/expenses?${buildQuery()}`);
    renderTable(data);
  } catch (err) {
    errEl.textContent = err.message || 'Could not load spending entries';
    errEl.hidden = false;
  }
}

async function init() {
  initShell();
  setOnExpenseSaved(() => loadExpenses());

  const { categories } = await loadShellData();
  const select = document.getElementById('filter-category');
  for (const c of categories) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = c.archived ? `${c.name} (archived)` : c.name;
    select.appendChild(opt);
  }

  document.getElementById('filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    currentPage = 1;
    loadExpenses();
  });

  document.getElementById('filter-reset').addEventListener('click', () => {
    document.getElementById('filter-q').value = '';
    document.getElementById('filter-category').value = '';
    document.getElementById('filter-start').value = '';
    document.getElementById('filter-end').value = '';
    currentPage = 1;
    loadExpenses();
  });

  document.getElementById('page-prev').addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      loadExpenses();
    }
  });

  document.getElementById('page-next').addEventListener('click', () => {
    currentPage += 1;
    loadExpenses();
  });

  await loadExpenses();
  subscribeLiveUpdates(['expenses', 'categories', 'workspace'], () => loadExpenses());
}

init();
