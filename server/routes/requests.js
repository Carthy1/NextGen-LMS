const express = require('express');
const { wrap, HttpError, need, oneOf, id, bad, num, money } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const billing = require('../lib/billing');
const { emit } = require('../lib/events');
const { syncRequest } = require('../lib/domain');

async function loadRequest(q, rid) {
  const [r] = await q.query(`SELECT r.*, p.patient_no, p.full_name patient_name, p.sex, p.dob, p.age_years, p.phone, u.full_name created_by_name
    FROM requests r JOIN patients p ON p.id=r.patient_id LEFT JOIN users u ON u.id=r.created_by WHERE r.id=$1`, [rid]);
  if (!r) return null;
  r.items = await q.query(`SELECT ri.*, t.code, t.name test_name, t.outsourced, c.name category, s.specimen_no, s.status specimen_status, s.specimen_type, au.full_name assigned_name
    FROM request_items ri JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN specimens s ON s.id=ri.specimen_id
    LEFT JOIN users au ON au.id=ri.assigned_to WHERE ri.request_id=$1 ORDER BY ri.id`, [rid]);
  r.specimens = await q.query('SELECT * FROM specimens WHERE request_id=$1 ORDER BY id', [rid]);
  [r.invoice] = await q.query('SELECT * FROM invoices WHERE request_id=$1', [rid]);
  r.payments = r.invoice ? await q.query('SELECT id, receipt_no, kind, amount, method, ts FROM payments WHERE invoice_id=$1 ORDER BY id', [r.invoice.id]) : [];
  r.reports = await q.query('SELECT id, report_no, version, superseded, created_at FROM reports WHERE request_id=$1 ORDER BY version DESC', [rid]);
  return r;
}

