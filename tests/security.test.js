const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');
const { Client, PASS } = require('../scripts/demo-data');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); });

test('authentication is required everywhere except login, liveness and secure links', async () => {
  const anon = new Client(S.base);
  for (const p of ['/api/patients', '/api/requests', '/api/results/worklist', '/api/billing/invoices', '/api/inventory/items', '/api/analytics/dashboard', '/api/users', '/api/admin/backups', '/api/settings', '/api/auth/me'])
    assert.equal((await anon.get(p)).status, 401, p);
  assert.equal((await anon.get('/api/health')).status, 200);
  assert.equal((await new Client(S.base).req('GET', '/api/patients', undefined, { Authorization: 'Bearer forged' })).status, 401);
  assert.equal((await anon.get('/public/r/not-a-real-token')).status, 410);
});

test('login: bad credentials are generic, accounts lock after repeated failures, failures are audited', async () => {
  const a = new Client(S.base);
  const r1 = await a.post('/api/auth/login', { username: 'nobody', password: 'x' });
  const r2 = await a.post('/api/auth/login', { username: 'cashier', password: 'wrong-password-1' });
  assert.equal(r1.status, 401); assert.deepEqual(r1.body, r2.body, 'no user enumeration');
  for (let i = 0; i < 5; i++) await a.post('/api/auth/login', { username: 'mgmt', password: 'bad-password-' + i });
  const locked = await a.post('/api/auth/login', { username: 'mgmt', password: PASS + '!' });
  assert.equal(locked.status, 423, 'locked even with the right password');
  assert.equal((await c.admin.put(`/api/users/${(await c.mgmt.get('/api/auth/me')).body.user.id}`, { active: true })).status, 200, 'admin unlock');
  assert.equal((await new Client(S.base).post('/api/auth/login', { username: 'mgmt', password: PASS + '!' })).status, 200);
  const audit = (await c.admin.get('/api/admin/audit?action=login.failed')).body;
  assert.ok(audit.length >= 6);
  assert.ok(!JSON.stringify(audit).includes('bad-password'), 'passwords never logged');
});

test('password policy, forced change, session revocation', async () => {
  const roleId = S.demo.clients.roles.cashier;
  assert.equal((await c.admin.post('/api/users', { username: 'weak', full_name: 'W', password: 'short1', role_id: roleId })).status, 422);
  assert.equal((await c.admin.post('/api/users', { username: 'weak', full_name: 'W', password: 'onlyletterspassword', role_id: roleId })).status, 422);
  assert.equal((await c.admin.post('/api/users', { username: 'temp1', full_name: 'Temp', password: 'Temp-Pass-9999', role_id: roleId })).status, 201);
  const t = new Client(S.base); await t.login('temp1', 'Temp-Pass-9999');
  assert.equal((await t.get('/api/patients')).status, 403, 'must change password first');
  assert.equal((await t.post('/api/auth/change-password', { current_password: 'Temp-Pass-9999', new_password: 'Temp-Pass-9999' })).status, 422);
  assert.equal((await t.post('/api/auth/change-password', { current_password: 'wrong', new_password: 'Another-Pass-1234' })).status, 403);
  assert.equal((await t.post('/api/auth/change-password', { current_password: 'Temp-Pass-9999', new_password: 'Another-Pass-1234' })).status, 200);
  assert.equal((await t.get('/api/patients')).status, 200);
  const uid = (await t.get('/api/auth/me')).body.user.id;
  assert.equal((await c.admin.put(`/api/users/${uid}`, { active: false })).status, 200);
  assert.equal((await t.get('/api/patients')).status, 401, 'deactivation kills live sessions');
  assert.equal((await new Client(S.base).post('/api/auth/login', { username: 'temp1', password: 'Another-Pass-1234' })).status, 401);
  assert.equal((await c.admin.put(`/api/users/${(await c.admin.get('/api/auth/me')).body.user.id}`, { active: false })).status, 422, 'cannot deactivate yourself');
  const row = (await c.admin.get('/api/users')).body.find((u) => u.username === 'temp1');
  assert.ok(!('password_hash' in row), 'hashes never leave the server');
  await t.post('/api/auth/logout');
});

