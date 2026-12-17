import { get, post, can, canAny, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, debounce, dt, badge, emptyRow, delegate, tabs, barcode, printHtml, confirmDialog, selectField, icon, searchBox, stat } from '../ui.js';

export function actionsFor(s) {
  const a = [];
  if (s.status === 'awaiting_collection' && can('specimens.collect')) a.push(['collect', 'Collect', '']);
  if (s.status === 'collected' && can('specimens.receive')) a.push(['receive', 'Receive', '']);
  if (s.status === 'received' && can('specimens.receive')) a.push(['accept', 'Accept', 'ok']);
  if (['collected', 'received', 'accepted', 'processing'].includes(s.status) && canAny('specimens.receive', 'specimens.manage')) a.push(['reject', 'Reject', 'bad']);
  if (['collected', 'received', 'accepted', 'processing'].includes(s.status) && can('specimens.manage')) a.push(['refer', 'Send out', 'sec']);
  if (s.status === 'rejected' && can('specimens.collect')) a.push(['recollect', 'Recollect', '']);
  if (!s.disposed_at && can('specimens.manage') && s.status !== 'awaiting_collection') a.push(['store', 'Store', 'sec']);
  if (!s.disposed_at && ['completed', 'rejected'].includes(s.status) && can('specimens.manage')) a.push(['dispose', 'Dispose', 'sec']);
  return a;
}
export function specimenTable(rows, { compact = false } = {}) {
  return html`<div class="tw"><table class="t"><thead><tr><th>Specimen</th>${compact ? '' : html`<th>Patient / Request</th>`}<th>Type</th>${compact ? '' : html`<th>Tests</th>`}<th>Status</th><th>Collected</th><th></th></tr></thead><tbody>
    ${rows.length ? rows.map((s) => html`<tr class="sp-${s.status}"><td>${barcode(s.specimen_no, 28)}</td>${compact ? '' : html`<td><b>${s.patient_name}</b><div class="small mute">${s.request_no} ${s.priority && s.priority !== 'routine' ? badge(s.priority) : ''}</div></td>`}
      <td>${s.specimen_type}</td>${compact ? '' : html`<td class="small">${s.tests || ''}</td>`}
      <td>${badge(s.status)}${s.reject_reason ? html`<div class="small mute">${s.reject_reason}</div>` : ''}${s.external_lab ? html`<div class="small mute">→ ${s.external_lab}</div>` : ''}${s.storage_location ? html`<div class="small mute">📍 ${s.storage_location}</div>` : ''}${s.disposed_at ? html`<div class="small mute">Disposed</div>` : ''}</td>
      <td class="small">${s.collected_at ? dt(s.collected_at) : ''}<div class="mute">${s.collected_by_name || ''}</div></td>
      <td class="right nowrap">${actionsFor(s).map(([act, label, kind]) => html`<button class="btn sm ${kind}" data-act="${act}" data-id="${s.id}">${label}</button> `)}<button class="btn sm ghost" data-act="label" data-id="${s.id}" data-no="${s.specimen_no}" data-type="${s.specimen_type}" data-pt="${s.patient_name || ''}">Label</button></td></tr>`) : emptyRow(7, 'No specimens')}</tbody></table></div>`;
}

