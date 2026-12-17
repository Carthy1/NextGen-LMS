const express = require('express');
const { wrap, HttpError, need, id, oneOf, num } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const pacs = require('../services/pacs');
const analysers = require('../services/analysers');

const KINDS = ['analyser', 'modality', 'pacs'];
const PROTOCOLS = ['hl7', 'astm', 'serial', 'dicom', 'http', 'other'];
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const MASK = '********';
const COLS = ['kind', 'name', 'make', 'model', 'serial_no', 'location', 'protocol', 'host', 'port', 'ae_title', 'listen_port', 'base_url', 'username', 'password', 'viewer_url', 'notes', 'active'];
const publicRow = (r) => ({ ...r, password: r.password ? MASK : '' });

function body(b, existing) {
  const kind = oneOf(b.kind, KINDS, 'Type');
  const o = { kind, name: need(b.name, 'Name'), make: text(b.make), model: text(b.model), serial_no: text(b.serial_no), location: text(b.location),
    protocol: text(b.protocol) || (kind === 'pacs' ? 'http' : kind === 'modality' ? 'dicom' : 'hl7'), host: text(b.host), port: b.port === '' || b.port === null || b.port === undefined ? null : num(b.port, 'Port', { min: 1, max: 65535, int: true }),
    ae_title: text(b.ae_title), listen_port: b.listen_port === '' || b.listen_port === null || b.listen_port === undefined ? null : num(b.listen_port, 'Listening port', { min: 1024, max: 65535, int: true }), base_url: text(b.base_url), username: text(b.username), password: b.password === MASK ? (existing ? existing.password : '') : text(b.password), viewer_url: text(b.viewer_url), notes: text(b.notes), active: b.active !== false && b.active !== 'false' };
  oneOf(o.protocol, PROTOCOLS, 'Protocol');
  if (o.ae_title && !/^[A-Za-z0-9._\- ]{1,16}$/.test(o.ae_title)) throw new HttpError(422, 'AE title must be 1-16 letters, digits, dots or dashes');
  if (kind === 'pacs') { if (!/^https?:\/\/[^\s]+$/i.test(o.base_url)) throw new HttpError(422, 'PACS web address must start with http:// or https://'); }
  else if (o.base_url && !/^https?:\/\/[^\s]+$/i.test(o.base_url)) throw new HttpError(422, 'Web address must start with http:// or https://');
  if (o.viewer_url && !/^(https?:\/\/|\{base\})/i.test(o.viewer_url)) throw new HttpError(422, 'Viewer address must start with http://, https:// or {base}');
  if (kind === 'analyser' && o.active && !o.host && !o.listen_port) throw new HttpError(422, 'Give the analyser a host / IP address or a listening port');
  else if (kind === 'modality' && o.active && !o.host) throw new HttpError(422, 'Host / IP address is required for an active device');
  return o;
}

