// Laboratory analyser integration: HL7 v2 (ORU^R01) over MLLP. The LIMS listens; the analyser connects and sends results.
// Imported values are saved as DRAFT results flagged with their source. They are never submitted or approved automatically:
// a person must review and submit them, and the normal approval workflow applies.
const net = require('net');
const clinical = require('../lib/clinical');
const { audit } = require('../lib/audit');
const { syncRequest } = require('../lib/domain');
const { emit } = require('../lib/events');

const VT = '\x0b', FS = '\x1c', CR = '\r';
const MAX_MSG = 2 * 1024 * 1024;

// ---------- HL7 parsing
function parseHl7(raw) {
  const segs = String(raw).replace(/\r?\n/g, CR).split(CR).filter(Boolean).map((s) => s.split('|'));
  const msh = segs.find((s) => s[0] === 'MSH');
  if (!msh) throw new Error('Not an HL7 message (no MSH segment)');
  const f = (seg, n) => (seg ? (seg[n] || '') : '');
  const mshf = (n) => msh[n - 1] || ''; // MSH-1 is the field separator itself
  const type = mshf(9);
  const out = { control_id: mshf(10), type, sending_app: mshf(3), sending_fac: mshf(4), version: mshf(12), results: [] };
  const obr = segs.find((s) => s[0] === 'OBR'), pid = segs.find((s) => s[0] === 'PID');
  const first = (v) => String(v || '').split('^')[0].trim();
  out.sample_id = first(f(obr, 3)) || first(f(obr, 2)) || '';
  out.patient_ref = first(f(pid, 3)) || '';
  for (const s of segs.filter((x) => x[0] === 'OBX')) {
    const vt = f(s, 2).toUpperCase(), status = f(s, 11).toUpperCase();
    if (!['NM', 'ST', 'TX', 'CE', 'SN'].includes(vt) || status === 'X') continue; // histograms/images (ED, RP) and "not performed" are ignored
    const idf = f(s, 3).split('^');
    let value = f(s, 5); if (vt === 'CE') value = value.split('^')[0]; if (vt === 'SN') value = value.split('^').filter(Boolean).pop() || '';
    out.results.push({ code: (idf[0] || idf[1] || '').trim(), name: (idf[1] || idf[0] || '').trim(), value: value.trim(), unit: unitOf(f(s, 6)), flag: f(s, 8).trim() });
  }
  return out;
}
// OBX-6 may be a coded element (unit^text^system), but some analysers send powers of ten as "10^9/L" - keep those whole
const unitOf = (v) => { const p = String(v || '').split('^'); return (/^x?10$/i.test(p[0].trim()) && p[1] ? `${p[0]}^${p[1]}` : p[0]).trim(); };
const ts = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const ack = (m, code, text = '') => `${VT}MSH|^~\\&|LIMS|LAB|${m.sending_app || ''}|${m.sending_fac || ''}|${ts()}||ACK^${(m.type.split('^')[1] || 'R01')}|A${Date.now()}|P|2.5${CR}MSA|${code}|${m.control_id || ''}|${String(text).replace(/[|\r\n]/g, ' ').slice(0, 80)}${CR}${FS}${CR}`;

// Units are compared after normalising notation (x10^9/L = 10*9/L); a real mismatch (g/L vs g/dL) is HELD, never imported
const normUnit = (u) => String(u || '').toLowerCase().replace(/\s+/g, '').replace(/^x/, '').replace(/[*^]/g, '').replace(/µ|μ/g, 'u').replace('10e', '10');

