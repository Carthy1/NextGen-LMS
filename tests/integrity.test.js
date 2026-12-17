const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); });

test('multi-user: concurrent registrations and requests never collide on numbers', async () => {
  const N = 12;
  const pts = await Promise.all(Array.from({ length: N }, (_, i) => c.reception.post('/api/patients', { full_name: `Concurrent Patient ${i}`, sex: i % 2 ? 'M' : 'F', age_years: 20 + i, phone: `0277${String(100000 + i)}`, force: true })));
  assert.ok(pts.every((p) => p.status === 201));
  assert.equal(new Set(pts.map((p) => p.body.patient_no)).size, N, 'unique patient numbers');
  const reqs = await Promise.all(pts.map((p, i) => c.reception.post('/api/requests', { patient_id: p.body.id, test_ids: [T.cbc.id, T.fbs.id], deposit: i % 2 ? { amount: 10, method: 'Cash' } : undefined })));
  assert.ok(reqs.every((r) => r.status === 201), JSON.stringify(reqs.find((r) => r.status !== 201)?.body));
  assert.equal(new Set(reqs.map((r) => r.body.request_no)).size, N);
  assert.equal(new Set(reqs.map((r) => r.body.invoice.invoice_no)).size, N);
  assert.equal(new Set(reqs.flatMap((r) => r.body.specimens.map((s) => s.specimen_no))).size, N * 2, 'unique specimen numbers');
});

test('multi-user: two workstations approve/pay the same record simultaneously - exactly one wins', async () => {
  const { request } = await newRequest(c, [T.fbs]);
  await acceptSpecimens(c, request);
  const it = request.items[0];
  const d = (await c.sci1.get(`/api/results/items/${it.id}`)).body;
  await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '5' }) });
  await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
  const ap = await Promise.all([c.reviewer.post(`/api/results/items/${it.id}/approve`, {}), c.reviewer2.post(`/api/results/items/${it.id}/approve`, {})]);
  assert.deepEqual(ap.map((r) => r.status).sort(), [200, 409], 'double approval prevented');
  const sets = (await c.sci1.get(`/api/results/items/${it.id}`)).body.sets;
  assert.equal(sets.filter((s) => s.status === 'approved').length, 1);

  const inv = request.invoice;
  const pay = await Promise.all([c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 20, method: 'Cash' }), c.reception.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 20, method: 'Cash' })]);
  assert.deepEqual(pay.map((r) => r.status).sort(), [201, 422], 'balance cannot be paid twice');
  assert.equal((await c.cashier.get(`/api/billing/invoices/${inv.id}`)).body.paid, 20);
});

test('database integrity invariants hold after a mixed workload', async () => {
  // extra workload: rejection, refund, discount, amendment
  const a = await newRequest(c, [T.cbc, T.lft], { deposit: { amount: 100, method: 'Mobile Money' } });
  await c.manager.post(`/api/billing/invoices/${a.request.invoice.id}/adjust`, { percent: 20, reason: 'Promo' });
  await c.manager.post(`/api/billing/invoices/${a.request.invoice.id}/refund`, { amount: 10, method: 'Cash', reason: 'Overcharge' });
  const sp = a.request.specimens[0];
  await c.reception.post(`/api/specimens/${sp.id}/collect`, {}); await c.sci1.post(`/api/specimens/${sp.id}/receive`, {}); await c.sci1.post(`/api/specimens/${sp.id}/reject`, { reason: 'Clotted' });

  const q = (sql) => S.db.query(sql);
  const zero = async (sql, msg) => assert.deepEqual(await q(sql), [], msg);
  await zero(`SELECT id FROM invoices i WHERE i.subtotal <> (SELECT COALESCE(SUM(amount),0) FROM invoice_lines WHERE invoice_id=i.id)`, 'invoice subtotal = sum of lines');
  await zero(`SELECT id FROM invoices i WHERE i.total <> i.subtotal + (SELECT COALESCE(SUM(amount),0) FROM invoice_adjustments WHERE invoice_id=i.id)`, 'total = subtotal + adjustments');
  await zero(`SELECT id FROM invoices i WHERE i.paid <> (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE invoice_id=i.id)`, 'paid = payments - refunds');
  await zero(`SELECT id FROM invoices WHERE balance <> total - paid OR balance < 0`, 'balance consistent and never negative');
  await zero(`SELECT item_id FROM result_sets WHERE status='approved' GROUP BY item_id HAVING count(*) > 1`, 'at most one released version per investigation');
  await zero(`SELECT item_id FROM result_sets WHERE status IN ('draft','returned','submitted') GROUP BY item_id HAVING count(*) > 1`, 'at most one open version per investigation');
  await zero(`SELECT id FROM result_sets WHERE status='approved' AND (approved_by IS NULL OR approved_at IS NULL)`, 'approved results always record the approver');
  await zero(`SELECT id FROM result_sets WHERE status IN ('submitted','approved','superseded') AND submitted_by IS NULL`, 'submitted results record the submitter');
  await zero(`SELECT id FROM request_items WHERE status='approved' AND NOT EXISTS (SELECT 1 FROM result_sets WHERE item_id=request_items.id AND status='approved')`, 'approved items have an approved result');
  await zero(`SELECT rs.id FROM result_sets rs WHERE rs.status='approved' AND EXISTS (SELECT 1 FROM result_values v WHERE v.set_id=rs.id AND v.value='')`, 'no blank values in approved sets');
  await zero(`SELECT id FROM request_items ri WHERE specimen_id IS NULL`, 'every item has a specimen');
  await zero(`SELECT id FROM reports r WHERE r.superseded = (r.version = (SELECT MAX(version) FROM reports WHERE request_id=r.request_id))`, 'exactly the latest report version is current');
  await zero(`SELECT id FROM inv_batches WHERE qty < 0`, 'stock never negative');
  await zero(`SELECT item_id FROM inv_transactions GROUP BY item_id HAVING SUM(qty) <> (SELECT COALESCE(SUM(qty),0) FROM inv_batches b WHERE b.item_id = inv_transactions.item_id)`, 'stock ledger equals batch quantities');
  await zero(`SELECT id FROM users WHERE password_hash NOT LIKE 'scrypt$%'`, 'no plaintext passwords');
  await zero(`SELECT id FROM request_items ri WHERE ri.status='approved' AND EXISTS (SELECT 1 FROM specimens s WHERE s.id=ri.specimen_id AND s.status IN ('rejected','awaiting_collection'))`, 'no approved result on a rejected/uncollected specimen');
});

test('database constraints reject bad data even if the API were bypassed', async () => {
  const bad = async (sql, params = []) => assert.rejects(() => S.db.query(sql, params));
  await bad(`INSERT INTO patients (patient_no, full_name, name_key, sex) VALUES ('X1','No Age','no age','M')`); // neither dob nor age
  await bad(`INSERT INTO patients (patient_no, full_name, name_key, sex, age_years) VALUES ('X2','Bad Sex','bad sex','Q', 5)`);
  await bad(`INSERT INTO tests (code, name, price, specimen_type) VALUES ('NEG','Negative price',-5,'Serum')`);
  await bad(`INSERT INTO payments (receipt_no, invoice_id, amount, method) VALUES ('R-X', 1, -5, 'Cash')`);
  await bad(`INSERT INTO inv_batches (item_id, qty) VALUES (1, -1)`);
  await bad(`UPDATE result_sets SET status='bogus' WHERE id = (SELECT min(id) FROM result_sets)`);
  await bad(`INSERT INTO request_items (request_id, test_id) VALUES (999999, 1)`); // FK
});
