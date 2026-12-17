const express = require('express');
const { wrap, HttpError, need, id } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const clinical = require('../lib/clinical');
const workflow = require('../lib/workflow');
const settings = require('../lib/settings');
const inventory = require('../lib/inventory');
const { syncSpecimen, syncRequest } = require('../lib/domain');
const { emit } = require('../lib/events');
const reports = require('../services/reports');

const WORKABLE_ITEM = ['pending', 'in_progress', 'referred', 'approved']; // 'approved' only while an amendment set is open
const WORKABLE_SPECIMEN = ['accepted', 'processing', 'referred', 'completed'];

module.exports = (db) => {
  const r = express.Router();

  r.get('/worklist', can('results.view'), wrap(async (req, res) => {
    const tab = req.query.tab || 'queue';
    const params = [], w = [];
    let where;
    if (tab === 'review') where = `EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status='submitted')`;
    else if (tab === 'done') where = `ri.status='approved' AND NOT EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status IN ('draft','returned','submitted')) AND ri.approved_at > now() - interval '14 days'`;
    else where = `((ri.status IN ('pending','in_progress','referred') AND s.status IN ('accepted','processing','referred'))
        OR (ri.status='approved' AND EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status IN ('draft','returned'))))
        AND NOT EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status='submitted')`;
    w.push(where);
    if (req.query.mine === '1') { params.push(req.user.id); w.push(`ri.assigned_to=$${params.length}`); }
    if (req.query.category_id) { params.push(id(req.query.category_id)); w.push(`t.category_id=$${params.length}`); }
    if (req.query.q) { params.push(`%${String(req.query.q).toLowerCase()}%`); w.push(`(p.name_key LIKE $${params.length} OR lower(rq.request_no) LIKE $${params.length} OR lower(s.specimen_no) LIKE $${params.length})`); }
    res.json(await db.query(`SELECT ri.id, ri.status, ri.due_at, ri.assigned_to, au.full_name assigned_name, t.name test_name, t.code, c.name category, rq.request_no, rq.priority,
      p.patient_no, p.full_name patient_name, s.specimen_no, s.status specimen_status, ri.submitted_at, ri.approved_at,
      (ri.due_at < now() AND ri.status <> 'approved') overdue,
      EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status IN ('draft','returned')) has_draft,
      EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status='returned') was_returned,
      EXISTS (SELECT 1 FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status='submitted' AND rs.has_critical) has_critical,
      (SELECT version FROM result_sets rs WHERE rs.item_id=ri.id ORDER BY version DESC LIMIT 1) latest_version
      FROM request_items ri JOIN requests rq ON rq.id=ri.request_id JOIN patients p ON p.id=rq.patient_id JOIN tests t ON t.id=ri.test_id
      LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN specimens s ON s.id=ri.specimen_id LEFT JOIN users au ON au.id=ri.assigned_to
      WHERE ${w.join(' AND ')} ORDER BY (rq.priority='stat') DESC, (rq.priority='urgent') DESC, ri.due_at LIMIT 300`, params));
  }));

  async function detail(q, itemId) {
    const [it] = await q.query(`SELECT ri.*, t.code, t.name test_name, t.method, t.outsourced, t.external_lab test_external_lab, c.name category, rq.request_no, rq.clinical_notes, rq.priority, rq.created_at requested_at,
      p.id patient_id, p.patient_no, p.full_name patient_name, p.sex, p.dob, p.age_years, p.age_recorded_on,
      s.specimen_no, s.specimen_type, s.status specimen_status, s.collected_at, s.collected_by, cu.full_name collected_by_name, au.full_name assigned_name
      FROM request_items ri JOIN requests rq ON rq.id=ri.request_id JOIN patients p ON p.id=rq.patient_id JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id
      LEFT JOIN specimens s ON s.id=ri.specimen_id LEFT JOIN users cu ON cu.id=s.collected_by LEFT JOIN users au ON au.id=ri.assigned_to WHERE ri.id=$1`, [itemId]);
    if (!it) return null;
    it.age = clinical.ageText(it);
    const days = clinical.ageDays(it);
    const params = await q.query('SELECT * FROM test_parameters WHERE test_id=$1 AND active ORDER BY sort_order, id', [it.test_id]);
    const ranges = await q.query('SELECT * FROM reference_ranges WHERE parameter_id = ANY($1::int[])', [params.map((p) => p.id)]);
    it.parameters = params.map((p) => {
      const range = clinical.pickRange(ranges.filter((x) => x.parameter_id === p.id), it.sex === 'O' ? 'A' : it.sex, days);
      return { ...p, range, ref_display: clinical.refText(range, p) };
    });
    it.sets = await q.query(`SELECT rs.*, eu.full_name entered_by_name, su.full_name submitted_by_name, au.full_name approved_by_name FROM result_sets rs
      LEFT JOIN users eu ON eu.id=rs.entered_by LEFT JOIN users su ON su.id=rs.submitted_by LEFT JOIN users au ON au.id=rs.approved_by WHERE rs.item_id=$1 ORDER BY rs.version DESC`, [itemId]);
    const vals = await q.query('SELECT * FROM result_values WHERE set_id = ANY($1::int[]) ORDER BY id', [it.sets.map((s) => s.id)]);
    for (const s of it.sets) s.values = vals.filter((v) => v.set_id === s.id);
    it.open_set = it.sets.find((s) => ['draft', 'returned', 'submitted'].includes(s.status)) || null;
    it.released_set = it.sets.find((s) => s.status === 'approved') || null;
    return it;
  }
  r.get('/items/:id', can('results.view'), wrap(async (req, res) => {
    const it = await detail(db, id(req.params.id));
    if (!it) throw new HttpError(404, 'Investigation not found');
    res.json(it);
  }));

  const lockItem = async (q, itemId) => {
    const [it] = await q.query(`SELECT ri.*, t.outsourced FROM request_items ri JOIN tests t ON t.id=ri.test_id WHERE ri.id=$1 FOR UPDATE OF ri`, [itemId]);
    if (!it) throw new HttpError(404, 'Investigation not found');
    const [sp] = it.specimen_id ? await q.query('SELECT * FROM specimens WHERE id=$1', [it.specimen_id]) : [];
    return { it, sp };
  };
  const openSet = async (q, itemId) => (await q.query("SELECT * FROM result_sets WHERE item_id=$1 AND status IN ('draft','returned','submitted') ORDER BY version DESC LIMIT 1 FOR UPDATE", [itemId]))[0];
  const canEdit = (req, set) => req.user.perms.has('results.enter') || (set && set.amends_set_id && req.user.perms.has('results.amend'));

const mayEnter = (req, res, next) => (req.user.perms.has('results.enter') || req.user.perms.has('results.amend') ? next() : next(new HttpError(403, 'Permission denied (results.enter)')));
  // ---- save draft
  r.put('/items/:id', can('results.view'), mayEnter, wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const out = await db.tx(async (q) => {
      const { it, sp } = await lockItem(q, itemId);
      let set = await openSet(q, itemId);
      if (!canEdit(req, set)) throw new HttpError(403, 'Permission denied (results.enter)');
      if (!WORKABLE_ITEM.includes(it.status)) throw new HttpError(409, `This investigation is ${it.status.replace('_', ' ')} and cannot be edited`);
      if (it.status === 'approved' && !set) throw new HttpError(409, 'Results are approved. Use "Amend" to correct them (a reason is required).');
      if (!sp || !WORKABLE_SPECIMEN.includes(sp.status)) throw new HttpError(409, 'The specimen has not been accepted yet');
      if (set && set.status === 'submitted') throw new HttpError(409, 'Results are awaiting verification and are locked');
      if (!set || !set.amends_set_id) await workflow.assertCanEnter(q, req.user, sp);
      if (!(set && set.amends_set_id) && it.assigned_to && it.assigned_to !== req.user.id && !req.user.perms.has('results.reassign')) {
        const [a] = await q.query('SELECT full_name FROM users WHERE id=$1', [it.assigned_to]);
        throw new HttpError(409, `This investigation is assigned to ${a ? a.full_name : 'another user'}`, { code: 'assigned' });
      }
      if (set && req.body.rev !== undefined && req.body.rev !== set.rev) throw new HttpError(409, 'These results were changed at another workstation. Reload to see the latest.', { code: 'conflict' });
      if (!set) {
        const [{ v }] = await q.query('SELECT COALESCE(MAX(version),0)+1 v FROM result_sets WHERE item_id=$1', [itemId]);
        [set] = await q.query("INSERT INTO result_sets (item_id, version, status, entered_by) VALUES ($1,$2,'draft',$3) RETURNING *", [itemId, v, req.user.id]);
      }
      const d = await detail(q, itemId);
      const input = new Map((req.body.values || []).map((v) => [Number(v.parameter_id), v]));
      for (const pid of input.keys()) if (!d.parameters.some((p) => p.id === pid)) throw new HttpError(422, 'A submitted parameter does not belong to this test');
      await q.query('DELETE FROM result_values WHERE set_id=$1', [set.id]);
      let critical = false;
      for (const p of d.parameters) {
        const v = input.get(p.id);
        if (!v) continue;
        const ev = clinical.evaluate(p, v.value, p.range);
        if (!ev) continue;
        if (ev.flag === 'LL' || ev.flag === 'HH') critical = true;
        await q.query(`INSERT INTO result_values (set_id,parameter_id,parameter_name,unit,value,numeric_value,flag,ref_text,comment) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [set.id, p.id, p.name, p.unit, ev.value, ev.numeric_value, ev.flag, ev.ref_text || p.ref_display, v.comment || '']);
      }
      const [upd] = await q.query(`UPDATE result_sets SET comment=$2, interpretation=$3, has_critical=$4, rev=rev+1, entered_by=$5, status=CASE WHEN status='returned' THEN 'draft' ELSE status END
        WHERE id=$1 RETURNING rev`, [set.id, req.body.comment || '', req.body.interpretation || '', critical, req.user.id]);
      if (it.status !== 'approved') {
        await q.query("UPDATE request_items SET status = CASE WHEN status='referred' THEN 'referred' ELSE 'in_progress' END, started_at=COALESCE(started_at, now()), assigned_to=COALESCE(assigned_to,$2) WHERE id=$1", [itemId, req.user.id]);
        if (sp.status === 'accepted') await q.query("UPDATE specimens SET status='processing', rev=rev+1 WHERE id=$1", [sp.id]);
        await syncRequest(q, it.request_id);
      }
      await audit(q, req, 'result.draft_saved', 'request_items', itemId, { set: set.id, version: set.version, rev: upd.rev });
      return detail(q, itemId);
    });
    emit('updated', 'result', itemId);
    res.json(out);
  }));

  // ---- submit for verification
  r.post('/items/:id/submit', can('results.view'), mayEnter, wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const out = await db.tx(async (q) => {
      const { it, sp } = await lockItem(q, itemId);
      const set = await openSet(q, itemId);
      if (!set || !['draft', 'returned'].includes(set.status)) throw new HttpError(409, 'There are no saved results to submit');
      if (!canEdit(req, set)) throw new HttpError(403, 'Permission denied (results.enter)');
      if (req.body.rev !== undefined && req.body.rev !== set.rev) throw new HttpError(409, 'These results were changed at another workstation. Reload to see the latest.', { code: 'conflict' });
      if (!set.amends_set_id) await workflow.assertCanEnter(q, req.user, sp);
      const d = await detail(q, itemId);
      const have = new Set(d.sets.find((s) => s.id === set.id).values.map((v) => v.parameter_id));
      if (!have.size) throw new HttpError(422, 'Enter at least one result before submitting');
      const missing = d.parameters.filter((p) => !have.has(p.id)).map((p) => p.name);
      if (missing.length && !req.body.allow_incomplete) throw new HttpError(422, `Missing results: ${missing.join(', ')}`, { code: 'incomplete', missing });
      await q.query("UPDATE result_sets SET status='submitted', submitted_by=$2, submitted_at=now(), rev=rev+1 WHERE id=$1", [set.id, req.user.id]);
      if (it.status !== 'approved') await q.query("UPDATE request_items SET status = CASE WHEN status='referred' THEN 'referred' ELSE 'submitted' END, submitted_at=now() WHERE id=$1", [itemId]);
      await audit(q, req, 'result.submitted', 'request_items', itemId, { version: set.version, critical: set.has_critical });
      return detail(q, itemId);
    });
    emit('updated', 'result', itemId);
    if (out.open_set && out.open_set.has_critical) emit('critical', 'result', itemId);
    res.json(out);
  }));

  // ---- return for correction
  r.post('/items/:id/return', can('results.approve'), wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const reason = need(req.body.reason, 'Reason for return');
    const out = await db.tx(async (q) => {
      const { it } = await lockItem(q, itemId);
      const set = await openSet(q, itemId);
      if (!set || set.status !== 'submitted') throw new HttpError(409, 'Nothing is awaiting verification');
      await q.query("UPDATE result_sets SET status='returned', return_reason=$2, rev=rev+1 WHERE id=$1", [set.id, reason]);
      if (it.status !== 'approved') await q.query("UPDATE request_items SET status = CASE WHEN status='referred' THEN 'referred' ELSE 'in_progress' END WHERE id=$1", [itemId]);
      await audit(q, req, 'result.returned', 'request_items', itemId, { version: set.version, reason });
      return detail(q, itemId);
    });
    emit('updated', 'result', itemId);
    res.json(out);
  }));

  // ---- approve & release
  r.post('/items/:id/approve', can('results.approve'), wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const { out, requestId, autoReport } = await db.tx(async (q) => {
      const { it, sp } = await lockItem(q, itemId);
      const set = await openSet(q, itemId);
      if (!set || set.status !== 'submitted') throw new HttpError(409, 'Nothing is awaiting verification');
      if (req.body.rev !== undefined && req.body.rev !== set.rev) throw new HttpError(409, 'These results changed since you opened them. Reload and review again.', { code: 'conflict' });
      await workflow.assertCanApprove(q, req.user, set, sp);
      const wasApproved = it.status === 'approved';
      await q.query("UPDATE result_sets SET status='superseded' WHERE item_id=$1 AND status='approved'", [itemId]);
      await q.query("UPDATE result_sets SET status='approved', approved_by=$2, approved_at=now(), rev=rev+1 WHERE id=$1", [set.id, req.user.id]);
      await q.query("UPDATE request_items SET status='approved', approved_at=now() WHERE id=$1", [itemId]);
      await syncSpecimen(q, it.specimen_id);
      const reqStatus = await syncRequest(q, it.request_id);
      if (!wasApproved) await inventory.onApproved(q, db, itemId, it.test_id, req.user.id, await settings.get(q, 'inventory.auto_consume'));
      await audit(q, req, wasApproved ? 'result.amendment_approved' : 'result.approved', 'request_items', itemId, { version: set.version, reason: set.amendment_reason || undefined });
      return { out: await detail(q, itemId), requestId: it.request_id, autoReport: wasApproved || reqStatus === 'completed' };
    });
    let report = null;
    if (autoReport) report = await reports.generate(db, req, requestId, { auto: true });
    emit('updated', 'result', itemId); emit('approved', 'result', itemId);
    res.json({ ...out, report });
  }));

  // ---- amend an approved result (new version, reason mandatory, history preserved)
  r.post('/items/:id/amend', can('results.amend'), wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const reason = need(req.body.reason, 'Reason for amendment');
    const out = await db.tx(async (q) => {
      const { it } = await lockItem(q, itemId);
      if (it.status !== 'approved') throw new HttpError(409, 'Only approved results can be amended');
      if (await openSet(q, itemId)) throw new HttpError(409, 'An amendment is already in progress');
      const [cur] = await q.query("SELECT * FROM result_sets WHERE item_id=$1 AND status='approved'", [itemId]);
      const [{ v }] = await q.query('SELECT MAX(version)+1 v FROM result_sets WHERE item_id=$1', [itemId]);
      const [n] = await q.query("INSERT INTO result_sets (item_id,version,status,comment,interpretation,amends_set_id,amendment_reason,entered_by) VALUES ($1,$2,'draft',$3,$4,$5,$6,$7) RETURNING id",
        [itemId, v, cur.comment, cur.interpretation, cur.id, reason, req.user.id]);
      await q.query(`INSERT INTO result_values (set_id,parameter_id,parameter_name,unit,value,numeric_value,flag,ref_text,comment)
        SELECT $1,parameter_id,parameter_name,unit,value,numeric_value,flag,ref_text,comment FROM result_values WHERE set_id=$2`, [n.id, cur.id]);
      await audit(q, req, 'result.amendment_started', 'request_items', itemId, { from_version: cur.version, to_version: v, reason });
      return detail(q, itemId);
    });
    emit('updated', 'result', itemId);
    res.status(201).json(out);
  }));

  r.post('/items/:id/assign', can('results.reassign'), wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const uid = req.body.user_id ? id(req.body.user_id) : null;
    if (uid) {
      const ok = await db.one(`SELECT 1 x FROM users u JOIN role_permissions rp ON rp.role_id=u.role_id AND rp.permission='results.enter' WHERE u.id=$1 AND u.active`, [uid]);
      if (!ok) throw new HttpError(422, 'That user cannot enter results');
    }
    const [row] = await db.query("UPDATE request_items SET assigned_to=$2 WHERE id=$1 AND status <> 'cancelled' RETURNING id", [itemId, uid]);
    if (!row) throw new HttpError(404, 'Investigation not found');
    await audit(db, req, 'result.assigned', 'request_items', itemId, { user_id: uid });
    emit('updated', 'result', itemId);
    res.json({ ok: true });
  }));

  // claim: a scientist takes an unassigned item (race-safe)
  r.post('/items/:id/claim', can('results.enter'), wrap(async (req, res) => {
    const itemId = id(req.params.id);
    const [row] = await db.query("UPDATE request_items SET assigned_to=$2 WHERE id=$1 AND (assigned_to IS NULL OR assigned_to=$2) RETURNING id", [itemId, req.user.id]);
    if (!row) throw new HttpError(409, 'Already taken by another user', { code: 'assigned' });
    emit('updated', 'result', itemId);
    res.json({ ok: true });
  }));
  return r;
};
