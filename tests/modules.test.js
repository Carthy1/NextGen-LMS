const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');

let S, c, T, items;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; items = S.demo.inv.items; });
after(async () => { await S.close(); });

test('patients: duplicate prevention, search, age-only registration, optimistic update, history', async () => {
  const base = { full_name: 'Ama Serwaa Mensah', sex: 'F', dob: '1985-03-02', phone: '0244123456', address: 'Accra', referring_doctor: 'Dr Boateng' };
  let r = await c.reception.post('/api/patients', base);
  assert.equal(r.status, 201);
  const p = r.body;
  r = await c.reception.post('/api/patients', { ...base, full_name: 'AMA  Serwaa mensah' });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'duplicate'); assert.equal(r.body.duplicates[0].patient_no, p.patient_no);
  r = await c.reception.post('/api/patients', { ...base, full_name: 'Ama Other', dob: '2001-01-01' }); // same phone + same first name
  assert.equal(r.status, 409);
  assert.equal((await c.reception.post('/api/patients', { ...base, force: true })).status, 201, 'deliberate override allowed');
  r = await c.reception.post('/api/patients', { full_name: 'Kofi Age Only', sex: 'M', age_years: 34, phone: '0200000001' });
  assert.equal(r.status, 201); assert.equal(r.body.dob, null);
  assert.equal((await c.reception.post('/api/patients', { full_name: 'No Age', sex: 'M' })).status, 422);
  assert.equal((await c.reception.post('/api/patients', { full_name: 'Future', sex: 'M', dob: '2999-01-01' })).status, 422);
  for (const q of ['serwaa', p.patient_no.toLowerCase(), '244123456', '0244123456', '+233244123456']) {
    const list = (await c.reception.get(`/api/patients?q=${encodeURIComponent(q)}`)).body;
    assert.ok(list.some((x) => x.id === p.id), `search by ${q}`);
  }
  r = await c.reception.put(`/api/patients/${p.id}`, { phone: '0244999999', rev: p.rev });
  assert.equal(r.status, 200); assert.equal(r.body.rev, p.rev + 1);
  assert.equal((await c.reception.put(`/api/patients/${p.id}`, { phone: '0244000000', rev: p.rev })).status, 409, 'stale edit rejected');
  assert.equal((await c.sci1.put(`/api/patients/${p.id}`, { phone: '1' })).status, 403);
  const aud = (await c.admin.get(`/api/admin/audit?entity=patients&entity_id=${p.id}`)).body;
  assert.ok(aud.find((a) => a.action === 'patient.updated').details.phone.from === '0244123456');

  const { request } = await newRequest(c, [T.fbs], { name: 'History Patient', phone: '0301111111' });
  const prof = (await c.reception.get(`/api/patients/${request.patient_id}`)).body;
  assert.equal(prof.visits.length, 1); assert.equal(prof.pending.length, 1); assert.equal(prof.outstanding_balance, 20);
  assert.ok((await c.admin.get(`/api/admin/audit?action=patient.viewed`)).body.length > 0, 'record access is audited');
});