export function bindSpecimenActions(root, refresh) {
  delegate(root, 'click', 'button[data-act]', async (e, el) => {
    const { act, id } = el.dataset;
    try {
      if (act === 'label') return printHtml('Label', html`<div class="lab"><b>${el.dataset.pt}</b><br>${el.dataset.type}<br>${barcode(el.dataset.no, 40)}</div>`);
      if (act === 'reject') {
        return modal({ title: 'Reject specimen', body: html`<div class="fg">${selectField('Reason category', 'category', state.cfg.reject_reasons)}${field('Details *', 'reason', '', 'placeholder="Describe why the specimen is unsuitable"', 'full')}</div>`,
          actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Reject specimen', kind: 'bad', onClick: async (h) => { const f = formObject(h.body); await post(`/specimens/${id}/reject`, { category: f.category, reason: f.reason || f.category }); toast('Specimen rejected - recollection can be requested', 'ok'); refresh(); } }] });
      }
      if (act === 'refer') { const labs = await get('/labs?status=usable').catch(() => []); return modal({ title: 'Send to approved laboratory', body: labs.length ? html`<div class="fg">${selectField('Approved laboratory *', 'lab_id', [['', 'Choose…'], ...labs.map((l) => [l.id, `${l.name}${l.town ? ' - ' + l.town : ''}`])], '', 'full')}</div><p class="mute small">Only laboratories that are active, approved and within their approval period are listed.</p>` : html`<div class="alert warn">No approved laboratory is registered. An administrator must add one under <b>Approved Labs</b> first.</div>`, actions: [{ label: 'Cancel', onClick: () => {} }, ...(labs.length ? [{ label: 'Mark as sent', kind: '', onClick: async (h) => { await post(`/specimens/${id}/refer`, formObject(h.body)); toast('Marked as referred', 'ok'); refresh(); } }] : [])] }); }
      if (act === 'store') return modal({ title: 'Store specimen', body: html`<div class="fg">${field('Storage location *', 'location', '', 'placeholder="e.g. Fridge 2, Rack B3"', 'full')}</div>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { await post(`/specimens/${id}/store`, formObject(h.body)); toast('Storage recorded', 'ok'); refresh(); } }] });
      if (act === 'dispose') { if (!(await confirmDialog('Record this specimen as disposed? This cannot be undone.', { ok: 'Dispose', danger: true }))) return; await post(`/specimens/${id}/dispose`, {}); toast('Disposal recorded', 'ok'); return refresh(); }
      await post(`/specimens/${id}/${act}`, {}); toast({ collect: 'Specimen collected', receive: 'Specimen received', accept: 'Specimen accepted', recollect: 'Replacement specimen created' }[act], 'ok'); refresh();
    } catch (x) { fail(x); refresh(); }
  });
}

async function page(root, _p, query) {
  let tab = query.tab || 'pending', q = '';
  const groups = { pending: 'awaiting_collection,collected,received', lab: 'accepted,processing', done: 'completed', issues: 'rejected,referred', all: '' };
  const load = async () => {
    const rows = await get('/specimens' + qs({ status: groups[tab], q }));
    mount(root.querySelector('#tbl'), specimenTable(rows)); pipe().catch(() => {});
  };
  mount(root, html`<div class="page-h"><div><h1>Specimens</h1><div class="sub">Collection, receiving, processing and tracking</div></div><div class="grow"></div><div class="toolbar" style="margin:0;padding:8px 12px"><label>Scan barcode</label><input id="scan" class="search" placeholder="Scan or type specimen no. and press Enter" style="width:300px"></div></div>
    <div class="pipe" id="pipe"></div>
    ${tabs([['pending', 'Collection & receiving'], ['lab', 'In laboratory'], ['done', 'Completed'], ['issues', 'Rejected / referred'], ['all', 'All']], tab)}
    <div class="toolbar">${searchBox('q', 'Filter by specimen no., patient or request…')}</div><div id="tbl"></div>`);
  const pipe = async () => {
    const all = await get('/specimens').catch(() => []); const n = (...st) => all.filter((x) => st.includes(x.status)).length;
    mount(root.querySelector('#pipe'), html`${stat(n('awaiting_collection'), 'Awaiting collection', 'warn', 'data-go="pending"')}${stat(n('collected', 'received'), 'Collected / received', 'info', 'data-go="pending"')}${stat(n('accepted', 'processing'), 'In laboratory', '', 'data-go="lab"')}${stat(n('completed'), 'Completed', 'ok', 'data-go="done"')}${stat(n('rejected'), 'Rejected', n('rejected') ? 'bad' : 'neutral', 'data-go="issues"')}${stat(n('referred'), 'Referred out', 'neutral', 'data-go="issues"')}`);
  };
  delegate(root, 'click', '[data-go]', (e, el) => { tab = el.dataset.go; root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab)); load().catch(fail); });
  delegate(root, 'click', '[data-tab]', (e, el) => { tab = el.dataset.tab; root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === el)); load().catch(fail); });
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  const scan = root.querySelector('#scan');
  scan.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !scan.value.trim()) return;
    const rows = await get('/specimens' + qs({ q: scan.value.trim() })).catch(fail);
    if (!rows || !rows.length) toast('No specimen found for that code', 'bad');
    else { tab = 'all'; q = scan.value.trim(); root.querySelector('#q').value = q; root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'all')); await load(); toast(`${rows[0].specimen_no}: ${rows[0].status.replace('_', ' ')}`, 'ok'); }
    scan.value = '';
  });
  bindSpecimenActions(root, load);
  await load();
  return { refresh: load, watch: ['specimen', 'request'] };
}
export default { routes: [{ path: '/specimens', title: 'Specimens', perm: () => can('specimens.view'), render: page }] };
