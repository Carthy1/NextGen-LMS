const express = require('express');
const { wrap, HttpError, need, oneOf, id, bad, num } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const settings = require('../lib/settings');
const { ageText } = require('../lib/clinical');
const { emit } = require('../lib/events');

const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const phoneKey = (s) => String(s || '').replace(/\D/g, '').replace(/^(233|0)/, '');

function clean(b, partial) {
  const o = {};
  const f = (k, req, label) => { if (b[k] !== undefined || !partial) o[k] = req ? need(b[k], label) : (b[k] ?? '').toString().trim(); };
  f('full_name', true, 'Full name');
  if (b.sex !== undefined || !partial) o.sex = oneOf(b.sex, ['M', 'F', 'O'], 'Sex');
  for (const k of ['phone', 'address', 'emergency_name', 'emergency_phone', 'referring_doctor', 'referring_facility', 'corporate_ref']) f(k, false);
  if (b.dob !== undefined || b.age_years !== undefined || !partial) {
    if (b.dob) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.dob) || new Date(b.dob) > new Date()) throw bad('Date of birth is invalid or in the future');
      o.dob = b.dob; o.age_years = null;
    } else if (b.age_years !== undefined && b.age_years !== '' && b.age_years !== null) {
      o.age_years = num(b.age_years, 'Age', { min: 0, max: 130, int: true }); o.dob = null;
    } else throw bad('Provide a date of birth or an age');
  }
  if (b.corporate_id !== undefined) o.corporate_id = b.corporate_id ? id(b.corporate_id) : null;
  return o;
}

