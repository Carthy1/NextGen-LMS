import { api, get, post, state, can, canAny, onUnauth, onLive, connectLive, disconnectLive, ApiError } from './api.js';
import { $, html, mount, esc, modal, toast, fail, formObject, field, debounce, ICON, icon, toggleTheme, theme, watchTables, dd } from './ui.js';
import dashboard from './pages/dashboard.js';
import patients from './pages/patients.js';
import investigations from './pages/investigations.js';
import specimens from './pages/specimens.js';
import results from './pages/results.js';
import reports from './pages/reports.js';
import finance from './pages/finance.js';
import inventory from './pages/inventory.js';
import analytics from './pages/analytics.js';
import admin from './pages/admin.js';
import labs from './pages/labs.js';
import equipment from './pages/equipment.js';
import imaging from './pages/imaging.js';

const NAV = [
  ['/', 'Dashboard', 'home', () => true, 'Overview'],
  ['/patients', 'Patients', 'users', () => can('patients.view'), 'Laboratory'], ['/investigations', 'Investigations', 'flask', () => canAny('requests.view', 'catalogue.view'), 'Laboratory'],
  ['/specimens', 'Specimens', 'tube', () => can('specimens.view'), 'Laboratory'], ['/imaging', 'Imaging', 'scan', () => can('imaging.view'), 'Laboratory'], ['/results', 'Results', 'check', () => can('results.view'), 'Laboratory'], ['/reports', 'Reports', 'doc', () => can('reports.view'), 'Laboratory'],
  ['/finance', 'Finance', 'coin', () => canAny('billing.view', 'billing.reports'), 'Business'], ['/inventory', 'Inventory', 'box', () => can('inventory.view'), 'Business'], ['/analytics', 'Analytics', 'chart', () => can('analytics.view'), 'Business'],
  ['/labs', 'Approved Labs', 'building', () => canAny('labs.view', 'labs.manage'), 'Network'],
  ['/users', 'Users & Permissions', 'shield', () => canAny('users.manage', 'roles.manage'), 'Administration'], ['/settings', 'Settings', 'gear', () => canAny('settings.manage', 'workflow.configure'), 'Administration'],
  ['/equipment', 'Equipment', 'cpu', () => can('equipment.view'), 'Administration'],
  ['/backup', 'Backup & Recovery', 'db', () => canAny('backup.manage', 'system.health', 'audit.view'), 'Administration'],
];
const routes = [dashboard, patients, investigations, specimens, results, reports, finance, inventory, analytics, labs, imaging, equipment, admin].flatMap((m) => m.routes);
const compile = (p) => { const keys = []; const re = new RegExp('^' + p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$'); return { re, keys }; };
routes.forEach((r) => Object.assign(r, compile(r.path)));

const view = () => $('#view');
let current = { cleanup: null, refresh: null, watch: [] };

function nav() {
  const here = location.hash.slice(1).split('?')[0] || '/';
  let last = '';
  mount($('#nav'), html`${NAV.filter(([, , , ok]) => ok()).map(([href, label, ic, , grp]) => { const head = grp !== last ? html`<div class="grp">${grp}</div>` : ''; last = grp;
    return html`${head}<a href="#${href}" title="${label}" class="${href === '/' ? (here === '/' ? 'on' : '') : here.startsWith(href) ? 'on' : ''}" data-nav="${href}">${icon(ic)}<span>${label}</span><i class="badge-n hidden" data-badge="${href}"></i></a>`; })}`);
  badges();
}
async function badges() {
  try {
    const set = (k, n) => { const el = document.querySelector(`[data-badge="${k}"]`); if (el) { el.textContent = n; el.classList.toggle('hidden', !n); } };
    if (can('results.view')) set('/results', (await get(`/results/worklist?tab=${can('results.approve') ? 'review' : 'queue'}`)).length);
    if (can('specimens.view')) set('/specimens', (await get('/specimens?status=awaiting_collection,collected,received')).length);
  } catch (e) { /* non-critical */ }
}

async function route() {
  if (!state.me) return;
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const q = Object.fromEntries(new URLSearchParams(query || ''));
  if (current.cleanup) { try { current.cleanup(); } catch (e) { /* ignore */ } }
  current = { cleanup: null, refresh: null, watch: [] };
  nav();
  document.getElementById('side').classList.remove('open');
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    if (r.perm && !r.perm()) { mount(view(), html`<div class="card"><h2>Access denied</h2><p>Your role does not include access to this page.</p></div>`); return; }
    document.title = `${r.title || 'LIMS'} - ${state.cfg.lab_name || 'LIMS'}`;
    { const seg = '/' + (path.split('/')[1] || ''), nv = NAV.find((n) => n[0] === (seg === '/requests' ? '/investigations' : seg));
      $('#crumb-t').textContent = r.title || 'LIMS'; $('#crumb-b').innerHTML = path === '/' ? esc(state.cfg.lab_name || '') : `<a href="#/">Home</a> / ${nv ? esc(nv[4]) + ' / ' : ''}${esc(r.title || '')}`; }
    // a fresh container per navigation: listeners from the previous page are discarded with it
    const host = document.createElement('div'); host.innerHTML = '<div class="empty">Loading…</div>';
    view().replaceChildren(host);
    try { const out = await r.render(host, params, q); if (out) current = { ...current, ...out }; } catch (e) { if (e.status !== 401) mount(host, html`<div class="alert bad">${e.message}</div>`); }
    return;
  }
  mount(view(), html`<div class="card"><h2>Page not found</h2><a href="#/">Back to dashboard</a></div>`);
}
const live = debounce((e) => { if (current.refresh && (current.watch.includes(e.entity) || e.entity === '*' || current.watch.includes('*'))) current.refresh(); badges(); notifs(); }, 400);
onLive((e) => {
  live(e);
  if (e.type === 'critical' && can('results.approve')) toast('A result with CRITICAL values is awaiting verification', 'bad');
  if (e.type === 'created' && e.entity === 'request' && can('results.view') && !can('requests.create')) toast('New investigation request received');
});

// ---------- session / login
async function boot() {
  try { await loadMe(); start(); } catch (e) { showLogin(); }
}
async function loadMe() {
  const me = await get('/auth/me');
  state.me = me.user; state.perms = new Set(me.permissions); state.cfg = me.config;
}
function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#who-name').textContent = state.me.full_name; $('#who-role').textContent = state.me.role_name;
  const ini = state.me.full_name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase(); $('#who-av').textContent = ini; $('#top-av').textContent = ini; $('#top-av').title = `${state.me.full_name} (${state.me.role_name})`;
  setIcons(); try { $('#app').classList.toggle('collapsed', localStorage.getItem('lims.side') === 'c'); } catch (e) { /* storage blocked */ }
  if (!clockTimer) { tick(); clockTimer = setInterval(tick, 20000); }
  notifs();
  $('#brand-name').textContent = state.cfg.lab_name || 'LIMS'; { const im = $('#brand-logo'); im.onload = () => { const ok = im.naturalWidth > 2; im.style.display = ok ? '' : 'none'; $('#brand-mark').style.display = ok ? 'none' : ''; }; im.src = '/api/settings/logo?' + Date.now(); }
  connectLive();
  if (state.me.must_change_password) changePassword(true);
  route();
}
function showLogin() {
  state.me = null; disconnectLive();
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden');
  $('#modals').innerHTML = ''; $('#lp').value = ''; $('#lu').focus();
}
onUnauth(() => { if (state.me) { toast('Your session has ended. Please sign in again.', 'bad'); showLogin(); } });

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault(); const err = $('#login-err'); err.classList.add('hidden');
  try {
    await post('/auth/login', formObject(e.target));
    await loadMe(); start(); location.hash = '#/';
  } catch (x) { err.textContent = x.message; err.classList.remove('hidden'); }
});
$('#logout').onclick = async () => { try { await post('/auth/logout'); } catch (e) { /* ignore */ } location.hash = '#/'; showLogin(); };
$('#pw-btn').onclick = () => changePassword(false);

