// PACS (Orthanc-compatible REST) client. Images never pass through the LIMS: it only reads study metadata and builds viewer links.
const net = require('net');

const authHeader = (eq) => (eq.username ? { Authorization: 'Basic ' + Buffer.from(`${eq.username}:${eq.password || ''}`).toString('base64') } : {});
const base = (eq) => String(eq.base_url || '').replace(/\/+$/, '');

async function call(eq, path, opts = {}, timeoutMs = 6000) {
  if (!/^https?:\/\//i.test(eq.base_url || '')) throw new Error('PACS web address must start with http:// or https://');
  const res = await fetch(base(eq) + path, { ...opts, headers: { 'Content-Type': 'application/json', ...authHeader(eq), ...(opts.headers || {}) }, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 401 || res.status === 403) throw new Error('The PACS rejected the username/password');
  if (!res.ok) throw new Error(`The PACS answered HTTP ${res.status}`);
  return res.json();
}

// Reachability + identity check
async function testPacs(eq) {
  const s = await call(eq, '/system');
  return `Connected to ${s.Name || 'PACS'}${s.Version ? ' v' + s.Version : ''}${s.DicomAet ? ' (AE ' + s.DicomAet + ')' : ''}`;
}

// Plain TCP reachability for analysers / modalities (a full HL7 / DICOM association needs the real device, see docs)
function testTcp(host, port, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (!host || !port) return reject(new Error('Host and port are required'));
    const s = net.connect({ host, port: Number(port) });
    const done = (fn, v) => { s.destroy(); fn(v); };
    s.setTimeout(timeoutMs, () => done(reject, new Error(`No answer from ${host}:${port} within ${timeoutMs / 1000}s`)));
    s.once('connect', () => done(resolve, `Port ${port} on ${host} is reachable`));
    s.once('error', (e) => done(reject, new Error(`Cannot reach ${host}:${port} (${e.code || e.message})`)));
  });
}

// Studies for an accession number
async function findStudies(eq, { accession }) {
  const rows = await call(eq, '/tools/find', { method: 'POST', body: JSON.stringify({ Level: 'Study', Expand: true, Query: { AccessionNumber: accession } }) });
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    pacs_study_id: r.ID, study_uid: (r.MainDicomTags || {}).StudyInstanceUID || '', study_date: (r.MainDicomTags || {}).StudyDate || '', study_desc: (r.MainDicomTags || {}).StudyDescription || '',
    patient_id: (r.PatientMainDicomTags || {}).PatientID || '', series: (r.Series || []).length,
  }));
}

const viewerUrl = (eq, o) => {
  const tpl = eq.viewer_url || `${base(eq)}/app/explorer.html#study?uuid={orthanc_id}`;
  return tpl.replaceAll('{base}', base(eq)).replaceAll('{orthanc_id}', encodeURIComponent(o.pacs_study_id || '')).replaceAll('{study_uid}', encodeURIComponent(o.study_uid || '')).replaceAll('{accession}', encodeURIComponent(o.accession_no || ''));
};
module.exports = { testPacs, testTcp, findStudies, viewerUrl };
