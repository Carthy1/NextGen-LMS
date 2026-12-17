const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const config = require('../config');

const BLUE = '#1f5fbf', DARK = '#16325c', GREY = '#5b6b82', LIGHT = '#eaf1fb', RED = '#c0262d';
const logoPath = () => { const p = path.join(config.storageDir, 'logo.png'); return fs.existsSync(p) ? p : null; };
const fmt = (d) => (d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtD = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '');

function start(opts = {}) {
  const doc = new PDFDocument({ size: opts.size || 'A4', layout: opts.layout || 'portrait', margin: 40, bufferPages: true, info: { Title: opts.title || 'Document', Producer: 'LIMS' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  return { doc, done };
}
function header(doc, lab, title, right) {
  const lp = logoPath();
  const x = 40;
  if (lp) { try { doc.image(lp, x, 36, { fit: [56, 56] }); } catch (e) { /* ignore bad logo */ } }
  const tx = lp ? x + 66 : x;
  doc.fillColor(DARK).font('Helvetica-Bold').fontSize(17).text(lab.name || 'Laboratory', tx, 38, { width: 330 });
  doc.fillColor(GREY).font('Helvetica').fontSize(8.5).text([lab.address, [lab.phone, lab.email].filter(Boolean).join('  |  ')].filter(Boolean).join('\n'), tx, doc.y + 1, { width: 330 });
  if (title) doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(13).text(title, 340, 40, { width: 215, align: 'right' });
  if (right) doc.fillColor(GREY).font('Helvetica').fontSize(8.5).text(right, 340, 58, { width: 215, align: 'right' });
  const y = Math.max(doc.y, 96) + 4;
  doc.moveTo(40, y).lineTo(doc.page.width - 40, y).lineWidth(2).strokeColor(BLUE).stroke();
  doc.y = y + 10; doc.x = 40;
}
function footers(doc, text, tag) {
  const r = doc.bufferedPageRange();
  for (let i = r.start; i < r.start + r.count; i++) {
    doc.switchToPage(i);
    const b = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    const y = doc.page.height - 34;
    doc.moveTo(40, y - 4).lineTo(doc.page.width - 40, y - 4).lineWidth(0.5).strokeColor('#c5d3e8').stroke();
    doc.fillColor(GREY).font('Helvetica').fontSize(7.5).text(text || '', 40, y, { width: doc.page.width - 200, lineBreak: false });
    doc.text(`${tag ? tag + '  ' : ''}Page ${i + 1} of ${r.count}`, doc.page.width - 240, y, { width: 200, align: 'right', lineBreak: false });
    doc.page.margins.bottom = b;
  }
}
const room = (doc, h) => { if (doc.y + h > doc.page.height - 56) doc.addPage(); };

// ---------------- laboratory report ----------------
async function report(rep) {
  const sn = rep.snapshot;
  const { doc, done } = start({ title: rep.report_no });
  header(doc, sn.lab, 'LABORATORY REPORT', `Report No: ${rep.report_no}  (v${rep.version})\nIssued: ${fmt(rep.created_at)}`);
  if (rep.superseded) { doc.rect(40, doc.y, 515, 20).fill('#fde8e8'); doc.fillColor(RED).font('Helvetica-Bold').fontSize(9).text('SUPERSEDED - a newer amended version of this report exists. Do not use for clinical decisions.', 46, doc.y - 14, { width: 505 }); doc.y += 12; }
  if (rep.version > 1) { doc.fillColor(RED).font('Helvetica-Bold').fontSize(9).text(`AMENDED REPORT (version ${rep.version})${rep.amendment_reason ? ' - ' + rep.amendment_reason : ''}`, 40, doc.y, { width: 515 }); doc.moveDown(0.5); }
  const p = sn.patient, q = sn.request, y0 = doc.y;
  doc.rect(40, y0, 515, 62).fill(LIGHT);
  const kv = (label, val, x, y) => { doc.fillColor(GREY).font('Helvetica').fontSize(8).text(label, x, y); doc.fillColor('#000').font('Helvetica-Bold').fontSize(9.5).text(val || '-', x, y + 9, { width: 240 }); };
  kv('PATIENT', p.name, 48, y0 + 6); kv('PATIENT NO.', p.patient_no, 48, y0 + 34);
  kv('AGE / SEX', `${p.age} / ${p.sex === 'M' ? 'Male' : p.sex === 'F' ? 'Female' : 'Other'}`, 200, y0 + 6); kv('REQUEST NO.', q.request_no, 200, y0 + 34);
  kv('REFERRED BY', [q.referring_doctor, q.referring_facility].filter(Boolean).join(', '), 360, y0 + 6); kv('REQUESTED', fmt(q.requested_at), 360, y0 + 34);
  doc.y = y0 + 72; doc.x = 40;
  for (const it of sn.items) {
    room(doc, 90);
    const y = doc.y;
    doc.rect(40, y, 515, 18).fill(BLUE);
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(10).text(`${it.test}${it.category ? '  -  ' + it.category : ''}`, 46, y + 4, { width: 380, lineBreak: false });
    doc.font('Helvetica').fontSize(8).text(`Specimen: ${it.specimen_type || ''} ${it.specimen_no || ''}`, 380, y + 5, { width: 170, align: 'right', lineBreak: false });
    doc.y = y + 22;
    const cols = [{ l: 'Parameter', x: 46, w: 170 }, { l: 'Result', x: 216, w: 90 }, { l: 'Flag', x: 306, w: 40 }, { l: 'Unit', x: 346, w: 60 }, { l: 'Reference interval', x: 406, w: 145 }];
    doc.fillColor(GREY).font('Helvetica-Bold').fontSize(8); const hy = doc.y;
    for (const c of cols) doc.text(c.l, c.x, hy, { width: c.w, lineBreak: false });
    doc.y = hy + 12; doc.moveTo(40, doc.y).lineTo(555, doc.y).lineWidth(0.5).strokeColor('#c5d3e8').stroke(); doc.y += 3;
    for (const v of it.values) {
      room(doc, 16);
      const ry = doc.y, abn = !!v.flag, crit = v.flag === 'LL' || v.flag === 'HH';
      doc.fillColor('#000').font('Helvetica').fontSize(9).text(v.name, cols[0].x, ry, { width: cols[0].w, lineBreak: false });
      doc.fillColor(abn ? RED : '#000').font(abn ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).text(v.value, cols[1].x, ry, { width: cols[1].w, lineBreak: false });
      doc.text(v.flag ? (crit ? v.flag + '!' : v.flag) : '', cols[2].x, ry, { width: cols[2].w, lineBreak: false });
      doc.fillColor(GREY).font('Helvetica').fontSize(8.5).text(v.unit || '', cols[3].x, ry, { width: cols[3].w, lineBreak: false });
      doc.text(v.ref || '', cols[4].x, ry, { width: cols[4].w, lineBreak: false });
      doc.y = ry + 13;
      if (v.comment) { doc.fillColor(GREY).font('Helvetica-Oblique').fontSize(8).text(v.comment, 52, doc.y, { width: 495 }); doc.y += 2; }
    }
    if (it.comment) { room(doc, 24); doc.fillColor('#000').font('Helvetica-Bold').fontSize(8.5).text('Comment: ', 46, doc.y + 2, { continued: true, width: 500 }).font('Helvetica').text(it.comment); }
    if (it.interpretation && sn.lab.show_interpretation !== false) { room(doc, 24); doc.fillColor('#000').font('Helvetica-Bold').fontSize(8.5).text('Interpretation: ', 46, doc.y + 2, { continued: true, width: 500 }).font('Helvetica').text(it.interpretation); }
    room(doc, 22);
    doc.fillColor(GREY).font('Helvetica').fontSize(7.5).text(`Collected: ${fmt(it.collected_at) || '-'}   |   Tested by: ${it.entered_by || '-'}   |   Approved by: ${it.approved_by || '-'}${it.approved_title ? ' (' + it.approved_title + ')' : ''}   |   ${fmt(it.approved_at)}${it.amended ? '   |   AMENDED v' + it.version : ''}`, 46, doc.y + 4, { width: 505 });
    doc.y += 12;
  }
  if (sn.pending.length) { room(doc, 30); doc.fillColor(GREY).font('Helvetica-Oblique').fontSize(8.5).text(`Results pending (not yet approved): ${sn.pending.join(', ')}`, 40, doc.y + 4, { width: 515 }); }
  room(doc, 40);
  doc.fillColor(GREY).font('Helvetica').fontSize(7.5).text('H = high, L = low, A = abnormal, HH/LL! = critical value. Results apply to the specimen as received.', 40, doc.y + 8, { width: 515 });
  footers(doc, sn.lab.footer, rep.report_no);
  doc.end();
  return done;
}

// ---------------- generic table report ----------------
async function table({ lab, title, subtitle, columns, rows, summary }) {
  const landscape = columns.length > 6;
  const { doc, done } = start({ title, size: 'A4', layout: landscape ? 'landscape' : 'portrait' });
  header(doc, lab, null, null);
  doc.fillColor(DARK).font('Helvetica-Bold').fontSize(14).text(title, 40, doc.y);
  if (subtitle) doc.fillColor(GREY).font('Helvetica').fontSize(9).text(subtitle);
  doc.moveDown(0.6);
  const total = doc.page.width - 80, w = total / columns.length;
  const head = () => { const y = doc.y; doc.rect(40, y, total, 16).fill(BLUE); doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8); columns.forEach((c, i) => doc.text(c.label, 44 + i * w, y + 4, { width: w - 6, lineBreak: false, align: c.num ? 'right' : 'left' })); doc.y = y + 19; };
  head();
  rows.forEach((r, ri) => {
    if (doc.y > doc.page.height - 70) { doc.addPage(); head(); }
    const y = doc.y; if (ri % 2) doc.rect(40, y - 2, total, 14).fill('#f4f8fd');
    doc.fillColor('#000').font('Helvetica').fontSize(8);
    columns.forEach((c, i) => doc.text(String(r[c.key] ?? ''), 44 + i * w, y, { width: w - 6, lineBreak: false, ellipsis: true, align: c.num ? 'right' : 'left' }));
    doc.y = y + 14;
  });
  if (!rows.length) doc.fillColor(GREY).text('No records for the selected filters.', 44, doc.y + 4);
  if (summary) { doc.moveDown(0.5); doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9).text(summary, 40, doc.y + 4); }
  footers(doc, `${lab.name} - generated ${fmt(new Date())}`, '');
  doc.end();
  return done;
}

// ---------------- invoice / receipt ----------------
async function invoice({ lab, inv, lines, payments, patient, currency }) {
  const { doc, done } = start({ title: inv.invoice_no });
  header(doc, lab, 'INVOICE', `No: ${inv.invoice_no}\nDate: ${fmtD(inv.created_at)}`);
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(10).text(patient.full_name, 40, doc.y).font('Helvetica').fontSize(9).fillColor(GREY).text(`${patient.patient_no}  ${patient.phone || ''}`);
  doc.moveDown();
  const row = (a, b, c, bold) => { const y = doc.y; doc.fillColor('#000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).text(a, 44, y, { width: 330, lineBreak: false }).text(b, 380, y, { width: 40, align: 'right', lineBreak: false }).text(c, 430, y, { width: 120, align: 'right', lineBreak: false }); doc.y = y + 15; };
  doc.rect(40, doc.y, 515, 16).fill(BLUE); doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8.5).text('Description', 44, doc.y + 4, { lineBreak: false }).text('Qty', 380, doc.y, { width: 40, align: 'right', lineBreak: false }).text(`Amount (${currency})`, 430, doc.y, { width: 120, align: 'right' }); doc.y += 6;
  for (const l of lines) row(l.description, l.qty, l.amount.toFixed(2));
  doc.moveTo(40, doc.y).lineTo(555, doc.y).strokeColor('#c5d3e8').lineWidth(0.5).stroke(); doc.y += 6;
  row('Subtotal', '', inv.subtotal.toFixed(2), true); if (inv.adjustments) row('Discounts / adjustments', '', inv.adjustments.toFixed(2));
  row('Total', '', inv.total.toFixed(2), true); row('Paid', '', inv.paid.toFixed(2)); row('Balance due', '', inv.balance.toFixed(2), true);
  if (payments.length) { doc.moveDown(); doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9).text('Payments'); for (const p of payments) row(`${fmt(p.ts)}  ${p.receipt_no}  ${p.method}${p.kind === 'refund' ? ' (REFUND)' : ''}`, '', (p.kind === 'refund' ? '-' : '') + p.amount.toFixed(2)); }
  footers(doc, lab.footer, inv.invoice_no); doc.end(); return done;
}
async function receipt({ lab, pay, inv, patient, cashier, currency }) {
  const { doc, done } = start({ title: pay.receipt_no, size: 'A5' });
  header(doc, lab, pay.kind === 'refund' ? 'REFUND RECEIPT' : 'RECEIPT', `No: ${pay.receipt_no}\n${fmt(pay.ts)}`);
  const kv = (k, v, b) => { const y = doc.y; doc.fillColor(GREY).font('Helvetica').fontSize(9).text(k, 40, y, { width: 110 }); doc.fillColor('#000').font(b ? 'Helvetica-Bold' : 'Helvetica').fontSize(b ? 12 : 9.5).text(v, 150, y, { width: doc.page.width - 190 }); doc.y = y + (b ? 20 : 15); };
  kv('Received from', patient.full_name); kv('Patient No.', patient.patient_no); kv('Invoice', inv.invoice_no);
  kv('Method', pay.method + (pay.reference ? ` (${pay.reference})` : '')); kv('Amount', `${currency} ${pay.amount.toFixed(2)}`, true);
  kv('Invoice total', `${currency} ${inv.total.toFixed(2)}`); kv('Balance', `${currency} ${inv.balance.toFixed(2)}`); kv('Cashier', cashier || '');
  if (pay.reason) kv('Reason', pay.reason);
  footers(doc, lab.footer, pay.receipt_no); doc.end(); return done;
}
module.exports = { report, table, invoice, receipt };