test('role-based access control: no implicit privileges, separation of duties, live permission edits', async () => {
  // super administrator holds every permission, so these are allowed (not 403); a made-up role would still be blocked
  for (const [m, p] of [['post', '/api/patients'], ['post', '/api/requests'], ['post', '/api/billing/invoices/1/payments'], ['post', '/api/results/items/1/approve'], ['get', '/api/results/worklist'], ['get', '/api/billing/summary']])
    assert.notEqual((await c.admin[m](p, {})).status, 403, `admin ${p}`);
  // receptionist
  for (const [m, p] of [['get', '/api/users'], ['post', '/api/results/items/1/approve'], ['post', '/api/catalogue/tests'], ['get', '/api/admin/backups'], ['put', '/api/settings'], ['get', '/api/analytics/dashboard'], ['post', '/api/inventory/receive'], ['get', '/api/admin/audit']])
    assert.equal((await c.reception[m](p, {})).status, 403, `reception ${p}`);
  // management is read-only
  for (const [m, p] of [['post', '/api/patients'], ['post', '/api/requests'], ['post', '/api/billing/invoices/1/payments'], ['post', '/api/inventory/receive'], ['post', '/api/results/items/1/approve'], ['put', '/api/settings']])
    assert.equal((await c.mgmt[m](p, {})).status, 403, `mgmt ${p}`);
  assert.equal((await c.mgmt.get('/api/patients')).status, 200);
  // scientist cannot approve / amend; reviewer cannot enter results
  assert.equal((await c.sci1.post('/api/results/items/1/approve', {})).status, 403);
  assert.equal((await c.sci1.post('/api/results/items/1/amend', {})).status, 403);
  const { request: rq0 } = await newRequest(c, [T.fbs]);
  await acceptSpecimens(c, rq0);
  assert.equal((await c.reviewer.put(`/api/results/items/${rq0.items[0].id}`, { values: [] })).status, 403, 'reviewer cannot enter results on a normal item');
  // permission changes apply immediately, and the super admin cannot lock itself out
  const roles = (await c.admin.get('/api/users/roles')).body;
  const cashier = roles.find((r) => r.code === 'cashier');
  const before = (await c.cashier.get('/api/billing/invoices')).status;
  await c.admin.put(`/api/users/roles/${cashier.id}`, { permissions: cashier.permissions.filter((p) => p !== 'billing.view') });
  assert.equal(before, 200); assert.equal((await c.cashier.get('/api/billing/invoices')).status, 403);
  await c.admin.put(`/api/users/roles/${cashier.id}`, { permissions: cashier.permissions });
  assert.equal((await c.cashier.get('/api/billing/invoices')).status, 200);
  const sa = roles.find((r) => r.code === 'super_admin');
  assert.equal((await c.admin.put(`/api/users/roles/${sa.id}`, { permissions: [] })).status, 422);
});

