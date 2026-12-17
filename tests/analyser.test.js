const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { startDemo, newRequest, acceptSpecimens } = require('./helpers');
const analysers = require('../server/services/analysers');

let S, c, T, port, an;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; await analysers.start(S.db); });
after(async () => { await analysers.stop(); await S.close(); });

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
// MLLP client: returns the ACK text, or null if the server closed the connection without answering
const send = (p, hl7) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port: p }); let buf = '';
  s.on('connect', () => s.write('\x0b' + hl7.replace(/\n/g, '\r') + '\x1c\r'));
  s.on('data', (d) => { buf += d.toString(); if (buf.includes('\x1c')) { s.destroy(); resolve(buf); } });
  s.on('close', () => resolve(buf || null)); s.on('error', () => resolve(null));
  setTimeout(() => { s.destroy(); resolve(buf || null); }, 4000);
});
const oru = (sample, obx, ctl = '1') => `MSH|^~\\&|BC-5150|MINDRAY|LIMS|LAB|20261209120000||ORU^R01|${ctl}|P|2.3.1\nPID|1||PT-000001\nOBR|1||${sample}|CBC^Complete blood count\n${obx.map(([code, v, u], i) => `OBX|${i + 1}|NM|${code}^${code}||${v}|${u || ''}|||||F`).join('\n')}\n`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const itemDetail = async (id) => (await c.manager.get(`/api/results/items/${id}`)).body;

test('analyser setup: register, map result codes, listener is up', async () => {
  port = await freePort();
  assert.equal((await c.manager.put('/api/equipment/1/map', { rows: [] })).status, 403);
  let r = await c.admin.post('/api/equipment', { kind: 'analyser', name: 'Mindray BC-5150', make: 'Mindray', model: 'BC-5150', protocol: 'hl7', host: '127.0.0.1', listen_port: port });
  assert.equal(r.status, 201); an = r.body;
  assert.equal((await c.admin.post('/api/equipment', { kind: 'analyser', name: 'Bad port', host: '127.0.0.1', listen_port: 80 })).status, 422, 'privileged ports refused');
  const params = (await c.manager.get('/api/equipment/parameters/all')).body, pid = (code) => params.find((p) => p.code === code && p.test_code === 'CBC').id;
  r = await c.admin.put(`/api/equipment/${an.id}/map`, { rows: [{ code: 'hgb', parameter_id: pid('HB') }, { code: 'WBC', parameter_id: pid('WBC') }, { code: 'PLT', parameter_id: pid('PLT') }, { code: 'HCT', parameter_id: pid('HCT') }] });
  assert.equal(r.body.rows, 4);
  assert.equal((await c.admin.put(`/api/equipment/${an.id}/map`, { rows: [{ code: 'A', parameter_id: 1 }, { code: 'a', parameter_id: 1 }] })).status, 422, 'duplicate code');
  assert.equal((await c.admin.put(`/api/equipment/${an.id}/map`, { rows: [{ code: 'HGB', parameter_id: pid('HB') }, { code: 'WBC', parameter_id: pid('WBC') }, { code: 'PLT', parameter_id: pid('PLT') }, { code: 'HCT', parameter_id: pid('HCT') }] })).status, 200);
  await wait(300);
  r = await c.admin.post(`/api/equipment/${an.id}/test`); assert.equal(r.body.ok, true); assert.match(r.body.message, /Listening/);
});

test('results arrive as DRAFTS with flags; nothing is auto-submitted; workflow still applies', async () => {
  const { request } = await newRequest(c, [T.cbc]); await acceptSpecimens(c, request);
  const sp = request.specimens[0], item = request.items[0];
  const ack = await send(port, oru(sp.specimen_no, [['HGB', '13.5', 'g/dL'], ['WBC', '7.2', '10*9/L'], ['PLT', '90', '10^9/L'], ['HCT', '41', '%'], ['RDW', '13.1', '%']]));
  assert.match(ack, /MSA\|AA\|1/);
  const d = await itemDetail(item.id);
  assert.equal(d.open_set.status, 'draft'); assert.equal(d.open_set.source, 'analyser:Mindray BC-5150'); assert.equal(d.open_set.entered_by, null);
  const v = Object.fromEntries(d.open_set.values.map((x) => [x.parameter_name, x]));
  assert.equal(v['Haemoglobin'].value, '13.5'); assert.equal(v['Haemoglobin'].flag, ''); assert.equal(v['Platelets'].flag, 'L');
  assert.equal(d.status, 'in_progress'); assert.equal(d.specimen_status, 'processing');
  const inbox = (await c.manager.get('/api/equipment/inbox/list')).body[0];
  assert.equal(inbox.status, 'imported'); assert.match(inbox.detail, /RDW/, 'unmapped codes are reported, not lost');
  // nothing approved by itself; scientist reviews + submits; a different person approves
  assert.equal((await c.reviewer.post(`/api/results/items/${item.id}/approve`, {})).status >= 400, true);
  const sub = await c.sci1.post(`/api/results/items/${item.id}/submit`, {}); assert.equal(sub.status, 200);
  assert.equal((await c.reviewer.post(`/api/results/items/${item.id}/approve`, {})).status, 200);
  // after approval / submission a re-send must not touch the result
  const ack2 = await send(port, oru(sp.specimen_no, [['HGB', '5.0', 'g/dL']], '2')); assert.match(ack2, /MSA\|AA/);
  const after = await itemDetail(item.id); assert.equal(after.released_set.values.find((x) => x.parameter_name === 'Haemoglobin').value, '13.5');
  assert.equal((await c.manager.get('/api/equipment/inbox/list')).body[0].status, 'held');
});

