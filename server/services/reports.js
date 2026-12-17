const { HttpError } = require('../lib/http');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const settings = require('../lib/settings');
const clinical = require('../lib/clinical');
const { emit } = require('../lib/events');

// Builds an immutable, versioned report snapshot from APPROVED result sets only. Drafts can never appear here.
async function generate(db, req, requestId, { auto = false } = {}) {
  const s = await settings.all(db);
  const out = await db.tx(async (q) => {
    const [rq] = await q.query(`SELECT r.*, p.patient_no, p.full_name, p.sex, p.dob, p.age_years, p.age_recorded_on, p.phone FROM requests r JOIN patients p ON p.id=r.patient_id WHERE r.id=$1 FOR UPDATE OF r`, [requestId]);
    if (!rq) throw new HttpError(404, 'Request not found');
    const sets = await q.query(`SELECT rs.*, t.name test_name, t.code, c.name category, sp.specimen_no, sp.specimen_type, sp.collected_at, eu.full_name entered_name, au.full_name approved_name, au.title approved_title, ri.id item_id
      FROM result_sets rs JOIN request_items ri ON ri.id=rs.item_id JOIN tests t ON t.id=ri.test_id LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN specimens sp ON sp.id=ri.specimen_id
      LEFT JOIN users eu ON eu.id=rs.entered_by LEFT JOIN users au ON au.id=rs.approved_by WHERE ri.request_id=$1 AND rs.status='approved' ORDER BY ri.id`, [requestId]);
    if (!sets.length) throw new HttpError(409, 'No approved results are available for this request. Reports are only produced from approved results.');
    const ids = sets.map((x) => x.id);
    const [last] = await q.query('SELECT * FROM reports WHERE request_id=$1 ORDER BY version DESC LIMIT 1', [requestId]);
    if (last && JSON.stringify(last.snapshot.set_ids) === JSON.stringify(ids)) return { report: last, created: false };
    const vals = await q.query('SELECT * FROM result_values WHERE set_id = ANY($1::int[]) ORDER BY id', [ids]);
    const pending = await q.query(`SELECT t.name FROM request_items ri JOIN tests t ON t.id=ri.test_id WHERE ri.request_id=$1 AND ri.status NOT IN ('approved','cancelled')`, [requestId]);
    const amended = sets.filter((x) => x.amends_set_id && (!last || !last.snapshot.set_ids.includes(x.id)));
    const reason = amended.map((x) => `${x.test_name}: ${x.amendment_reason}`).join('; ');
    const snapshot = {
      set_ids: ids,
      lab: { name: s['lab.name'], address: s['lab.address'], phone: s['lab.phone'], email: s['lab.email'], footer: s['lab.footer'], show_interpretation: s['report.show_interpretation'] },
      patient: { patient_no: rq.patient_no, name: rq.full_name, sex: rq.sex, age: clinical.ageText(rq), dob: rq.dob, phone: rq.phone },
      request: { request_no: rq.request_no, requested_at: rq.created_at, referring_doctor: rq.referring_doctor, referring_facility: rq.referring_facility, priority: rq.priority },
      items: sets.map((x) => ({ test: x.test_name, code: x.code, category: x.category, specimen_no: x.specimen_no, specimen_type: x.specimen_type, collected_at: x.collected_at,
        version: x.version, amended: !!x.amends_set_id, entered_by: x.entered_name, approved_by: x.approved_name, approved_title: x.approved_title, approved_at: x.approved_at,
        comment: x.comment, interpretation: x.interpretation,
        values: vals.filter((v) => v.set_id === x.id).map((v) => ({ name: v.parameter_name, unit: v.unit, value: v.value, flag: v.flag, ref: v.ref_text, comment: v.comment })) })),
      pending: pending.map((x) => x.name),
    };
    const version = last ? last.version + 1 : 1;
    const [report] = await q.query(`INSERT INTO reports (report_no, request_id, version, snapshot, amendment_reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [await numbers.reportNo(q), requestId, version, JSON.stringify(snapshot), version > 1 ? reason : '', req && req.user ? req.user.id : null]);
    if (last) await q.query('UPDATE reports SET superseded=true WHERE id=$1', [last.id]);
    await audit(q, req, auto ? 'report.auto_generated' : 'report.generated', 'reports', report.id, { report_no: report.report_no, version });
    return { report, created: true };
  });
  if (out.created) emit('created', 'report', out.report.id);
  return { id: out.report.id, report_no: out.report.report_no, version: out.report.version, created: out.created };
}
module.exports = { generate };
