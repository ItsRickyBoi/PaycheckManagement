import { api } from './api.js?v=4';
import { initShell, showToast } from './shell.js?v=10';

let latestCredsText = '';
let resetTarget = null;

function generatePassword(len = 16) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%';
  const bytes = new Uint8Array(len);
  window.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function showCredsBox(text) {
  latestCredsText = text;
  document.getElementById('created-creds-text').textContent = text;
  document.getElementById('created-creds-box').hidden = false;
}

function closeResetModal() {
  resetTarget = null;
  document.getElementById('reset-modal-backdrop').hidden = true;
  document.getElementById('reset-modal-error').hidden = true;
  document.getElementById('err-newPassword').textContent = '';
  document.getElementById('input-reset-password').value = '';
}

function openResetModal(user) {
  resetTarget = user;
  document.getElementById('reset-modal-target').textContent =
    `Reset password for ${user.displayName} (${user.username} / ${user.handle}). This unlocks the account and logs out all active sessions.`;
  document.getElementById('input-reset-password').value = '';
  document.getElementById('err-newPassword').textContent = '';
  document.getElementById('reset-modal-error').hidden = true;
  document.getElementById('reset-modal-backdrop').hidden = false;
  document.getElementById('input-reset-password').focus();
}

function renderUsers(users) {
  const caption = document.getElementById('users-count-caption');
  caption.textContent = `${users.length} ${users.length === 1 ? 'account' : 'accounts'}`;

  const wrap = document.getElementById('admin-users-wrap');
  wrap.replaceChildren();

  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>User</th>
        <th>Handle</th>
        <th>Workspace</th>
        <th>Status</th>
        <th class="col-actions">Actions</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const u of users) {
    const tr = document.createElement('tr');

    const tdUser = document.createElement('td');
    const nameEl = document.createElement('div');
    nameEl.textContent = u.displayName;
    if (u.appRole === 'super_admin') {
      const tag = document.createElement('span');
      tag.className = 'shared-tag';
      tag.textContent = 'super admin';
      nameEl.appendChild(tag);
    }
    const subEl = document.createElement('div');
    subEl.className = 'member-cell-sub';
    subEl.textContent = u.username;
    tdUser.append(nameEl, subEl);

    const tdHandle = document.createElement('td');
    tdHandle.className = 'tabular muted';
    tdHandle.textContent = u.handle || '—';

    const tdWs = document.createElement('td');
    tdWs.textContent = u.workspaceName;
    const wsSub = document.createElement('div');
    wsSub.className = 'member-cell-sub';
    wsSub.textContent = u.workspaceRole;
    tdWs.appendChild(wsSub);

    const tdStatus = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `status-pill ${u.locked ? 'status-over' : 'status-on_track'}`;
    pill.textContent = u.locked ? 'Locked' : 'Active';
    tdStatus.appendChild(pill);

    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';

    if (u.appRole !== 'super_admin') {
      if (u.locked) {
        const unlockBtn = document.createElement('button');
        unlockBtn.type = 'button';
        unlockBtn.className = 'btn btn-secondary';
        unlockBtn.textContent = 'Unlock';
        unlockBtn.addEventListener('click', () => unlockUser(u, unlockBtn));
        tdAct.appendChild(unlockBtn);
      }
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-ghost';
      resetBtn.textContent = 'Reset password';
      resetBtn.addEventListener('click', () => openResetModal(u));
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost text-danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteUser(u, delBtn));
      tdAct.append(resetBtn, delBtn);
    } else {
      const dash = document.createElement('span');
      dash.className = 'muted small';
      dash.textContent = 'Use Workspace';
      tdAct.appendChild(dash);
    }

    tr.append(tdUser, tdHandle, tdWs, tdStatus, tdAct);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

async function loadUsers() {
  const errEl = document.getElementById('admin-error');
  errEl.hidden = true;
  try {
    const data = await api.get('/api/admin/users');
    renderUsers(data.users || []);
  } catch (err) {
    errEl.textContent = err.message || 'Could not load users';
    errEl.hidden = false;
  }
}