function changePassword(forced) {
  modal({ persistent: forced, title: forced ? 'Choose a new password' : 'Change password', body: html`${forced ? html`<div class="alert warn">You must replace your temporary password before continuing.</div>` : ''}
    <div class="fg"><div class="fld full"><label>Current password</label><input type="password" name="current_password" autocomplete="current-password"></div>
    <div class="fld full"><label>New password (10+ characters, letters and digits)</label><input type="password" name="new_password" autocomplete="new-password"></div>
    <div class="fld full"><label>Repeat new password</label><input type="password" name="again" autocomplete="new-password"></div></div>`,
  actions: [...(forced ? [] : [{ label: 'Cancel', onClick: () => {} }]), { label: 'Save password', kind: '', onClick: async (h) => {
    const f = formObject(h.body);
    if (f.new_password !== f.again) throw new Error('The new passwords do not match');
    await post('/auth/change-password', { current_password: f.current_password, new_password: f.new_password });
    state.me.must_change_password = false; toast('Password changed', 'ok'); route();
  } }] });
}

// images that fail to load (e.g. no logo uploaded yet) are simply hidden
document.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.style.display = 'none'; }, true);
// clickable table rows (inline onclick is blocked by the Content-Security-Policy)
document.addEventListener('click', (e) => { const r = e.target.closest('[data-href]'); if (r && !e.target.closest('a,button,input,select')) location.hash = r.dataset.href; });

// ---------- shell widgets: icons, clock, theme, sidebar collapse, global search, notifications
let clockTimer;
const setIcons = () => { for (const [id, n] of [['ic-key', 'key'], ['ic-out', 'logout'], ['ic-panel', 'panel'], ['ic-search', 'search'], ['ic-bell', 'bell']]) $('#' + id).setAttribute('d', ICON[n]); themeIcon(); };
const themeIcon = () => $('#ic-theme').setAttribute('d', theme() === 'dark' ? ICON.sun : ICON.moon);
const tick = () => { const n = new Date(); $('#clock').innerHTML = `<b>${n.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</b>${n.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}`; };
$('#theme').onclick = () => { toggleTheme(); themeIcon(); };
$('#menu').onclick = () => { if (window.innerWidth <= 1000) $('#side').classList.toggle('open'); else { const c = $('#app').classList.toggle('collapsed'); try { localStorage.setItem('lims.side', c ? 'c' : 'e'); } catch (e) { /* storage blocked */ } } };
document.addEventListener('click', (e) => { for (const [box, drop] of [['#gsearch', '#gs-drop'], ['#notif', '#notif-drop']]) if (!e.target.closest(box)) $(drop).classList.add('hidden'); });