test('safety: unit mismatch is held, critical values flagged, bad/unknown messages are kept in the inbox', async () => {
  const { request } = await newRequest(c, [T.cbc]); await acceptSpecimens(c, request);
  const sp = request.specimens[0], item = request.items[0];
  await send(port, oru(sp.specimen_no, [['HGB', '135', 'g/L'], ['WBC', '0.5', 'x10^9/L']], '3'));
  const d = await itemDetail(item.id); const names = d.open_set.values.map((x) => x.parameter_name);
  assert.ok(!names.includes('Haemoglobin'), 'g/L value must not be stored as g/dL');
  assert.equal(d.open_set.values.find((x) => x.parameter_name === 'White Cell Count').flag, 'LL'); assert.equal(d.open_set.has_critical, true);
  const last = (await c.manager.get('/api/equipment/inbox/list')).body[0]; assert.equal(last.status, 'partial'); assert.match(last.detail, /unit/);
  // unknown sample, wrong message type, garbage
  assert.match(await send(port, oru('SP000000000', [['HGB', '13', 'g/dL']], '4')), /MSA\|AA/);
  assert.equal((await c.manager.get('/api/equipment/inbox/list?status=unmatched')).body[0].sample_id, 'SP000000000');
  assert.match(await send(port, 'ZZZ|garbage'), /MSA\|AE/);
  assert.match(await send(port, 'MSH|^~\\&|X|Y|LIMS|LAB|2026||ADT^A01|9|P|2.3\nPID|1||X\n'), /MSA\|AA/);
  assert.equal((await c.manager.get('/api/equipment/inbox/list')).body[0].status, 'ignored');
});

test('specimen not yet accepted: held, then reprocessed once it is', async () => {
  const { request } = await newRequest(c, [T.cbc]); const sp = request.specimens[0], item = request.items[0];
  await send(port, oru(sp.specimen_no, [['HGB', '12.8', 'g/dL']], '5'));
  let m = (await c.manager.get('/api/equipment/inbox/list')).body[0]; assert.equal(m.status, 'held'); assert.match(m.detail, /not yet accepted/);
  assert.equal((await itemDetail(item.id)).open_set, null);
  assert.equal((await c.manager.post(`/api/equipment/inbox/${m.id}/reprocess`)).status, 403);
  await acceptSpecimens(c, request);
  const r = await c.admin.post(`/api/equipment/inbox/${m.id}/reprocess`); assert.equal(r.body.status, 'imported');
  assert.equal((await itemDetail(item.id)).open_set.values[0].value, '12.8');
});

test('only the registered analyser address may connect', async () => {
  const p2 = await freePort();
  await c.admin.post('/api/equipment', { kind: 'analyser', name: 'Elsewhere analyser', protocol: 'hl7', host: '10.99.99.99', listen_port: p2 }); await wait(300);
  assert.equal(await send(p2, oru('SP1', [['HGB', '1', 'g/dL']])), null, 'connection from another address is dropped');
  const log = (await c.admin.get('/api/equipment')).body.find((e) => e.name === 'Elsewhere analyser');
  assert.match((await c.admin.get(`/api/equipment/${log.id}/log`)).body.map((l) => l.detail).join('|'), /refused/);
  // deactivating stops the listener
  await c.admin.put(`/api/equipment/${an.id}`, { kind: 'analyser', name: 'Mindray BC-5150', protocol: 'hl7', host: '127.0.0.1', listen_port: port, active: false }); await wait(300);
  assert.equal(await send(port, oru('SP1', [['HGB', '1', 'g/dL']])), null);
});