test('catalogue: price authority, parameters, reference ranges by age/sex, packages, corporate pricing', async () => {
  const role = (await c.admin.post('/api/users/roles', { code: 'cat_only', name: 'Catalogue only' })).body;
  await c.admin.put(`/api/users/roles/${role.id}`, { permissions: ['catalogue.view', 'catalogue.manage'] });
  await c.admin.post('/api/users', { username: 'catuser', full_name: 'Cat User', password: 'Quartz-Pass-2026', role_id: role.id });
  const { Client } = require('../scripts/demo-data');
  const cu = new Client(S.base); await cu.login('catuser', 'Quartz-Pass-2026'); await cu.post('/api/auth/change-password', { current_password: 'Quartz-Pass-2026', new_password: 'Quartz-Pass-2027' });
  const full = (await c.manager.get(`/api/catalogue/tests/${T.fbs.id}`)).body;
  assert.equal((await cu.put(`/api/catalogue/tests/${T.fbs.id}`, { ...full, price: 99 })).status, 403, 'no price authority');
  assert.equal((await cu.put(`/api/catalogue/tests/${T.fbs.id}`, { ...full, instructions: 'Fast 8h' })).status, 200, 'non-price edit ok');
  assert.equal((await c.manager.put(`/api/catalogue/tests/${T.fbs.id}`, { ...full, price: 25 })).status, 409, 'stale rev from before the previous edit');
  const fresh = (await c.manager.get(`/api/catalogue/tests/${T.fbs.id}`)).body;
  assert.equal((await c.manager.put(`/api/catalogue/tests/${T.fbs.id}`, { ...fresh, price: 25 })).status, 200);
  const { request: r1 } = await newRequest(c, [T.fbs]);
  assert.equal(r1.invoice.total, 25, 'new price used; nothing hardcoded');
  assert.equal((await c.manager.get(`/api/catalogue/tests/${T.fbs.id}`)).body.price, 25);
  await c.manager.put(`/api/catalogue/tests/${T.fbs.id}`, { ...(await c.manager.get(`/api/catalogue/tests/${T.fbs.id}`)).body, price: 20 });

  // age/sex specific ranges: child vs adult
  const ped = (await c.manager.post('/api/catalogue/tests', { code: 'PEDHB', name: 'Hb (age banded)', category_id: T.cbc.category_id, price: 10, specimen_type: 'EDTA Blood',
    parameters: [{ code: 'HB', name: 'Hb', unit: 'g/dL', result_type: 'numeric', ranges: [{ sex: 'A', age_min_days: 0, age_max_days: 5474, low: 11, high: 14 }, { sex: 'M', age_min_days: 5475, low: 13, high: 17 }, { sex: 'F', age_min_days: 5475, low: 12, high: 15.5 }] }] })).body;
  const kid = await newRequest(c, [ped], { name: 'Child Pt', sex: 'M', dob: new Date(Date.now() - 6 * 365.25 * 864e5).toISOString().slice(0, 10) });
  await acceptSpecimens(c, kid.request);
  const kd = (await c.sci1.get(`/api/results/items/${kid.request.items[0].id}`)).body;
  assert.equal(kd.parameters[0].ref_display, '11 - 14');
  const adult = await newRequest(c, [ped], { name: 'Adult Pt', sex: 'M', dob: '1980-01-01' });
  await acceptSpecimens(c, adult.request);
  assert.equal((await c.sci1.get(`/api/results/items/${adult.request.items[0].id}`)).body.parameters[0].ref_display, '13 - 17');
  assert.equal((await c.manager.post('/api/catalogue/tests', { ...ped, code: 'BAD', parameters: [{ code: 'X', name: 'x', result_type: 'numeric', ranges: [{ sex: 'A', low: 9, high: 1 }] }] })).status, 422);

  // packages avoid double billing; corporate discount + negotiated price
  const corp = (await c.manager.post('/api/corporates', { name: 'Acme Ltd', discount_pct: 10, credit_limit: 5000 })).body;
  await c.manager.put(`/api/catalogue/corporate-prices/${corp.id}`, { prices: [{ test_id: T.lft.id, price: 70 }] });
  const pr = (await c.reception.post('/api/patients', { full_name: 'Corporate Client', sex: 'M', dob: '1979-02-02', phone: '0555000111', corporate_id: corp.id })).body;
  const rq = await c.reception.post('/api/requests', { patient_id: pr.id, test_ids: [T.lft.id, T.fbs.id, T.cbc.id], package_ids: [S.demo.package.id] });
  assert.equal(rq.status, 201);
  // package ANC (110 -> 99) covers CBC; LFT corporate price 70; FBS 20 -> 18; CBC not billed twice
  assert.equal(rq.body.invoice.total, 99 + 70 + 18);
  assert.equal(rq.body.items.filter((i) => i.code === 'CBC').length, 1);
  assert.equal(rq.body.items.length, 5, 'CBC+HIV+UR (package) + LFT + FBS');
});

