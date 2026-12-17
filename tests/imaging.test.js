const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startDemo, newRequest } = require('./helpers');

let S, c, T, stub, base, studies = {};
before(async () => {
  S = await startDemo(); c = S.c; T = S.demo.tests;
  // a tiny stand-in for an Orthanc PACS
  stub = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Basic ' + Buffer.from('pacs:secret').toString('base64')) { res.writeHead(401); return res.end(); }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system') return res.end(JSON.stringify({ Name: 'STUB-PACS', Version: '1.12.0', DicomAet: 'STUB' }));
      if (req.url === '/tools/find') { const q = JSON.parse(body); return res.end(JSON.stringify(Object.values(studies).filter((s) => s.MainDicomTags.AccessionNumber === q.Query.AccessionNumber))); }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${stub.address().port}`;
});
after(async () => { stub.close(); await S.close(); });

const pacsBody = (o = {}) => ({ kind: 'pacs', name: 'Main PACS', base_url: base, username: 'pacs', password: 'secret', viewer_url: '{base}/viewer?study={study_uid}&id={orthanc_id}', ...o });

test('equipment register: permissions, validation, masked secrets, connection tests, audit', async () => {
  assert.equal((await c.reception.get('/api/equipment')).status, 403);
  assert.equal((await c.manager.post('/api/equipment', pacsBody())).status, 403, 'manager can view but not configure');
  assert.equal((await c.admin.post('/api/equipment', { kind: 'pacs', name: 'Bad', base_url: 'ftp://x' })).status, 422);
  assert.equal((await c.admin.post('/api/equipment', { kind: 'analyser', name: 'No host' })).status, 422);
  assert.equal((await c.admin.post('/api/equipment', { kind: 'modality', name: 'XR', host: '10.0.0.5', port: 104, ae_title: 'bad ae title that is far too long' })).status, 422);
  assert.equal((await c.admin.post('/api/equipment', { kind: 'toaster', name: 'X' })).status, 422);
  let r = await c.admin.post('/api/equipment', pacsBody());
  assert.equal(r.status, 201); assert.equal(r.body.password, '********'); const pid = r.body.id;
  assert.equal((await c.admin.post('/api/equipment', pacsBody())).status, 409, 'unique name');
  r = await c.admin.post(`/api/equipment/${pid}/test`);
  assert.equal(r.body.ok, true); assert.match(r.body.message, /STUB-PACS/);
  // editing with the masked placeholder keeps the stored password
  await c.admin.put(`/api/equipment/${pid}`, { ...pacsBody(), password: '********', location: 'Server room' });
  assert.equal((await c.admin.post(`/api/equipment/${pid}/test`)).body.ok, true, 'password unchanged');
  // analyser reachability (TCP) and failure paths do not crash
  const an = (await c.admin.post('/api/equipment', { kind: 'analyser', name: 'Haem analyser', make: 'Acme', model: 'H5', protocol: 'hl7', host: '127.0.0.1', port: stub.address().port })).body;
  assert.equal((await c.admin.post(`/api/equipment/${an.id}/test`)).body.ok, true);
  const dead = (await c.admin.post('/api/equipment', { kind: 'analyser', name: 'Offline unit', host: '127.0.0.1', port: 1 })).body;
  r = await c.admin.post(`/api/equipment/${dead.id}/test`); assert.equal(r.status, 200); assert.equal(r.body.ok, false);
  const list = (await c.manager.get('/api/equipment')).body; assert.ok(list.every((e) => e.password === '' || e.password === '********'));
  assert.ok((await c.manager.get(`/api/equipment/${dead.id}/log`)).body.length >= 1);
  assert.ok((await c.admin.get('/api/admin/audit?action=equipment.')).body.length >= 4);
});

test('imaging: order -> PACS sync with identity check -> viewer link -> versioned report', async () => {
  const pacsId = (await c.manager.get('/api/equipment?kind=pacs')).body[0].id;
  const pt = (await newRequest(c, [T.fbs])).patient;
  assert.equal((await c.sci1.post('/api/imaging', { patient_id: pt.id, modality: 'XR', procedure_name: 'Chest X-ray' })).status, 403, 'scientist cannot order');
  assert.equal((await c.reception.post('/api/imaging', { patient_id: pt.id, modality: 'XX', procedure_name: 'x' })).status, 422);
  assert.equal((await c.reception.post('/api/imaging', { patient_id: pt.id, modality: 'XR' })).status, 422, 'procedure required');
  let r = await c.reception.post('/api/imaging', { patient_id: pt.id, modality: 'XR', procedure_name: 'Chest X-ray PA', priority: 'urgent', clinical_info: 'Cough 3 weeks', pacs_id: pacsId });
  assert.equal(r.status, 201); assert.match(r.body.accession_no, /^ACC\d{6}\d{4}$/); const o = r.body;
  assert.equal((await c.reception.post(`/api/imaging/${o.id}/sync`)).body.found, false, 'no study yet');
  assert.equal((await c.reception.get(`/api/imaging/${o.id}/viewer`)).status, 409);
  // wrong patient in the PACS: refused, nothing linked
  studies.a = { ID: 'orthanc-1', MainDicomTags: { StudyInstanceUID: '1.2.3.4', AccessionNumber: o.accession_no, StudyDate: '20261209', StudyDescription: 'CHEST' }, PatientMainDicomTags: { PatientID: 'PT-999999' }, Series: ['s1', 's2'] };
  r = await c.reception.post(`/api/imaging/${o.id}/sync`); assert.equal(r.status, 409); assert.match(r.body.error, /mismatch/i);
  assert.equal((await c.reception.get(`/api/imaging/${o.id}`)).body.status, 'ordered');
  studies.a.PatientMainDicomTags.PatientID = pt.patient_no;
  r = await c.reception.post(`/api/imaging/${o.id}/sync`); assert.equal(r.body.found, true); assert.equal(r.body.order.status, 'performed'); assert.equal(r.body.order.study_uid, '1.2.3.4');
  r = await c.reception.get(`/api/imaging/${o.id}/viewer`); assert.equal(r.body.url, `${base}/viewer?study=1.2.3.4&id=orthanc-1`);
  // reporting: needs imaging.report, versioned with reasons
  assert.equal((await c.reception.post(`/api/imaging/${o.id}/report`, { findings: 'x', impression: 'y' })).status, 403);
  assert.equal((await c.reviewer.post(`/api/imaging/${o.id}/report`, { findings: 'Clear lungs', impression: '' })).status, 422);
  r = await c.reviewer.post(`/api/imaging/${o.id}/report`, { findings: 'Clear lung fields', impression: 'Normal chest' });
  assert.equal(r.status, 200); assert.equal(r.body.status, 'reported'); assert.equal(r.body.reports.length, 1);
  assert.equal((await c.reviewer.post(`/api/imaging/${o.id}/report`, { findings: 'Right base opacity', impression: 'Consolidation' })).status, 422, 'amendment needs a reason');
  r = await c.reviewer.post(`/api/imaging/${o.id}/report`, { findings: 'Right base opacity', impression: 'Consolidation', amendment_reason: 'Second read' });
  assert.equal(r.body.reports.length, 2); assert.equal(r.body.reports[1].superseded, true); assert.equal(r.body.reports[0].version, 2);
  assert.equal((await c.reception.post(`/api/imaging/${o.id}/cancel`, { reason: 'x' })).status, 409, 'cannot cancel once reported');
  // cancel path + report before performed
  const o2 = (await c.reception.post('/api/imaging', { patient_id: pt.id, modality: 'US', procedure_name: 'Abdominal ultrasound' })).body;
  assert.equal((await c.reviewer.post(`/api/imaging/${o2.id}/report`, { findings: 'a', impression: 'b' })).status, 409, 'not performed yet');
  assert.equal((await c.reception.post(`/api/imaging/${o2.id}/cancel`, {})).status, 422);
  assert.equal((await c.reception.post(`/api/imaging/${o2.id}/cancel`, { reason: 'Patient declined' })).body.status, 'cancelled');
  assert.equal((await c.reception.post(`/api/imaging/${o2.id}/sync`)).status, 409);
  assert.ok((await c.manager.get('/api/imaging?q=chest')).body.some((x) => x.id === o.id));
  const log = (await c.manager.get(`/api/equipment/${pacsId}/log`)).body.map((l) => l.event + ':' + l.ok).join('|');
  assert.match(log, /study linked/); assert.match(log, /study lookup .*:false/);
});

test('PACS down: sync fails cleanly and is logged', async () => {
  const dead = (await c.admin.post('/api/equipment', pacsBody({ name: 'Dead PACS', base_url: 'http://127.0.0.1:1' }))).body;
  const pt = (await newRequest(c, [T.fbs])).patient;
  const o = (await c.reception.post('/api/imaging', { patient_id: pt.id, modality: 'CT', procedure_name: 'Head CT', pacs_id: dead.id })).body;
  const r = await c.reception.post(`/api/imaging/${o.id}/sync`); assert.equal(r.status, 502);
  assert.equal((await c.reception.get(`/api/imaging/${o.id}`)).body.status, 'ordered');
});