// ---------- import
async function importItem(db, eq, itemId, entries) {
  return db.tx(async (q) => {
    const [it] = await q.query('SELECT ri.*, rq.id request_id FROM request_items ri JOIN requests rq ON rq.id=ri.request_id WHERE ri.id=$1 FOR UPDATE OF ri', [itemId]);
    if (!it) return { skipped: 'item not found' };
    if (!['pending', 'in_progress'].includes(it.status)) return { skipped: `investigation is ${it.status}` };
    const [sp] = await q.query('SELECT * FROM specimens WHERE id=$1', [it.specimen_id]);
    if (!sp || !['accepted', 'processing'].includes(sp.status)) return { skipped: `specimen is ${sp ? sp.status.replace('_', ' ') : 'missing'}, not yet accepted` };
    if ((await q.query("SELECT 1 FROM result_sets WHERE item_id=$1 AND status='submitted'", [itemId])).length) return { skipped: 'results already submitted for verification' };
    let [set] = await q.query("SELECT * FROM result_sets WHERE item_id=$1 AND status IN ('draft','returned') ORDER BY version DESC LIMIT 1 FOR UPDATE", [itemId]);
    if (!set) { const [{ v }] = await q.query('SELECT COALESCE(MAX(version),0)+1 v FROM result_sets WHERE item_id=$1', [itemId]); [set] = await q.query("INSERT INTO result_sets (item_id, version, status, entered_by) VALUES ($1,$2,'draft',NULL) RETURNING *", [itemId, v]); }
    const [pt] = await q.query('SELECT p.* FROM patients p JOIN requests r ON r.patient_id=p.id WHERE r.id=$1', [it.request_id]);
    const days = clinical.ageDays(pt), params = await q.query('SELECT * FROM test_parameters WHERE test_id=$1 AND active', [it.test_id]);
    const ranges = await q.query('SELECT * FROM reference_ranges WHERE parameter_id = ANY($1::int[])', [params.map((p) => p.id)]);
    const held = [], saved = [];
    for (const { p, e } of entries) {
      const par = params.find((x) => x.id === p.id); const range = clinical.pickRange(ranges.filter((x) => x.parameter_id === p.id), pt.sex === 'O' ? 'A' : pt.sex, days);
      if (e.unit && par.unit && normUnit(e.unit) !== normUnit(par.unit)) { held.push(`${e.code}: analyser unit "${e.unit}" differs from "${par.unit}"`); continue; }
      const ev = clinical.evaluate(par, e.value, range);
      if (!ev) { held.push(`${e.code}: value "${e.value}" is not valid for ${par.name}`); continue; }
      await q.query('DELETE FROM result_values WHERE set_id=$1 AND parameter_id=$2', [set.id, par.id]);
      await q.query('INSERT INTO result_values (set_id,parameter_id,parameter_name,unit,value,numeric_value,flag,ref_text,comment) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [set.id, par.id, par.name, par.unit, ev.value, ev.numeric_value, ev.flag, ev.ref_text || clinical.refText(range, par), `From analyser ${eq.name}`]);
      saved.push(par.name);
    }
    if (!saved.length) return { held };
    const [{ n }] = await q.query("SELECT count(*)::int n FROM result_values WHERE set_id=$1 AND flag IN ('LL','HH')", [set.id]);
    await q.query("UPDATE result_sets SET has_critical=$2, source=$3, rev=rev+1, status=CASE WHEN status='returned' THEN 'draft' ELSE status END WHERE id=$1", [set.id, n > 0, `analyser:${eq.name}`]);
    await q.query("UPDATE request_items SET status='in_progress', started_at=COALESCE(started_at, now()) WHERE id=$1 AND status='pending'", [itemId]);
    if (sp.status === 'accepted') await q.query("UPDATE specimens SET status='processing', rev=rev+1 WHERE id=$1", [sp.id]);
    await syncRequest(q, it.request_id);
    await audit(q, null, 'result.imported', 'request_items', itemId, { analyser: eq.name, parameters: saved, held });
    return { saved, held };
  });
}

// Processes one parsed ORU message for an analyser; returns { status, detail, imported }
async function process(db, eq, m) {
  if (!/^ORU/.test(m.type)) return { status: 'ignored', detail: `Message type ${m.type || '?'} is not a result report`, imported: 0 };
  if (!m.sample_id) return { status: 'unmatched', detail: 'No sample ID (OBR-3 / OBR-2) in the message', imported: 0 };
  const [sp] = await db.query('SELECT * FROM specimens WHERE upper(specimen_no)=upper($1)', [m.sample_id]);
  if (!sp) return { status: 'unmatched', detail: `No specimen with number "${m.sample_id}"`, imported: 0 };
  const map = new Map((await db.query('SELECT m.code, m.parameter_id, tp.test_id FROM analyser_map m JOIN test_parameters tp ON tp.id=m.parameter_id WHERE m.equipment_id=$1', [eq.id])).map((r) => [r.code.toUpperCase(), r]));
  const byItem = new Map(), unmapped = [];
  const items = await db.query("SELECT id, test_id FROM request_items WHERE specimen_id=$1 AND status <> 'cancelled'", [sp.id]);
  for (const r of m.results) {
    const mp = map.get(r.code.toUpperCase());
    if (!mp) { unmapped.push(r.code); continue; }
    const item = items.find((i) => i.test_id === mp.test_id);
    if (!item) { unmapped.push(`${r.code} (test not requested on this specimen)`); continue; }
    if (r.value === '') continue;
    const p = { id: mp.parameter_id };
    if (!byItem.has(item.id)) byItem.set(item.id, []);
    byItem.get(item.id).push({ p, e: r });
  }
  if (!byItem.size) return { status: 'unmatched', detail: `Specimen ${sp.specimen_no} found but no result code is mapped to a requested test${unmapped.length ? '. Unmapped: ' + [...new Set(unmapped)].join(', ') : ''}`, imported: 0 };
  let imported = 0; const notes = [];
  for (const [itemId, entries] of byItem) {
    const r = await importItem(db, eq, itemId, entries);
    if (r.saved) { imported++; emit('updated', 'result', itemId); }
    if (r.skipped) notes.push(`item ${itemId} not imported: ${r.skipped}`);
    if (r.held && r.held.length) notes.push(...r.held.map((h) => 'held - ' + h));
  }
  if (unmapped.length) notes.push('ignored codes: ' + [...new Set(unmapped)].join(', '));
  const status = imported && !notes.some((n) => /^(held|item)/.test(n)) ? 'imported' : imported ? 'partial' : 'held';
  return { status, detail: `Specimen ${sp.specimen_no}: ${imported} investigation(s) updated. ${notes.join('; ')}`.trim(), imported };
}

async function ingest(db, eq, raw, remote = '') {
  let m, res;
  try { m = parseHl7(raw); res = await process(db, eq, m); } catch (e) { res = { status: 'error', detail: e.message, imported: 0 }; m = m || { control_id: '', type: '', sample_id: '' }; }
  const [row] = await db.query('INSERT INTO analyser_inbox (equipment_id, remote, msg_type, sample_id, status, detail, items_imported, raw) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [eq.id, remote, m.type || '', m.sample_id || '', res.status, res.detail, res.imported, String(raw).slice(0, 20000)]);
  await db.query('INSERT INTO equipment_log (equipment_id,event,ok,detail) VALUES ($1,$2,$3,$4)', [eq.id, `message ${m.sample_id || ''}`.trim(), !['error'].includes(res.status), `${res.status}: ${res.detail}`.slice(0, 500)]);
  return { ...res, inbox_id: row.id, message: m };
}

// ---------- MLLP listeners (one per active HL7 analyser with a listen port)
const listeners = new Map(); // equipment id -> { server, port, sig }
let dbRef = null;
const clientIp = (a) => String(a || '').replace(/^::ffff:/, '');

function listen(eq) {
  const server = net.createServer((sock) => {
    const remote = clientIp(sock.remoteAddress);
    if (eq.host && remote !== eq.host && !(eq.host === 'localhost' && (remote === '127.0.0.1' || remote === '::1'))) {
      dbRef.query('INSERT INTO equipment_log (equipment_id,event,ok,detail) VALUES ($1,$2,false,$3)', [eq.id, 'connection refused', `Connection from ${remote} refused: registered address is ${eq.host}`]).catch(() => {});
      return sock.destroy();
    }
    sock.setTimeout(10 * 60 * 1000, () => sock.destroy());
    let buf = '';
    sock.on('data', async (d) => {
      buf += d.toString('latin1'); if (buf.length > MAX_MSG) { buf = ''; return sock.destroy(); }
      let a;
      while ((a = buf.indexOf(VT)) !== -1 && buf.indexOf(FS, a) !== -1) {
        const b = buf.indexOf(FS, a); const raw = buf.slice(a + 1, b); buf = buf.slice(b + 1).replace(/^\r/, '');
        let m = { control_id: '', type: '', sending_app: '', sending_fac: '' };
        try { m = parseHl7(raw); } catch (e) { sock.write(ack(m, 'AE', e.message)); dbRef.query("INSERT INTO analyser_inbox (equipment_id, remote, status, detail, raw) VALUES ($1,$2,'error',$3,$4)", [eq.id, remote, e.message, raw.slice(0, 20000)]).catch(() => {}); continue; }
        try { const r = await ingest(dbRef, eq, raw, remote); sock.write(ack(m, 'AA', r.status)); } catch (e) { sock.write(ack(m, 'AE', 'LIMS error')); }
      }
    });
    sock.on('error', () => {});
  });
  server.on('error', (e) => { dbRef.query('INSERT INTO equipment_log (equipment_id,event,ok,detail) VALUES ($1,$2,false,$3)', [eq.id, 'listener', `Cannot listen on port ${eq.listen_port}: ${e.code || e.message}`]).catch(() => {}); listeners.delete(eq.id); });
  server.listen(eq.listen_port, '0.0.0.0', () => dbRef.query('INSERT INTO equipment_log (equipment_id,event,ok,detail) VALUES ($1,$2,true,$3)', [eq.id, 'listener', `Listening for ${eq.name} on port ${eq.listen_port}`]).catch(() => {}));
  return server;
}

async function reconcile(db = dbRef) {
  if (!db || !dbRef) return;
  const rows = await db.query("SELECT * FROM equipment WHERE kind='analyser' AND protocol='hl7' AND active AND listen_port IS NOT NULL");
  const want = new Map(rows.map((r) => [r.id, r]));
  for (const [eid, l] of [...listeners]) { const w = want.get(eid); if (!w || w.listen_port !== l.port || (w.host || '') !== l.host) { const closing = new Promise((r) => l.server.close(r)); l.server.closeAllConnections && l.server.closeAllConnections(); await closing; listeners.delete(eid); } }
  for (const [eid, eq] of want) if (!listeners.has(eid)) listeners.set(eid, { server: listen(eq), port: eq.listen_port, host: eq.host || '' });
}
const status = (eid) => { const l = listeners.get(eid); return l && l.server.listening ? { listening: true, port: l.port } : { listening: false }; };
async function start(db) { dbRef = db; await reconcile(db); }
async function stop() { for (const [, l] of listeners) { l.server.close(); l.server.closeAllConnections && l.server.closeAllConnections(); } listeners.clear(); dbRef = null; }
module.exports = { parseHl7, ingest, start, stop, reconcile, status, normUnit, ack };
