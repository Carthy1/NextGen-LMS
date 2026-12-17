const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startDemo, newRequest } = require('./helpers');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); });

test('approved labs register: admin-side CRUD, permissions, validation, import', async () => {
  assert.equal((await c.reception.post('/api/labs', { name: 'X Lab' })).status, 403);
  assert.equal((await c.reception.get('/api/labs')).status, 403);
  assert.equal((await c.manager.post('/api/labs', {})).status, 422);
  assert.equal((await c.manager.post('/api/labs', { name: 'Bad', email: 'nope' })).status, 422);
  assert.equal((await c.manager.post('/api/labs', { name: 'Bad', approval_status: 'maybe' })).status, 422);
  let r = await c.manager.post('/api/labs', { name: 'Ridge Reference Lab', license_no: 'HEFRA-001', town: 'Accra', region: 'Greater Accra', approval_expiry: '2099-01-01' });
  assert.equal(r.status, 201); assert.equal(r.body.usable, true);
  assert.equal((await c.manager.post('/api/labs', { name: 'ridge reference lab', town: 'ACCRA' })).status, 409, 'duplicate name+town');
  r = await c.manager.put(`/api/labs/${r.body.id}`, { name: 'Ridge Reference Lab', town: 'Accra', approval_expiry: '2000-01-01' });
  assert.equal(r.body.expired, true); assert.equal(r.body.usable, false);
  r = await c.manager.post('/api/labs/import', { rows: [{ name: 'Ridge Reference Lab', town: 'Accra', approval_expiry: '2099-12-31' }, { name: 'Coastal Diagnostics', town: 'Takoradi', region: 'Western' }] });
  assert.deepEqual(r.body, { added: 1, updated: 1 });
  r = await c.manager.post('/api/labs/import', { rows: [{ name: 'Ok' }, { name: '' }] });
  assert.equal(r.status, 422);
  assert.equal((await c.manager.get('/api/labs')).body.some((l) => l.name === 'Ok'), false, 'all-or-nothing import');
  assert.equal((await c.manager.get('/api/labs?q=coastal')).body.length, 1);
  const audit = (await c.admin.get('/api/admin/audit?action=lab.')).body;
  assert.ok(audit.length >= 3, 'register changes are audited');
});

test('specimens can only be referred to an approved, current, active lab', async () => {
  const mk = (o) => c.manager.post('/api/labs', { town: 'Kumasi', ...o });
  const good = (await mk({ name: 'Good Lab' })).body, susp = (await mk({ name: 'Suspended Lab', approval_status: 'suspended' })).body;
  const old = (await mk({ name: 'Expired Lab', approval_expiry: '2001-01-01' })).body, off = (await mk({ name: 'Inactive Lab', active: false })).body;
  const { request } = await newRequest(c, [T.cbc]);
  const sp = request.specimens[0];
  await c.reception.post(`/api/specimens/${sp.id}/collect`, {});
  const refer = (body) => c.sci1.post(`/api/specimens/${sp.id}/refer`, body);
  assert.equal((await refer({ external_lab: 'Free text lab' })).status, 422, 'free text no longer accepted');
  for (const l of [susp, old, off]) assert.equal((await refer({ lab_id: l.id })).status, 422);
  assert.equal((await refer({ lab_id: 99999 })).status, 422);
  assert.deepEqual((await c.sci1.get('/api/labs?status=usable')).body.map((l) => l.name).includes('Suspended Lab'), false);
  const ok = await refer({ lab_id: good.id });
  assert.equal(ok.status, 200); assert.equal(ok.body.external_lab, 'Good Lab'); assert.equal(ok.body.external_lab_id, good.id);
});

test('request detail lists payments so a receipt can be printed from the request page', async () => {
  const { request } = await newRequest(c, [T.cbc], { deposit: { amount: 20, method: 'Cash' } });
  const d = (await c.reception.get(`/api/requests/${request.id}`)).body;
  assert.equal(d.payments.length, 1); assert.equal(d.payments[0].amount, 20);
  const pdf = await c.reception.get(`/api/billing/payments/${d.payments[0].id}/receipt`);
  assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-type'), /pdf/);
});