module.exports = (db) => {
  const r = express.Router();
  const logIt = (q, eq, event, ok, detail, req) => q.query('INSERT INTO equipment_log (equipment_id,event,ok,detail,user_id) VALUES ($1,$2,$3,$4,$5)', [eq, event, ok, String(detail).slice(0, 500), req.user.id]);

  r.get('/', can('equipment.view'), wrap(async (req, res) => {
    const w = [], p = [];
    if (req.query.kind && KINDS.includes(req.query.kind)) { p.push(req.query.kind); w.push(`kind=$${p.length}`); }
    res.json((await db.query(`SELECT * FROM equipment ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY active DESC, kind, name`, p)).map(publicRow));
  }));
  r.post('/', can('equipment.manage'), wrap(async (req, res) => {
    const o = body(req.body);
    const [row] = await db.query(`INSERT INTO equipment (${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(',')}, $${COLS.length + 1}) RETURNING *`, [...COLS.map((c) => o[c]), req.user.id])
      .catch((e) => { throw e.code === '23505' ? new HttpError(409, 'Equipment with this name already exists') : e; });
    await audit(db, req, 'equipment.created', 'equipment', row.id, { ...o, password: o.password ? 'set' : '' });
    analysers.reconcile(db).catch(() => {});
    res.status(201).json(publicRow(row));
  }));
  r.put('/:id', can('equipment.manage'), wrap(async (req, res) => {
    const eid = id(req.params.id), ex = await db.one('SELECT * FROM equipment WHERE id=$1', [eid]);
    if (!ex) throw new HttpError(404, 'Equipment not found');
    const o = body(req.body, ex);
    const [row] = await db.query(`UPDATE equipment SET ${COLS.map((c, i) => `${c}=$${i + 2}`).join(',')}, updated_at=now(), rev=rev+1 WHERE id=$1 RETURNING *`, [eid, ...COLS.map((c) => o[c])])
      .catch((e) => { throw e.code === '23505' ? new HttpError(409, 'Equipment with this name already exists') : e; });
    await audit(db, req, 'equipment.updated', 'equipment', eid, { ...o, password: o.password === ex.password ? 'unchanged' : 'changed' });
    analysers.reconcile(db).catch(() => {});
    res.json(publicRow(row));
  }));
  r.post('/:id/test', can('equipment.manage'), wrap(async (req, res) => {
    const eid = id(req.params.id), eq = await db.one('SELECT * FROM equipment WHERE id=$1', [eid]);
    if (!eq) throw new HttpError(404, 'Equipment not found');
    let ok = true, msg;
    try {
      if (eq.kind === 'pacs') msg = await pacs.testPacs(eq);
      else if (eq.kind === 'analyser' && eq.protocol === 'hl7' && eq.listen_port) { const s = analysers.status(eq.id); if (!s.listening) throw new Error(`The system is not listening on port ${eq.listen_port} (is the equipment active? is the port free?)`); msg = `Listening on port ${eq.listen_port}; the analyser must be set to send results to this PC's address on that port`; }
      else msg = await pacs.testTcp(eq.host, eq.port);
    } catch (e) { ok = false; msg = e.message; }
    await db.tx(async (q) => { await q.query('UPDATE equipment SET last_test_at=now(), last_test_ok=$2, last_test_msg=$3 WHERE id=$1', [eid, ok, msg]); await logIt(q, eid, 'connection test', ok, msg, req); await audit(q, req, 'equipment.tested', 'equipment', eid, { ok, msg }); });
    res.json({ ok, message: msg });
  }));
  r.get('/:id/log', can('equipment.view'), wrap(async (req, res) => {
    res.json(await db.query('SELECT l.*, u.full_name user_name FROM equipment_log l LEFT JOIN users u ON u.id=l.user_id WHERE l.equipment_id=$1 ORDER BY l.id DESC LIMIT 100', [id(req.params.id)]));
  }));

  // ---- analyser result-code mapping (analyser's code -> a catalogue parameter)
  r.get('/parameters/all', can('equipment.view'), wrap(async (req, res) => {
    res.json(await db.query('SELECT p.id, p.code, p.name, p.unit, t.name test_name, t.code test_code FROM test_parameters p JOIN tests t ON t.id=p.test_id WHERE p.active AND t.active ORDER BY t.name, p.sort_order, p.id'));
  }));
  r.get('/:id/map', can('equipment.view'), wrap(async (req, res) => {
    res.json(await db.query('SELECT m.code, m.parameter_id, p.name parameter_name, p.unit, t.name test_name FROM analyser_map m JOIN test_parameters p ON p.id=m.parameter_id JOIN tests t ON t.id=p.test_id WHERE m.equipment_id=$1 ORDER BY t.name, m.code', [id(req.params.id)]));
  }));
  r.put('/:id/map', can('equipment.manage'), wrap(async (req, res) => {
    const eid = id(req.params.id); const rows = Array.isArray(req.body.rows) ? req.body.rows : null;
    if (!rows) throw new HttpError(422, 'rows is required');
    const seen = new Set();
    for (const x of rows) { const c = text(x.code).toUpperCase(); if (!c) throw new HttpError(422, 'Every row needs the analyser result code'); if (seen.has(c)) throw new HttpError(422, `Code ${c} is listed twice`); seen.add(c); id(x.parameter_id); }
    await db.tx(async (q) => {
      if (!(await q.query("SELECT 1 FROM equipment WHERE id=$1 AND kind='analyser'", [eid])).length) throw new HttpError(404, 'Analyser not found');
      await q.query('DELETE FROM analyser_map WHERE equipment_id=$1', [eid]);
      for (const x of rows) await q.query('INSERT INTO analyser_map (equipment_id, code, parameter_id) VALUES ($1,$2,$3)', [eid, text(x.code).toUpperCase(), Number(x.parameter_id)]).catch((e) => { throw e.code === '23503' ? new HttpError(422, 'A chosen parameter does not exist') : e; });
      await audit(q, req, 'equipment.map_saved', 'equipment', eid, { rows: rows.length });
    });
    res.json({ ok: true, rows: rows.length });
  }));

  // ---- messages received from analysers
  r.get('/inbox/list', can('equipment.view'), wrap(async (req, res) => {
    const w = ['TRUE'], p = [];
    if (req.query.status) { p.push(String(req.query.status).split(',')); w.push(`i.status = ANY($${p.length}::text[])`); }
    if (req.query.equipment_id) { p.push(id(req.query.equipment_id)); w.push(`i.equipment_id=$${p.length}`); }
    res.json(await db.query(`SELECT i.id, i.equipment_id, e.name equipment_name, i.received_at, i.remote, i.msg_type, i.sample_id, i.status, i.detail, i.items_imported FROM analyser_inbox i JOIN equipment e ON e.id=i.equipment_id WHERE ${w.join(' AND ')} ORDER BY i.id DESC LIMIT 200`, p));
  }));
  r.get('/inbox/:mid', can('equipment.manage'), wrap(async (req, res) => {
    const m = await db.one('SELECT * FROM analyser_inbox WHERE id=$1', [id(req.params.mid)]);
    if (!m) throw new HttpError(404, 'Message not found'); res.json(m);
  }));
  // Re-run a stored message (e.g. after the specimen was accepted or a code was mapped)
  r.post('/inbox/:mid/reprocess', can('equipment.manage'), wrap(async (req, res) => {
    const m = await db.one('SELECT * FROM analyser_inbox WHERE id=$1', [id(req.params.mid)]);
    if (!m) throw new HttpError(404, 'Message not found');
    if (['imported'].includes(m.status)) throw new HttpError(409, 'This message was already imported');
    const eq = await db.one('SELECT * FROM equipment WHERE id=$1', [m.equipment_id]);
    const out = await analysers.ingest(db, eq, m.raw, 'reprocess');
    await db.query("UPDATE analyser_inbox SET status='ignored', detail=detail || ' (superseded by reprocess)' WHERE id=$1", [m.id]);
    await audit(db, req, 'equipment.message_reprocessed', 'analyser_inbox', m.id, { status: out.status });
    res.json({ status: out.status, detail: out.detail, imported: out.imported });
  }));
  return r;
};
