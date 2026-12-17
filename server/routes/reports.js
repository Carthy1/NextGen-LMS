const express = require('express');
const { wrap, HttpError, need, id, oneOf } = require('../lib/http');
const { can, sha, newToken } = require('../lib/auth');
const { audit } = require('../lib/audit');
const settings = require('../lib/settings');
const pdf = require('../services/pdf');
const reports = require('../services/reports');
const integrations = require('../services/integrations');

async function paymentGate(db, requestId) {
  if (!(await settings.get(db, 'billing.require_payment_before_release'))) return;
  const inv = await db.one('SELECT balance FROM invoices WHERE request_id=$1', [requestId]);
  if (inv && inv.balance > 0) throw new HttpError(402, `Report release is blocked until the outstanding balance (${inv.balance.toFixed(2)}) is settled`, { code: 'payment_required' });
}

module.exports = (db) => {
  const r = express.Router();

  r.get('/', can('reports.view'), wrap(async (req, res) => {
    const w = ['TRUE'], params = [];
    if (req.query.request_id) { params.push(id(req.query.request_id)); w.push(`rp.request_id=$${params.length}`); }
    if (req.query.q) { params.push(`%${String(req.query.q).toLowerCase()}%`); w.push(`(lower(rp.report_no) LIKE $${params.length} OR p.name_key LIKE $${params.length} OR lower(r.request_no) LIKE $${params.length} OR lower(p.patient_no) LIKE $${params.length})`); }
    if (req.query.current === '1') w.push('NOT rp.superseded');
    res.json(await db.query(`SELECT rp.id, rp.report_no, rp.version, rp.superseded, rp.created_at, rp.amendment_reason, rp.request_id, r.request_no, p.patient_no, p.full_name patient_name, u.full_name created_by_name
      FROM reports rp JOIN requests r ON r.id=rp.request_id JOIN patients p ON p.id=r.patient_id LEFT JOIN users u ON u.id=rp.created_by WHERE ${w.join(' AND ')} ORDER BY rp.created_at DESC LIMIT 200`, params));
  }));

  r.post('/generate/:requestId', can('reports.generate'), wrap(async (req, res) => {
    res.status(201).json(await reports.generate(db, req, id(req.params.requestId)));
  }));

  r.get('/:id', can('reports.view'), wrap(async (req, res) => {
    const rp = await db.one('SELECT * FROM reports WHERE id=$1', [id(req.params.id)]);
    if (!rp) throw new HttpError(404, 'Report not found');
    rp.deliveries = await db.query(`SELECT d.id, d.method, d.recipient, d.status, d.ts, d.expires_at, d.downloads, u.full_name user_name FROM report_deliveries d LEFT JOIN users u ON u.id=d.user_id WHERE d.report_id=$1 ORDER BY d.id DESC`, [rp.id]);
    res.json(rp);
  }));

  r.get('/:id/pdf', can('reports.generate'), wrap(async (req, res) => {
    const rp = await db.one('SELECT * FROM reports WHERE id=$1', [id(req.params.id)]);
    if (!rp) throw new HttpError(404, 'Report not found');
    await paymentGate(db, rp.request_id);
    const mode = req.query.mode === 'print' ? 'print' : 'pdf';
    await db.query('INSERT INTO report_deliveries (report_id, method, user_id) VALUES ($1,$2,$3)', [rp.id, mode, req.user.id]);
    await audit(db, req, mode === 'print' ? 'report.printed' : 'report.downloaded', 'reports', rp.id, { report_no: rp.report_no, version: rp.version });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${rp.report_no}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(await pdf.report(rp));
  }));

  r.post('/:id/deliver', can('reports.deliver'), wrap(async (req, res) => {
    const rp = await db.one('SELECT * FROM reports WHERE id=$1', [id(req.params.id)]);
    if (!rp) throw new HttpError(404, 'Report not found');
    const allowed = await settings.get(db, 'delivery.methods');
    const method = oneOf(req.body.method, ['email', 'secure_link'], 'Delivery method');
    if (!allowed.includes(method)) throw new HttpError(422, `${method} delivery is disabled in settings`);
    await paymentGate(db, rp.request_id);
    if (method === 'email') {
      const to = need(req.body.recipient, 'Recipient email');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new HttpError(422, 'Recipient email is invalid');
      const [d0] = await db.query("INSERT INTO report_deliveries (report_id, method, recipient, status, user_id) VALUES ($1,'email',$2,'queued',$3) RETURNING id", [rp.id, to, req.user.id]);
      const status = await integrations.queueEmail(db, rp, to, d0.id);
      await audit(db, req, 'report.delivery_email', 'reports', rp.id, { to, status });
      return res.status(201).json({ id: d0.id, status });
    }
    const token = newToken(), hours = Number(await settings.get(db, 'delivery.link_hours')) || 72;
    const [d] = await db.query(`INSERT INTO report_deliveries (report_id, method, recipient, token_hash, expires_at, user_id) VALUES ($1,'secure_link',$2,$3, now() + ($4 || ' hours')::interval, $5) RETURNING id, expires_at`,
      [rp.id, req.body.recipient || '', sha(token), String(hours), req.user.id]);
    await audit(db, req, 'report.delivery_link', 'reports', rp.id, { expires_at: d.expires_at });
    res.status(201).json({ ...d, path: `/public/r/${token}`, note: 'Share this link with the patient. It expires and is limited to 10 downloads.' });
  }));
  return r;
};

// unauthenticated secure-link download
module.exports.publicRoute = (db) => wrap(async (req, res) => {
  const d = await db.one(`SELECT d.id, d.downloads, d.expires_at, d.report_id FROM report_deliveries d WHERE d.token_hash=$1 AND d.method='secure_link'`, [sha(String(req.params.token))]);
  if (!d || new Date(d.expires_at) < new Date() || d.downloads >= 10) throw new HttpError(410, 'This link is invalid or has expired');
  const rp = await db.one('SELECT * FROM reports WHERE id=$1', [d.report_id]);
  await paymentGate(db, rp.request_id);
  await db.query('UPDATE report_deliveries SET downloads=downloads+1 WHERE id=$1', [d.id]);
  await db.query(`INSERT INTO audit_log (action, entity, entity_id, details, ip) VALUES ('report.secure_link_download','reports',$1,$2,$3)`, [String(rp.id), JSON.stringify({ delivery: d.id }), req.ip]);
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `inline; filename="${rp.report_no}.pdf"`);
  res.send(await pdf.report(rp));
});
