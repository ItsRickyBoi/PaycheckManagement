import { api, setCsrfToken } from './api.js?v=4';
import { initShell, showToast } from './shell.js?v=10';

let state = null;
let latestRawAiToken = null;

function formatAiTimestamp(iso) {
  if (!iso) return 'never used';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

function renderAiToken(meta) {
  const statusEl = document.getElementById('ai-token-status');
  const actionsEl = document.getElementById('ai-token-actions');
  const genBtn = document.getElementById('btn-generate-ai-token');
  const revBtn = document.getElementById('btn-revoke-ai-token');
  if (!statusEl) return;

  if (meta.configured) {
    statusEl.textContent = `Active (${meta.prefix}…) · Last used: ${formatAiTimestamp(meta.lastUsedAt)}`;
  } else {
    statusEl.textContent = 'Not configured · Generate a token to connect Google Colab';
  }

  actionsEl.hidden = !meta.canManage;
  genBtn.textContent = meta.configured ? 'Rotate token' : 'Generate token';
  revBtn.hidden = !meta.configured;
}

async function loadAiToken() {
  try {
    const meta = await api.get('/api/ai/token');
    renderAiToken(meta);
  } catch {
    const statusEl = document.getElementById('ai-token-status');
    if (statusEl) statusEl.textContent = 'Could not load AI token status';
  }
}

function renderIncomingInvites(invites, dataSummary) {
  const card = document.getElementById('incoming-invites-card');
  const wrap = document.getElementById('incoming-invites-wrap');
  const warn = document.getElementById('invite-data-warning');
  wrap.replaceChildren();

  if (!invites || invites.length === 0) {
    card.hidden = true;
    if (warn) warn.hidden = true;
    return;
  }

  if (warn && dataSummary?.hasData) {
    const parts = [];
    if (dataSummary.expenseCount > 0) {
      parts.push(`${dataSummary.expenseCount} expense${dataSummary.expenseCount === 1 ? '' : 's'}`);
    }
    if (dataSummary.holdingCount > 0) {
      parts.push(`${dataSummary.holdingCount} saving holding${dataSummary.holdingCount === 1 ? '' : 's'}`);
    }
    warn.textContent = `Heads up: accepting an invitation leaves your current personal workspace (${parts.join(' and ')} will not be moved over and will be discarded).`;
    warn.hidden = false;
  } else if (warn) {
    warn.hidden = true;
  }

  card.hidden = false;
  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Workspace</th>
        <th>Invited By</th>
        <th class="col-actions">Action</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const inv of invites) {
    const tr = document.createElement('tr');

    const tdWs = document.createElement('td');
    tdWs.textContent = inv.workspaceName;

    const tdBy = document.createElement('td');
    tdBy.textContent = `${inv.invitedByName} (${inv.invitedByHandle})`;

    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn btn-primary';
    acceptBtn.textContent = 'Accept';
    acceptBtn.addEventListener('click', () => respondInvite(inv.id, 'accept', acceptBtn));

    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'btn btn-ghost';
    declineBtn.textContent = 'Decline';
    declineBtn.addEventListener('click', () => respondInvite(inv.id, 'decline', declineBtn));

    tdAct.append(acceptBtn, declineBtn);
    tr.append(tdWs, tdBy, tdAct);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

function renderMembers(data) {
  const wrap = document.getElementById('members-table-wrap');
  wrap.replaceChildren();

  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Member</th>
        <th>Handle</th>
        <th>Role</th>
        <th class="col-actions">Action</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  const isOwner = data.me.workspaceRole === 'owner';

  for (const m of data.members) {
    const tr = document.createElement('tr');

    const tdName = document.createElement('td');
    tdName.textContent = m.id === data.me.id ? `${m.displayName} (you)` : m.displayName;

    const tdHandle = document.createElement('td');
    tdHandle.className = 'tabular muted';
    tdHandle.textContent = m.handle;

    const tdRole = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `status-pill ${m.role === 'owner' ? 'status-on_track' : ''}`.trim();
    pill.textContent = m.role;
    tdRole.appendChild(pill);

    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';

    if (isOwner && m.id !== data.me.id) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost';
      btn.textContent = 'Remove';
      btn.addEventListener('click', () => removeMember(m.id, m.displayName, btn));
      tdAct.appendChild(btn);
    } else if (!isOwner && m.id === data.me.id) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost';
      btn.textContent = 'Leave';
      btn.addEventListener('click', () => removeMember(m.id, 'this workspace', btn));
      tdAct.appendChild(btn);
    } else {
      const dash = document.createElement('span');
      dash.className = 'muted small';
      dash.textContent = '—';
      tdAct.appendChild(dash);
    }

    tr.append(tdName, tdHandle, tdRole, tdAct);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

function renderOutgoingInvites(invites, isOwner) {
  const sec = document.getElementById('outgoing-invites-section');
  const wrap = document.getElementById('outgoing-invites-wrap');
  wrap.replaceChildren();

  if (!isOwner || !invites || invites.length === 0) {
    sec.hidden = true;
    return;
  }

  sec.hidden = false;
  const table = document.createElement('table');
  table.className = 'data-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Invited User</th>
        <th>Handle</th>
        <th class="col-actions">Action</th>
      </tr>
    </thead>
  `;
  const tbody = document.createElement('tbody');

  for (const inv of invites) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.textContent = inv.invitedDisplayName;
    const tdHandle = document.createElement('td');
    tdHandle.className = 'tabular muted';
    tdHandle.textContent = inv.invitedHandle;
    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-ghost';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => cancelInvite(inv.id, cancelBtn));

    tdAct.appendChild(cancelBtn);
    tr.append(tdName, tdHandle, tdAct);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
}

function renderAll(data) {
  state = data;
  const isOwner = data.me.workspaceRole === 'owner';

  document.getElementById('me-handle').textContent = data.me.handle;
  document.getElementById('input-display-name').value = data.me.displayName;
  document.getElementById('me-username-meta').textContent = `Login username: ${data.me.username}`;

  document.getElementById('ws-title').textContent = data.workspace.name;
  document.getElementById('ws-subtitle').textContent =
    `${data.members.length} ${data.members.length === 1 ? 'member' : 'members'} · Shared expenses, budget, categories, and savings`;

  const rolePill = document.getElementById('ws-role-pill');
  rolePill.textContent = data.me.workspaceRole;
  rolePill.className = `status-pill ${isOwner ? 'status-on_track' : ''}`.trim();

  const renameForm = document.getElementById('rename-ws-form');
  renameForm.hidden = !isOwner;
  if (isOwner) {
    document.getElementById('input-ws-name').value = data.workspace.name;
  }

  document.getElementById('invite-form').hidden = !isOwner;

  renderIncomingInvites(data.incomingInvites, data.personalDataSummary);
  renderMembers(data);
  renderOutgoingInvites(data.outgoingInvites, isOwner);
}

async function respondInvite(inviteId, action, btn) {
  if (action === 'accept' && state?.personalDataSummary?.hasData) {
    const s = state.personalDataSummary;
    const parts = [];
    if (s.expenseCount > 0) parts.push(`${s.expenseCount} expense(s)`);
    if (s.holdingCount > 0) parts.push(`${s.holdingCount} saving holding(s)`);
    const ok = window.confirm(
      `Joining this workspace will switch you out of your personal workspace.\n\nYour existing ${parts.join(' and ')} will NOT be transferred and will be removed.\n\nContinue?`,
    );
    if (!ok) return;
  }
  btn.disabled = true;
  try {
    const data = await api.post(`/api/workspace/invites/${inviteId}/respond`, { action });
    renderAll(data);
    showToast(
      action === 'accept' ? `Joined "${data.workspace.name}"` : 'Invitation declined',
      'success',
    );
  } catch (err) {
    showToast(err.message || 'Could not respond to invite', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function cancelInvite(inviteId, btn) {
  btn.disabled = true;
  try {
    const data = await api.del(`/api/workspace/invites/${inviteId}`);
    renderAll(data);
    showToast('Invitation cancelled', 'success');
  } catch (err) {
    showToast(err.message || 'Could not cancel invite', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function removeMember(userId, label, btn) {
  btn.disabled = true;
  try {
    const data = await api.del(`/api/workspace/members/${userId}`);
    renderAll(data);
    showToast(
      userId === state.me.id ? 'Left workspace' : `Removed ${label} from workspace`,
      'success',
    );
  } catch (err) {
    showToast(err.message || 'Action failed', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function loadWorkspace() {
  const errEl = document.getElementById('workspace-error');
  errEl.hidden = true;
  try {
    const data = await api.get('/api/workspace');
    renderAll(data);
  } catch (err) {
    errEl.textContent = err.message || 'Could not load workspace details';
    errEl.hidden = false;
  }
}

function wireEvents() {
  document.getElementById('btn-copy-handle').addEventListener('click', async () => {
    if (!state?.me?.handle) return;
    try {
      await navigator.clipboard.writeText(state.me.handle);
      showToast(`Copied ${state.me.handle}`, 'success');
    } catch {
      showToast(state.me.handle, 'success');
    }
  });

  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('err-displayName');
    errEl.textContent = '';
    const displayName = document.getElementById('input-display-name').value.trim();
    if (!displayName) {
      errEl.textContent = 'Display name is required';
      return;
    }
    const btn = document.getElementById('btn-save-profile');
    btn.disabled = true;
    try {
      const data = await api.put('/api/workspace/profile', { displayName });
      renderAll(data);
      showToast('Display name updated', 'success');
    } catch (err) {
      errEl.textContent = err.fields?.displayName || err.message || 'Could not update name';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('rename-ws-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('err-wsName');
    errEl.textContent = '';
    const name = document.getElementById('input-ws-name').value.trim();
    if (!name) {
      errEl.textContent = 'Workspace name is required';
      return;
    }
    const btn = document.getElementById('btn-rename-ws');
    btn.disabled = true;
    try {
      const data = await api.put('/api/workspace/name', { name });
      renderAll(data);
      showToast('Workspace renamed', 'success');
    } catch (err) {
      errEl.textContent = err.fields?.name || err.message || 'Could not rename workspace';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('err-inviteHandle');
    errEl.textContent = '';
    const input = document.getElementById('input-invite-handle');
    const handle = input.value.trim();
    if (!handle) {
      errEl.textContent = 'Enter a user handle (e.g. @partner_4m2k)';
      return;
    }
    const btn = document.getElementById('btn-send-invite');
    btn.disabled = true;
    try {
      const data = await api.post('/api/workspace/invites', { handle });
      input.value = '';
      renderAll(data);
      showToast('Invitation sent', 'success');
    } catch (err) {
      errEl.textContent = err.fields?.handle || err.message || 'Could not send invite';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('change-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errCur = document.getElementById('err-currentPassword');
    const errNew = document.getElementById('err-newPassword');
    const errConf = document.getElementById('err-confirmPassword');
    errCur.textContent = '';
    errNew.textContent = '';
    errConf.textContent = '';

    const curEl = document.getElementById('input-current-password');
    const newEl = document.getElementById('input-new-password');
    const confEl = document.getElementById('input-confirm-password');
    const currentPassword = curEl.value;
    const newPassword = newEl.value;
    const confirmPassword = confEl.value;

    let hasErr = false;
    if (!currentPassword) {
      errCur.textContent = 'Current password is required';
      hasErr = true;
    }
    if (newPassword.length < 8) {
      errNew.textContent = 'New password must be at least 8 characters';
      hasErr = true;
    }
    if (newPassword !== confirmPassword) {
      errConf.textContent = 'Passwords do not match';
      hasErr = true;
    }
    if (hasErr) return;

    const btn = document.getElementById('btn-change-password');
    btn.disabled = true;
    try {
      const res = await api.post('/api/auth/change-password', { currentPassword, newPassword });
      if (res.csrfToken) setCsrfToken(res.csrfToken);
      curEl.value = '';
      newEl.value = '';
      confEl.value = '';
      const extra =
        res.revokedSessions > 0
          ? ` (${res.revokedSessions} other session${res.revokedSessions === 1 ? '' : 's'} logged out)`
          : '';
      showToast(`Password updated${extra}`, 'success');
    } catch (err) {
      if (err.fields?.currentPassword) errCur.textContent = err.fields.currentPassword;
      else if (err.fields?.newPassword) errNew.textContent = err.fields.newPassword;
      else errCur.textContent = err.message || 'Could not update password';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-logout-all').addEventListener('click', async () => {
    if (!window.confirm('Log out of all active devices including this one?')) return;
    const btn = document.getElementById('btn-logout-all');
    btn.disabled = true;
    try {
      await api.post('/api/auth/logout-all', {});
      window.location.href = '/login';
    } catch (err) {
      showToast(err.message || 'Could not log out all devices', 'error');
      btn.disabled = false;
    }
  });

  document.getElementById('btn-generate-ai-token').addEventListener('click', async () => {
    const btn = document.getElementById('btn-generate-ai-token');
    if (btn.textContent === 'Rotate token') {
      if (!window.confirm('Rotate Colab AI token? Any existing token will stop working immediately.')) {
        return;
      }
    }
    btn.disabled = true;
    try {
      const res = await api.post('/api/ai/token', {});
      latestRawAiToken = res.token;
      renderAiToken(res);
      document.getElementById('ai-token-raw').textContent = res.token;
      document.getElementById('ai-token-reveal').hidden = false;
      showToast('AI token generated — copy it to Colab Secrets now', 'success');
    } catch (err) {
      showToast(err.message || 'Could not generate AI token', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-revoke-ai-token').addEventListener('click', async () => {
    if (!window.confirm('Revoke the Colab AI token? Colab will no longer be able to connect.')) {
      return;
    }
    const btn = document.getElementById('btn-revoke-ai-token');
    btn.disabled = true;
    try {
      const res = await api.del('/api/ai/token');
      latestRawAiToken = null;
      document.getElementById('ai-token-reveal').hidden = true;
      document.getElementById('ai-token-raw').textContent = '';
      renderAiToken(res);
      showToast('AI token revoked', 'success');
    } catch (err) {
      showToast(err.message || 'Could not revoke AI token', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-copy-ai-token').addEventListener('click', async () => {
    if (!latestRawAiToken) return;
    try {
      await navigator.clipboard.writeText(latestRawAiToken);
      showToast('Copied AI token', 'success');
    } catch {
      showToast('Select and copy the token manually', 'error');
    }
  });
}

initShell();
wireEvents();
loadWorkspace();
loadAiToken();
