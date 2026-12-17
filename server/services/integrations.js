// Integration boundary for external services. Offline-first: nothing here is required for local operation.
// Email: if SMTP is configured in Settings the report PDF is sent; otherwise (or when the mail server is unreachable)
// the delivery stays 'queued' and is retried every minute. Print, PDF and secure links never depend on it.
const nodemailer = require('nodemailer');
const settings = require('../lib/settings');
const pdf = require('./pdf');

async function transport(db) {
  const s = await settings.all(db);
  if (!s['smtp.host']) return null;
  return { t: nodemailer.createTransport({ host: s['smtp.host'], port: s['smtp.port'], secure: !!s['smtp.secure'],
    auth: s['smtp.user'] ? { user: s['smtp.user'], pass: s['smtp.password'] } : undefined, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000 }), s };
}
async function sendOne(db, deliveryId) {
  const d = await db.one('SELECT * FROM report_deliveries WHERE id=$1 AND status=$2', [deliveryId, 'queued']);
  if (!d) return 'gone';
  const tr = await transport(db);
  if (!tr) return 'queued';
  const rp = await db.one('SELECT * FROM reports WHERE id=$1', [d.report_id]);
  try {
    await tr.t.sendMail({ from: tr.s['smtp.from'] || tr.s['smtp.user'], to: d.recipient, subject: `${tr.s['lab.name']} - laboratory report ${rp.report_no}`,
      text: `Dear ${rp.snapshot.patient.name},\n\nYour laboratory report ${rp.report_no} is attached.\n\n${tr.s['lab.name']}`, attachments: [{ filename: `${rp.report_no}.pdf`, content: await pdf.report(rp) }] });
    await db.query("UPDATE report_deliveries SET status='sent', ts=now() WHERE id=$1", [deliveryId]);
    return 'sent';
  } catch (e) {
    await db.query("UPDATE report_deliveries SET status='queued' WHERE id=$1", [deliveryId]);
    return 'queued';
  }
}
async function queueEmail(db, report, to, deliveryId) { return deliveryId ? sendOne(db, deliveryId) : 'queued'; }
async function flushQueue(db) {
  for (const d of await db.query("SELECT id FROM report_deliveries WHERE method='email' AND status='queued' ORDER BY id LIMIT 20")) await sendOne(db, d.id);
}
let timer;
const schedule = (db) => { timer = setInterval(() => flushQueue(db).catch(() => {}), 60000); timer.unref(); };
const stop = () => clearInterval(timer);
module.exports = { queueEmail, sendOne, flushQueue, schedule, stop };
