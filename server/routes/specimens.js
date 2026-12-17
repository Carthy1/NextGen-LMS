const express = require('express');
const { wrap, HttpError, need, id } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const settings = require('../lib/settings');
const workflow = require('../lib/workflow');
const { syncRequest } = require('../lib/domain');
const { emit } = require('../lib/events');

module.exports = (db) => {
  const r = express.Router();

  const SELECT = `SELECT s.*, rq.request_no, rq.priority, p.patient_no, p.full_name patient_name, p.sex,
    cu.full_name collected_by_name, ru.full_name received_by_name,
    (SELECT string_agg(t.name, ', ' ORDER BY t.name) FROM request_items ri JOIN tests t ON t.id=ri.test_id WHERE ri.specimen_id=s.id) tests
    FROM specimens s JOIN requests rq ON rq.id=s.request_id JOIN patients p ON p.id=rq.patient_id
    LEFT JOIN users cu ON cu.id=s.collected_by LEFT JOIN users ru ON ru.id=s.received_by`;

  r.get('/', can('specimens.view'), wrap(async (req, res) => {
    const w = ['TRUE'], params = [];
    if (req.query.status) { params.push(String(req.query.status).split(',')); w.push(`s.status = ANY($${params.length}::text[])`); }
    if (req.query.request_id) { params.push(id(req.query.request_id)); w.push(`s.request_id = $${params.length}`); }
    if (req.query.q) { params.push(`%${String(req.query.q).toLowerCase()}%`); w.push(`(lower(s.specimen_no) LIKE $${params.length} OR p.name_key LIKE $${params.length} OR lower(rq.request_no) LIKE $${params.length})`); }
    res.json(await db.query(`${SELECT} WHERE ${w.join(' AND ')} ORDER BY (rq.priority='stat') DESC, (rq.priority='urgent') DESC, s.created_at DESC LIMIT 300`, params));
  }));
  r.get('/:id', can('specimens.view'), wrap(async (req, res) => {
    const s = await db.one(`${SELECT} WHERE s.id=$1`, [id(req.params.id)]);
    if (!s) throw new HttpError(404, 'Specimen not found');
    s.events = await db.query('SELECT e.*, u.full_name user_name FROM specimen_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.specimen_id=$1 ORDER BY e.id', [s.id]);
    s.items = await db.query('SELECT ri.id, ri.status, t.name test_name FROM request_items ri JOIN tests t ON t.id=ri.test_id WHERE ri.specimen_id=$1', [s.id]);
    res.json(s);
  }));

  // Guarded transition: only applies if the specimen is currently in one of the `from` states (prevents double actions across workstations).
  async function move(q, req, sid, from, to, set = '', params = [], note = '') {
    const [s] = await q.query(`UPDATE specimens SET status=$2, rev=rev+1 ${set} WHERE id=$1 AND status = ANY($3::text[]) RETURNING *`, [sid, to, from, ...params]);
    if (!s) {
      const cur = await q.query('SELECT status FROM specimens WHERE id=$1', [sid]);
      if (!cur.length) throw new HttpError(404, 'Specimen not found');
      throw new HttpError(409, `Specimen is "${cur[0].status.replace('_', ' ')}"; this action is not allowed (it may have been updated at another workstation)`, { code: 'conflict' });
    }
    await q.query('INSERT INTO specimen_events (specimen_id,status,user_id,note) VALUES ($1,$2,$3,$4)', [sid, to, req.user.id, note]);
    await audit(q, req, `specimen.${to}`, 'specimens', sid, { note });
    return s;
  }
  const done = (sid) => emit('updated', 'specimen', sid);

  r.post('/:id/collect', can('specimens.collect'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const rules = await workflow.rules(db);
    const s = await db.tx(async (q) => {
      let s = await move(q, req, sid, ['awaiting_collection'], 'collected', ', collected_at=now(), collected_by=$4', [req.user.id], req.body.note || '');
      if (rules.autoReceive) { // single-person workflow: one professional collects, receives and accepts
        s = await move(q, req, sid, ['collected'], 'received', ', received_at=now(), received_by=$4', [req.user.id], 'auto (single-person workflow)');
        s = await move(q, req, sid, ['received'], 'accepted', ', accepted_by=$4', [req.user.id], 'auto (single-person workflow)');
      }
      return s;
    });
    done(sid); res.json(s);
  }));
  r.post('/:id/receive', can('specimens.receive'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const s = await db.tx((q) => move(q, req, sid, ['collected'], 'received', ', received_at=now(), received_by=$4', [req.user.id], req.body.note || ''));
    done(sid); res.json(s);
  }));
  r.post('/:id/accept', can('specimens.receive'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const s = await db.tx((q) => move(q, req, sid, ['received'], 'accepted', ', accepted_by=$4', [req.user.id], req.body.note || ''));
    done(sid); res.json(s);
  }));
  r.post('/:id/reject', wrap(async (req, res, next) => {
    if (!req.user.perms.has('specimens.receive') && !req.user.perms.has('specimens.manage')) return next(new HttpError(403, 'Permission denied (specimens.receive)'));
    const sid = id(req.params.id);
    const reason = need(req.body.reason, 'Rejection reason');
    const s = await db.tx(async (q) => {
      const s = await move(q, req, sid, ['collected', 'received', 'accepted', 'processing'], 'rejected', ', reject_reason=$4, reject_category=$5', [reason, req.body.category || ''], reason);
      await q.query("UPDATE request_items SET status='rejected' WHERE specimen_id=$1 AND status IN ('pending','in_progress')", [sid]);
      await syncRequest(q, s.request_id);
      return s;
    });
    done(sid); emit('updated', 'request', s.request_id); res.json(s);
  }));
  r.post('/:id/recollect', can('specimens.collect'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const n = await db.tx(async (q) => {
      const [old] = await q.query('SELECT * FROM specimens WHERE id=$1 FOR UPDATE', [sid]);
      if (!old) throw new HttpError(404, 'Specimen not found');
      if (old.status !== 'rejected') throw new HttpError(409, 'Only rejected specimens can be recollected');
      const [dup] = await q.query('SELECT id FROM specimens WHERE replaces_id=$1', [sid]);
      if (dup) throw new HttpError(409, 'A replacement specimen already exists');
      const [s] = await q.query('INSERT INTO specimens (specimen_no, request_id, specimen_type, replaces_id) VALUES ($1,$2,$3,$4) RETURNING *', [await numbers.specimenNo(q), old.request_id, old.specimen_type, sid]);
      await q.query('INSERT INTO specimen_events (specimen_id,status,user_id,note) VALUES ($1,$2,$3,$4)', [s.id, 'awaiting_collection', req.user.id, `Recollection of ${old.specimen_no}`]);
      await q.query("UPDATE request_items SET specimen_id=$1, status='pending' WHERE specimen_id=$2 AND status='rejected'", [s.id, sid]);
      await audit(q, req, 'specimen.recollect', 'specimens', s.id, { replaces: old.specimen_no });
      await syncRequest(q, old.request_id);
      return s;
    });
    done(n.id); res.status(201).json(n);
  }));
  r.post('/:id/refer', can('specimens.manage'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    if (!req.body.lab_id) throw new HttpError(422, 'Choose a laboratory from the approved register');
    const labId = id(req.body.lab_id);
    const lab = await db.one('SELECT * FROM partner_labs WHERE id=$1', [labId]);
    if (!lab) throw new HttpError(422, 'Choose a laboratory from the approved register');
    if (!lab.active || lab.approval_status !== 'approved' || (lab.approval_expiry && String(lab.approval_expiry) < new Date().toISOString().slice(0, 10))) throw new HttpError(422, `${lab.name} is not currently approved (status, expiry or deactivated). Specimens can only be sent to an approved laboratory.`);
    const s = await db.tx(async (q) => {
      const s = await move(q, req, sid, ['collected', 'received', 'accepted', 'processing'], 'referred', ', external_lab=$4, sent_external_at=now(), external_lab_id=$5', [lab.name, lab.id], `Sent to ${lab.name}`);
      await q.query("UPDATE request_items SET status='referred' WHERE specimen_id=$1 AND status IN ('pending','in_progress')", [sid]);
      await syncRequest(q, s.request_id);
      return s;
    });
    done(sid); res.json(s);
  }));
  r.post('/:id/store', can('specimens.manage'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const [s] = await db.query('UPDATE specimens SET storage_location=$2, stored_at=now(), rev=rev+1 WHERE id=$1 AND disposed_at IS NULL RETURNING *', [sid, need(req.body.location, 'Storage location')]);
    if (!s) throw new HttpError(409, 'Specimen not found or already disposed');
    await db.query("INSERT INTO specimen_events (specimen_id,status,user_id,note) VALUES ($1,$2,$3,$4)", [sid, 'stored', req.user.id, req.body.location]);
    await audit(db, req, 'specimen.stored', 'specimens', sid, { location: req.body.location });
    done(sid); res.json(s);
  }));
  r.post('/:id/dispose', can('specimens.manage'), wrap(async (req, res) => {
    const sid = id(req.params.id);
    const [s] = await db.query("UPDATE specimens SET disposed_at=now(), disposed_by=$2, rev=rev+1 WHERE id=$1 AND disposed_at IS NULL AND status IN ('completed','rejected') RETURNING *", [sid, req.user.id]);
    if (!s) throw new HttpError(409, 'Only completed or rejected specimens that are not already disposed can be disposed');
    await db.query("INSERT INTO specimen_events (specimen_id,status,user_id,note) VALUES ($1,'disposed',$2,$3)", [sid, req.user.id, req.body.note || '']);
    await audit(db, req, 'specimen.disposed', 'specimens', sid);
    done(sid); res.json(s);
  }));
  return r;
};
