import { get, post, put, can, qs, state } from '../api.js';
import { html, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, dd, money, badge, emptyRow, delegate, confirmDialog, esc, icon, avatar, initials, searchBox, stat } from '../ui.js';

const patientForm = (p = {}, corporates = []) => html`<div class="fg">
  ${field('Full name *', 'full_name', p.full_name, 'required', 'full')}
  ${selectField('Sex *', 'sex', [['F', 'Female'], ['M', 'Male'], ['O', 'Other']], p.sex || 'F')}
  ${field('Date of birth', 'dob', p.dob, 'type="date" max="' + new Date().toISOString().slice(0, 10) + '"')}
  ${field('…or age in years (if DOB unknown)', 'age_years', p.dob ? '' : p.age_years, 'type="number" min="0" max="130"')}
  ${field('Telephone', 'phone', p.phone, 'type="tel"')}
  ${field('Residential address', 'address', p.address, '', 'full')}
  ${field('Emergency contact name', 'emergency_name', p.emergency_name)}${field('Emergency contact phone', 'emergency_phone', p.emergency_phone, 'type="tel"')}
  ${field('Referring doctor', 'referring_doctor', p.referring_doctor)}${field('Referring facility', 'referring_facility', p.referring_facility)}
  ${selectField('Corporate / referred client', 'corporate_id', [['', '- none -'], ...corporates.filter((c) => c.active || c.id === p.corporate_id).map((c) => [c.id, c.name])], p.corporate_id || '')}
  ${field('Corporate reference / staff no.', 'corporate_ref', p.corporate_ref)}</div>`;

function payload(h) {
  const f = formObject(h.body);
  return { ...f, dob: f.dob || null, age_years: f.dob ? null : f.age_years === '' ? undefined : Number(f.age_years), corporate_id: f.corporate_id ? Number(f.corporate_id) : null };
}

export async function registerPatient(onDone) {
  const corporates = await get('/corporates');
  modal({ title: 'Register patient', wide: true, body: patientForm({}, corporates), actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Register', kind: '', onClick: async (h) => {
    try {
      const p = await post('/patients', payload(h)); toast(`Registered ${p.patient_no}`, 'ok'); onDone && onDone(p);
    } catch (e) {
      if (e.body.code !== 'duplicate') throw e;
      const ok = await confirmDialog(html`<b>Possible duplicate</b> - these patients look similar:<ul>${e.body.duplicates.map((d) => html`<li>${d.patient_no} - ${d.full_name} (${d.phone || 'no phone'})</li>`)}</ul>Register as a new patient anyway?`, { title: 'Duplicate check', ok: 'Register anyway', danger: true });
      if (!ok) return false;
      const p = await post('/patients', { ...payload(h), force: true }); toast(`Registered ${p.patient_no}`, 'ok'); onDone && onDone(p);
    }
  } }] });
}