async function unlockUser(user, btn) {
  btn.disabled = true;
  try {
    await api.post(`/api/admin/users/${user.id}/unlock`, {});
    showToast(`Unlocked ${user.username}`, 'success');
    await loadUsers();
  } catch (err) {
    showToast(err.message || 'Could not unlock user', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function deleteUser(user, btn) {
  const ok = window.confirm(
    `Permanently delete "${user.displayName}" (${user.username} / ${user.handle})?\n\nSolo personal data will be deleted. Expenses in shared workspaces are kept and reassigned to the workspace owner.`,
  );
  if (!ok) return;
  btn.disabled = true;
  try {
    await api.del(`/api/admin/users/${user.id}`);
    showToast(`Deleted ${user.username}`, 'success');
    await loadUsers();
  } catch (err) {
    showToast(err.message || 'Could not delete user', 'error');
  } finally {
    btn.disabled = false;
  }
}

function wireEvents() {
  document.getElementById('btn-generate-password').addEventListener('click', () => {
    document.getElementById('input-new-user-password').value = generatePassword();
    document.getElementById('err-password').textContent = '';
  });

  document.getElementById('btn-generate-reset-password').addEventListener('click', () => {
    document.getElementById('input-reset-password').value = generatePassword();
    document.getElementById('err-newPassword').textContent = '';
  });

  document.getElementById('btn-copy-creds').addEventListener('click', async () => {
    if (!latestCredsText) return;
    try {
      await navigator.clipboard.writeText(latestCredsText);
      showToast('Credentials copied', 'success');
    } catch {
      showToast('Select and copy manually', 'warning');
    }
  });

  document.getElementById('create-user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errUser = document.getElementById('err-username');
    const errName = document.getElementById('err-displayName');
    const errPass = document.getElementById('err-password');
    errUser.textContent = '';
    errName.textContent = '';
    errPass.textContent = '';

    const usernameEl = document.getElementById('input-new-username');
    const nameEl = document.getElementById('input-new-display-name');
    const passEl = document.getElementById('input-new-user-password');

    const username = usernameEl.value.trim();
    const displayName = nameEl.value.trim();
    const password = passEl.value;

    let hasErr = false;
    if (!username) {
      errUser.textContent = 'Username is required';
      hasErr = true;
    }
    if (password.length < 8) {
      errPass.textContent = 'Password must be at least 8 characters';
      hasErr = true;
    }
    if (hasErr) return;

    const btn = document.getElementById('btn-create-user');
    btn.disabled = true;
    try {
      const payload = { username, password };
      if (displayName) payload.displayName = displayName;
      const res = await api.post('/api/admin/users', payload);
      showCredsBox(
        `Username: ${res.user.username} | Handle: ${res.user.handle} | Password: ${res.initialPassword}`,
      );
      usernameEl.value = '';
      nameEl.value = '';
      passEl.value = '';
      showToast(`Created ${res.user.username}`, 'success');
      await loadUsers();
    } catch (err) {
      if (err.fields) {
        if (err.fields.username) errUser.textContent = err.fields.username;
        if (err.fields.displayName) errName.textContent = err.fields.displayName;
        if (err.fields.password) errPass.textContent = err.fields.password;
      } else {
        showToast(err.message || 'Could not create user', 'error');
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('reset-modal-close').addEventListener('click', closeResetModal);
  document.getElementById('reset-modal-cancel').addEventListener('click', closeResetModal);
  document.getElementById('reset-modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'reset-modal-backdrop') closeResetModal();
  });

  document.getElementById('reset-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!resetTarget) return;
    const errEl = document.getElementById('err-newPassword');
    const modalErr = document.getElementById('reset-modal-error');
    errEl.textContent = '';
    modalErr.hidden = true;

    const newPassword = document.getElementById('input-reset-password').value;
    if (newPassword.length < 8) {
      errEl.textContent = 'New password must be at least 8 characters';
      return;
    }

    const btn = document.getElementById('btn-submit-reset');
    btn.disabled = true;
    try {
      const target = resetTarget;
      await api.post(`/api/admin/users/${target.id}/reset-password`, { newPassword });
      closeResetModal();
      showCredsBox(
        `Reset for ${target.username} | Handle: ${target.handle} | New Password: ${newPassword}`,
      );
      showToast(`Password reset for ${target.username}`, 'success');
      await loadUsers();
    } catch (err) {
      modalErr.textContent = err.message || 'Could not reset password';
      modalErr.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
}

initShell();
wireEvents();
loadUsers();
