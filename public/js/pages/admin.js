import { get, post, put, can, canAny, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, dd, badge, emptyRow, delegate, tabs, confirmDialog, esc, avatar } from '../ui.js';

// ======================= Users & permissions =======================
async function users(root, _p, query) {
  const tab = query.tab || (can('users.manage') ? 'users' : 'roles');
  mount(root, html`<div class="page-h"><div><h1>Users & Permissions</h1><div class="sub">Staff accounts, roles and what each role may do</div></div></div>${tabs([...(can('users.manage') ? [['users', 'Users']] : []), ...(can('roles.manage') ? [['roles', 'Roles & permissions']] : [])], tab)}<div id="tab"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/users?tab=' + el.dataset.tab; });
  const body = root.querySelector('#tab');
  if (tab === 'roles') return roles(body);
  const [list, rl] = await Promise.all([get('/users'), get('/users/roles')]);
  const paint = async () => {
    const l = await get('/users');
    mount(body, html`<div class="row" style="margin-bottom:12px"><div class="grow"></div><button class="btn" id="new">+ New user</button></div><div class="tw"><table class="t"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>
      ${l.map((u) => html`<tr><td><div class="pname">${avatar(u.full_name)}<div><b>${u.full_name}</b><div class="small mute">${u.title || ''} ${u.email || ''}</div></div></div></td><td class="mono">${u.username}</td><td>${u.role_name}</td><td>${u.last_login ? dt(u.last_login) : 'never'}</td>
        <td>${u.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Disabled</span>`} ${u.locked_until && new Date(u.locked_until) > new Date() ? html`<span class="badge bad">Locked</span>` : ''}</td>
        <td class="right nowrap"><button class="btn sm sec" data-edit="${u.id}">Edit</button> <button class="btn sm sec" data-pw="${u.id}">Reset password</button></td></tr>`)}</tbody></table></div>`);
    list.splice(0, list.length, ...l);
  };
  const edit = (u) => modal({ title: u ? `Edit ${u.username}` : 'New user', body: html`<div class="fg">${field('Full name *', 'full_name', u?.full_name, '', 'full')}${u ? '' : field('Username *', 'username', '', 'autocomplete="off"')}${field('Title / qualification', 'title', u?.title)}${field('Email', 'email', u?.email)}
    ${selectField('Role *', 'role_id', rl.map((r) => [r.id, r.name]), u?.role_id)}${u ? html`<div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="active" ${u.active ? raw('checked') : ''}> Account active</label></div>` : field('Temporary password *', 'password', '', 'type="text" autocomplete="off" placeholder="min 10 chars, letters + digits"')}</div>
    ${u ? '' : html`<p class="mute small">The user must choose a new password at first sign-in. Every person should have their own account - never share logins.</p>`}`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { const f = formObject(h.body); f.role_id = Number(f.role_id); if (u) await put('/users/' + u.id, f); else await post('/users', f); toast('Saved', 'ok'); paint(); } }] });
  delegate(body, 'click', '[data-edit]', (e, el) => edit(list.find((x) => x.id === Number(el.dataset.edit))));
  delegate(body, 'click', '[data-pw]', (e, el) => { const u = list.find((x) => x.id === Number(el.dataset.pw)); modal({ title: `Reset password - ${u.username}`, body: html`<div class="fg">${field('New temporary password', 'password', '', 'type="text" autocomplete="off"', 'full')}</div><p class="mute small">All of this user's sessions are ended. They must change it at next sign-in.</p>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Reset', kind: 'bad', onClick: async (h) => { await post(`/users/${u.id}/reset-password`, formObject(h.body)); toast('Password reset', 'ok'); paint(); } }] }); });
  await paint();
  body.querySelector('#new').onclick = () => edit(null);
}

async function roles(body) {
  const [rl, perms] = await Promise.all([get('/users/roles'), get('/users/permissions')]);
  let cur = rl[0];
  const groups = {}; for (const [code, desc] of Object.entries(perms)) (groups[code.split('.')[0]] ||= []).push([code, desc]);
  const NAMES = { users: 'Users', roles: 'Roles', settings: 'Settings', backup: 'Backup', audit: 'Audit', system: 'System', workflow: 'Workflow', patients: 'Patients', catalogue: 'Investigations', requests: 'Requests', specimens: 'Specimens', results: 'Results', reports: 'Reports', billing: 'Finance', labs: 'Approved labs', equipment: 'Equipment', imaging: 'Imaging', inventory: 'Inventory', analytics: 'Analytics' };
  const paint = () => mount(body, html`<div class="cols" style="grid-template-columns:240px 1fr;align-items:start"><div class="card"><h3>Roles</h3>${rl.map((r) => html`<div><a href="#" data-role="${r.id}" style="display:block;padding:7px 9px;border-radius:7px;${r.id === cur.id ? 'background:var(--blue-l);font-weight:700' : ''}">${r.name}</a></div>`)}<button class="btn sm sec" id="newrole" style="margin-top:10px">+ New role</button></div>
    <div class="card"><div class="row"><h2 class="grow" style="margin:0">${cur.name}</h2><button class="btn" id="saveperm">Save permissions</button></div><p class="mute">${cur.description}</p>
      <div class="perm-grid">${Object.entries(groups).map(([g, items]) => html`<h3>${NAMES[g] || g}</h3>${items.map(([code, desc]) => html`<label class="chk"><input type="checkbox" data-perm="${code}" ${cur.permissions.includes(code) ? raw('checked') : ''}> <span>${desc}<span class="mute small mono"> ${code}</span></span></label>`)}`)}</div>
      <div class="alert" style="margin-top:16px">No permission is implied by a role name. Changes apply to signed-in users immediately.</div></div></div>`);
  paint();
  delegate(body, 'click', '[data-role]', (e, el) => { e.preventDefault(); cur = rl.find((r) => r.id === Number(el.dataset.role)); paint(); });
  delegate(body, 'click', '#saveperm', async () => {
    try { cur.permissions = [...body.querySelectorAll('[data-perm]:checked')].map((i) => i.dataset.perm); await put('/users/roles/' + cur.id, { permissions: cur.permissions }); toast('Permissions saved', 'ok'); } catch (x) { fail(x); }
  });
  delegate(body, 'click', '#newrole', () => modal({ title: 'New role', body: html`<div class="fg">${field('Role name *', 'name', '', '', 'full')}${field('Code (letters, digits, _)', 'code')}${field('Description', 'description', '', '', 'full')}</div>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Create', kind: '', onClick: async (h) => { await post('/users/roles', formObject(h.body)); toast('Role created - now tick its permissions', 'ok'); users(body.parentElement, {}, { tab: 'roles' }); } }] }));
}

// ======================= Settings =======================
const MODES = [['single', 'Single-person workflow', 'One authorised professional collects, processes, enters and approves results. Collection auto-receives and accepts the specimen.'],
  ['two', 'Two-person workflow', 'One person processes and enters results; a different person must review and approve. Self-approval is blocked.'],
  ['three', 'Three-person workflow', 'Separate people collect the specimen, enter results, and approve. The collector can neither enter nor approve results.']];

async function settings(root) {
  const s = await get('/settings');
  const canGen = can('settings.manage'), canWf = can('workflow.configure');
  const list = (v) => v.join('\n');
  mount(root, html`<div class="page-h"><div><h1>Settings</h1><div class="sub">Laboratory details, workflow, finance, delivery and backups</div></div><div class="grow"></div><button class="btn" id="save">Save settings</button></div>
    ${canWf ? html`<div class="card"><h2>Laboratory workflow</h2>${MODES.map(([k, t, d]) => html`<label class="chk" style="align-items:flex-start;margin-bottom:10px"><input type="radio" name="workflow.mode" value="${k}" ${s['workflow.mode'] === k ? raw('checked') : ''}><span><b>${t}</b><div class="mute">${d}</div></span></label>`)}
      <p class="mute small">Applies to new actions immediately. Users still need the matching permissions (e.g. results.approve).</p></div>` : ''}
    ${canGen ? html`<div class="card"><h2>Laboratory details (shown on reports and receipts)</h2><div class="fg">${field('Laboratory name', 'lab.name', s['lab.name'], '', 'full')}${field('Address', 'lab.address', s['lab.address'], '', 'full')}${field('Phone', 'lab.phone', s['lab.phone'])}${field('Email', 'lab.email', s['lab.email'])}${field('Report footer text', 'lab.footer', s['lab.footer'], '', 'full')}
      <div class="fld full"><label>Logo (PNG, max 1.5 MB)</label><div class="row"><img src="/api/settings/logo?${Date.now()}" alt="" style="height:48px"><input type="file" id="logo" accept="image/png" style="max-width:320px"></div></div>
      ${field('Patient number prefix', 'patient.no_prefix', s['patient.no_prefix'])}<div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="report.show_interpretation" ${s['report.show_interpretation'] ? raw('checked') : ''}> Show interpretation on reports</label></div></div></div>
    <div class="card"><h2>Finance</h2><div class="fg">${field('Currency code', 'billing.currency', s['billing.currency'])}<div class="fld"><label>Payment methods (one per line)</label><textarea name="billing.payment_methods" data-list rows="4">${list(s['billing.payment_methods'])}</textarea></div>
      <div class="fld full"><label class="chk"><input type="checkbox" name="billing.require_payment_before_release" ${s['billing.require_payment_before_release'] ? raw('checked') : ''}> Block release of reports until the invoice is fully paid</label></div></div></div>
    <div class="card"><h2>Report delivery & specimens</h2><div class="fg"><div class="fld"><label>Enabled delivery methods</label>${[['print', 'Printed report'], ['pdf', 'PDF download'], ['email', 'Email'], ['secure_link', 'Secure electronic link']].map(([k, l]) => html`<label class="chk"><input type="checkbox" data-dm="${k}" ${s['delivery.methods'].includes(k) ? raw('checked') : ''}> ${l}</label>`)}</div>
      <div class="fld full"><h3 style="margin-top:6px">Outgoing email (optional - needs a reachable mail server; otherwise messages wait in a queue and are retried)</h3></div>
      ${field('SMTP server', 'smtp.host', s['smtp.host'])}${field('Port', 'smtp.port', s['smtp.port'], 'type="number"')}${field('SMTP username', 'smtp.user', s['smtp.user'])}${field('SMTP password', 'smtp.password', s['smtp.password'], 'type="password" autocomplete="new-password"')}${field('From address', 'smtp.from', s['smtp.from'])}
      <div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="smtp.secure" ${s['smtp.secure'] ? raw('checked') : ''}> Use SSL/TLS (port 465)</label></div>
      ${field('Secure link validity (hours)', 'delivery.link_hours', s['delivery.link_hours'], 'type="number" min="1"')}<div class="fld full"><label>Specimen rejection reasons (one per line)</label><textarea name="specimen.reject_reasons" data-list rows="5">${list(s['specimen.reject_reasons'])}</textarea></div></div></div>
    <div class="card"><h2>Inventory, sessions and backups</h2><div class="fg"><div class="fld full"><label class="chk"><input type="checkbox" name="inventory.auto_consume" ${s['inventory.auto_consume'] ? raw('checked') : ''}> Deduct reagents automatically when a result is approved (uses the Test linkage in Inventory)</label></div>
      ${field('Expiry alert window (days)', 'inventory.expiry_alert_days', s['inventory.expiry_alert_days'], 'type="number" min="1"')}${field('Auto sign-out after idle minutes', 'session.idle_minutes', s['session.idle_minutes'], 'type="number" min="1"')}
      ${field('Automatic backup every (hours, 0 = off)', 'backup.interval_hours', s['backup.interval_hours'], 'type="number" min="0"')}${field('Automatic backups to keep', 'backup.retain', s['backup.retain'], 'type="number" min="1"')}</div></div>` : ''}`);
  const num = new Set(['smtp.port', 'delivery.link_hours', 'inventory.expiry_alert_days', 'session.idle_minutes', 'backup.interval_hours', 'backup.retain']);
  root.querySelector('#save').onclick = async () => {
    const out = {};
    if (canWf) { const r = root.querySelector('[name="workflow.mode"]:checked'); if (r) out['workflow.mode'] = r.value; }
    if (canGen) {
      for (const el of root.querySelectorAll('[name]')) {
        const k = el.name; if (k === 'workflow.mode') continue;
        out[k] = el.type === 'checkbox' ? el.checked : el.hasAttribute('data-list') ? el.value.split('\n').map((x) => x.trim()).filter(Boolean) : num.has(k) ? Number(el.value) : el.value;
      }
      out['delivery.methods'] = [...root.querySelectorAll('[data-dm]:checked')].map((i) => i.dataset.dm);
    }
    try { await put('/settings', out); const me = await get('/auth/me'); state.cfg = me.config; document.getElementById('brand-name').textContent = state.cfg.lab_name; toast('Settings saved', 'ok'); } catch (e) { fail(e); }
  };
  const logo = root.querySelector('#logo');
  if (logo) logo.onchange = async () => {
    const f = logo.files[0]; if (!f) return; const r = new FileReader();
    r.onload = async () => { try { await post('/settings/logo', { data: r.result }); toast('Logo updated', 'ok'); document.getElementById('brand-logo').src = '/api/settings/logo?' + Date.now(); } catch (e) { fail(e); } };
    r.readAsDataURL(f);
  };
}

// ======================= Backup & recovery / health / audit =======================
async function health(root) {
  const h = can('system.health') ? await get('/admin/health') : null;
  const b = can('backup.manage') ? await get('/admin/backups') : [];
  const fmtUp = (s) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  mount(root, html`${h ? html`<div class="kpis"><div class="kpi ${h.status === 'ok' ? 'ok' : 'warn'}"><b>${h.status === 'ok' ? 'Healthy' : 'Attention'}</b><span>Overall status</span></div><div class="kpi"><b>${h.database.engine}</b><span>Database · ${h.database.latency_ms} ms</span></div>
      <div class="kpi"><b>${h.live_connections}</b><span>Workstations connected live</span></div><div class="kpi"><b>${h.active_sessions}</b><span>Active sessions</span></div><div class="kpi"><b>${h.disk ? h.disk.free_gb + ' GB' : '-'}</b><span>Free disk space${h.disk ? ' of ' + h.disk.total_gb : ''}</span></div>
      <div class="kpi ${h.backup.last ? (h.backup.age_hours > h.backup.interval_hours * 2.5 && h.backup.interval_hours ? 'bad' : 'ok') : 'bad'}"><b>${h.backup.age_hours === null ? 'None' : h.backup.age_hours + ' h'}</b><span>Since last backup</span></div>
      <div class="kpi"><b>${h.backup.last_verified_at ? dt(h.backup.last_verified_at) : 'Never'}</b><span>Last restore test</span></div><div class="kpi"><b>${fmtUp(h.uptime_s)}</b><span>Server uptime · ${h.memory_mb} MB</span></div></div>
      ${h.backup.last ? '' : html`<div class="alert bad">No backup exists yet. Create one now.</div>`}${h.backup.last && !h.backup.last_verified_at ? html`<div class="alert warn">No backup has been restore-tested. Use <b>Verify</b> to prove a backup can actually be restored.</div>` : ''}` : ''}
    ${can('backup.manage') ? html`<div class="card"><div class="row"><h2 class="grow" style="margin:0">Backups</h2><button class="btn" id="mk">Create backup now</button></div>
      <p class="mute small">Automatic backups run on the schedule in Settings. Copy the backup folder (<span class="mono">storage/backups</span>) to an external drive regularly. <b>Verify</b> restores the file into a scratch database and compares every table - live data is untouched.</p>
      <div class="tw"><table class="t"><thead><tr><th>File</th><th>Created</th><th>Type</th><th class="num">Size</th><th>Verification</th><th></th></tr></thead><tbody>${b.length ? b.map((x) => html`<tr><td class="mono small">${x.filename}</td><td>${dt(x.created_at)}</td><td>${x.kind}</td><td class="num">${(x.size_bytes / 1024).toFixed(0)} KB</td>
        <td>${x.verified_at ? html`${badge(x.status)} <span class="small mute">${x.verify_result}</span>` : html`<span class="mute">not verified</span>`}</td><td class="right nowrap"><button class="btn sm sec" data-verify="${x.id}">Verify</button> <button class="btn sm bad" data-restore="${x.id}" data-f="${x.filename}">Restore…</button></td></tr>`) : emptyRow(6, 'No backups yet')}</tbody></table></div></div>` : ''}`);
  const mk = root.querySelector('#mk'); if (mk) mk.onclick = async (e) => { e.target.disabled = true; try { await post('/admin/backups'); toast('Backup created', 'ok'); health(root); } catch (x) { fail(x); e.target.disabled = false; } };
  delegate(root, 'click', '[data-verify]', async (e, el) => { el.disabled = true; el.textContent = 'Verifying…'; try { const r = await post(`/admin/backups/${el.dataset.verify}/verify`); toast(r.ok ? 'Backup verified: restorable' : 'Verification FAILED: ' + r.result, r.ok ? 'ok' : 'bad'); } catch (x) { fail(x); } health(root); });
  delegate(root, 'click', '[data-restore]', (e, el) => modal({ title: 'Restore from backup', body: html`<div class="alert bad"><b>This replaces ALL current patient, result, billing and inventory data</b> with the contents of <span class="mono">${el.dataset.f}</span>. Anything entered after that backup is lost. A safety backup of the current data is taken first. Everyone will be signed out.</div><div class="fld"><label>Type RESTORE to confirm</label><input name="confirm" autocomplete="off"></div>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Restore now', kind: 'bad', onClick: async (h) => { await post(`/admin/backups/${el.dataset.restore}/restore`, { confirm: formObject(h.body).confirm }); toast('Restored. Please sign in again.', 'ok'); setTimeout(() => location.reload(), 1200); } }] }));
}

async function audit(root) {
  let f = {};
  mount(root, html`<div class="row" style="margin-bottom:12px" id="fl"><input name="user" placeholder="User" style="width:150px"><input name="action" placeholder="Action (e.g. result.)" style="width:190px"><input name="entity" placeholder="Entity (e.g. patients)" style="width:170px"><input name="from" type="date" style="width:auto"><input name="to" type="date" style="width:auto"><button class="btn" id="go">Filter</button></div><div id="rows"></div>`);
  const load = async () => {
    const rows = await get('/admin/audit' + qs(f));
    mount(root.querySelector('#rows'), html`<div class="tw"><table class="t"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Record</th><th>Details</th><th>IP</th></tr></thead><tbody>${rows.length ? rows.map((a) => html`<tr><td class="nowrap">${dt(a.ts)}</td><td>${a.username || ''}</td><td class="mono small">${a.action}</td><td class="small">${a.entity || ''} ${a.entity_id || ''}</td><td class="small mono" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${JSON.stringify(a.details || {})}">${a.details ? JSON.stringify(a.details) : ''}</td><td class="small">${a.ip || ''}</td></tr>`) : emptyRow(6, 'No entries')}</tbody></table></div>`);
  };
  root.querySelector('#go').onclick = () => { f = formObject(root.querySelector('#fl')); load().catch(fail); };
  await load();
}

async function backup(root, _p, query) {
  const items = [...(canAny('system.health', 'backup.manage') ? [['health', 'Health & backups']] : []), ...(can('audit.view') ? [['audit', 'Audit log']] : [])];
  const t = query.tab || items[0][0];
  mount(root, html`<div class="page-h"><div><h1>Backup & Recovery</h1><div class="sub">System health, backups, restore tests and the audit trail</div></div></div>${tabs(items, t)}<div id="tab"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/backup?tab=' + el.dataset.tab; });
  await (t === 'audit' ? audit : health)(root.querySelector('#tab'));
  return { refresh: t === 'health' ? () => health(root.querySelector('#tab')) : null, watch: [] };
}

export default { routes: [
  { path: '/users', title: 'Users & Permissions', perm: () => canAny('users.manage', 'roles.manage'), render: users },
  { path: '/settings', title: 'Settings', perm: () => canAny('settings.manage', 'workflow.configure'), render: settings },
  { path: '/backup', title: 'Backup & Recovery', perm: () => canAny('backup.manage', 'system.health', 'audit.view'), render: backup },
] };