test('billing: deposits, part-payment, discounts, refunds, adjustments, accountability, release gate', async () => {
  const { request } = await newRequest(c, [T.cbc, T.lft], { deposit: { amount: 40, method: 'Cash' } });
  const inv = request.invoice;
  assert.equal(inv.total, 150);
  let cur = (await c.cashier.get(`/api/billing/invoices/${inv.id}`)).body;
  assert.equal(cur.paid, 40); assert.equal(cur.balance, 110); assert.equal(cur.status, 'partial');
  assert.equal((await c.sci1.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 1, method: 'Cash' })).status, 403);
  assert.equal((await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 10, method: 'Barter' })).status, 422, 'method must be configured');
  assert.equal((await c.cashier.post(`/api/billing/invoices/${inv.id}/adjust`, { percent: 10, reason: 'loyal' })).status, 403, 'cashier cannot discount');
  assert.equal((await c.reception.post('/api/requests', { patient_id: request.patient_id, test_ids: [T.fbs.id], deposit: { amount: 5, method: 'Cash' } })).status, 201);
  assert.equal((await c.manager.post(`/api/billing/invoices/${inv.id}/adjust`, { percent: 10 })).status, 422, 'reason required');
  cur = (await c.manager.post(`/api/billing/invoices/${inv.id}/adjust`, { percent: 10, reason: 'Staff discount' })).body;
  assert.equal(cur.total, 135); assert.equal(cur.balance, 95);
  assert.equal((await c.manager.post(`/api/billing/invoices/${inv.id}/adjust`, { amount: 500, reason: 'too much' })).status, 422);
  await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 95, method: 'Bank Transfer', reference: 'TRX9' });
  cur = (await c.cashier.get(`/api/billing/invoices/${inv.id}`)).body;
  assert.equal(cur.status, 'paid');
  assert.equal((await c.cashier.post(`/api/billing/invoices/${inv.id}/refund`, { amount: 10, method: 'Cash', reason: 'x' })).status, 403, 'cashier cannot refund');
  assert.equal((await c.manager.post(`/api/billing/invoices/${inv.id}/refund`, { amount: 500, method: 'Cash', reason: 'x' })).status, 422, 'cannot refund more than paid');
  assert.equal((await c.manager.post(`/api/billing/invoices/${inv.id}/refund`, { amount: 35, method: 'Cash', reason: 'Test cancelled' })).status, 201);
  cur = (await c.cashier.get(`/api/billing/invoices/${inv.id}`)).body;
  assert.equal(cur.paid, 100); assert.equal(cur.balance, 35); assert.equal(cur.status, 'partial');
  assert.equal(cur.payments.length, 3);

  const sum = (await c.manager.get('/api/billing/summary')).body;
  assert.ok(sum.received > 0 && sum.outstanding >= 35 && sum.methods.length >= 2);
  assert.ok(sum.cashiers.some((x) => x.cashier === 'Cashier Demo'), 'cashier accountability');
  assert.equal((await c.sci1.get('/api/billing/summary')).status, 403);

  // configurable payment gate on report release
  await c.admin.put('/api/settings', { 'billing.require_payment_before_release': true });
  for (const it of request.items) {
    await acceptSpecimens(c, { ...request, specimens: request.specimens });
    const d = (await c.sci1.get(`/api/results/items/${it.id}`)).body;
    await c.sci1.put(`/api/results/items/${it.id}`, { values: d.parameters.map((p) => ({ parameter_id: p.id, value: '10' })) });
    await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
    await c.reviewer.post(`/api/results/items/${it.id}/approve`, {});
  }
  const rep = (await c.reviewer.get(`/api/reports?request_id=${request.id}`)).body[0];
  assert.equal((await c.reception.get(`/api/reports/${rep.id}/pdf`)).status, 402, 'blocked: balance outstanding');
  await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 35, method: 'Cash' });
  assert.equal((await c.reception.get(`/api/reports/${rep.id}/pdf`)).status, 200);
  await c.admin.put('/api/settings', { 'billing.require_payment_before_release': false });
});