module.exports = (db) => {
  const r = express.Router();

  r.get('/', can('patients.view'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const lim = Math.min(Number(req.query.limit) || 50, 200), off = Number(req.query.offset) || 0;
    const params = [];
    let where = 'TRUE';
    if (q) {
      const esc = (x) => x.split('\\').join('\\\\').split('%').join('\\%').split('_').join('\\_'); // neutralise LIKE wildcards
      const conds = [];
      params.push(`%${esc(q.toUpperCase())}%`); conds.push(`upper(p.patient_no) LIKE $${params.length}`);
      if (nameKey(q)) { params.push(`%${nameKey(q)}%`); conds.push(`p.name_key LIKE $${params.length}`); }
      if (phoneKey(q).length >= 3) { params.push(`%${phoneKey(q)}%`); conds.push(`p.phone_key LIKE $${params.length}`); }
      where = `(${conds.join(' OR ')})`;
    }
    const rows = await db.query(`SELECT p.id, p.patient_no, p.full_name, p.sex, p.dob, p.age_years, p.age_recorded_on, p.phone, p.registered_at, p.corporate_id, c.name corporate_name,
      (SELECT COALESCE(SUM(balance),0) FROM invoices WHERE patient_id=p.id) balance
      FROM patients p LEFT JOIN corporate_clients c ON c.id=p.corporate_id WHERE ${where} AND p.active ORDER BY p.registered_at DESC, p.id DESC LIMIT ${lim} OFFSET ${off}`, params);
    res.json(rows.map((p) => ({ ...p, age: ageText(p) })));
  }));

  r.post('/', can('patients.create'), wrap(async (req, res) => {
    const o = clean(req.body, false);
    const nk = nameKey(o.full_name), pk = phoneKey(o.phone);
    if (!req.body.force) {
      const dups = await db.query(`SELECT id, patient_no, full_name, dob, age_years, sex, phone FROM patients WHERE active AND (
        (name_key = $1 AND ($2::date IS NOT NULL AND dob = $2::date)) OR
        (name_key = $1 AND $3 <> '' AND phone_key = $3) OR
        ($3 <> '' AND phone_key = $3 AND split_part(name_key,' ',1) = split_part($1,' ',1))) LIMIT 5`, [nk, o.dob || null, pk]);
      if (dups.length) throw new HttpError(409, 'Possible duplicate patient found', { code: 'duplicate', duplicates: dups });
    }
    const prefix = await settings.get(db, 'patient.no_prefix');
    const p = await db.tx(async (q) => {
      const no = await numbers.patientNo(q, prefix);
      const [row] = await q.query(`INSERT INTO patients (patient_no, full_name, name_key, dob, age_years, age_recorded_on, sex, phone, phone_key, address, emergency_name, emergency_phone,
        referring_doctor, referring_facility, corporate_id, corporate_ref, registered_by) VALUES ($1,$2,$3,$4,$5,CASE WHEN $5::int IS NULL THEN NULL ELSE CURRENT_DATE END,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [no, o.full_name, nk, o.dob || null, o.age_years ?? null, o.sex, o.phone, pk, o.address, o.emergency_name, o.emergency_phone, o.referring_doctor, o.referring_facility,
          o.corporate_id || null, o.corporate_ref, req.user.id]);
      await audit(q, req, 'patient.created', 'patients', row.id, { patient_no: no });
      return row;
    });
    emit('created', 'patient', p.id);
    res.status(201).json(p);
  }));

  r.get('/:id', can('patients.view'), wrap(async (req, res) => {
    const pid = id(req.params.id);
    const p = await db.one(`SELECT p.*, c.name corporate_name FROM patients p LEFT JOIN corporate_clients c ON c.id=p.corporate_id WHERE p.id=$1`, [pid]);
    if (!p) throw new HttpError(404, 'Patient not found');
    await audit(db, req, 'patient.viewed', 'patients', pid);
    const visits = await db.query(`SELECT r.id, r.request_no, r.status, r.priority, r.created_at, i.invoice_no, i.total, i.paid, i.balance, i.status invoice_status
      FROM requests r LEFT JOIN invoices i ON i.request_id=r.id WHERE r.patient_id=$1 ORDER BY r.created_at DESC`, [pid]);
    const items = await db.query(`SELECT ri.id, ri.request_id, r.request_no, t.name test_name, t.code, ri.status, ri.approved_at, r.created_at
      FROM request_items ri JOIN requests r ON r.id=ri.request_id JOIN tests t ON t.id=ri.test_id WHERE r.patient_id=$1 ORDER BY r.created_at DESC, ri.id`, [pid]);
    const reports = await db.query(`SELECT rp.id, rp.report_no, rp.version, rp.superseded, rp.created_at, r.request_no FROM reports rp JOIN requests r ON r.id=rp.request_id
      WHERE r.patient_id=$1 ORDER BY rp.created_at DESC`, [pid]);
    const pendingStatuses = ['pending', 'in_progress', 'submitted', 'referred', 'rejected'];
    res.json({ patient: { ...p, age: ageText(p) }, visits, pending: items.filter((i) => pendingStatuses.includes(i.status)), completed: items.filter((i) => i.status === 'approved'),
      investigations: items, reports, outstanding_balance: visits.reduce((s, v) => s + (v.balance || 0), 0) });
  }));

  // Merge a duplicate (:id) into the correct record (into_id). All visits/invoices move; the duplicate is deactivated, never deleted.
  r.post('/:id/merge', can('patients.merge'), wrap(async (req, res) => {
    const from = id(req.params.id), to = id(req.body.into_id);
    if (from === to) throw bad('Choose a different patient to merge into');
    const out = await db.tx(async (q) => {
      const [a] = await q.query('SELECT * FROM patients WHERE id=$1 AND active FOR UPDATE', [from]);
      const [b] = await q.query('SELECT * FROM patients WHERE id=$1 AND active FOR UPDATE', [to]);
      if (!a || !b) throw new HttpError(404, 'Both patients must exist and be active');
      const r1 = await q.query('UPDATE requests SET patient_id=$2 WHERE patient_id=$1 RETURNING id', [from, to]);
      await q.query('UPDATE invoices SET patient_id=$2 WHERE patient_id=$1', [from, to]);
      await q.query("UPDATE patients SET active=false, name_key='merged', phone_key='', rev=rev+1, address=address || ' [merged into ' || $2 || ']' WHERE id=$1", [from, b.patient_no]);
      await audit(q, req, 'patient.merged', 'patients', to, { from: a.patient_no, into: b.patient_no, requests_moved: r1.length });
      return b;
    });
    emit('updated', 'patient', to);
    res.json({ ok: true, patient_id: out.id });
  }));

  r.put('/:id', can('patients.update'), wrap(async (req, res) => {
    const pid = id(req.params.id);
    const old = await db.one('SELECT * FROM patients WHERE id=$1', [pid]);
    if (!old) throw new HttpError(404, 'Patient not found');
    if (req.body.rev !== undefined && req.body.rev !== old.rev) throw new HttpError(409, 'This record was changed by another user. Reload and try again.', { code: 'conflict' });
    const o = clean(req.body, true);
    const n = { ...old, ...o };
    const [row] = await db.query(`UPDATE patients SET full_name=$2, name_key=$3, dob=$4, age_years=$5, age_recorded_on=CASE WHEN $5::int IS NULL THEN NULL WHEN $5::int IS DISTINCT FROM $13::int THEN CURRENT_DATE ELSE age_recorded_on END,
      sex=$6, phone=$7, phone_key=$8, address=$9, emergency_name=$10, emergency_phone=$11, referring_doctor=$12, referring_facility=$14, corporate_id=$15, corporate_ref=$16, rev=rev+1
      WHERE id=$1 AND rev=$17 RETURNING *`,
      [pid, n.full_name, nameKey(n.full_name), n.dob || null, n.age_years ?? null, n.sex, n.phone, phoneKey(n.phone), n.address, n.emergency_name, n.emergency_phone, n.referring_doctor,
        old.age_years, n.referring_facility, n.corporate_id || null, n.corporate_ref, old.rev]);
    if (!row) throw new HttpError(409, 'This record was changed by another user. Reload and try again.', { code: 'conflict' });
    const changes = {};
    for (const k of Object.keys(o)) if (String(old[k] ?? '') !== String(row[k] ?? '')) changes[k] = { from: old[k], to: row[k] };
    await audit(db, req, 'patient.updated', 'patients', pid, changes);
    emit('updated', 'patient', pid);
    res.json(row);
  }));
  return r;
};

module.exports.corporates = (db) => {
  const r = express.Router();
  r.get('/', can('patients.view'), wrap(async (req, res) => res.json(await db.query(`SELECT c.*, COALESCE((SELECT SUM(balance) FROM invoices WHERE corporate_id=c.id),0) balance FROM corporate_clients c ORDER BY name`))));
  const body = (b) => ({ name: need(b.name, 'Name'), contact: b.contact || '', phone: b.phone || '', email: b.email || '',
    discount_pct: num(b.discount_pct ?? 0, 'Discount %', { min: 0, max: 100 }), credit_limit: num(b.credit_limit ?? 0, 'Credit limit', { min: 0 }), active: b.active !== false });
  r.post('/', can('catalogue.manage'), wrap(async (req, res) => {
    const o = body(req.body);
    const [row] = await db.query('INSERT INTO corporate_clients (name,contact,phone,email,discount_pct,credit_limit,active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', Object.values(o))
      .catch((e) => { throw /unique/i.test(e.message) ? new HttpError(409, 'A corporate client with this name exists') : e; });
    await audit(db, req, 'corporate.created', 'corporate_clients', row.id, o);
    res.status(201).json(row);
  }));
  r.put('/:id', can('catalogue.manage'), wrap(async (req, res) => {
    const o = body(req.body); const cid = id(req.params.id);
    await db.query('UPDATE corporate_clients SET name=$2,contact=$3,phone=$4,email=$5,discount_pct=$6,credit_limit=$7,active=$8 WHERE id=$1', [cid, ...Object.values(o)]);
    await audit(db, req, 'corporate.updated', 'corporate_clients', cid, o);
    res.json({ ok: true });
  }));
  return r;
};
