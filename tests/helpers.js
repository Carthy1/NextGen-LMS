const { build } = require('../server');
const { seedDemo } = require('../scripts/demo-data');

// By default tests run on the embedded engine. Set TEST_PG_ADMIN_URL (e.g. postgres://user:pw@host:5432/postgres)
// to run the same suite against a real PostgreSQL server; every test file gets its own throw-away database.
async function start() {
  let url = '', dropDb = null;
  if (process.env.TEST_PG_ADMIN_URL) {
    const { Client } = require('pg');
    const name = `lims_t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL }); await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`); await admin.end();
    const u = new URL(process.env.TEST_PG_ADMIN_URL); u.pathname = '/' + name; url = u.toString();
    dropDb = async () => { const a = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await a.end(); };
  }
  const srv = await build({ url, dataDir: null });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const close = srv.close;
  return { ...srv, base, close: async () => { await close(); if (dropDb) await dropDb(); } };
}
async function startDemo() {
  const s = await start();
  const demo = await seedDemo(s.base, s.bootstrap.username, s.bootstrap.password);
  return { ...s, demo, c: demo.clients };
}
// Register a patient and create a request
async function newRequest(c, tests, extra = {}) {
  const pr = await c.reception.post('/api/patients', { full_name: extra.name || `Test Patient ${Math.random().toString(36).slice(2, 8)}`, sex: extra.sex || 'F', dob: extra.dob || '1990-05-14',
    phone: extra.phone || `024${Math.floor(1e6 + Math.random() * 9e6)}`, force: true });
  if (pr.status !== 201) throw new Error('patient ' + JSON.stringify(pr.body));
  const rq = await c.reception.post('/api/requests', { patient_id: pr.body.id, test_ids: tests.map((t) => t.id), package_ids: extra.package_ids || [], priority: extra.priority, deposit: extra.deposit });
  if (rq.status !== 201) throw new Error('request ' + JSON.stringify(rq.body));
  return { patient: pr.body, request: rq.body };
}
// Walk every specimen of a request to "accepted" (collection by reception, receipt+acceptance by a lab user)
async function acceptSpecimens(c, request, collector = 'reception', receiver = 'sci1') {
  for (const s of request.specimens) {
    await c[collector].post(`/api/specimens/${s.id}/collect`, {});
    const cur = (await c[collector].get(`/api/specimens/${s.id}`)).body;
    if (cur.status === 'collected') { await c[receiver].post(`/api/specimens/${s.id}/receive`, {}); await c[receiver].post(`/api/specimens/${s.id}/accept`, {}); }
  }
  return (await c.manager.get(`/api/requests/${request.id}`)).body;
}
// Build a values array by parameter code
const fill = (detail, map) => detail.parameters.map((p) => ({ parameter_id: p.id, value: map[p.code] ?? '' })).filter((v) => v.value !== '');
module.exports = { start, startDemo, newRequest, acceptSpecimens, fill };