module.exports = (db) => {
  const r = express.Router();

  r.post('/', can('requests.create'), wrap(async (req, res) => {
    const b = req.body;
    const patientId = id(b.patient_id);
    const testIds = [...new Set((b.test_ids || []).map(Number))], packageIds = [...new Set((b.package_ids || []).map(Number))];
    if (!testIds.length && !packageIds.length) throw bad('Select at least one investigation or package');
    const priority = oneOf(b.priority || 'routine', ['routine', 'urgent', 'stat'], 'Priority');
    if (b.deposit && !req.user.perms.has('billing.payment')) throw new HttpError(403, 'Permission denied (billing.payment): you may not record payments');

    const rid = await db.tx(async (q) => {
      const [p] = await q.query('SELECT * FROM patients WHERE id=$1 AND active', [patientId]);
      if (!p) throw new HttpError(404, 'Patient not found');
      const [corp] = p.corporate_id ? await q.query('SELECT * FROM corporate_clients WHERE id=$1 AND active', [p.corporate_id]) : [];
      const cprices = corp ? Object.fromEntries((await q.query('SELECT test_id, price FROM corporate_prices WHERE corporate_id=$1', [corp.id])).map((x) => [x.test_id, x.price])) : {};
      const disc = corp ? corp.discount_pct : 0;
      const priceOf = (t) => money(cprices[t.id] ?? t.price * (1 - disc / 100));

      const tests = testIds.length ? await q.query('SELECT * FROM tests WHERE id = ANY($1::int[]) AND active', [testIds]) : [];
      if (tests.length !== testIds.length) throw bad('One or more selected tests are unavailable');
      const pkgs = packageIds.length ? await q.query('SELECT * FROM packages WHERE id = ANY($1::int[]) AND active', [packageIds]) : [];
      if (pkgs.length !== packageIds.length) throw bad('One or more selected packages are unavailable');

      const lines = [], itemDefs = new Map(); // test_id -> {test, package_id, price}
      for (const pk of pkgs) {
        const members = await q.query('SELECT t.* FROM package_tests pt JOIN tests t ON t.id=pt.test_id WHERE pt.package_id=$1 AND t.active', [pk.id]);
        const price = money(pk.price * (1 - disc / 100));
        lines.push({ description: `${pk.name} (package)`, package_id: pk.id, unit_price: price, test_id: null });
        for (const t of members) if (!itemDefs.has(t.id)) itemDefs.set(t.id, { t, package_id: pk.id, price: 0 });
      }
      for (const t of tests) {
        if (itemDefs.has(t.id)) continue; // already covered by a selected package
        lines.push({ description: t.name, test_id: t.id, unit_price: priceOf(t) });
        itemDefs.set(t.id, { t, package_id: null, price: priceOf(t) });
      }

      const reqNo = await numbers.requestNo(q);
      const [rq] = await q.query(`INSERT INTO requests (request_no, patient_id, corporate_id, priority, referring_doctor, referring_facility, clinical_notes, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [reqNo, p.id, p.corporate_id, priority, b.referring_doctor ?? p.referring_doctor, b.referring_facility ?? p.referring_facility, b.clinical_notes || '', req.user.id]);

      const specBy = new Map();
      for (const { t } of itemDefs.values()) {
        const type = t.specimen_type || 'Not specified';
        if (!specBy.has(type)) {
          const [s] = await q.query('INSERT INTO specimens (specimen_no, request_id, specimen_type) VALUES ($1,$2,$3) RETURNING id', [await numbers.specimenNo(q), rq.id, type]);
          await q.query("INSERT INTO specimen_events (specimen_id,status,user_id) VALUES ($1,'awaiting_collection',$2)", [s.id, req.user.id]);
          specBy.set(type, s.id);
        }
      }
      for (const { t, package_id, price } of itemDefs.values()) {
        await q.query(`INSERT INTO request_items (request_id,test_id,package_id,specimen_id,price,due_at) VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' hours')::interval)`,
          [rq.id, t.id, package_id, specBy.get(t.specimen_type || 'Not specified'), price, String(t.tat_hours)]);
      }
      const [inv] = await q.query('INSERT INTO invoices (invoice_no, request_id, patient_id, corporate_id, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [await numbers.invoiceNo(q), rq.id, p.id, p.corporate_id, req.user.id]);
      for (const l of lines) await q.query('INSERT INTO invoice_lines (invoice_id, description, test_id, package_id, qty, unit_price, amount) VALUES ($1,$2,$3,$4,1,$5,$5)', [inv.id, l.description, l.test_id || null, l.package_id || null, l.unit_price]);
      await billing.recalc(q, inv.id);
      if (b.deposit && Number(b.deposit.amount) > 0) {
        const pay = await billing.addPayment(db, q, { invoiceId: inv.id, amount: Number(b.deposit.amount), method: b.deposit.method, reference: b.deposit.reference, userId: req.user.id });
        await audit(q, req, 'payment.recorded', 'payments', pay.id, { receipt: pay.receipt_no, amount: pay.amount, at: 'request' });
      }
      await audit(q, req, 'request.created', 'requests', rq.id, { request_no: reqNo, items: itemDefs.size });
      return rq.id;
    });
    emit('created', 'request', rid);
    res.status(201).json(await loadRequest(db, rid));
  }));

  r.get('/', can('requests.view'), wrap(async (req, res) => {
    const params = [], w = ['TRUE'];
    const add = (sql, v) => { params.push(v); w.push(sql.replaceAll('?',`$${params.length}`)); };
    if (req.query.status) add('r.status = ?', req.query.status);
    if (req.query.patient_id) add('r.patient_id = ?', id(req.query.patient_id));
    if (req.query.from) add('r.created_at >= ?::date', req.query.from);
    if (req.query.to) add("r.created_at < (?::date + 1)", req.query.to);
    if (req.query.q) add("(upper(r.request_no) LIKE upper(?) OR p.name_key LIKE lower(?) OR upper(p.patient_no) LIKE upper(?))", `%${req.query.q}%`);
    const lim = Math.min(Number(req.query.limit) || 100, 500);
    res.json(await db.query(`SELECT r.id, r.request_no, r.status, r.priority, r.created_at, p.patient_no, p.full_name patient_name,
      (SELECT count(*)::int FROM request_items WHERE request_id=r.id) item_count, (SELECT count(*)::int FROM request_items WHERE request_id=r.id AND status='approved') approved_count,
      i.invoice_no, i.total, i.balance, i.status invoice_status FROM requests r JOIN patients p ON p.id=r.patient_id LEFT JOIN invoices i ON i.request_id=r.id
      WHERE ${w.join(' AND ')} ORDER BY r.created_at DESC LIMIT ${lim}`, params));
  }));

  // Cancel one investigation (before any result is approved). Reduces the invoice by what was charged; refunds are a separate, explicit step.
  r.post('/:id/items/:itemId/cancel', can('requests.cancel'), wrap(async (req, res) => {
    const rid = id(req.params.id), iid = id(req.params.itemId), reason = need(req.body.reason, 'Reason for cancellation');
    await db.tx(async (q) => {
      const [it] = await q.query('SELECT ri.*, t.name FROM request_items ri JOIN tests t ON t.id=ri.test_id WHERE ri.id=$1 AND ri.request_id=$2 FOR UPDATE OF ri', [iid, rid]);
      if (!it) throw new HttpError(404, 'Investigation not found');
      const [done] = await q.query("SELECT 1 x FROM result_sets WHERE item_id=$1 AND status IN ('approved','superseded','submitted')", [iid]);
      if (it.status === 'cancelled') throw new HttpError(409, 'Already cancelled');
      if (it.status === 'approved' || it.status === 'submitted' || done) throw new HttpError(409, 'Results already exist for this investigation. Amend or return them instead of cancelling.');
      await q.query("UPDATE request_items SET status='cancelled' WHERE id=$1", [iid]);
      await q.query("UPDATE result_sets SET status='superseded' WHERE item_id=$1 AND status IN ('draft','returned')", [iid]);
      const [inv] = await q.query('SELECT id FROM invoices WHERE request_id=$1 FOR UPDATE', [rid]);
      if (it.price > 0) {
        await q.query("INSERT INTO invoice_adjustments (invoice_id, kind, amount, reason, user_id) VALUES ($1,'adjustment',$2,$3,$4)", [inv.id, -it.price, `Cancelled: ${it.name} - ${reason}`, req.user.id]);
        await billing.recalc(q, inv.id);
      }
      await syncRequest(q, rid);
      await audit(q, req, 'request.item_cancelled', 'request_items', iid, { reason, credited: it.price });
    });
    emit('updated', 'request', rid);
    res.json(await loadRequest(db, rid));
  }));

  r.get('/:id', can('requests.view'), wrap(async (req, res) => {
    const r2 = await loadRequest(db, id(req.params.id));
    if (!r2) throw new HttpError(404, 'Request not found');
    res.json(r2);
  }));
  return r;
};
module.exports.loadRequest = loadRequest;
