// Logical backups: every table is exported to a gzip'd JSON file; restore replays them in one transaction.
// Works identically on PostgreSQL and the embedded engine. (pg_dump can be used in addition for server installs; see docs.)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const config = require('../config');
const settings = require('../lib/settings');
const { createDb } = require('../db');

const dir = () => { const d = path.join(config.storageDir, 'backups'); fs.mkdirSync(d, { recursive: true }); return d; };
const TABLES = [...fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
// Never exported/replayed: live sessions and the backup catalogue itself (a restore must not forget which backups exist).
const SKIP_DATA = new Set(['sessions', 'backups']);
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

async function create(db, { kind = 'manual', userId = null } = {}) {
  const tables = {}, counts = {};
  await db.tx(async (q) => { // single transaction = consistent snapshot of all tables
    for (const t of TABLES) {
      const rows = SKIP_DATA.has(t) ? [] : await q.query(`SELECT * FROM ${t}`);
      tables[t] = rows; counts[t] = rows.length;
    }
  });
  const payload = JSON.stringify({ format: 1, created: new Date().toISOString(), counts, tables });
  const filename = `lims-${stamp()}-${kind}.json.gz`;
  const buf = zlib.gzipSync(payload);
  fs.writeFileSync(path.join(dir(), filename), buf);
  const [row] = await db.query('INSERT INTO backups (filename, size_bytes, kind, created_by) VALUES ($1,$2,$3,$4) RETURNING *', [filename, buf.length, kind, userId]);
  return row;
}
const readFile = (file) => JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
const load = (filename) => {
  if (!/^[\w.-]+$/.test(filename)) throw new Error('Invalid backup name');
  return readFile(path.join(dir(), filename));
};

// live=true: restoring into the running system. The audit trail is append-only and survives the restore (it is only loaded from the file when the live log is empty).
async function replay(q, data, { live = false } = {}) {
  const keepAudit = live && (await q.query('SELECT 1 FROM audit_log LIMIT 1')).length > 0;
  const wipe = TABLES.filter((t) => t !== 'backups' && !(keepAudit && t === 'audit_log'));
  await q.query(`TRUNCATE TABLE ${wipe.join(', ')} RESTART IDENTITY CASCADE`);
  for (const t of wipe) {
    const rows = data.tables[t] || [];
    if (rows.length) await q.query(`INSERT INTO ${t} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(null::${t}, $1::jsonb)`, [JSON.stringify(rows)])
      .catch(async (e) => { // tables without identity columns reject OVERRIDING
        if (!/OVERRIDING/i.test(e.message)) throw e;
        await q.query(`INSERT INTO ${t} SELECT * FROM jsonb_populate_recordset(null::${t}, $1::jsonb)`, [JSON.stringify(rows)]);
      });
    const hasId = (await q.query("SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name='id' AND is_identity='YES'", [t])).length;
    if (hasId) await q.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), COALESCE((SELECT MAX(id) FROM ${t}),1), (SELECT MAX(id) FROM ${t}) IS NOT NULL)`);
  }
}

// Restore into a throw-away in-memory database and compare row counts; proves the file is restorable without touching live data.
async function verify(db, id) {
  const [b] = await db.query('SELECT * FROM backups WHERE id=$1', [id]);
  if (!b) throw Object.assign(new Error('Backup not found'), { status: 404 });
  let result = '', ok = false;
  try {
    const data = load(b.filename);
    const scratch = await createDb({});
    try {
      await scratch.migrate();
      await scratch.tx((q) => replay(q, data));
      const bad = [];
      for (const t of TABLES) {
        const [{ n }] = await scratch.query(`SELECT count(*)::int n FROM ${t}`);
        if (n !== (data.counts[t] || 0)) bad.push(`${t}: expected ${data.counts[t]}, restored ${n}`);
      }
      ok = bad.length === 0; result = ok ? `OK - ${TABLES.length} tables restored, row counts match` : bad.join('; ');
    } finally { await scratch.close(); }
  } catch (e) { result = `FAILED: ${e.message}`; }
  await db.query('UPDATE backups SET verified_at=now(), verify_result=$2, status=$3 WHERE id=$1', [id, result, ok ? 'verified' : 'failed']);
  return { ok, result };
}

async function restore(db, id, userId) {
  const [b] = await db.query('SELECT * FROM backups WHERE id=$1', [id]);
  if (!b) throw Object.assign(new Error('Backup not found'), { status: 404 });
  const data = load(b.filename);
  await create(db, { kind: 'pre-restore', userId });
  await db.tx((q) => replay(q, data, { live: true }));
  settings.invalidate();
  await db.query(`INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES ($1,'backup.restored','backups',$2,$3)`, [userId, String(id), JSON.stringify({ filename: b.filename })]);
}

// Disaster recovery onto a new/empty machine: load any backup file (copied from the old host) into the current database.
async function restoreFile(db, file) {
  const data = readFile(file);
  await db.tx((q) => replay(q, data, { live: false }));
  settings.invalidate();
  return Object.fromEntries(Object.entries(data.counts).filter(([, n]) => n > 0));
}

async function prune(db) {
  const keep = Number(await settings.get(db, 'backup.retain')) || 30;
  const old = await db.query("SELECT id, filename FROM backups WHERE kind='auto' ORDER BY created_at DESC OFFSET $1", [keep]);
  for (const o of old) { try { fs.unlinkSync(path.join(dir(), o.filename)); } catch (e) { /* already gone */ } await db.query('DELETE FROM backups WHERE id=$1', [o.id]); }
}

let timer;
function schedule(db, log = console.log) {
  const tick = async () => {
    try {
      const hours = Number(await settings.get(db, 'backup.interval_hours')) || 0;
      if (!hours) return;
      const last = await db.one("SELECT max(created_at) t FROM backups WHERE kind='auto'");
      if (!last.t || Date.now() - new Date(last.t).getTime() >= hours * 3600e3) { const b = await create(db, { kind: 'auto' }); await prune(db); log(`[backup] ${b.filename}`); }
    } catch (e) { log('[backup] failed:', e.message); }
  };
  setTimeout(tick, 5000).unref();
  timer = setInterval(tick, 60000); timer.unref();
}
const stop = () => clearInterval(timer);
module.exports = { create, verify, restore, restoreFile, schedule, stop, dir, TABLES };