test('injection, CSRF and malformed input', async () => {
  const evil = ["' OR '1'='1", "'; DROP TABLE patients; --", '%\' UNION SELECT password_hash FROM users --', '\\', '"'];
  for (const q of evil) {
    const r = await c.reception.get(`/api/patients?q=${encodeURIComponent(q)}`);
    assert.equal(r.status, 200); assert.equal(r.body.length, 0, 'no rows leaked for ' + q);
  }
  const p = await c.reception.post('/api/patients', { full_name: "Robert'); DROP TABLE users;--", sex: 'M', age_years: 20, phone: '0200999999', force: true });
  assert.equal(p.status, 201);
  assert.equal((await c.reception.get(`/api/patients/${p.body.id}`)).body.patient.full_name, "Robert'); DROP TABLE users;--");
  assert.equal((await c.admin.get('/api/users')).status, 200, 'users table intact');
  assert.equal((await c.admin.get("/api/admin/audit?user=' OR 1=1 --")).body.length, 0);
  assert.equal((await c.reception.get('/api/patients/1;DROP TABLE patients')).status, 404);
  assert.equal((await c.reception.get('/api/patients/abc')).status, 404);
  // CSRF-style form post (no JSON content type, no custom header) is refused even with a valid session
  const csrf = await fetch(S.base + '/api/patients', { method: 'POST', headers: { Authorization: `Bearer ${c.reception.token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'full_name=x&sex=M&age_years=1' });
  assert.equal(csrf.status, 415);
  const bad = await fetch(S.base + '/api/patients', { method: 'POST', headers: { Authorization: `Bearer ${c.reception.token}`, 'Content-Type': 'application/json' }, body: '{not json' });
  assert.equal(bad.status, 400);
  const res = await fetch(S.base + '/api/health');
  assert.ok(res.headers.get('content-security-policy').includes("default-src 'self'"));
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  const login = await new Client(S.base).post('/api/auth/login', { username: 'cashier', password: PASS + '!' });
  assert.ok(login.headers.get('set-cookie').includes('HttpOnly') && login.headers.get('set-cookie').includes('SameSite=Strict'));
  const xss = (await c.reception.get(`/api/patients?q=%3Cscript%3E`)).body;
  assert.deepEqual(xss, []);
});

test('secure report delivery: expiring links, only approved results, delivery log', async () => {
  const { request } = await newRequest(c, [T.fbs]);
  await acceptSpecimens(c, request);
  const it = request.items[0];
  const d = (await c.sci1.get(`/api/results/items/${it.id}`)).body;
  await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '5' }) });
  assert.equal((await c.reviewer.post(`/api/reports/generate/${request.id}`)).status, 409, 'draft cannot be reported');
  await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
  assert.equal((await c.reviewer.post(`/api/reports/generate/${request.id}`)).status, 409, 'submitted-but-unapproved cannot be reported either');
  const ap = await c.reviewer.post(`/api/results/items/${it.id}/approve`, {});
  const rep = ap.body.report;
  assert.equal((await c.sci1.post(`/api/reports/${rep.id}/deliver`, { method: 'secure_link' })).status, 403);
  const link = (await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'secure_link', recipient: 'patient' })).body;
  const anon = new Client(S.base);
  const dl = await anon.get(link.path);
  assert.equal(dl.status, 200); assert.equal(dl.body.slice(0, 4).toString(), '%PDF');
  assert.equal((await anon.get(link.path.slice(0, -3) + 'abc')).status, 410, 'tampered token');
  const mail = await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'email', recipient: 'patient@example.com' });
  assert.equal(mail.status, 201); assert.equal(mail.body.status, 'queued', 'offline: email is queued, not required');
  assert.equal((await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'email', recipient: 'not-an-email' })).status, 422);
  await c.admin.put('/api/settings', { 'delivery.methods': ['print', 'pdf'] });
  assert.equal((await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'email', recipient: 'a@b.co' })).status, 422, 'method disabled by configuration');
  await c.admin.put('/api/settings', { 'delivery.methods': ['print', 'pdf', 'email', 'secure_link'] });
  const full = (await c.reviewer.get(`/api/reports/${rep.id}`)).body;
  assert.ok(full.deliveries.length >= 2);
  assert.ok((await c.admin.get('/api/admin/audit?action=report.secure_link_download')).body.length === 1);
});

test('live updates: workstations are notified over WebSocket; unauthenticated sockets are refused', async () => {
  const url = S.base.replace('http', 'ws') + '/ws';
  const denied = await new Promise((res) => { const w = new WebSocket(url); w.on('error', () => res('refused')); w.on('open', () => res('open')); w.on('unexpected-response', () => res('refused')); });
  assert.equal(denied, 'refused');
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${c.sci2.token}` } });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const got = new Promise((res) => ws.on('message', (m) => { const e = JSON.parse(m); if (e.entity === 'request') res(e); }));
  const { request } = await newRequest(c, [T.fbs]);
  const ev = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 3000))]);
  assert.ok(ev && ev.id === request.id, 'lab workstation sees the new request without refreshing');
  assert.deepEqual(Object.keys(ev).sort(), ['entity', 'id', 'ts', 'type'], 'events carry no patient data');
  ws.close();
});