async function list(root, query) {
  let q = '';
  mount(root, html`<div class="page-h"><div><h1>Patients</h1><div class="sub">Register, search and review patient records</div></div><div class="grow"></div>${can('patients.create') ? html`<button class="btn" id="new">${icon('userplus')} Register patient</button>` : ''}</div>
    <div class="toolbar">${searchBox('q', 'Search by name, patient number or telephone…', 'autofocus')}<span class="mute small" id="cnt"></span></div>
    <div class="tw"><table class="t"><thead><tr><th>Patient no.</th><th>Patient</th><th>Age / Sex</th><th>Telephone</th><th>Registered</th><th class="num">Balance</th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const load = async () => {
    const rows = await get('/patients' + qs({ q }));
    root.querySelector('#cnt').textContent = `${rows.length} patient(s)${rows.length >= 50 ? ' shown - refine the search to narrow down' : ''}`;
    mount(root.querySelector('#rows'), html`${rows.length ? rows.map((p) => html`<tr class="click" data-href="#/patients/${p.id}"><td class="mono">${p.patient_no}</td><td><div class="pname">${avatar(p.full_name)}<div><b>${p.full_name}</b>${p.corporate_name ? html` <span class="badge info">${p.corporate_name}</span>` : ''}</div></div></td>
      <td>${p.age} / ${p.sex}</td><td>${p.phone}</td><td>${dd(p.registered_at)}</td><td class="num">${p.balance > 0 ? html`<span class="badge warn">${money(p.balance)}</span>` : ''}</td></tr>`) : emptyRow(6, q ? 'No matching patients. Check the spelling or register a new patient.' : 'No patients registered yet')}`);
  };
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  const nw = root.querySelector('#new'); if (nw) nw.onclick = () => registerPatient((p) => { location.hash = '#/patients/' + p.id; });
  await load();
  if (query.new && nw) nw.click();
  return { refresh: load, watch: ['patient'] };
}

async function profile(root, { id }) {
  const paint = async () => {
    const d = await get('/patients/' + id);
    const p = d.patient;
    mount(root, html`<div class="profile-h"><div class="big-av">${initials(p.full_name)}</div><div class="grow"><a class="back" href="#/patients">&larr; All patients</a><h1>${p.full_name}</h1>
        <div class="meta"><span class="chip mono">${p.patient_no}</span><span class="chip">${p.age} · ${{ M: 'Male', F: 'Female', O: 'Other' }[p.sex]}</span>${p.phone ? html`<span class="chip">${p.phone}</span>` : ''}${p.corporate_name ? html`<span class="chip">${p.corporate_name}</span>` : ''}</div></div>
        <div class="row">${can('patients.update') ? html`<button class="btn sec" id="edit">Edit details</button>` : ''}${can('patients.merge') ? html`<button class="btn sec" id="merge">Merge duplicate…</button>` : ''}${can('requests.create') ? html`<a class="btn" style="background:#fff;color:#123B63" href="#/requests/new?patient=${p.id}">+ New request</a>` : ''}</div></div>
      <div class="stats">${stat(d.visits.length, 'Visits', 'info')}${stat(d.pending.length, 'Pending tests', d.pending.length ? 'warn' : '')}${stat(d.completed.length, 'Completed tests', 'ok')}${stat(d.reports.length, 'Reports issued', 'neutral')}${can('billing.view') ? stat(money(d.outstanding_balance, state.cfg.currency), 'Outstanding balance', d.outstanding_balance > 0 ? 'bad' : 'ok') : ''}</div>
      <div class="cols c2"><div class="card"><h2>Demographics</h2><dl class="kv"><dt>Age / Sex</dt><dd>${p.age} / ${{ M: 'Male', F: 'Female', O: 'Other' }[p.sex]}</dd><dt>Date of birth</dt><dd>${p.dob ? dd(p.dob) : 'Not recorded (age estimated)'}</dd>
        <dt>Telephone</dt><dd>${p.phone || '-'}</dd><dt>Address</dt><dd>${p.address || '-'}</dd><dt>Emergency contact</dt><dd>${[p.emergency_name, p.emergency_phone].filter(Boolean).join(' - ') || '-'}</dd>
        <dt>Referring doctor</dt><dd>${p.referring_doctor || '-'}</dd><dt>Referring facility</dt><dd>${p.referring_facility || '-'}</dd><dt>Corporate</dt><dd>${p.corporate_name ? `${p.corporate_name} ${p.corporate_ref || ''}` : '-'}</dd><dt>Registered</dt><dd>${dt(p.registered_at)}</dd></dl></div>
      <div class="card"><h2>Investigations</h2><div class="row" style="margin-bottom:8px"><span class="badge warn">${d.pending.length} pending</span><span class="badge ok">${d.completed.length} completed</span><span class="badge">${d.visits.length} visits</span></div>
        <div class="tw" style="max-height:260px"><table class="t"><tbody>${d.investigations.length ? d.investigations.map((i) => html`<tr class="click" data-href="#/requests/${i.request_id}"><td>${i.test_name}</td><td class="mute small">${i.request_no}</td><td>${badge(i.status)}</td></tr>`) : emptyRow(3, 'No investigations yet')}</tbody></table></div></div></div>
      <div class="cols c2"><div class="card"><h2>Visit history</h2><div class="tw"><table class="t"><thead><tr><th>Request</th><th>Date</th><th>Status</th><th class="num">Total</th><th class="num">Balance</th></tr></thead><tbody>
        ${d.visits.length ? d.visits.map((v) => html`<tr class="click" data-href="#/requests/${v.id}"><td>${v.request_no}</td><td>${dd(v.created_at)}</td><td>${badge(v.status)}</td><td class="num">${money(v.total)}</td><td class="num">${v.balance > 0 ? money(v.balance) : badge('paid')}</td></tr>`) : emptyRow(5, 'No visits')}</tbody></table></div></div>
      <div class="card"><h2>Reports</h2><div class="tw"><table class="t"><thead><tr><th>Report</th><th>Request</th><th>Issued</th><th></th></tr></thead><tbody>
        ${d.reports.length ? d.reports.map((r) => html`<tr><td>${r.report_no} ${r.version > 1 ? html`<span class="badge info">v${r.version}</span>` : ''} ${r.superseded ? badge('superseded') : ''}</td><td class="mute">${r.request_no}</td><td>${dd(r.created_at)}</td>
          <td>${can('reports.generate') ? html`<a class="btn sm sec" target="_blank" href="/api/reports/${r.id}/pdf">View PDF</a>` : ''}</td></tr>`) : emptyRow(4, 'No approved reports yet')}</tbody></table></div></div></div>`);
    const mg = root.querySelector('#merge');
    if (mg) mg.onclick = () => {
      let target = null;
      const m = modal({ title: `Merge ${p.full_name} into another record`, body: html`<div class="alert warn">Use this when <b>${p.full_name} (${p.patient_no})</b> is a duplicate. All their visits, results and invoices move to the record you choose; this record is retired (kept for audit, never deleted).</div>
        <div class="fld"><label>Find the correct patient</label><input id="mq" placeholder="Name, number or phone"></div><div id="mres" class="tw" style="max-height:220px;margin-top:8px"></div>`,
      actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Merge into selected', kind: 'bad', onClick: async () => { if (!target) { toast('Select the patient to keep', 'bad'); return false; } await post(`/patients/${id}/merge`, { into_id: target }); toast('Merged', 'ok'); location.hash = '#/patients/' + target; } }] });
      const find = debounce(async () => { const rows = (await get('/patients' + qs({ q: m.body.querySelector('#mq').value, limit: 8 }))).filter((x) => x.id !== p.id);
        mount(m.body.querySelector('#mres'), html`<table class="t"><tbody>${rows.map((x) => html`<tr class="click" data-t="${x.id}"><td class="mono">${x.patient_no}</td><td><b>${x.full_name}</b></td><td>${x.age} / ${x.sex}</td><td>${x.phone}</td></tr>`)}</tbody></table>`); }, 250);
      m.body.querySelector('#mq').addEventListener('input', find);
      delegate(m.body, 'click', '[data-t]', (ev, row) => { target = Number(row.dataset.t); m.body.querySelectorAll('[data-t]').forEach((r2) => { r2.style.background = r2 === row ? 'var(--blue-m)' : ''; }); });
    };
    const e = root.querySelector('#edit');
    if (e) e.onclick = async () => {
      const corporates = await get('/corporates');
      modal({ title: 'Edit patient', wide: true, body: patientForm(p, corporates), actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save changes', kind: '', onClick: async (h) => {
        try { await put('/patients/' + id, { ...payload(h), rev: p.rev }); toast('Patient updated', 'ok'); paint(); } catch (x) { if (x.status === 409) { toast(x.message, 'bad'); paint(); } else throw x; }
      } }] });
    };
  };
  await paint();
  return { refresh: paint, watch: ['patient', 'request', 'result', 'report', 'invoice'] };
}

export default { routes: [
  { path: '/patients', title: 'Patients', perm: () => can('patients.view'), render: list },
  { path: '/patients/:id', title: 'Patient', perm: () => can('patients.view'), render: profile },
] };
