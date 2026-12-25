import { api } from './api.js?v=4';
import { initShell, loadShellData, showToast } from './shell.js?v=10';

function createCategoryRow(cat, onChanged) {
  const row = document.createElement('div');
  row.className = 'cat-row';

  const left = document.createElement('div');
  left.className = 'cat-row-left';

  const colorInput = document.createElement('input');
  colorInput.type = 'color';
  colorInput.className = 'color-swatch-input';
  colorInput.value = cat.color;
  colorInput.setAttribute('aria-label', `Color for ${cat.name}`);

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'input';
  nameInput.maxLength = 40;
  nameInput.value = cat.name;
  nameInput.setAttribute('aria-label', `Name for ${cat.name}`);

  const countSpan = document.createElement('span');
  countSpan.className = 'muted small';
  countSpan.textContent = `${cat.expenseCount} ${cat.expenseCount === 1 ? 'entry' : 'entries'}`;

  left.append(colorInput, nameInput, countSpan);

  const actions = document.createElement('div');
  actions.className = 'topbar-actions';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-secondary';
  saveBtn.textContent = 'Save';
  saveBtn.addEventListener('click', async () => {
    const nextName = nameInput.value.trim();
    const nextColor = colorInput.value.toUpperCase();
    if (!nextName) {
      showToast('Category name cannot be empty', 'error');
      return;
    }
    saveBtn.disabled = true;
    try {
      await api.put(`/api/categories/${cat.id}`, { name: nextName, color: nextColor });
      showToast('Category updated', 'success');
      await onChanged();
    } catch (err) {
      showToast(err.message || 'Could not update category', 'error');
    } finally {
      saveBtn.disabled = false;
    }
  });

  actions.appendChild(saveBtn);

  if (cat.archived) {
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'btn btn-ghost';
    restoreBtn.textContent = 'Restore';
    restoreBtn.addEventListener('click', async () => {
      try {
        await api.put(`/api/categories/${cat.id}`, { archived: false });
        showToast('Category restored', 'success');
        await onChanged();
      } catch (err) {
        showToast(err.message || 'Could not restore category', 'error');
      }
    });
    actions.appendChild(restoreBtn);
  } else {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost';
    delBtn.textContent = cat.expenseCount > 0 ? 'Archive' : 'Delete';
    delBtn.addEventListener('click', async () => {
      try {
        const res = await api.del(`/api/categories/${cat.id}`);
        showToast(
          res.action === 'archived'
            ? 'Category archived (has existing entries)'
            : 'Category deleted',
          'success',
        );
        await onChanged();
      } catch (err) {
        showToast(err.message || 'Could not remove category', 'error');
      }
    });
    actions.appendChild(delBtn);
  }

  row.append(left, actions);
  return row;
}

async function renderCategories() {
  const { categories } = await loadShellData({ force: true });
  const activeWrap = document.getElementById('active-categories-list');
  const archivedCard = document.getElementById('archived-categories-card');
  const archivedWrap = document.getElementById('archived-categories-list');

  activeWrap.replaceChildren();
  archivedWrap.replaceChildren();

  const active = categories.filter((c) => !c.archived);
  const archived = categories.filter((c) => c.archived);

  for (const c of active) {
    activeWrap.appendChild(createCategoryRow(c, renderCategories));
  }

  archivedCard.hidden = archived.length === 0;
  for (const c of archived) {
    archivedWrap.appendChild(createCategoryRow(c, renderCategories));
  }
}

async function init() {
  initShell();
  await renderCategories();

  const form = document.getElementById('add-category-form');
  const nameInput = document.getElementById('new-cat-name');
  const colorInput = document.getElementById('new-cat-color');
  const errEl = document.getElementById('add-cat-error');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    const name = nameInput.value.trim();
    const color = colorInput.value.toUpperCase();
    if (!name) {
      errEl.textContent = 'Enter a category name';
      return;
    }
    try {
      await api.post('/api/categories', { name, color });
      nameInput.value = '';
      showToast('Category added', 'success');
      await renderCategories();
    } catch (err) {
      errEl.textContent = err.message || 'Could not add category';
    }
  });
}

init();
