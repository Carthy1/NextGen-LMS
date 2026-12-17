const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const config = require('../server/config');

// isolate backup files from any real installation
config.storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lims-backup-test-'));
const { startDemo, newRequest, acceptSpecimens, fill } = require('./helpers');

let S, c, T;
before(async () => { S = await startDemo(); c = S.c; T = S.demo.tests; });
after(async () => { await S.close(); fs.rmSync(config.storageDir, { recursive: true, force: true }); });

test('backup -> verify (restore into scratch DB) -> disaster -> restore -> system keeps working', async () => {
  const { request, patient } = await newRequest(c, [T.fbs], { name: 'Before Backup' });
  await acceptSpecimens(c, request);
  const d = (await c.sci1.get(`/api/results/items/${request.items[0].id}`)).body;
  await c.sci1.put(`/api/results/items/${request.items[0].id}`, { values: fill(d, { GLU: '5.2' }) });
  await c.sci1.post(`/api/results/items/${request.items[0].id}/submit`, {});
  await c.reviewer.post(`/api/results/items/${request.items[0].id}/approve`, {});

  assert.equal((await c.reception.post('/api/admin/backups')).status, 403);
  assert.equal((await c.manager.get('/api/admin/backups')).status, 403);
  const b = await c.admin.post('/api/admin/backups');
  assert.equal(b.status, 201);
  assert.ok(fs.existsSync(path.join(config.storageDir, 'backups', b.body.filename)));
  const v = (await c.admin.post(`/api/admin/backups/${b.body.id}/verify`)).body;
  assert.equal(v.ok, true, v.result);
  assert.equal((await c.admin.get('/api/admin/backups')).body[0].status, 'verified');

  // new data after the backup, then a "disaster": corrupt live data
  const post = await newRequest(c, [T.cbc], { name: 'After Backup' });
  await c.reception.put(`/api/patients/${patient.id}`, { full_name: 'CORRUPTED NAME' });
  const countBefore = (await c.manager.get('/api/analytics/dashboard')).body.patients_total;

  assert.equal((await c.admin.post(`/api/admin/backups/${b.body.id}/restore`, {})).status, 422, 'explicit confirmation required');
  assert.equal((await c.reception.post(`/api/admin/backups/${b.body.id}/restore`, { confirm: 'RESTORE' })).status, 403);
  const r = await c.admin.post(`/api/admin/backups/${b.body.id}/restore`, { confirm: 'RESTORE' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // sessions are cleared by a restore: sign in again
  assert.equal((await c.reception.get('/api/patients')).status, 401);
  const { Client, PASS } = require('../scripts/demo-data');
  const rec = new Client(S.base); await rec.login('reception', PASS + '!');
  const rev = new Client(S.base); await rev.login('reviewer', PASS + '!');
  const mgr = new Client(S.base); await mgr.login('manager', PASS + '!');
  assert.equal((await rec.get(`/api/patients/${patient.id}`)).body.patient.full_name, 'Before Backup', 'data restored');
  assert.equal((await rec.get(`/api/requests/${post.request.id}`)).status, 404, 'post-backup data is gone');
  assert.equal((await mgr.get('/api/analytics/dashboard')).body.patients_total, countBefore - 1);
  const rep = (await rev.get(`/api/reports?request_id=${request.id}`)).body;
  assert.equal(rep.length, 1, 'approved results and reports survive restore');

  // identity sequences continue correctly: no duplicate keys / numbers after restore
  const again = await newRequest({ ...c, reception: rec, manager: mgr }, [T.fbs], { name: 'After Restore' });
  assert.equal(again.patient.patient_no, 'PT-000002', 'numbering resumes from the restored state without key collisions');
  assert.ok(again.request.request_no > request.request_no);
  const pre = (await (async () => { const a = new Client(S.base); await a.login('admin', PASS + 'x'); return a.get('/api/admin/backups'); })()).body;
  assert.ok(pre.some((x) => x.kind === 'pre-restore'), 'a safety backup is taken automatically before restoring');
  assert.ok((await (async () => { const a = new Client(S.base); await a.login('admin', PASS + 'x'); return a.get('/api/admin/audit?action=backup.restored'); })()).body.length >= 1);
});

test('health monitoring reflects backup state', async () => {
  const { Client, PASS } = require('../scripts/demo-data');
  const a = new Client(S.base); await a.login('admin', PASS + 'x');
  const h = (await a.get('/api/admin/health')).body;
  assert.ok(['ok', 'warning'].includes(h.status));
  assert.equal(h.database.engine, process.env.TEST_PG_ADMIN_URL ? 'postgres' : 'pglite'); assert.ok(h.database.latency_ms >= 0);
  assert.ok(h.backup.last && h.backup.age_hours < 1);
  assert.ok(h.backup.last_verified_at, 'a verified backup exists');
  const rc = new Client(S.base); await rc.login('reception', PASS + '!');
  assert.equal((await rc.get('/api/admin/health')).status, 403);
});

test('disaster recovery onto a brand-new database from a backup file (restore CLI path)', async () => {
  const { createDb } = require('../server/db');
  const backupSvc = require('../server/services/backup');
  const { Client, PASS } = require('../scripts/demo-data');
  const adm = new Client(S.base); await adm.login('admin', PASS + 'x');
  const b = (await adm.post('/api/admin/backups')).body;
  const fresh = await createDb({});
  try {
    await fresh.migrate();
    const counts = await backupSvc.restoreFile(fresh, path.join(config.storageDir, 'backups', b.filename));
    assert.ok(counts.users >= 10 && counts.tests >= 7 && counts.roles >= 8, 'users, tests and roles restored');
    const [{ n }] = await fresh.query('SELECT count(*)::int n FROM patients');
    const live = (await S.db.query('SELECT count(*)::int n FROM patients'))[0].n;
    assert.equal(n, live, 'patient count identical to the source system');
    const [u] = await fresh.query("SELECT password_hash FROM users WHERE username='manager'");
    assert.ok(u.password_hash.startsWith('scrypt$'), 'accounts keep working on the new machine');
    const [{ v }] = await fresh.query('SELECT COALESCE(MAX(id),0)+1 v FROM patients');
    const ins = await fresh.query("INSERT INTO patients (patient_no, full_name, name_key, sex, age_years) VALUES ('PT-NEW','New','new','M',5) RETURNING id");
    assert.equal(ins[0].id, v, 'identity sequences continue after restore');
  } finally { await fresh.close(); }
});
