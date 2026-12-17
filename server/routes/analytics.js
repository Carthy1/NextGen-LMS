const express = require('express');
const { wrap, HttpError, id } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const settings = require('../lib/settings');
const pdf = require('../services/pdf');

const today = () => new Date().toISOString().slice(0, 10);
const FIRST_APPROVAL = `(SELECT MIN(rs.approved_at) FROM result_sets rs WHERE rs.item_id=ri.id AND rs.status IN ('approved','superseded'))`;

// Each report: columns + run(db, filters) -> rows. Filters: from, to, category_id, staff_id, group (day|month|year)
const REPORTS = {
  patient_registration: { title: 'Daily patient registration', columns: [{ key: 'day', label: 'Date' }, { key: 'registered', label: 'Registered', num: true }, { key: 'staff', label: 'Registered by' }],
    run: (db, f) => db.query(`SELECT p.registered_at::date::text AS day, count(*)::int registered, COALESCE(u.full_name,'-') staff FROM patients p LEFT JOIN users u ON u.id=p.registered_by
      WHERE p.registered_at >= $1::date AND p.registered_at < $2::date + 1 AND ($3::int IS NULL OR p.registered_by=$3) GROUP BY 1, 3 ORDER BY 1 DESC, 3`, [f.from, f.to, f.staff_id]) },
  daily_investigations: { title: 'Daily investigation report', columns: [{ key: 'day', label: 'Date' }, { key: 'requests', label: 'Requests', num: true }, { key: 'tests', label: 'Tests', num: true }, { key: 'approved', label: 'Approved', num: true }],
    run: (db, f) => db.query(`SELECT r.created_at::date::text AS day, count(DISTINCT r.id)::int requests, count(ri.id)::int tests, count(*) FILTER (WHERE ri.status='approved')::int approved
      FROM requests r JOIN request_items ri ON ri.request_id=r.id JOIN tests t ON t.id=ri.test_id WHERE r.created_at >= $1::date AND r.created_at < $2::date + 1 AND ($3::int IS NULL OR t.category_id=$3) GROUP BY 1 ORDER BY 1 DESC`, [f.from, f.to, f.category_id]) },
  category: { title: 'Investigation category report', columns: [{ key: 'category', label: 'Category' }, { key: 'requested', label: 'Requested', num: true }, { key: 'approved', label: 'Approved', num: true }, { key: 'pending', label: 'Pending', num: true }, { key: 'revenue', label: 'Billed value', num: true }],
    run: (db, f) => db.query(`SELECT COALESCE(c.name,'Uncategorised') category, count(*)::int requested, count(*) FILTER (WHERE ri.status='approved')::int approved,
      count(*) FILTER (WHERE ri.status NOT IN ('approved','cancelled'))::int pending, COALESCE(SUM(ri.price),0) revenue FROM request_items ri JOIN requests r ON r.id=ri.request_id JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id
      WHERE r.created_at >= $1::date AND r.created_at < $2::date + 1 AND ($3::int IS NULL OR t.category_id=$3) GROUP BY 1 ORDER BY 2 DESC`, [f.from, f.to, f.category_id]) },
  revenue: { title: 'Revenue report', columns: [{ key: 'period', label: 'Period' }, { key: 'billed', label: 'Billed', num: true }, { key: 'received', label: 'Received (net of refunds)', num: true }, { key: 'invoices', label: 'Invoices', num: true }],
    run: async (db, f) => {
      const fmt = { day: 'YYYY-MM-DD', month: 'YYYY-MM', year: 'YYYY' }[f.group] || 'YYYY-MM-DD';
      const billed = await db.query(`SELECT to_char(created_at, '${fmt}') period, SUM(total) billed, count(*)::int invoices FROM invoices WHERE created_at >= $1::date AND created_at < $2::date + 1 GROUP BY 1`, [f.from, f.to]);
      const rec = await db.query(`SELECT to_char(ts, '${fmt}') period, SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END) received FROM payments WHERE ts >= $1::date AND ts < $2::date + 1 GROUP BY 1`, [f.from, f.to]);
      const m = new Map();
      for (const b of billed) m.set(b.period, { period: b.period, billed: b.billed, received: 0, invoices: b.invoices });
      for (const x of rec) m.set(x.period, { period: x.period, billed: 0, invoices: 0, ...(m.get(x.period) || {}), received: x.received });
      return [...m.values()].sort((a, b) => (a.period < b.period ? 1 : -1));
    } },
  outstanding: { title: 'Outstanding payments', columns: [{ key: 'invoice_no', label: 'Invoice' }, { key: 'day', label: 'Date' }, { key: 'patient', label: 'Patient' }, { key: 'corporate', label: 'Corporate' }, { key: 'total', label: 'Total', num: true }, { key: 'paid', label: 'Paid', num: true }, { key: 'balance', label: 'Balance', num: true }],
    run: (db, f) => db.query(`SELECT i.invoice_no, i.created_at::date::text AS day, p.full_name patient, COALESCE(c.name,'') corporate, i.total, i.paid, i.balance FROM invoices i JOIN patients p ON p.id=i.patient_id LEFT JOIN corporate_clients c ON c.id=i.corporate_id
      WHERE i.balance > 0 AND i.created_at >= $1::date AND i.created_at < $2::date + 1 ORDER BY i.balance DESC`, [f.from, f.to]) },
  staff_workload: { title: 'Staff workload', columns: [{ key: 'staff', label: 'Staff' }, { key: 'role', label: 'Role' }, { key: 'results_entered', label: 'Results submitted', num: true }, { key: 'approved', label: 'Results approved', num: true }, { key: 'collected', label: 'Specimens collected', num: true }, { key: 'payments', label: 'Payments recorded', num: true }],
    run: (db, f) => db.query(`SELECT u.full_name staff, r.name role,
      (SELECT count(*)::int FROM result_sets s WHERE s.submitted_by=u.id AND s.submitted_at >= $1::date AND s.submitted_at < $2::date + 1) results_entered,
      (SELECT count(*)::int FROM result_sets s WHERE s.approved_by=u.id AND s.approved_at >= $1::date AND s.approved_at < $2::date + 1) approved,
      (SELECT count(*)::int FROM specimens s WHERE s.collected_by=u.id AND s.collected_at >= $1::date AND s.collected_at < $2::date + 1) collected,
      (SELECT count(*)::int FROM payments p WHERE p.received_by=u.id AND p.ts >= $1::date AND p.ts < $2::date + 1) payments
      FROM users u JOIN roles r ON r.id=u.role_id WHERE u.active AND ($3::int IS NULL OR u.id=$3) ORDER BY u.full_name`, [f.from, f.to, f.staff_id]) },
  pending: { title: 'Pending investigations', columns: [{ key: 'request_no', label: 'Request' }, { key: 'patient', label: 'Patient' }, { key: 'test', label: 'Test' }, { key: 'category', label: 'Category' }, { key: 'status', label: 'Status' }, { key: 'age_hours', label: 'Age (h)', num: true }, { key: 'overdue', label: 'Overdue' }],
    run: (db, f) => db.query(`SELECT r.request_no, p.full_name patient, t.name test, COALESCE(c.name,'') category, ri.status, round((extract(epoch FROM now() - r.created_at)/3600)::numeric,1) age_hours, CASE WHEN ri.due_at < now() THEN 'YES' ELSE '' END overdue
      FROM request_items ri JOIN requests r ON r.id=ri.request_id JOIN patients p ON p.id=r.patient_id JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id
      WHERE ri.status NOT IN ('approved','cancelled') AND ($1::int IS NULL OR t.category_id=$1) AND ($2::int IS NULL OR ri.assigned_to=$2) ORDER BY ri.due_at`, [f.category_id, f.staff_id]) },
  rejections: { title: 'Specimen rejection report', columns: [{ key: 'day', label: 'Date' }, { key: 'specimen_no', label: 'Specimen' }, { key: 'patient', label: 'Patient' }, { key: 'specimen_type', label: 'Type' }, { key: 'category', label: 'Category' }, { key: 'reason', label: 'Reason' }],
    run: (db, f) => db.query(`SELECT e.ts::date::text AS day, s.specimen_no, p.full_name patient, s.specimen_type, s.reject_category category, s.reject_reason reason FROM specimen_events e JOIN specimens s ON s.id=e.specimen_id
      JOIN requests r ON r.id=s.request_id JOIN patients p ON p.id=r.patient_id WHERE e.status='rejected' AND e.ts >= $1::date AND e.ts < $2::date + 1 ORDER BY e.ts DESC`, [f.from, f.to]) },
  turnaround: { title: 'Test turnaround time', columns: [{ key: 'test', label: 'Test' }, { key: 'category', label: 'Category' }, { key: 'n', label: 'Completed', num: true }, { key: 'avg_hours', label: 'Avg TAT (h)', num: true }, { key: 'target', label: 'Target (h)', num: true }, { key: 'within_pct', label: '% within target', num: true }],
    run: (db, f) => db.query(`SELECT t.name test, COALESCE(c.name,'') category, count(*)::int n, round(avg(extract(epoch FROM ${FIRST_APPROVAL} - r.created_at)/3600)::numeric,1) avg_hours, t.tat_hours target,
      round(100.0 * count(*) FILTER (WHERE ${FIRST_APPROVAL} <= ri.due_at) / count(*), 0) AS within_pct FROM request_items ri JOIN requests r ON r.id=ri.request_id JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id
      WHERE ri.status='approved' AND r.created_at >= $1::date AND r.created_at < $2::date + 1 AND ($3::int IS NULL OR t.category_id=$3) GROUP BY t.id, t.name, c.name, t.tat_hours ORDER BY avg_hours DESC`, [f.from, f.to, f.category_id]) },
  inventory: { title: 'Inventory stock report', columns: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'unit', label: 'Unit' }, { key: 'stock', label: 'In stock', num: true }, { key: 'reorder_level', label: 'Reorder at', num: true }, { key: 'value', label: 'Stock value', num: true }, { key: 'status', label: 'Status' }],
    run: (db) => db.query(`SELECT i.code, i.name, i.category, i.unit, COALESCE(SUM(b.qty) FILTER (WHERE b.expiry IS NULL OR b.expiry >= CURRENT_DATE),0) stock, i.reorder_level,
      COALESCE(SUM(b.qty * b.unit_cost) FILTER (WHERE b.expiry IS NULL OR b.expiry >= CURRENT_DATE),0) value,
      CASE WHEN COALESCE(SUM(b.qty) FILTER (WHERE b.expiry IS NULL OR b.expiry >= CURRENT_DATE),0) <= i.reorder_level THEN 'LOW' ELSE 'OK' END status
      FROM inv_items i LEFT JOIN inv_batches b ON b.item_id=i.id WHERE i.active GROUP BY i.id ORDER BY i.category, i.name`) },
  reagent_expiry: { title: 'Reagent expiry report', columns: [{ key: 'name', label: 'Item' }, { key: 'lot_no', label: 'Lot' }, { key: 'expiry', label: 'Expiry' }, { key: 'days_left', label: 'Days left', num: true }, { key: 'qty', label: 'Qty', num: true }, { key: 'status', label: 'Status' }],
    run: async (db) => { const d = Number(await settings.get(db, 'inventory.expiry_alert_days')) || 60;
      return db.query(`SELECT i.name, b.lot_no, b.expiry::text expiry, (b.expiry - CURRENT_DATE)::int days_left, b.qty, CASE WHEN b.expiry < CURRENT_DATE THEN 'EXPIRED' ELSE 'EXPIRING' END status
        FROM inv_batches b JOIN inv_items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry IS NOT NULL AND b.expiry <= CURRENT_DATE + $1::int ORDER BY b.expiry`, [d]); } },
  performance: { title: 'Monthly / yearly performance', columns: [{ key: 'period', label: 'Period' }, { key: 'patients', label: 'New patients', num: true }, { key: 'requests', label: 'Requests', num: true }, { key: 'tests', label: 'Tests', num: true }, { key: 'approved', label: 'Approved', num: true }, { key: 'billed', label: 'Billed', num: true }, { key: 'received', label: 'Received', num: true }],
    run: async (db, f) => {
      const fmt = f.group === 'year' ? 'YYYY' : 'YYYY-MM';
      const q = (sql) => db.query(sql, [f.from, f.to]);
      const pa = await q(`SELECT to_char(registered_at,'${fmt}') period, count(*)::int n FROM patients WHERE registered_at >= $1::date AND registered_at < $2::date + 1 GROUP BY 1`);
      const rq = await q(`SELECT to_char(r.created_at,'${fmt}') period, count(DISTINCT r.id)::int requests, count(ri.id)::int tests, count(*) FILTER (WHERE ri.status='approved')::int approved FROM requests r JOIN request_items ri ON ri.request_id=r.id WHERE r.created_at >= $1::date AND r.created_at < $2::date + 1 GROUP BY 1`);
      const bi = await q(`SELECT to_char(created_at,'${fmt}') period, SUM(total) billed FROM invoices WHERE created_at >= $1::date AND created_at < $2::date + 1 GROUP BY 1`);
      const pm = await q(`SELECT to_char(ts,'${fmt}') period, SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END) received FROM payments WHERE ts >= $1::date AND ts < $2::date + 1 GROUP BY 1`);
      const m = new Map(); const row = (p) => { if (!m.has(p)) m.set(p, { period: p, patients: 0, requests: 0, tests: 0, approved: 0, billed: 0, received: 0 }); return m.get(p); };
      pa.forEach((x) => (row(x.period).patients = x.n)); rq.forEach((x) => Object.assign(row(x.period), { requests: x.requests, tests: x.tests, approved: x.approved }));
      bi.forEach((x) => (row(x.period).billed = x.billed)); pm.forEach((x) => (row(x.period).received = x.received));
      return [...m.values()].sort((a, b) => (a.period < b.period ? 1 : -1));
    } },
};

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