test('inventory: batches, FEFO, alerts, adjustments, optional reagent linkage', async () => {
  let alerts = (await c.stock.get('/api/inventory/alerts')).body;
  assert.ok(alerts.expiring.some((e) => e.lot_no === 'LOT-A1'), 'lot expiring in 20 days is flagged');
  assert.ok(!alerts.low_stock.some((x) => x.code === 'RG-CBC'));
  assert.equal((await c.sci1.post('/api/inventory/receive', { item_id: items.tube.id, qty: 1 })).status, 403);
  assert.equal((await c.stock.post('/api/inventory/consume', { item_id: items.gloves.id, qty: 100000 })).status, 422, 'cannot consume more than stock');
  await c.stock.post('/api/inventory/consume', { item_id: items.gloves.id, qty: 450, reason: 'Month use' });
  alerts = (await c.stock.get('/api/inventory/alerts')).body;
  assert.ok(alerts.low_stock.some((x) => x.code === 'GL-M' && x.stock === 50), 'low-stock alert');

  // linkage is optional: off by default
  const before = async () => (await c.stock.get('/api/inventory/items/' + items.cbc.id + '/batches')).body;
  const run = async () => { const { request } = await newRequest(c, [T.cbc]); await acceptSpecimens(c, request);
    const it = request.items[0]; const d = (await c.sci1.get(`/api/results/items/${it.id}`)).body;
    await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { HB: '14', WBC: '6', PLT: '200', HCT: '45' }) });
    await c.sci1.post(`/api/results/items/${it.id}/submit`, {}); assert.equal((await c.reviewer.post(`/api/results/items/${it.id}/approve`, {})).status, 200); };
  await run();
  assert.equal((await before()).find((b) => b.lot_no === 'LOT-A1').qty, 100, 'no deduction while linkage is off');
  await c.admin.put('/api/settings', { 'inventory.auto_consume': true });
  await run();
  const b = await before();
  assert.equal(b.find((x) => x.lot_no === 'LOT-A1').qty, 99, 'FEFO: earliest-expiry lot used first');
  assert.equal(b.find((x) => x.lot_no === 'LOT-A2').qty, 100);
  await c.admin.put('/api/settings', { 'inventory.auto_consume': false });

  const batch = b.find((x) => x.lot_no === 'LOT-A1');
  assert.equal((await c.stock.post('/api/inventory/adjust', { type: 'damage', batch_id: batch.id, qty: 4, reason: 'Dropped' })).status, 201);
  assert.equal((await c.stock.post('/api/inventory/adjust', { type: 'expire', batch_id: batch.id, reason: 'Expired' })).status, 201);
  assert.equal((await before()).find((x) => x.lot_no === 'LOT-A1').qty, 0);
  const tx = (await c.stock.get(`/api/inventory/transactions?item_id=${items.cbc.id}`)).body.map((t) => t.type);
  for (const t of ['receive', 'consume', 'damage', 'expire']) assert.ok(tx.includes(t), t);

  const po = (await c.stock.post('/api/inventory/purchase-orders', { supplier_id: S.demo.inv.supplier.id, lines: [{ item_id: items.gloves.id, qty: 200, unit_cost: 0.25 }] })).body;
  assert.match(po.po_no, /^PO-/);
  assert.equal((await c.stock.post(`/api/inventory/purchase-orders/${po.id}/receive`, { lines: [] })).status, 200);
  assert.equal((await c.stock.post(`/api/inventory/purchase-orders/${po.id}/receive`, { lines: [] })).status, 409, 'cannot receive twice');
});

test('analytics: dashboard and all twelve reports, filters and exports', async () => {
  const d = (await c.manager.get('/api/analytics/dashboard')).body;
  for (const k of ['patients_total', 'patients_today', 'investigations_total', 'investigations_pending', 'investigations_processing', 'investigations_completed', 'approved_results', 'rejected_specimens',
    'outstanding', 'revenue_today', 'revenue_month', 'low_stock', 'expiring', 'avg_tat_hours']) assert.ok(k in d, k);
  assert.ok(d.patients_total > 5 && d.approved_results > 3 && d.revenue_today > 0);
  const list = (await c.manager.get('/api/analytics/reports')).body;
  assert.equal(list.length, 12);
  const today = new Date().toISOString().slice(0, 10);
  for (const { key } of list) {
    const r = await c.manager.get(`/api/analytics/reports/${key}?from=2020-01-01&to=${today}&group=month`);
    assert.equal(r.status, 200, key); assert.ok(Array.isArray(r.body.rows), key);
    assert.equal((await c.manager.get(`/api/analytics/reports/${key}?format=csv&from=2020-01-01&to=${today}`)).status, 200, key + ' csv');
  }
  assert.equal((await c.manager.get(`/api/analytics/reports/revenue?format=pdf&from=2020-01-01&to=${today}`)).body.slice(0, 4).toString(), '%PDF');
  const cat = (await c.manager.get(`/api/analytics/reports/category?from=2020-01-01&to=${today}&category_id=${T.cbc.category_id}`)).body.rows;
  assert.deepEqual(cat.map((x) => x.category), ['Haematology'], 'category filter');
  const wl = (await c.manager.get(`/api/analytics/reports/staff_workload?from=2020-01-01&to=${today}`)).body.rows;
  assert.ok(wl.find((x) => x.staff === 'Reviewer Demo').approved > 0, 'staff workload counts approvals');
  assert.equal((await c.reception.get('/api/analytics/dashboard')).status, 403);
  assert.equal((await c.mgmt.get('/api/analytics/dashboard')).status, 200);
  const csv = (await c.manager.get(`/api/analytics/reports/revenue?format=csv&from=2020-01-01&to=${today}`)).body.toString();
  assert.match(csv, /Billed/);
});
