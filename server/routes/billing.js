const express = require('express');
const { wrap, HttpError, need, id, num, money, bad } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const billing = require('../lib/billing');
const settings = require('../lib/settings');
const pdf = require('../services/pdf');
const { emit } = require('../lib/events');

const labOf = (s) => ({ name: s['lab.name'], address: s['lab.address'], phone: s['lab.phone'], email: s['lab.email'], footer: s['lab.footer'] });

module.exports = (db) => {
  const r = express.Router();

  r.get('/invoices', can('billing.view'), wrap(async (req, res) => {
    const w = ['TRUE'], params = [];
    const add = (sql, v) => { params.push(v); w.push(sql.replaceAll('?', `$${params.length}`)); };
    if (req.query.status) add('i.status = ?', req.query.status);
    if (req.query.outstanding === '1') w.push('i.balance > 0');
    if (req.query.patient_id) add('i.patient_id = ?', id(req.query.patient_id));
    if (req.query.corporate_id) add('i.corporate_id = ?', id(req.query.corporate_id));
    if (req.query.from) add('i.created_at >= ?::date', req.query.from);
    if (req.query.to) add('i.created_at < (?::date + 1)', req.query.to);
    if (req.query.q) add('(lower(i.invoice_no) LIKE ? OR p.name_key LIKE ? OR lower(p.patient_no) LIKE ? OR lower(r.request_no) LIKE ?)', `%${String(req.query.q).toLowerCase()}%`);
    res.json(await db.query(`SELECT i.*, p.full_name patient_name, p.patient_no, r.request_no, c.name corporate_name FROM invoices i JOIN patients p ON p.id=i.patient_id
      JOIN requests r ON r.id=i.request_id LEFT JOIN corporate_clients c ON c.id=i.corporate_id WHERE ${w.join(' AND ')} ORDER BY i.created_at DESC LIMIT 300`, params));
  }));

  async function detail(q, iid) {
    const [i] = await q.query(`SELECT i.*, p.full_name patient_name, p.patient_no, p.phone, r.request_no, c.name corporate_name FROM invoices i JOIN patients p ON p.id=i.patient_id
      JOIN requests r ON r.id=i.request_id LEFT JOIN corporate_clients c ON c.id=i.corporate_id WHERE i.id=$1`, [iid]);
    if (!i) return null;
    i.lines = await q.query('SELECT * FROM invoice_lines WHERE invoice_id=$1 ORDER BY id', [iid]);
    i.adjustment_log = await q.query('SELECT a.*, u.full_name user_name FROM invoice_adjustments a LEFT JOIN users u ON u.id=a.user_id WHERE a.invoice_id=$1 ORDER BY a.id', [iid]);
    i.payments = await q.query('SELECT p.*, u.full_name cashier FROM payments p LEFT JOIN users u ON u.id=p.received_by WHERE p.invoice_id=$1 ORDER BY p.id', [iid]);
    return i;
  }
  r.get('/invoices/:id', can('billing.view'), wrap(async (req, res) => {
    const i = await detail(db, id(req.params.id));
    if (!i) throw new HttpError(404, 'Invoice not found');
    res.json(i);
  }));
  r.get('/invoices/:id/pdf', can('billing.view'), wrap(async (req, res) => {
    const i = await detail(db, id(req.params.id));
    if (!i) throw new HttpError(404, 'Invoice not found');
    const s = await settings.all(db);
    const buf = await pdf.invoice({ lab: labOf(s), inv: i, lines: i.lines, payments: i.payments, patient: { full_name: i.patient_name, patient_no: i.patient_no, phone: i.phone }, currency: s['billing.currency'] });
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${i.invoice_no}.pdf"`); res.send(buf);
  }));

  r.post('/invoices/:id/payments', can('billing.payment'), wrap(async (req, res) => {
    const iid = id(req.params.id);
    const p = await db.tx(async (q) => {
      const pay = await billing.addPayment(db, q, { invoiceId: iid, amount: num(req.body.amount, 'Amount', { min: 0.01 }), method: need(req.body.method, 'Payment method'), reference: req.body.reference, userId: req.user.id });
      await audit(q, req, 'payment.recorded', 'payments', pay.id, { receipt: pay.receipt_no, amount: pay.amount, method: pay.method, invoice: iid });
      return pay;
    });
    emit('updated', 'invoice', iid);
    res.status(201).json(p);
  }));

  r.post('/invoices/:id/refund', can('billing.refund'), wrap(async (req, res) => {
    const iid = id(req.params.id);
    const reason = need(req.body.reason, 'Refund reason');
    const p = await db.tx(async (q) => {
      const pay = await billing.addPayment(db, q, { invoiceId: iid, amount: num(req.body.amount, 'Amount', { min: 0.01 }), method: need(req.body.method, 'Method'), reference: req.body.reference, kind: 'refund', reason, userId: req.user.id });
      await audit(q, req, 'payment.refunded', 'payments', pay.id, { receipt: pay.receipt_no, amount: pay.amount, reason, invoice: iid });
      return pay;
    });
    emit('updated', 'invoice', iid);
    res.status(201).json(p);
  }));

  // discount (percent or amount) or signed adjustment
  r.post('/invoices/:id/adjust', can('billing.discount'), wrap(async (req, res) => {
    const iid = id(req.params.id);
    const reason = need(req.body.reason, 'Reason');
    const kind = req.body.kind === 'adjustment' ? 'adjustment' : 'discount';
    await db.tx(async (q) => {
      const [inv] = await q.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [iid]);
      if (!inv) throw new HttpError(404, 'Invoice not found');
      let amt;
      if (kind === 'discount') {
        amt = req.body.percent !== undefined && req.body.percent !== '' ? money(inv.subtotal * num(req.body.percent, 'Percent', { min: 0, max: 100 }) / 100) : money(num(req.body.amount, 'Amount', { min: 0.01 }));
        if (amt > inv.total + 0.001) throw bad(`Discount exceeds the invoice total (${inv.total.toFixed(2)})`);
        amt = -amt;
      } else amt = money(num(req.body.amount, 'Amount'));
      if (amt === 0) throw bad('Amount cannot be zero');
      if (inv.total + amt < 0) throw bad('Adjustment would make the invoice total negative');
      await q.query('INSERT INTO invoice_adjustments (invoice_id, kind, amount, reason, user_id) VALUES ($1,$2,$3,$4,$5)', [iid, kind, amt, reason, req.user.id]);
      await billing.recalc(q, iid);
      await audit(q, req, `invoice.${kind}`, 'invoices', iid, { amount: amt, reason });
    });
    emit('updated', 'invoice', iid);
    res.status(201).json(await detail(db, iid));
  }));

  // Data for the on-screen / receipt-printer version (opens the browser print preview, 80 mm layout)
  r.get('/payments/:id/receipt-data', can('billing.view'), wrap(async (req, res) => {
    const pay = await db.one('SELECT p.*, u.full_name cashier FROM payments p LEFT JOIN users u ON u.id=p.received_by WHERE p.id=$1', [id(req.params.id)]);
    if (!pay) throw new HttpError(404, 'Receipt not found');
    const inv = await db.one('SELECT i.*, pt.full_name, pt.patient_no FROM invoices i JOIN patients pt ON pt.id=i.patient_id WHERE i.id=$1', [pay.invoice_id]);
    const lines = await db.query('SELECT description, amount FROM invoice_lines WHERE invoice_id=$1 ORDER BY id', [inv.id]);
    const s = await settings.all(db);
    await audit(db, req, 'receipt.printed', 'payments', pay.id, { format: 'thermal' });
    res.json({ lab: labOf(s), currency: s['billing.currency'], payment: { receipt_no: pay.receipt_no, kind: pay.kind, amount: pay.amount, method: pay.method, reference: pay.reference, reason: pay.reason, ts: pay.ts, cashier: pay.cashier },
      invoice: { invoice_no: inv.invoice_no, total: inv.total, paid: inv.paid, balance: inv.balance }, patient: { full_name: inv.full_name, patient_no: inv.patient_no }, lines });
  }));

  r.get('/payments/:id/receipt', can('billing.view'), wrap(async (req, res) => {
    const pay = await db.one('SELECT p.*, u.full_name cashier FROM payments p LEFT JOIN users u ON u.id=p.received_by WHERE p.id=$1', [id(req.params.id)]);
    if (!pay) throw new HttpError(404, 'Receipt not found');
    const inv = await db.one('SELECT i.*, pt.full_name, pt.patient_no FROM invoices i JOIN patients pt ON pt.id=i.patient_id WHERE i.id=$1', [pay.invoice_id]);
    const s = await settings.all(db);
    const buf = await pdf.receipt({ lab: labOf(s), pay, inv, patient: { full_name: inv.full_name, patient_no: inv.patient_no }, cashier: pay.cashier, currency: s['billing.currency'] });
    await audit(db, req, 'receipt.printed', 'payments', pay.id);
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${pay.receipt_no}.pdf"`); res.send(buf);
  }));

  // financial dashboard
  r.get('/summary', can('billing.reports'), wrap(async (req, res) => {
    const from = req.query.from || new Date().toISOString().slice(0, 10), to = req.query.to || from;
    const [t] = await db.query(`SELECT
      (SELECT COALESCE(SUM(total),0) FROM invoices WHERE created_at >= $1::date AND created_at < $2::date + 1) billed,
      (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE ts >= $1::date AND ts < $2::date + 1) received,
      (SELECT COALESCE(SUM(balance),0) FROM invoices WHERE balance > 0) outstanding,
      (SELECT count(*)::int FROM payments WHERE ts >= $1::date AND ts < $2::date + 1) transactions`, [from, to]);
    const methods = await db.query(`SELECT method, COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) amount, count(*)::int n FROM payments WHERE ts >= $1::date AND ts < $2::date + 1 GROUP BY method ORDER BY amount DESC`, [from, to]);
    const cashiers = await db.query(`SELECT u.full_name cashier, COALESCE(SUM(CASE WHEN p.kind='payment' THEN p.amount ELSE -p.amount END),0) amount, count(*)::int n FROM payments p LEFT JOIN users u ON u.id=p.received_by WHERE p.ts >= $1::date AND p.ts < $2::date + 1 GROUP BY u.full_name ORDER BY amount DESC`, [from, to]);
    const corporates = await db.query(`SELECT c.name, COALESCE(SUM(i.balance),0) balance, COALESCE(SUM(i.total),0) billed FROM corporate_clients c LEFT JOIN invoices i ON i.corporate_id=c.id GROUP BY c.name ORDER BY balance DESC`);
    const daily = await db.query(`SELECT p.id, p.receipt_no, p.kind, p.amount, p.method, p.ts, u.full_name cashier, i.invoice_no FROM payments p JOIN invoices i ON i.id=p.invoice_id LEFT JOIN users u ON u.id=p.received_by WHERE p.ts >= $1::date AND p.ts < $2::date + 1 ORDER BY p.ts DESC LIMIT 200`, [from, to]);
    res.json({ from, to, ...t, methods, cashiers, corporates, transactions_list: daily });
  }));
  return r;
};
