import { get, post, can, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, badge, emptyRow, delegate, tabs, stat, icon, searchBox, confirmDialog, barcode } from '../ui.js';

const MOD_NAMES = { XR: 'X-ray', US: 'Ultrasound', CT: 'CT', MR: 'MRI', MG: 'Mammography', NM: 'Nuclear medicine', DX: 'Digital radiography', ECG: 'ECG', OT: 'Other' };
const GROUPS = { todo: 'ordered', report: 'performed', done: 'reported', all: '' };

async function page(root, _p, query) {
  let tab = query.tab || 'todo', q = '', all = [];
  const canOrder = can('imaging.order'), canReport = can('imaging.report');
  const rowActions = (o) => html`${o.status !== 'cancelled' && canOrder && o.status !== 'reported' ? html`<button class="btn sm sec" data-sync="${o.id}">Check PACS</button> ` : ''}${o.pacs_study_id ? html`<button class="btn sm" data-view="${o.id}">Open images</button> ` : ''}<button class="btn sm ${o.status === 'performed' && canReport ? '' : 'sec'}" data-open="${o.id}">${o.status === 'performed' && canReport ? 'Report' : 'Details'}</button>`;
  const load = async () => {
    const rows = await get('/imaging' + qs({ status: GROUPS[tab], q }));
    all = (await get('/imaging').catch(() => rows));
    const n = (s) => all.filter((o) => o.status === s).length;
    mount(root.querySelector('#stats'), html`${stat(n('ordered'), 'Waiting for the scan', n('ordered') ? 'warn' : 'neutral')}${stat(n('performed'), 'Awaiting report', n('performed') ? 'info' : 'neutral')}${stat(n('reported'), 'Reported', 'ok')}${stat(all.filter((o) => o.priority !== 'routine' && ['ordered', 'performed'].includes(o.status)).length, 'Urgent / STAT open', 'bad')}`);
    mount(root.querySelector('#tbl'), html`<div class="tw"><table class="t"><thead><tr><th>Accession</th><th>Patient</th><th>Procedure</th><th>Priority</th><th>Status</th><th>Ordered</th><th></th></tr></thead><tbody>
      ${rows.length ? rows.map((o) => html`<tr class="sp-${o.status === 'ordered' ? 'awaiting_collection' : o.status === 'performed' ? 'accepted' : o.status === 'reported' ? 'completed' : 'rejected'}"><td>${barcode(o.accession_no, 26)}</td><td><b>${o.patient_name}</b><div class="small mute">${o.patient_no}</div></td>
        <td>${o.procedure_name}<div class="small mute"><span class="badge info">${o.modality}</span> ${MOD_NAMES[o.modality] || ''}${o.modality_name ? ' · ' + o.modality_name : ''}</div></td><td>${badge(o.priority)}</td><td>${badge(o.status)}${o.report_versions > 1 ? html` <span class="badge info">v${o.report_versions}</span>` : ''}${o.study_date ? html`<div class="small mute">Study ${o.study_date}</div>` : ''}</td>
        <td class="small">${dt(o.created_at)}<div class="mute">${o.created_by_name || ''}</div></td><td class="right nowrap">${rowActions(o)}</td></tr>`) : emptyRow(7, 'No imaging orders here')}</tbody></table></div>`);
  };
  mount(root, html`<div class="page-h"><div><h1>Imaging</h1><div class="sub">Imaging orders, PACS studies and radiology reports</div></div><div class="grow"></div>${canOrder ? html`<button class="btn" id="new">${icon('scan')} New imaging order</button>` : ''}</div>
    <div class="stats" id="stats"></div>${tabs([['todo', 'To be performed'], ['report', 'Awaiting report'], ['done', 'Reported'], ['all', 'All']], tab)}<div class="toolbar">${searchBox('q', 'Search accession no., patient or procedure…')}</div><div id="tbl"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { tab = el.dataset.tab; root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === el)); load().catch(fail); });
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));

  delegate(root, 'click', '[data-sync]', async (e, el) => { el.disabled = true; el.textContent = 'Checking…'; try { const r = await post(`/imaging/${el.dataset.sync}/sync`); toast(r.found ? 'Study found and linked' : r.message, r.found ? 'ok' : ''); } catch (x) { fail(x); } load(); });
  delegate(root, 'click', '[data-view]', async (e, el) => { try { const r = await get(`/imaging/${el.dataset.view}/viewer`); window.open(r.url, '_blank', 'noopener'); } catch (x) { fail(x); } });
  delegate(root, 'click', '[data-open]', (e, el) => detail(Number(el.dataset.open)).catch(fail));

  async function detail(id) {
    const o = await get('/imaging/' + id), cur = o.reports[0];
    const editable = canReport && ['performed', 'reported'].includes(o.status);
    modal({ title: `${o.procedure_name} - ${o.patient_name}`, wide: true, body: html`<div class="cols c2"><dl class="kv"><dt>Accession</dt><dd class="mono">${o.accession_no}</dd><dt>Patient</dt><dd>${o.patient_name} <span class="mono mute">${o.patient_no}</span></dd><dt>Modality</dt><dd>${MOD_NAMES[o.modality] || o.modality}${o.modality_name ? ' · ' + o.modality_name : ''}</dd><dt>Priority</dt><dd>${badge(o.priority)}</dd><dt>Status</dt><dd>${badge(o.status)}</dd></dl>
      <dl class="kv"><dt>Clinical info</dt><dd>${o.clinical_info || '-'}</dd><dt>Referred by</dt><dd>${o.referring_doctor || '-'}</dd><dt>PACS</dt><dd>${o.pacs_name || '-'}</dd><dt>Study</dt><dd>${o.study_uid ? html`<span class="mono small">${o.study_uid}</span>` : 'Not linked yet'}</dd>${o.cancel_reason ? html`<dt>Cancelled</dt><dd>${o.cancel_reason}</dd>` : ''}</dl></div>
      ${editable ? html`<h3 style="margin-top:16px">${cur ? 'Amend report' : 'Write report'}</h3><div class="fg"><div class="fld full"><label>Findings *</label><textarea name="findings" rows="5">${cur ? cur.findings : ''}</textarea></div><div class="fld full"><label>Impression *</label><textarea name="impression" rows="3">${cur ? cur.impression : ''}</textarea></div>
        ${cur ? field('Reason for amendment *', 'amendment_reason', '', '', 'full') : ''}</div>` : ''}
      <h3 style="margin-top:16px">Report history</h3>${o.reports.length ? o.reports.map((r) => html`<div class="hist"><b>Version ${r.version}</b> ${r.superseded ? badge('superseded') : badge('approved', 'Current')}<div class="small mute">${r.reported_by_name || ''} · ${dt(r.reported_at)}${r.amendment_reason ? ' · Reason: ' + r.amendment_reason : ''}</div><div style="white-space:pre-wrap"><b>Findings:</b> ${r.findings}</div><div style="white-space:pre-wrap"><b>Impression:</b> ${r.impression}</div></div>`) : html`<div class="mute">No report yet.</div>`}`,
    actions: [{ label: 'Close', onClick: () => {} }, ...(canOrder && ['ordered', 'performed'].includes(o.status) ? [{ label: 'Cancel order', kind: 'bad', stay: true, onClick: async (h) => { const reason = await confirmDialog('The order will be cancelled and kept for the record.', { title: 'Cancel imaging order', ok: 'Cancel order', danger: true, input: 'Reason *' }); if (!reason) return false; await post(`/imaging/${id}/cancel`, { reason }); toast('Order cancelled', 'ok'); h.close(); load(); return false; } }] : []),
      ...(editable ? [{ label: cur ? 'Save amended report' : 'Issue report', kind: 'ok', onClick: async (h) => { await post(`/imaging/${id}/report`, formObject(h.body)); toast('Report saved', 'ok'); load(); } }] : [])] });
  }

  if (canOrder) root.querySelector('#new').onclick = async () => {
    const [mods, eq] = await Promise.all([get('/imaging/modalities'), can('equipment.view') ? get('/equipment').catch(() => []) : []]);
    let patient = null;
    const m = modal({ title: 'New imaging order', wide: true, body: html`<div class="fld"><label>Patient *</label><input id="pq" placeholder="Search by name, number or phone…" autocomplete="off"></div><div id="pres" class="tw" style="max-height:170px;margin:8px 0"></div><div id="psel" class="alert hidden"></div>
      <div class="fg">${selectField('Modality *', 'modality', mods.map((x) => [x, `${x} - ${MOD_NAMES[x] || x}`]))}${field('Procedure *', 'procedure_name', '', 'placeholder="e.g. Chest X-ray PA"')}${selectField('Priority', 'priority', [['routine', 'Routine'], ['urgent', 'Urgent'], ['stat', 'STAT']])}${field('Referring doctor', 'referring_doctor')}
      ${eq.some((e) => e.kind === 'modality' && e.active) ? selectField('Imaging machine', 'modality_id', [['', '- any -'], ...eq.filter((e) => e.kind === 'modality' && e.active).map((e) => [e.id, e.name])]) : ''}${eq.some((e) => e.kind === 'pacs' && e.active) ? selectField('PACS', 'pacs_id', [['', '- default -'], ...eq.filter((e) => e.kind === 'pacs' && e.active).map((e) => [e.id, e.name])]) : ''}
      <div class="fld full"><label>Clinical information</label><textarea name="clinical_info" rows="2"></textarea></div></div><p class="mute small">The accession number created here must be entered at the scanner (or sent by worklist) so the study can be matched. The patient number is the patient ID.</p>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Create order', onClick: async (h) => { if (!patient) { toast('Select a patient first', 'bad'); return false; } const f = formObject(h.body); delete f.pq; const o = await post('/imaging', { ...f, patient_id: patient.id, modality_id: f.modality_id || null, pacs_id: f.pacs_id || null }); toast(`Order ${o.accession_no} created`, 'ok'); load(); } }] });
    const find = debounce(async () => { const v = m.body.querySelector('#pq').value.trim(); if (v.length < 2) return; const rows = await get('/patients' + qs({ q: v, limit: 6 }));
      mount(m.body.querySelector('#pres'), html`<table class="t"><tbody>${rows.map((p) => html`<tr class="click" data-p="${p.id}" data-n="${p.full_name} (${p.patient_no})"><td class="mono">${p.patient_no}</td><td><b>${p.full_name}</b></td><td>${p.age} / ${p.sex}</td><td>${p.phone}</td></tr>`)}</tbody></table>`); }, 250);
    m.body.querySelector('#pq').addEventListener('input', find);
    delegate(m.body, 'click', '[data-p]', (ev, row) => { patient = { id: Number(row.dataset.p) }; const s = m.body.querySelector('#psel'); s.textContent = 'Patient: ' + row.dataset.n; s.classList.remove('hidden'); m.body.querySelector('#pres').innerHTML = ''; });
  };
  await load();
  return { refresh: load, watch: ['imaging'] };
}
export default { routes: [{ path: '/imaging', title: 'Imaging', perm: () => can('imaging.view'), render: page }] };