module.exports = (db) => {
  const r = express.Router();

  r.get('/dashboard', can('analytics.view'), wrap(async (req, res) => {
    const [a] = await db.query(`SELECT
      (SELECT count(*)::int FROM patients WHERE active) patients_total,
      (SELECT count(*)::int FROM patients WHERE registered_at::date = CURRENT_DATE) patients_today,
      (SELECT count(*)::int FROM request_items WHERE status <> 'cancelled') investigations_total,
      (SELECT count(*)::int FROM request_items WHERE status IN ('pending','rejected')) investigations_pending,
      (SELECT count(*)::int FROM request_items WHERE status IN ('in_progress','submitted','referred')) investigations_processing,
      (SELECT count(*)::int FROM request_items WHERE status = 'approved') investigations_completed,
      (SELECT count(*)::int FROM result_sets WHERE status = 'approved') approved_results,
      (SELECT count(*)::int FROM specimens WHERE status = 'rejected') rejected_specimens,
      (SELECT COALESCE(SUM(balance),0) FROM invoices WHERE balance > 0) outstanding,
      (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE ts::date = CURRENT_DATE) revenue_today,
      (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE date_trunc('month', ts) = date_trunc('month', now())) revenue_month,
      (SELECT round(avg(extract(epoch FROM ${FIRST_APPROVAL} - r.created_at)/3600)::numeric,1) FROM request_items ri JOIN requests r ON r.id=ri.request_id WHERE ri.status='approved' AND r.created_at > now() - interval '30 days') avg_tat_hours,
      (SELECT count(*)::int FROM request_items WHERE status NOT IN ('approved','cancelled') AND due_at < now()) overdue_items,
      (SELECT count(*)::int FROM result_sets WHERE status='submitted') awaiting_review,
      (SELECT count(*)::int FROM specimens WHERE status IN ('awaiting_collection')) awaiting_collection,
      (SELECT count(*)::int FROM result_sets WHERE status='submitted' AND has_critical) critical_pending`);
    const days = Number(await settings.get(db, 'inventory.expiry_alert_days')) || 60;
    const [inv] = await db.query(`SELECT
      (SELECT count(*)::int FROM inv_items i WHERE i.active AND COALESCE((SELECT SUM(b.qty) FROM inv_batches b WHERE b.item_id=i.id AND (b.expiry IS NULL OR b.expiry >= CURRENT_DATE)),0) <= i.reorder_level) low_stock,
      (SELECT count(*)::int FROM inv_batches WHERE qty>0 AND expiry IS NOT NULL AND expiry <= CURRENT_DATE + $1::int) expiring`, [days]);
    const trend = await db.query(`SELECT d::date::text AS day, (SELECT count(*)::int FROM requests WHERE created_at::date = d::date) requests,
      (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE ts::date = d::date) revenue
      FROM generate_series(CURRENT_DATE - 13, CURRENT_DATE, interval '1 day') d ORDER BY d`);
    const topTests = await db.query(`SELECT t.name, count(*)::int n FROM request_items ri JOIN tests t ON t.id=ri.test_id JOIN requests r ON r.id=ri.request_id WHERE r.created_at > now() - interval '30 days' GROUP BY t.name ORDER BY n DESC LIMIT 6`);
    // additive fields for the redesigned dashboard (real counts only)
    const [x] = await db.query(`SELECT (SELECT count(*)::int FROM request_items ri JOIN requests r ON r.id=ri.request_id WHERE r.created_at::date = CURRENT_DATE AND ri.status <> 'cancelled') investigations_today,
      (SELECT count(*)::int FROM specimens WHERE status IN ('awaiting_collection','collected','received')) specimens_pending`);
    const specStatus = await db.query("SELECT status, count(*)::int n FROM specimens WHERE created_at > now() - interval '30 days' GROUP BY status ORDER BY n DESC");
    const recent = await db.query(`SELECT * FROM (
      SELECT 'request' kind, r.request_no ref, r.created_at ts, '' detail FROM requests r
      UNION ALL SELECT 'approved', rq.request_no, rs.approved_at, t.name FROM result_sets rs JOIN request_items ri ON ri.id=rs.item_id JOIN requests rq ON rq.id=ri.request_id JOIN tests t ON t.id=ri.test_id WHERE rs.status='approved' AND rs.approved_at IS NOT NULL
      UNION ALL SELECT 'payment', p.receipt_no, p.ts, p.kind FROM payments p) u ORDER BY ts DESC LIMIT 8`);
    res.json({ ...a, ...inv, ...x, trend, top_tests: topTests, specimen_status: specStatus, recent });
  }));

  r.get('/reports', can('analytics.view'), (req, res) => res.json(Object.entries(REPORTS).map(([key, v]) => ({ key, title: v.title }))));

  r.get('/reports/:name', can('analytics.view'), wrap(async (req, res) => {
    const def = REPORTS[req.params.name];
    if (!def) throw new HttpError(404, 'Unknown report');
    const f = { from: req.query.from || today(), to: req.query.to || req.query.from || today(), category_id: req.query.category_id ? id(req.query.category_id) : null,
      staff_id: req.query.staff_id ? id(req.query.staff_id) : null, group: req.query.group };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.from) || !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new HttpError(422, 'Dates must be YYYY-MM-DD');
    const rows = await def.run(db, f);
    const format = req.query.format || 'json';
    if (format === 'json') return res.json({ title: def.title, columns: def.columns, rows, filters: f });
    if (!req.user.perms.has('analytics.export')) throw new HttpError(403, 'Permission denied (analytics.export)');
    await audit(db, req, 'report.exported', 'analytics', req.params.name, { format, filters: f });
    if (format === 'csv') {
      const csv = '﻿' + [def.columns.map((c) => csvCell(c.label)).join(','), ...rows.map((r2) => def.columns.map((c) => csvCell(r2[c.key])).join(','))].join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}_${f.from}_${f.to}.csv"`);
      return res.send(csv);
    }
    if (format === 'xlsx') {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(def.title.slice(0, 31));
      ws.columns = def.columns.map((c) => ({ header: c.label, key: c.key, width: Math.max(14, c.label.length + 4), style: c.num ? { numFmt: '#,##0.00' } : {} }));
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5FBF' } };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      rows.forEach((r2) => ws.addRow(Object.fromEntries(def.columns.map((c) => [c.key, r2[c.key]]))));
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}_${f.from}_${f.to}.xlsx"`);
      return res.send(Buffer.from(await wb.xlsx.writeBuffer()));
    }
    if (format === 'pdf') {
      const s = await settings.all(db);
      const buf = await pdf.table({ lab: { name: s['lab.name'], address: s['lab.address'], phone: s['lab.phone'], email: s['lab.email'] }, title: def.title, subtitle: `${f.from} to ${f.to}`, columns: def.columns, rows });
      res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${req.params.name}.pdf"`);
      return res.send(buf);
    }
    throw new HttpError(422, 'format must be json, csv, xlsx or pdf');
  }));
  return r;
};
module.exports.REPORTS = REPORTS;
