// Atomic sequence numbers (safe under concurrent workstations).
async function next(q, name, period = '') {
  const r = await q.query(`INSERT INTO counters (name, period, value) VALUES ($1,$2,1)
    ON CONFLICT (name, period) DO UPDATE SET value = counters.value + 1 RETURNING value`, [name, period]);
  return r[0].value;
}
const pad = (n, w) => String(n).padStart(w, '0');
const yr = () => String(new Date().getFullYear());
const day = () => new Date().toISOString().slice(2, 10).replace(/-/g, '');
module.exports = {
  patientNo: async (q, prefix = 'PT') => `${prefix}-${pad(await next(q, 'patient'), 6)}`,
  requestNo: async (q) => `REQ-${yr()}-${pad(await next(q, 'request', yr()), 6)}`,
  invoiceNo: async (q) => `INV-${yr()}-${pad(await next(q, 'invoice', yr()), 6)}`,
  receiptNo: async (q) => `RCT-${yr()}-${pad(await next(q, 'receipt', yr()), 6)}`,
  reportNo: async (q) => `RPT-${yr()}-${pad(await next(q, 'report', yr()), 6)}`,
  poNo: async (q) => `PO-${yr()}-${pad(await next(q, 'po', yr()), 5)}`,
  accessionNo: async (q) => { const d = day(); return `ACC${d}${pad(await next(q, 'accession', d), 4)}`; },
  specimenNo: async (q) => { const d = day(); return `SP${d}${pad(await next(q, 'specimen', d), 4)}`; },
};
