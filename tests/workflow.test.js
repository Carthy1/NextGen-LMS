const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');
const { Client } = require('../scripts/demo-data');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); });

const detail = async (id) => (await c.sci1.get(`/api/results/items/${id}`)).body;

test('end-to-end: register -> request -> specimen -> result -> approve -> report -> pay', async () => {
  const { patient, request } = await newRequest(c, [T.cbc, T.malaria], { sex: 'F' });
  assert.match(patient.patient_no, /^PT-\d{6}$/);
  assert.match(request.request_no, /^REQ-\d{4}-\d{6}$/);
  assert.equal(request.specimens.length, 2, 'two specimen types -> two specimens');
  assert.equal(request.invoice.total, 85);
  assert.equal(request.invoice.balance, 85);

  const item = request.items.find((i) => i.code === 'CBC');
  let r = await c.sci1.put(`/api/results/items/${item.id}`, { values: [] });
  assert.equal(r.status, 409, 'results cannot be entered before the specimen is accepted');

  const full = await acceptSpecimens(c, request);
  assert.ok(full.specimens.every((s) => s.status === 'accepted'));

  const wl1 = (await c.sci1.get('/api/results/worklist?tab=queue')).body, wl2 = (await c.sci2.get('/api/results/worklist?tab=queue')).body;
  assert.ok(wl1.some((w) => w.id === item.id) && wl2.some((w) => w.id === item.id), 'both lab workstations see the queue');

  const d = await detail(item.id);
  assert.equal(d.parameters.find((p) => p.code === 'HB').ref_display, '12 - 15.5', 'female range chosen from patient sex/age');
  r = await c.sci1.put(`/api/results/items/${item.id}`, { values: fill(d, { HB: '9.1', WBC: '25', PLT: '100', HCT: '30' }), comment: 'Microcytic' });
  assert.equal(r.status, 200);
  const flags = Object.fromEntries(r.body.open_set.values.map((v) => [v.parameter_name, v.flag]));
  assert.deepEqual(flags, { Haemoglobin: 'L', 'White Cell Count': 'H', Platelets: 'L', Haematocrit: 'L' });
  assert.equal(r.body.status, 'in_progress');

  assert.equal((await c.reviewer.post(`/api/reports/generate/${request.id}`)).status, 409, 'a draft is never a report');

  r = await c.sci1.post(`/api/results/items/${item.id}/submit`, {});
  assert.equal(r.status, 200);
  assert.equal((await c.sci1.post(`/api/results/items/${item.id}/approve`, {})).status, 403, 'scientist cannot approve');
  assert.equal((await c.sci1.put(`/api/results/items/${item.id}`, { values: [] })).status, 409, 'locked while awaiting verification');
  r = await c.reviewer.post(`/api/results/items/${item.id}/approve`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'approved');
  assert.equal(r.body.released_set.approved_by_name, 'Reviewer Demo');
  assert.equal(r.body.report, null, 'request not complete -> no automatic report yet');
  assert.equal((await c.sci1.put(`/api/results/items/${item.id}`, { values: [] })).status, 409, 'approved results cannot be edited');

  const mp = request.items.find((i) => i.code === 'MP');
  const md = await detail(mp.id);
  await c.sci1.put(`/api/results/items/${mp.id}`, { values: fill(md, { MP: 'Seen ++' }) });
  await c.sci1.post(`/api/results/items/${mp.id}/submit`, {});
  r = await c.reviewer.post(`/api/results/items/${mp.id}/approve`, {});
  assert.ok(r.body.report && r.body.report.version === 1, 'report auto-generated once the request completes');
  const pdf = await c.reception.get(`/api/reports/${r.body.report.id}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.slice(0, 4).toString(), '%PDF');
  assert.ok(pdf.body.length > 2000);

  const inv = full.invoice;
  let p = await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 50, method: 'Mobile Money', reference: 'MM123' });
  assert.equal(p.status, 201);
  assert.equal((await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 100, method: 'Cash' })).status, 422, 'overpayment refused');
  p = await c.cashier.post(`/api/billing/invoices/${inv.id}/payments`, { amount: 35, method: 'Cash' });
  const paid = (await c.cashier.get(`/api/billing/invoices/${inv.id}`)).body;
  assert.equal(paid.status, 'paid'); assert.equal(paid.balance, 0);
  assert.equal((await c.cashier.get(`/api/billing/payments/${p.body.id}/receipt`)).body.slice(0, 4).toString(), '%PDF');

  const prof = (await c.reception.get(`/api/patients/${patient.id}`)).body;
  assert.equal(prof.completed.length, 2); assert.equal(prof.pending.length, 0); assert.equal(prof.outstanding_balance, 0); assert.equal(prof.reports.length, 1);
});

test('critical flags, qualitative abnormal flag and validation', async () => {
  const { request } = await newRequest(c, [T.cbc, T.malaria], { sex: 'M' });
  await acceptSpecimens(c, request);
  const cbc = request.items.find((i) => i.code === 'CBC'), mp = request.items.find((i) => i.code === 'MP');
  const d = await detail(cbc.id);
  let r = await c.sci1.put(`/api/results/items/${cbc.id}`, { values: fill(d, { HB: '5.0' }) });
  assert.equal(r.body.open_set.values[0].flag, 'LL'); assert.equal(r.body.open_set.has_critical, true);
  r = await c.sci1.put(`/api/results/items/${cbc.id}`, { values: [{ parameter_id: d.parameters[0].id, value: 'abc' }] });
  assert.equal(r.status, 422);
  const md = await detail(mp.id);
  r = await c.sci1.put(`/api/results/items/${mp.id}`, { values: fill(md, { MP: 'Seen +++' }) });
  assert.equal(r.body.open_set.values[0].flag, 'A');
  assert.equal((await c.sci1.put(`/api/results/items/${mp.id}`, { values: fill(md, { MP: 'maybe' }) })).status, 422);
  await c.sci1.put(`/api/results/items/${cbc.id}`, { values: fill(d, { HB: '5.0' }) });
  r = await c.sci1.post(`/api/results/items/${cbc.id}/submit`, {});
  assert.equal(r.status, 422); assert.equal(r.body.code, 'incomplete');
});

test('return for correction, then amendment keeps full history', async () => {
  const { request } = await newRequest(c, [T.fbs]);
  await acceptSpecimens(c, request);
  const it = request.items[0];
  const d = await detail(it.id);
  await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '9.9' }) });
  await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
  assert.equal((await c.reviewer.post(`/api/results/items/${it.id}/return`, {})).status, 422, 'reason required');
  let r = await c.reviewer.post(`/api/results/items/${it.id}/return`, { reason: 'Repeat sample dilution' });
  assert.equal(r.body.open_set.status, 'returned');
  assert.equal((await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '5.1' }) })).body.open_set.status, 'draft');
  await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
  r = await c.reviewer.post(`/api/results/items/${it.id}/approve`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.report.version, 1);

  assert.equal((await c.sci1.post(`/api/results/items/${it.id}/amend`, { reason: 'x' })).status, 403);
  assert.equal((await c.reviewer.post(`/api/results/items/${it.id}/amend`, {})).status, 422, 'reason required');
  r = await c.reviewer.post(`/api/results/items/${it.id}/amend`, { reason: 'Transcription error' });
  assert.equal(r.status, 201);
  assert.equal(r.body.released_set.values[0].value, '5.1', 'old value stays released until the amendment is approved');
  await c.reviewer.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '5.3' }) });
  await c.reviewer.post(`/api/results/items/${it.id}/submit`, {});
  assert.equal((await c.reviewer.post(`/api/results/items/${it.id}/approve`, {})).status, 403, 'two-person workflow: no self-approval');
  r = await c.reviewer2.post(`/api/results/items/${it.id}/approve`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.report.version, 2, 'amended report is a new version');

  const dd = await detail(it.id);
  assert.equal(dd.sets.length, 2);
  assert.equal(dd.sets.filter((s) => s.status === 'superseded').length, 1, 'original version preserved as superseded');
  assert.equal(dd.released_set.values[0].value, '5.3');
  const reports = (await c.reviewer.get(`/api/reports?request_id=${request.id}`)).body;
  assert.equal(reports.length, 2); assert.equal(reports.filter((x) => x.superseded).length, 1);
  assert.match(reports.find((x) => x.version === 2).amendment_reason, /Transcription error/);
  const audit = (await c.admin.get(`/api/admin/audit?entity=request_items&entity_id=${it.id}`)).body.map((a) => a.action);
  for (const a of ['result.draft_saved', 'result.submitted', 'result.returned', 'result.approved', 'result.amendment_started', 'result.amendment_approved']) assert.ok(audit.includes(a), a);
});

test('workflow modes are configurable and enforced', async () => {
  assert.equal((await c.sci1.put('/api/settings', { 'workflow.mode': 'single' })).status, 403);
  assert.equal((await c.manager.put('/api/settings', { 'workflow.mode': 'bogus' })).status, 422);
  const role = (await c.admin.post('/api/users/roles', { code: 'senior_sci', name: 'Senior Scientist' })).body;
  await c.admin.put(`/api/users/roles/${role.id}`, { permissions: ['patients.view', 'requests.view', 'specimens.view', 'specimens.collect', 'specimens.receive', 'results.view', 'results.enter', 'results.approve'] });
  await c.admin.post('/api/users', { username: 'senior', full_name: 'Senior Sci', password: 'Zebra-Pass-2026', role_id: role.id });
  const senior = new Client(S.base);
  await senior.login('senior', 'Zebra-Pass-2026');
  await senior.post('/api/auth/change-password', { current_password: 'Zebra-Pass-2026', new_password: 'Zebra-Pass-2027' });

  const run = async (mode) => {
    assert.equal((await c.manager.put('/api/settings', { 'workflow.mode': mode })).status, 200);
    const { request } = await newRequest(c, [T.fbs]);
    const sp = request.specimens[0], it = request.items[0];
    await senior.post(`/api/specimens/${sp.id}/collect`, {});
    const after = (await senior.get(`/api/specimens/${sp.id}`)).body;
    if (after.status === 'collected') { await senior.post(`/api/specimens/${sp.id}/receive`, {}); await senior.post(`/api/specimens/${sp.id}/accept`, {}); }
    const d = (await senior.get(`/api/results/items/${it.id}`)).body;
    const put = await senior.put(`/api/results/items/${it.id}`, { values: d.parameters.map((p) => ({ parameter_id: p.id, value: '5.0' })) });
    let submit = null;
    if (put.status === 200) submit = (await senior.post(`/api/results/items/${it.id}/submit`, {})).status;
    else { // someone else enters and submits; the collector then tries to approve
      await c.sci1.post(`/api/specimens/${sp.id}/receive`, {}); await c.sci1.post(`/api/specimens/${sp.id}/accept`, {});
      await c.sci1.put(`/api/results/items/${it.id}`, { values: d.parameters.map((p) => ({ parameter_id: p.id, value: '5.0' })) });
      await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
    }
    return { collected: after.status, put: put.status, submit, approve: (await senior.post(`/api/results/items/${it.id}/approve`, {})).status };
  };
  assert.deepEqual(await run('single'), { collected: 'accepted', put: 200, submit: 200, approve: 200 }, 'single: one person does everything');
  assert.deepEqual(await run('two'), { collected: 'collected', put: 200, submit: 200, approve: 403 }, 'two: approver differs from enterer');
  assert.deepEqual(await run('three'), { collected: 'collected', put: 403, submit: null, approve: 403 }, 'three: collector can neither enter nor approve');
  await c.manager.put('/api/settings', { 'workflow.mode': 'two' });
});

test('specimen rejection, recollection, external referral and multi-user conflicts', async () => {
  const { request } = await newRequest(c, [T.fbs, T.histo]);
  const serum = request.specimens.find((s) => s.specimen_type === 'Serum'), tissue = request.specimens.find((s) => s.specimen_type === 'Tissue');
  await c.reception.post(`/api/specimens/${serum.id}/collect`, {});
  const race = await Promise.all([c.sci1.post(`/api/specimens/${serum.id}/receive`, {}), c.sci2.post(`/api/specimens/${serum.id}/receive`, {})]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], 'two workstations race: exactly one wins');
  assert.equal((await c.sci1.post(`/api/specimens/${serum.id}/reject`, {})).status, 422, 'rejection reason required');
  let r = await c.sci1.post(`/api/specimens/${serum.id}/reject`, { reason: 'Haemolysed', category: 'Haemolysed' });
  assert.equal(r.body.status, 'rejected');
  let full = (await c.manager.get(`/api/requests/${request.id}`)).body;
  assert.equal(full.items.find((i) => i.code === 'FBS').status, 'rejected');
  r = await c.reception.post(`/api/specimens/${serum.id}/recollect`, {});
  assert.equal(r.status, 201);
  assert.equal((await c.reception.post(`/api/specimens/${serum.id}/recollect`, {})).status, 409);
  full = (await c.manager.get(`/api/requests/${request.id}`)).body;
  const fbs = full.items.find((i) => i.code === 'FBS');
  assert.equal(fbs.status, 'pending'); assert.equal(fbs.specimen_no, r.body.specimen_no);

  await c.reception.post(`/api/specimens/${tissue.id}/collect`, {});
  const refLab = (await c.manager.post('/api/labs', { name: 'Reference Path Lab', town: 'Accra', approval_status: 'approved' })).body;
  r = await c.sci1.post(`/api/specimens/${tissue.id}/refer`, { lab_id: refLab.id });
  assert.equal(r.body.status, 'referred');
  const histo = full.items.find((i) => i.code === 'HIST');
  const hd = await detail(histo.id);
  r = await c.sci1.put(`/api/results/items/${histo.id}`, { values: [{ parameter_id: hd.parameters[0].id, value: 'Benign tissue, no malignancy seen' }] });
  assert.equal(r.status, 200, 'external result can be captured');

  await c.reception.post(`/api/specimens/${fbs.specimen_id}/collect`, {});
  await c.sci1.post(`/api/specimens/${fbs.specimen_id}/receive`, {}); await c.sci1.post(`/api/specimens/${fbs.specimen_id}/accept`, {});
  assert.equal((await c.sci1.post(`/api/results/items/${fbs.id}/claim`, {})).status, 200);
  assert.equal((await c.sci2.post(`/api/results/items/${fbs.id}/claim`, {})).status, 409, 'already claimed');
  const d = await detail(fbs.id);
  const vals = [{ parameter_id: d.parameters[0].id, value: '5' }];
  assert.equal((await c.sci2.put(`/api/results/items/${fbs.id}`, { values: vals })).status, 409, "cannot overwrite a colleague's assigned work");
  const a = await c.sci1.put(`/api/results/items/${fbs.id}`, { values: vals });
  assert.equal(a.status, 200);
  const stale = await c.sci1.put(`/api/results/items/${fbs.id}`, { values: [{ parameter_id: d.parameters[0].id, value: '6' }], rev: a.body.open_set.rev - 1 });
  assert.equal(stale.status, 409, 'optimistic lock on stale revision');
  assert.equal((await c.manager.post(`/api/results/items/${fbs.id}/assign`, { user_id: S.demo.clients.sci2 ? (await c.sci2.get('/api/auth/me')).body.user.id : null })).status, 200, 'manager can reassign');
  assert.equal((await c.sci2.put(`/api/results/items/${fbs.id}`, { values: vals, rev: a.body.open_set.rev })).status, 200);
});
