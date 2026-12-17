const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); });

test('cancel one investigation: invoice credited, guarded after results exist', async () => {
  const { request } = await newRequest(c, [T.cbc, T.fbs]);
  const [cbc, fbs] = [request.items.find((i) => i.code === 'CBC'), request.items.find((i) => i.code === 'FBS')];
  assert.equal(request.invoice.total, 80);
  assert.equal((await c.reception.post(`/api/requests/${request.id}/items/${fbs.id}/cancel`, { reason: 'x' })).status, 403);
  assert.equal((await c.manager.post(`/api/requests/${request.id}/items/${fbs.id}/cancel`, {})).status, 422, 'reason required');
  const r = await c.manager.post(`/api/requests/${request.id}/items/${fbs.id}/cancel`, { reason: 'Patient declined' });
  assert.equal(r.status, 200);
  assert.equal(r.body.invoice.total, 60); assert.equal(r.body.items.find((i) => i.id === fbs.id).status, 'cancelled');
  assert.equal((await c.manager.post(`/api/requests/${request.id}/items/${fbs.id}/cancel`, { reason: 'again' })).status, 409);
  await acceptSpecimens(c, (await c.manager.get(`/api/requests/${request.id}`)).body);
  const wl = (await c.sci1.get('/api/results/worklist?tab=queue')).body;
  assert.ok(!wl.some((w) => w.id === fbs.id), 'cancelled work disappears from queues');
  const d = (await c.sci1.get(`/api/results/items/${cbc.id}`)).body;
  await c.sci1.put(`/api/results/items/${cbc.id}`, { values: fill(d, { HB: '14', WBC: '6', PLT: '200', HCT: '45' }) });
  await c.sci1.post(`/api/results/items/${cbc.id}/submit`, {});
  const ap = await c.reviewer.post(`/api/results/items/${cbc.id}/approve`, {});
  assert.ok(ap.body.report, 'request completes without the cancelled test');
  assert.equal((await c.manager.post(`/api/requests/${request.id}/items/${cbc.id}/cancel`, { reason: 'late' })).status, 409, 'approved work cannot be cancelled');
});

test('merge duplicate patients: history moves, duplicate is retired', async () => {
  const a = await newRequest(c, [T.fbs], { name: 'Dup Original', phone: '0201110001' });
  const b = await newRequest(c, [T.fbs], { name: 'Dup Copy', phone: '0201110002' });
  assert.equal((await c.reception.post(`/api/patients/${b.patient.id}/merge`, { into_id: a.patient.id })).status, 403);
  assert.equal((await c.manager.post(`/api/patients/${a.patient.id}/merge`, { into_id: a.patient.id })).status, 422);
  assert.equal((await c.manager.post(`/api/patients/${b.patient.id}/merge`, { into_id: a.patient.id })).status, 200);
  const prof = (await c.reception.get(`/api/patients/${a.patient.id}`)).body;
  assert.equal(prof.visits.length, 2); assert.equal(prof.outstanding_balance, 40);
  const found = (await c.reception.get('/api/patients?q=Dup%20Copy')).body;
  assert.ok(!found.some((p) => p.id === b.patient.id), 'retired record not offered in search');
  assert.equal((await c.manager.post(`/api/patients/${b.patient.id}/merge`, { into_id: a.patient.id })).status, 404, 'already merged');
});

test('native .xlsx export', async () => {
  const r = await c.manager.get('/api/analytics/reports/category?format=xlsx&from=2020-01-01&to=2030-01-01');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

function smtpStub() {
  const got = [];
  const server = net.createServer((s) => {
    let data = '', inData = false;
    s.write('220 stub ESMTP\r\n');
    s.on('data', (b) => {
      for (const line of b.toString().split('\r\n')) {
        if (inData) { if (line === '.') { inData = false; got.push(data); data = ''; s.write('250 queued\r\n'); } else data += line + '\n'; continue; }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') s.write('250 stub\r\n'); else if (cmd === 'MAIL' || cmd === 'RCPT') s.write('250 ok\r\n');
        else if (cmd === 'DATA') { inData = true; s.write('354 go\r\n'); } else if (cmd === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
      }
    });
  });
  return { got, server };
}

test('email delivery: queued while no mail server, sent once SMTP is configured and reachable', async () => {
  const { request } = await newRequest(c, [T.fbs]);
  await acceptSpecimens(c, request);
  const it = request.items[0], d = (await c.sci1.get(`/api/results/items/${it.id}`)).body;
  await c.sci1.put(`/api/results/items/${it.id}`, { values: fill(d, { GLU: '5' }) });
  await c.sci1.post(`/api/results/items/${it.id}/submit`, {});
  const rep = (await c.reviewer.post(`/api/results/items/${it.id}/approve`, {})).body.report;

  let r = await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'email', recipient: 'p@example.com' });
  assert.equal(r.body.status, 'queued', 'no SMTP configured');

  const { got, server } = smtpStub();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const port = server.address().port;
  assert.equal((await c.manager.put('/api/settings', { 'smtp.host': '127.0.0.1' })).status, 403, 'only settings managers');
  assert.equal((await c.admin.put('/api/settings', { 'smtp.host': '127.0.0.1', 'smtp.port': port, 'smtp.from': 'lab@example.com', 'smtp.password': 'secret' })).status, 200);
  assert.equal((await c.admin.get('/api/settings')).body['smtp.password'], '********', 'secret never returned');

  r = await c.reviewer.post(`/api/reports/${rep.id}/deliver`, { method: 'email', recipient: 'p@example.com' });
  assert.equal(r.body.status, 'sent');
  assert.ok(got.length === 1 && got[0].includes(rep.report_no) && got[0].includes('application/pdf'), 'PDF attached');

  // queued earlier message is flushed by the retry worker
  await require('../server/services/integrations').flushQueue(S.db);
  assert.equal(got.length, 2);
  const hist = (await c.reviewer.get(`/api/reports/${rep.id}`)).body.deliveries.filter((x) => x.method === 'email');
  assert.deepEqual(hist.map((x) => x.status).sort(), ['sent', 'sent']);
  server.close();
  await c.admin.put('/api/settings', { 'smtp.host': '' });
});
