const express = require('express');
const { wrap, HttpError, need, id, oneOf } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const pacs = require('../services/pacs');
const { emit } = require('../lib/events');

const MODALITIES = ['XR', 'US', 'CT', 'MR', 'MG', 'NM', 'DX', 'ECG', 'OT'];
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const SELECT = `SELECT o.*, p.full_name patient_name, p.patient_no, p.sex, rq.request_no, m.name modality_name, ps.name pacs_name, u.full_name created_by_name,
  (SELECT count(*)::int FROM imaging_reports ir WHERE ir.order_id=o.id) report_versions
  FROM imaging_orders o JOIN patients p ON p.id=o.patient_id LEFT JOIN requests rq ON rq.id=o.request_id LEFT JOIN equipment m ON m.id=o.modality_id LEFT JOIN equipment ps ON ps.id=o.pacs_id LEFT JOIN users u ON u.id=o.created_by`;

module.exports = (db) => {
  const r = express.Router();
  const one = async (oid) => { const o = await db.one(`${SELECT} WHERE o.id=$1`, [oid]); if (!o) throw new HttpError(404, 'Imaging order not found'); return o; };
  const changed = (oid) => emit('updated', 'imaging', oid);

  r.get('/', can('imaging.view'), wrap(async (req, res) => {
    const w = ['TRUE'], p = [];
    if (req.query.status) { p.push(String(req.query.status).split(',')); w.push(`o.status = ANY($${p.length}::text[])`); }
    if (req.query.patient_id) { p.push(id(req.query.patient_id)); w.push(`o.patient_id=$${p.length}`); }
    if (req.query.q) { p.push(`%${String(req.query.q).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`); w.push(`(lower(o.accession_no) LIKE $${p.length} OR lower(p.full_name) LIKE $${p.length} OR lower(p.patient_no) LIKE $${p.length} OR lower(o.procedure_name) LIKE $${p.length})`); }
    res.json(await db.query(`${SELECT} WHERE ${w.join(' AND ')} ORDER BY (o.priority='stat') DESC, (o.priority='urgent') DESC, o.created_at DESC LIMIT 300`, p));
  }));
  r.get('/modalities', can('imaging.view'), (req, res) => res.json(MODALITIES));
  r.get('/:id', can('imaging.view'), wrap(async (req, res) => {
    const o = await one(id(req.params.id));
    o.reports = await db.query('SELECT ir.*, u.full_name reported_by_name FROM imaging_reports ir LEFT JOIN users u ON u.id=ir.reported_by WHERE ir.order_id=$1 ORDER BY ir.version DESC', [o.id]);
    res.json(o);
  }));

  r.post('/', can('imaging.order'), wrap(async (req, res) => {
    const b = req.body || {};
    const pid = id(b.patient_id), modality = oneOf(text(b.modality), MODALITIES, 'Modality'), procedure = need(b.procedure_name, 'Procedure'), priority = oneOf(text(b.priority) || 'routine', ['routine', 'urgent', 'stat'], 'Priority');
    if (!(await db.one('SELECT 1 FROM patients WHERE id=$1 AND active', [pid]))) throw new HttpError(422, 'Patient not found');
    let reqId = null; if (b.request_id) { reqId = id(b.request_id); const rq = await db.one('SELECT patient_id FROM requests WHERE id=$1', [reqId]); if (!rq || rq.patient_id !== pid) throw new HttpError(422, 'That request belongs to a different patient'); }
    const dev = async (v, kind) => { if (!v) return null; const e = await db.one('SELECT id, kind, active FROM equipment WHERE id=$1', [id(v)]); if (!e || e.kind !== kind || !e.active) throw new HttpError(422, `Choose an active ${kind === 'pacs' ? 'PACS' : 'imaging machine'} from the equipment register`); return e.id; };
    const mid = await dev(b.modality_id, 'modality'), paid = await dev(b.pacs_id, 'pacs');
    const oid = await db.tx(async (q) => {
      const [row] = await q.query(`INSERT INTO imaging_orders (accession_no, patient_id, request_id, modality, procedure_name, priority, clinical_info, referring_doctor, modality_id, pacs_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, accession_no`,
        [await numbers.accessionNo(q), pid, reqId, modality, procedure, priority, text(b.clinical_info), text(b.referring_doctor), mid, paid, req.user.id]);
      await audit(q, req, 'imaging.ordered', 'imaging_orders', row.id, { accession: row.accession_no, modality, procedure });
      return row.id;
    });
    emit('created', 'imaging', oid);
    res.status(201).json(await one(oid));
  }));

  // Look the study up in the PACS by accession number and link it (patient identity is verified first)
  r.post('/:id/sync', can('imaging.order'), wrap(async (req, res) => {
    const o = await one(id(req.params.id));
    if (o.status === 'cancelled') throw new HttpError(409, 'This order was cancelled');
    const eq = o.pacs_id ? await db.one('SELECT * FROM equipment WHERE id=$1 AND active', [o.pacs_id]) : await db.one("SELECT * FROM equipment WHERE kind='pacs' AND active ORDER BY id LIMIT 1");
    if (!eq) throw new HttpError(422, 'No active PACS is configured. Add one under Equipment.');
    let studies;
    try { studies = await pacs.findStudies(eq, { accession: o.accession_no }); } catch (e) { await db.query('INSERT INTO equipment_log (equipment_id,event,ok,detail,user_id) VALUES ($1,$2,false,$3,$4)', [eq.id, 'study lookup ' + o.accession_no, e.message, req.user.id]); throw new HttpError(502, `Could not reach the PACS: ${e.message}`); }
    if (!studies.length) { await db.query('INSERT INTO equipment_log (equipment_id,event,ok,detail,user_id) VALUES ($1,$2,true,$3,$4)', [eq.id, 'study lookup ' + o.accession_no, 'no study yet', req.user.id]); return res.json({ found: false, order: o, message: 'No study with this accession number has reached the PACS yet.' }); }
    const s = studies[0];
    if (s.patient_id && s.patient_id !== o.patient_no) {
      await db.query('INSERT INTO equipment_log (equipment_id,event,ok,detail,user_id) VALUES ($1,$2,false,$3,$4)', [eq.id, 'study lookup ' + o.accession_no, `patient mismatch: PACS has "${s.patient_id}", order is ${o.patient_no}`, req.user.id]);
      throw new HttpError(409, `Patient mismatch: the study in the PACS is for patient ID "${s.patient_id}" but this order is for ${o.patient_no}. It was NOT linked - check the modality entry.`);
    }
    await db.tx(async (q) => {
      await q.query("UPDATE imaging_orders SET pacs_id=$2, pacs_study_id=$3, study_uid=$4, study_date=$5, study_desc=$6, synced_at=now(), status=CASE WHEN status='ordered' THEN 'performed' ELSE status END, updated_at=now(), rev=rev+1 WHERE id=$1",
        [o.id, eq.id, s.pacs_study_id, s.study_uid, s.study_date, s.study_desc]);
      await q.query('INSERT INTO equipment_log (equipment_id,event,ok,detail,user_id) VALUES ($1,$2,true,$3,$4)', [eq.id, 'study linked ' + o.accession_no, `${s.series} series`, req.user.id]);
      await audit(q, req, 'imaging.synced', 'imaging_orders', o.id, { study_uid: s.study_uid, series: s.series });
    });
    changed(o.id);
    res.json({ found: true, order: await one(o.id) });
  }));

  r.get('/:id/viewer', can('imaging.view'), wrap(async (req, res) => {
    const o = await one(id(req.params.id));
    if (!o.pacs_study_id) throw new HttpError(409, 'No study is linked yet. Use "Check PACS" first.');
    const eq = await db.one('SELECT * FROM equipment WHERE id=$1', [o.pacs_id]);
    await audit(db, req, 'imaging.viewed', 'imaging_orders', o.id);
    res.json({ url: pacs.viewerUrl(eq, o) });
  }));

  // Reports are versioned: a correction creates a new version with a reason; earlier versions are kept.
  r.post('/:id/report', can('imaging.report'), wrap(async (req, res) => {
    const oid = id(req.params.id), b = req.body || {};
    const findings = need(b.findings, 'Findings'), impression = need(b.impression, 'Impression');
    await db.tx(async (q) => {
      const [o] = await q.query('SELECT id, status FROM imaging_orders WHERE id=$1 FOR UPDATE', [oid]);
      if (!o) throw new HttpError(404, 'Imaging order not found');
      if (o.status === 'cancelled') throw new HttpError(409, 'This order was cancelled');
      if (o.status === 'ordered') throw new HttpError(409, 'The study has not been performed/linked yet');
      const [prev] = await q.query('SELECT version FROM imaging_reports WHERE order_id=$1 ORDER BY version DESC LIMIT 1', [oid]);
      if (prev && !text(b.amendment_reason)) throw new HttpError(422, 'A reason is required to amend an issued report');
      if (prev) await q.query('UPDATE imaging_reports SET superseded=true WHERE order_id=$1', [oid]);
      await q.query('INSERT INTO imaging_reports (order_id, version, findings, impression, amendment_reason, reported_by) VALUES ($1,$2,$3,$4,$5,$6)', [oid, prev ? prev.version + 1 : 1, findings, impression, text(b.amendment_reason), req.user.id]);
      await q.query("UPDATE imaging_orders SET status='reported', updated_at=now(), rev=rev+1 WHERE id=$1", [oid]);
      await audit(q, req, prev ? 'imaging.report_amended' : 'imaging.reported', 'imaging_orders', oid, { version: prev ? prev.version + 1 : 1, reason: text(b.amendment_reason) });
    });
    changed(oid);
    const o = await one(oid); o.reports = await db.query('SELECT ir.*, u.full_name reported_by_name FROM imaging_reports ir LEFT JOIN users u ON u.id=ir.reported_by WHERE ir.order_id=$1 ORDER BY ir.version DESC', [oid]);
    res.json(o);
  }));

  r.post('/:id/cancel', can('imaging.order'), wrap(async (req, res) => {
    const oid = id(req.params.id), reason = need(req.body && req.body.reason, 'Reason');
    const rows = await db.query("UPDATE imaging_orders SET status='cancelled', cancel_reason=$2, updated_at=now(), rev=rev+1 WHERE id=$1 AND status IN ('ordered','performed') RETURNING id", [oid, reason]);
    if (!rows.length) throw new HttpError(409, 'Only orders without an issued report can be cancelled');
    await audit(db, req, 'imaging.cancelled', 'imaging_orders', oid, { reason }); changed(oid);
    res.json(await one(oid));
  }));
  return r;
};
