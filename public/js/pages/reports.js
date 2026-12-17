import { get, post, can, qs, state } from '../api.js';
import { html, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, badge, emptyRow, delegate, searchBox, icon } from '../ui.js';

async function page(root) {
  let q = '', current = true;
  mount(root, html`<div class="page-h"><div><h1>Reports</h1><div class="sub">Only approved results appear in reports. Superseded versions are kept for the record.</div></div></div>
    <div class="toolbar">${searchBox('q', 'Search report no., patient, patient no. or request…')}<label class="chk"><input type="checkbox" id="cur" checked> Latest versions only</label></div>
    <div class="tw"><table class="t"><thead><tr><th>Report</th><th>Issued</th><th>Patient</th><th>Request</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const load = async () => {
    const rows = await get('/reports' + qs({ q, current }));
    mount(root.querySelector('#rows'), html`${rows.length ? rows.map((r) => html`<tr><td><b>${r.report_no}</b> ${r.version > 1 ? html`<span class="badge info">v${r.version} amended</span>` : ''} ${r.superseded ? badge('superseded') : ''}${r.amendment_reason ? html`<div class="small mute">${r.amendment_reason}</div>` : ''}</td>
      <td>${dt(r.created_at)}</td><td>${r.patient_name}<div class="small mute">${r.patient_no}</div></td><td><a href="#/requests/${r.request_id}">${r.request_no}</a></td>
      <td class="right nowrap">${can('reports.generate') ? html`<button class="btn sm sec" data-preview="${r.id}" data-no="${r.report_no}">Preview</button> <a class="btn sm" target="_blank" href="/api/reports/${r.id}/pdf?mode=print">Print</a> <a class="btn sm sec" target="_blank" href="/api/reports/${r.id}/pdf">PDF</a> ` : ''}${can('reports.deliver') ? html`<button class="btn sm sec" data-deliver="${r.id}">Deliver…</button>` : ''}</td></tr>`) : emptyRow(5, 'No reports yet - they are created automatically when results are approved')}`);
  };
  delegate(root, 'click', '[data-preview]', (e, el) => modal({ title: `Report ${el.dataset.no}`, wide: true, body: html`<iframe class="pv" title="Report preview" src="/api/reports/${el.dataset.preview}/pdf"></iframe>`, actions: [{ label: 'Close', onClick: () => {} }, { label: 'Open to print', kind: '', stay: true, onClick: () => { window.open(`/api/reports/${el.dataset.preview}/pdf?mode=print`, '_blank'); return false; } }] }));
  delegate(root, 'click', '[data-deliver]', async (e, el) => {
    const id = Number(el.dataset.deliver); const rep = await get('/reports/' + id);
    const methods = state.cfg.delivery_methods || [];
    modal({ title: `Deliver ${rep.report_no}`, wide: true, body: html`<div class="fg">${selectField('Method', 'method', [...(methods.includes('email') ? [['email', 'Email']] : []), ...(methods.includes('secure_link') ? [['secure_link', 'Secure electronic link']] : [])])}${field('Recipient email / name', 'recipient', '', '', 'full')}</div>
      <p class="mute small">Email is queued while offline and never required for local operation. Secure links expire and have a download limit.</p>
      <h3>Delivery history</h3>${rep.deliveries.length ? html`<table class="t"><tbody>${rep.deliveries.map((d) => html`<tr><td>${dt(d.ts)}</td><td>${d.method}</td><td>${d.recipient || ''}</td><td>${d.status}</td><td>${d.user_name || ''}</td></tr>`)}</tbody></table>` : html`<div class="mute">Not delivered yet</div>`}`,
    actions: [{ label: 'Close', onClick: () => {} }, { label: 'Send / create link', kind: '', onClick: async (h) => {
      const f = formObject(h.body); const r = await post(`/reports/${id}/deliver`, f);
      if (r.path) { const url = location.origin + r.path; try { await navigator.clipboard.writeText(url); } catch (x) { /* clipboard unavailable */ } modal({ title: 'Secure link created', body: html`<p>${r.note}</p><input readonly value="${url}">`, actions: [{ label: 'Done', onClick: () => {} }] }); }
      else toast(`Email ${r.status}`, 'ok');
    } }] });
  });
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  root.querySelector('#cur').onchange = (e) => { current = e.target.checked; load().catch(fail); };
  await load();
  return { refresh: load, watch: ['report'] };
}
export default { routes: [{ path: '/reports', title: 'Reports', perm: () => can('reports.view'), render: page }] };
