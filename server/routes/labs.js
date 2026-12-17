const express = require('express');
const { wrap, HttpError, need, id, oneOf } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');

const STATUSES = ['approved', 'pending', 'suspended', 'revoked'];
const today = () => new Date().toISOString().slice(0, 10);
const date = (v, name) => { if (v === undefined || v === null || v === '') return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || isNaN(Date.parse(v))) throw new HttpError(422, `${name} must be a valid date`); return String(v); };
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());

function body(b) {
  const o = {
    name: need(b.name, 'Laboratory name'), license_no: text(b.license_no), regulator: text(b.regulator), lab_type: text(b.lab_type), accreditation: text(b.accreditation),
    region: text(b.region), town: text(b.town), address: text(b.address), phone: text(b.phone), email: text(b.email), specialties: text(b.specialties),
    approval_status: oneOf(text(b.approval_status) || 'approved', STATUSES, 'Approval status'), approved_on: date(b.approved_on, 'Approval date'), approval_expiry: date(b.approval_expiry, 'Approval expiry'),
    notes: text(b.notes), active: b.active !== false && b.active !== 'false',
  };
  if (o.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) throw new HttpError(422, 'Email address is not valid');
  if (o.approved_on && o.approval_expiry && o.approval_expiry < o.approved_on) throw new HttpError(422, 'Approval expiry cannot be before the approval date');
  return o;
}
const COLS = ['name', 'license_no', 'regulator', 'lab_type', 'accreditation', 'region', 'town', 'address', 'phone', 'email', 'specialties', 'approval_status', 'approved_on', 'approval_expiry', 'notes', 'active'];
// "usable" = active, status approved and not past its expiry date; computed at read time so nothing goes stale
const SELECT = `SELECT l.*, (l.active AND l.approval_status='approved' AND (l.approval_expiry IS NULL OR l.approval_expiry >= CURRENT_DATE)) AS usable,
  (l.approval_expiry IS NOT NULL AND l.approval_expiry < CURRENT_DATE) AS expired,
  (SELECT count(*)::int FROM specimens s WHERE s.external_lab_id = l.id) AS specimens_sent FROM partner_labs l`;

module.exports = (db) => {
  const r = express.Router();
  const view = (req, res, next) => (req.user.perms.has('labs.view') || req.user.perms.has('labs.manage') || req.user.perms.has('specimens.manage') ? next() : next(new HttpError(403, 'Permission denied (labs.view)')));

  r.get('/', view, wrap(async (req, res) => {
    const w = ['TRUE'], p = [];
    if (req.query.q) { p.push(`%${String(req.query.q).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`); w.push(`(lower(l.name) LIKE $${p.length} OR lower(l.license_no) LIKE $${p.length} OR lower(l.town) LIKE $${p.length} OR lower(l.specialties) LIKE $${p.length})`); }
    if (req.query.region) { p.push(req.query.region); w.push(`l.region = $${p.length}`); }
    if (req.query.status === 'usable') w.push("(l.active AND l.approval_status='approved' AND (l.approval_expiry IS NULL OR l.approval_expiry >= CURRENT_DATE))");
    else if (req.query.status === 'expired') w.push('(l.approval_expiry IS NOT NULL AND l.approval_expiry < CURRENT_DATE)');
    else if (STATUSES.includes(req.query.status)) { p.push(req.query.status); w.push(`l.approval_status = $${p.length}`); }
    // users who may only choose a lab for a referral (no labs.view) get just the usable ones
    if (!req.user.perms.has('labs.view') && !req.user.perms.has('labs.manage')) w.push("(l.active AND l.approval_status='approved' AND (l.approval_expiry IS NULL OR l.approval_expiry >= CURRENT_DATE))");
    res.json(await db.query(`${SELECT} WHERE ${w.join(' AND ')} ORDER BY l.active DESC, l.name`, p));
  }));

  r.post('/', can('labs.manage'), wrap(async (req, res) => {
    const o = body(req.body);
    const [row] = await db.query(`INSERT INTO partner_labs (${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(',')}, $${COLS.length + 1}) RETURNING id`, [...COLS.map((c) => o[c]), req.user.id])
      .catch((e) => { throw e.code === '23505' ? new HttpError(409, 'A laboratory with this name and town is already registered') : e; });
    await audit(db, req, 'lab.created', 'partner_labs', row.id, o);
    res.status(201).json(await db.one(`${SELECT} WHERE l.id=$1`, [row.id]));
  }));

  r.put('/:id', can('labs.manage'), wrap(async (req, res) => {
    const lid = id(req.params.id), o = body(req.body);
    const rows = await db.query(`UPDATE partner_labs SET ${COLS.map((c, i) => `${c}=$${i + 2}`).join(',')}, updated_at=now(), rev=rev+1 WHERE id=$1 RETURNING id`, [lid, ...COLS.map((c) => o[c])])
      .catch((e) => { throw e.code === '23505' ? new HttpError(409, 'A laboratory with this name and town is already registered') : e; });
    if (!rows.length) throw new HttpError(404, 'Laboratory not found');
    await audit(db, req, 'lab.updated', 'partner_labs', lid, o);
    res.json(await db.one(`${SELECT} WHERE l.id=$1`, [lid]));
  }));

  // Bulk add from a spreadsheet/CSV the administrator prepares from the regulator's published list. Existing name+town are updated, new ones added.
  r.post('/import', can('labs.manage'), wrap(async (req, res) => {
    const rows = Array.isArray(req.body.rows) ? req.body.rows : null;
    if (!rows || !rows.length) throw new HttpError(422, 'No rows to import');
    if (rows.length > 2000) throw new HttpError(422, 'Import at most 2000 laboratories at a time');
    const errors = []; const valid = [];
    rows.forEach((raw, i) => { try { valid.push(body(raw)); } catch (e) { errors.push({ row: i + 2, error: e.message }); } });
    if (errors.length) throw Object.assign(new HttpError(422, `${errors.length} row(s) are invalid - nothing was imported`), { details: errors.slice(0, 25) });
    let added = 0, updated = 0;
    await db.tx(async (q) => {
      for (const o of valid) {
        const ex = await q.query('SELECT id FROM partner_labs WHERE lower(name)=lower($1) AND lower(town)=lower($2)', [o.name, o.town]);
        if (ex.length) { await q.query(`UPDATE partner_labs SET ${COLS.map((c, i) => `${c}=$${i + 2}`).join(',')}, updated_at=now(), rev=rev+1 WHERE id=$1`, [ex[0].id, ...COLS.map((c) => o[c])]); updated++; }
        else { await q.query(`INSERT INTO partner_labs (${COLS.join(',')}, created_by) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(',')}, $${COLS.length + 1})`, [...COLS.map((c) => o[c]), req.user.id]); added++; }
      }
      await audit(q, req, 'lab.imported', 'partner_labs', null, { added, updated });
    });
    res.json({ added, updated });
  }));
  return r;
};