const searchNow = debounce(async () => {
  const q = $('#gs').value.trim(), drop = $('#gs-drop'); if (q.length < 2) return drop.classList.add('hidden');
  try {
    const [pts, rqs] = await Promise.all([can('patients.view') ? get('/patients?limit=6&q=' + encodeURIComponent(q)) : [], can('requests.view') ? get('/requests?limit=6&q=' + encodeURIComponent(q)) : []]);
    if ($('#gs').value.trim() !== q) return;
    mount(drop, html`${pts.length ? html`<div class="hd">Patients</div>${pts.map((p) => html`<a href="#/patients/${p.id}"><b>${p.full_name}</b> <span class="mono mute">${p.patient_no}</span><div class="small mute">${p.phone || ''}</div></a>`)}` : ''}
      ${rqs.length ? html`<div class="hd">Requests</div>${rqs.map((r) => html`<a href="#/requests/${r.id}"><b>${r.request_no}</b> <span class="mute">${r.patient_name}</span></a>`)}` : ''}
      ${!pts.length && !rqs.length ? html`<div class="it mute">No matches for "${q}"</div>` : ''}`);
    drop.classList.remove('hidden');
  } catch (e) { /* search is a convenience; ignore */ }
}, 250);
$('#gs').addEventListener('input', searchNow);
$('#gs').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; $('#gs-drop').classList.add('hidden'); } if (e.key === 'Enter') { const a = $('#gs-drop a'); if (a) { location.hash = a.getAttribute('href'); $('#gs-drop').classList.add('hidden'); e.target.blur(); } } });
$('#gs-drop').addEventListener('click', (e) => { if (e.target.closest('a')) $('#gs-drop').classList.add('hidden'); });

// notifications are live counts of things that need attention, limited to what this user may see (no read-state: they clear when the work is done)
async function notifs() {
  if (!state.me) return;
  const items = [];
  try {
    if (can('analytics.view')) {
      const d = await get('/analytics/dashboard');
      if (d.critical_pending) items.push(['bad', `${d.critical_pending} result(s) with critical values awaiting verification`, '#/results?tab=review']);
      if (d.awaiting_review) items.push(['warn', `${d.awaiting_review} result(s) awaiting verification`, '#/results?tab=review']);
      if (d.overdue_items) items.push(['bad', `${d.overdue_items} investigation(s) past turnaround time`, '#/results']);
      if (d.awaiting_collection) items.push(['warn', `${d.awaiting_collection} specimen(s) awaiting collection`, '#/specimens']);
      if (d.rejected_specimens) items.push(['info', `${d.rejected_specimens} rejected specimen(s) on record`, '#/specimens']);
      if (d.low_stock) items.push(['warn', `${d.low_stock} low-stock item(s)`, '#/inventory?tab=alerts']);
      if (d.expiring) items.push(['warn', `${d.expiring} reagent lot(s) expiring soon`, '#/inventory?tab=alerts']);
      if (d.outstanding > 0) items.push(['info', `Outstanding payments: ${state.cfg.currency} ${Number(d.outstanding).toFixed(2)}`, '#/finance']);
    } else {
      if (can('results.view')) { const n = (await get(`/results/worklist?tab=${can('results.approve') ? 'review' : 'queue'}`)).length; if (n) items.push([can('results.approve') ? 'warn' : 'info', `${n} result(s) ${can('results.approve') ? 'awaiting your verification' : 'ready for entry'}`, '#/results']); }
      if (can('specimens.view')) { const n = (await get('/specimens?status=awaiting_collection,collected,received')).length; if (n) items.push(['warn', `${n} specimen(s) to collect or receive`, '#/specimens']); }
      if (can('inventory.view')) { const a = await get('/inventory/alerts').catch(() => null); const n = a ? (a.low_stock || []).length + (a.expiring || []).length : 0; if (n) items.push(['warn', `${n} stock alert(s)`, '#/inventory?tab=alerts']); }
    }
  } catch (e) { /* non-critical */ }
  const n = $('#bell-n'); n.textContent = items.length; n.classList.toggle('hidden', !items.length);
  mount($('#notif-drop'), html`<div class="hd">Needs attention</div>${items.length ? items.map(([k, t, h]) => html`<a class="it" href="${h}"><i class="${k}"></i><span>${t}</span></a>`) : html`<div class="it mute">Nothing needs attention right now.</div>`}`);
}
$('#bell').onclick = () => { notifs(); $('#notif-drop').classList.toggle('hidden'); };
$('#notif-drop').addEventListener('click', (e) => { if (e.target.closest('a')) $('#notif-drop').classList.add('hidden'); });
watchTables($('#view'));
window.addEventListener('hashchange', route);
boot();
