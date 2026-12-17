import { get, post, put, can, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, debounce, dt, badge, flag, emptyRow, delegate, tabs, barcode, confirmDialog, esc, searchBox, icon } from '../ui.js';

// ---------- work queues ----------
async function list(root, _p, query) {
  let tab = query.tab || (can('results.approve') && !can('results.enter') ? 'review' : 'queue'), mine = false, q = '', cat = '';
  const cats = can('catalogue.view') ? await get('/catalogue/categories').catch(() => []) : [];
  mount(root, html`<div class="page-h"><h1>Results</h1></div>
    ${tabs([['queue', 'Ready for result entry'], ['review', 'Awaiting verification'], ['done', 'Recently approved']], tab)}
    <div class="toolbar">${searchBox('q', 'Search patient, request or specimen no…')}
      <select id="cat" style="width:auto"><option value="">All categories</option>${cats.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
      <label class="chk"><input type="checkbox" id="mine"> Assigned to me</label></div><div id="tbl"></div>`);
  const load = async () => {
    const rows = await get('/results/worklist' + qs({ tab, mine, q, category_id: cat }));
    mount(root.querySelector('#tbl'), html`<div class="tw"><table class="t"><thead><tr><th>Priority</th><th>Patient</th><th>Test</th><th>Specimen</th><th>${tab === 'done' ? 'Approved' : 'Due'}</th><th>Assigned</th><th>Notes</th></tr></thead><tbody>
      ${rows.length ? rows.map((w) => html`<tr class="click" data-href="#/results/${w.id}"><td>${badge(w.priority)}</td><td><b>${w.patient_name}</b><div class="small mute">${w.request_no}</div></td><td>${w.test_name}<div class="small mute">${w.category || ''}</div></td>
        <td class="mono small">${w.specimen_no}</td><td>${tab === 'done' ? dt(w.approved_at) : w.overdue ? html`<span class="badge bad">Overdue</span> ` : ''}${tab === 'done' ? '' : dt(w.due_at)}</td><td>${w.assigned_name || html`<span class="mute">unassigned</span>`}</td>
        <td>${w.has_critical ? html`<span class="badge bad">CRITICAL</span> ` : ''}${w.was_returned ? html`<span class="badge bad">Returned</span> ` : ''}${w.has_draft && !w.was_returned ? html`<span class="badge warn">Draft</span> ` : ''}${w.status === 'approved' && tab !== 'done' ? html`<span class="badge info">Amendment</span>` : ''}${w.status === 'referred' ? html`<span class="badge warn">External</span>` : ''}</td></tr>`) : emptyRow(7, tab === 'queue' ? 'No investigations are waiting - specimens must be accepted first' : 'Nothing here')}</tbody></table></div>`);
  };
  delegate(root, 'click', '[data-tab]', (e, el) => { tab = el.dataset.tab; root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === el)); load().catch(fail); });
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  root.querySelector('#cat').onchange = (e) => { cat = e.target.value; load().catch(fail); };
  root.querySelector('#mine').onchange = (e) => { mine = e.target.checked; load().catch(fail); };
  await load();
  return { refresh: load, watch: ['result', 'specimen', 'request'] };
}

// ---------- entry / review ----------
const liveFlag = (p, v) => {
  v = (v ?? '').trim(); if (v === '') return '';
  if (p.result_type === 'qualitative') return p.abnormal_options.includes(v) ? 'A' : '';
  if (p.result_type !== 'numeric') return '';
  const n = Number(v); if (!Number.isFinite(n)) return '?';
  if (p.critical_low !== null && n <= p.critical_low) return 'LL'; if (p.critical_high !== null && n >= p.critical_high) return 'HH';
  const r = p.range; if (r && r.low !== null && n < r.low) return 'L'; if (r && r.high !== null && n > r.high) return 'H'; return '';
};

async function entry(root, { id }) {
  let dirty = false, it;
  const paint = async (keepDraft) => {
    const saved = keepDraft ? collect() : null;
    it = await get('/results/items/' + id);
    dirty = false;
    const open = it.open_set, rel = it.released_set;
    const submitted = open && open.status === 'submitted';
    const amending = open && open.amends_set_id;
    const specOk = ['accepted', 'processing', 'referred', 'completed'].includes(it.specimen_status);
    const editable = !submitted && specOk && (it.status !== 'approved' || amending) && (can('results.enter') || (amending && can('results.amend')));
    const shown = open || rel;
    const vals = Object.fromEntries((shown ? shown.values : []).map((v) => [v.parameter_id, v]));
    const crit = shown && shown.has_critical;
    mount(root, html`<div class="page-h"><a href="#/results">&larr; Results</a><h1>${it.test_name}</h1>${badge(open ? (submitted ? 'submitted' : open.status) : it.status)} ${badge(it.priority)}<div class="grow"></div>
      ${can('results.reassign') ? html`<button class="btn sec sm" id="assign">Assign…</button>` : ''}</div>
      ${crit ? html`<div class="alert bad"><b>CRITICAL VALUE(S)</b> present - notify the requesting clinician according to policy.</div>` : ''}
      ${open && open.source && !submitted ? html`<div class="alert"><b>Imported from the analyser</b> (${open.source.replace('analyser:', '')}). These values were received automatically and are a <b>draft</b>: check them against the instrument printout, then submit for verification.</div>` : ''}
      ${open && open.status === 'returned' ? html`<div class="alert bad"><b>Returned for correction:</b> ${open.return_reason}</div>` : ''}
      ${amending ? html`<div class="alert warn"><b>Amendment in progress</b> (reason: ${open.amendment_reason}). The previously approved result remains released until this version is approved.</div>` : ''}
      ${it.status === 'approved' && !open ? html`<div class="alert ok">Approved and released ${dt(it.approved_at)}. Approved results are read-only; use <b>Amend</b> to correct them (a reason is recorded).</div>` : ''}
      ${!specOk && !shown ? html`<div class="alert warn">The specimen (${it.specimen_status.replace('_', ' ')}) has not been accepted yet.</div>` : ''}
      ${it.outsourced ? html`<div class="alert">Outsourced test${it.test_external_lab ? ' - ' + it.test_external_lab : ''}: enter the result received from the external laboratory.</div>` : ''}
      <div class="cols c2"><div class="card"><dl class="kv"><dt>Patient</dt><dd>${can('patients.view') ? html`<a href="#/patients/${it.patient_id}">${it.patient_name}</a>` : it.patient_name} <span class="mono mute">${it.patient_no}</span></dd><dt>Age / Sex</dt><dd>${it.age} / ${it.sex}</dd><dt>Request</dt><dd>${it.request_no}</dd><dt>Clinical notes</dt><dd>${it.clinical_notes || '-'}</dd></dl></div>
        <div class="card"><dl class="kv"><dt>Specimen</dt><dd>${barcode(it.specimen_no, 30)} ${it.specimen_type}</dd><dt>Collected</dt><dd>${dt(it.collected_at)} ${it.collected_by_name ? 'by ' + it.collected_by_name : ''}</dd><dt>Method</dt><dd>${it.method || '-'}</dd><dt>Assigned to</dt><dd>${it.assigned_name || 'Unassigned'}</dd></dl></div></div>
      <div class="card"><h2>Results</h2><div class="tw" style="max-height:none"><table class="rt"><thead><tr><th>Parameter</th><th>Result</th><th>Flag</th><th>Unit</th><th>Reference interval</th><th>Comment</th></tr></thead><tbody>
        ${it.parameters.map((p) => { const v = (saved && saved[p.id]) || vals[p.id] || {}; const val = v.value ?? '';
          const input = !editable ? html`<b>${val}</b>` : p.result_type === 'qualitative' ? html`<select data-p="${p.id}"><option value=""></option>${p.options.map((o) => html`<option ${o === val ? raw('selected') : ''}>${o}</option>`)}</select>` :
            p.result_type === 'text' ? html`<textarea data-p="${p.id}" rows="2">${val}</textarea>` : html`<input data-p="${p.id}" inputmode="decimal" value="${val}" autocomplete="off">`;
          const fl0 = editable ? liveFlag(p, val) : v.flag; return html`<tr data-row="${p.id}" class="${['LL', 'HH'].includes(fl0) ? 'crit' : fl0 ? 'abn' : ''}"><td><b>${p.name}</b></td><td>${input}</td><td data-flag>${flag(editable ? liveFlag(p, val) : v.flag)}</td><td class="mute">${p.unit}</td><td class="mute">${(shown && vals[p.id] && vals[p.id].ref_text) || p.ref_display}</td>
          <td>${editable ? html`<input data-c="${p.id}" value="${v.comment || ''}" placeholder="optional">` : v.comment || ''}</td></tr>`; })}</tbody></table></div>
        <div class="cols c2" style="margin-top:14px"><div class="fld"><label>Laboratory observations / comment</label>${editable ? html`<textarea id="comment" rows="3">${saved ? saved._comment : shown?.comment || ''}</textarea>` : html`<div>${shown?.comment || '-'}</div>`}</div>
          <div class="fld"><label>Interpretation</label>${editable ? html`<textarea id="interp" rows="3">${saved ? saved._interp : shown?.interpretation || ''}</textarea>` : html`<div>${shown?.interpretation || '-'}</div>`}</div></div>
        <div id="stale" class="alert warn hidden" style="margin-top:12px">These results were updated at another workstation. <button class="btn sm" id="reload">Reload latest</button></div>
        <div class="row" style="margin-top:14px">
          ${editable && !it.assigned_to && can('results.enter') ? html`<button class="btn sec" id="claim">Take this investigation</button>` : ''}
          ${editable ? html`<button class="btn sec" id="save">Save draft</button><button class="btn" id="submit">Submit for verification</button>` : ''}
          ${submitted && can('results.approve') ? html`<button class="btn ok" id="approve">Approve & release</button><button class="btn bad" id="return">Return for correction</button>` : ''}
          ${submitted && !can('results.approve') ? html`<span class="badge info">Locked - awaiting verification</span>` : ''}
          ${it.status === 'approved' && !open && can('results.amend') ? html`<button class="btn sec" id="amend">Amend result…</button>` : ''}</div></div>
      <div class="card"><h2>Version history & audit</h2>${it.sets.length ? it.sets.map((s) => html`<div class="hist"><b>Version ${s.version}</b> ${badge(s.status)} ${s.has_critical ? html`<span class="badge bad">critical</span>` : ''}
        <div class="small mute">Entered by ${s.entered_by_name || '-'} ${dt(s.entered_at)}${s.submitted_by_name ? ` · submitted by ${s.submitted_by_name} ${dt(s.submitted_at)}` : ''}${s.approved_by_name ? ` · approved by ${s.approved_by_name} ${dt(s.approved_at)}` : ''}</div>
        ${s.amendment_reason ? html`<div class="small"><b>Amendment reason:</b> ${s.amendment_reason}</div>` : ''}${s.return_reason ? html`<div class="small"><b>Returned:</b> ${s.return_reason}</div>` : ''}
        <div class="small">${s.values.map((v) => html`${v.parameter_name}: <b>${v.value}</b> ${v.unit} ${flag(v.flag)}; `)}</div></div>`) : html`<div class="mute">No results recorded yet.</div>`}</div>`);
    wire(editable, submitted);
  };

  function collect() {
    const o = {};
    root.querySelectorAll('[data-p]').forEach((el) => { o[el.dataset.p] = { ...(o[el.dataset.p] || {}), value: el.value }; });
    root.querySelectorAll('[data-c]').forEach((el) => { o[el.dataset.c] = { ...(o[el.dataset.c] || {}), comment: el.value }; });
    o._comment = root.querySelector('#comment')?.value || ''; o._interp = root.querySelector('#interp')?.value || '';
    return o;
  }
  const payload = () => {
    const c = collect();
    return { values: it.parameters.map((p) => ({ parameter_id: p.id, value: (c[p.id] || {}).value ?? '', comment: (c[p.id] || {}).comment || '' })), comment: c._comment, interpretation: c._interp, rev: it.open_set ? it.open_set.rev : undefined };
  };
  const save = async () => { await put('/results/items/' + id, payload()); await paint(); };

  function wire(editable, submitted) {
    const on = (sel, fn) => { const el = root.querySelector(sel); if (el) el.onclick = async (e) => { e.target.disabled = true; try { await fn(); } catch (x) { fail(x); if (x.status === 409) paint(); } finally { e.target.disabled = false; } }; };
    root.querySelectorAll('[data-p]').forEach((el) => el.addEventListener('input', () => {
      dirty = true; const p = it.parameters.find((x) => x.id === Number(el.dataset.p));
      { const fl = liveFlag(p, el.value), tr = el.closest('tr'); tr.querySelector('[data-flag]').innerHTML = flag(fl).__raw || ''; tr.className = ['LL', 'HH'].includes(fl) ? 'crit' : fl ? 'abn' : ''; }
    }));
    root.querySelectorAll('[data-c],#comment,#interp').forEach((el) => el.addEventListener('input', () => { dirty = true; }));
    on('#save', async () => { await save(); toast('Draft saved', 'ok'); });
    on('#claim', async () => { await post(`/results/items/${id}/claim`); await paint(true); });
    on('#submit', async () => {
      await put('/results/items/' + id, payload());
      try { await post(`/results/items/${id}/submit`, {}); }
      catch (x) {
        if (x.body.code !== 'incomplete') throw x;
        if (!(await confirmDialog(`These parameters have no result: ${x.body.missing.join(', ')}. Submit anyway?`, { ok: 'Submit incomplete', danger: true }))) { await paint(); return; }
        await post(`/results/items/${id}/submit`, { allow_incomplete: true });
      }
      toast('Submitted for verification', 'ok'); await paint();
    });
    on('#approve', async () => {
      if (!(await confirmDialog('Approve and release these results? They become part of the patient report.', { ok: 'Approve & release' }))) return;
      const r = await post(`/results/items/${id}/approve`, { rev: it.open_set.rev });
      toast(r.report ? `Approved - report ${r.report.report_no} ${r.report.created ? 'generated' : 'unchanged'}` : 'Approved and released', 'ok'); await paint();
    });
    on('#return', async () => { const reason = await confirmDialog('The scientist will be asked to correct and resubmit.', { title: 'Return for correction', ok: 'Return', danger: true, input: 'Reason for return' }); if (!reason) return; await post(`/results/items/${id}/return`, { reason }); toast('Returned for correction', 'ok'); await paint(); });
    on('#amend', async () => { const reason = await confirmDialog('The approved result stays released until the amended version is approved. A new report version will be issued.', { title: 'Amend approved result', ok: 'Start amendment', input: 'Reason for amendment' }); if (!reason) return; await post(`/results/items/${id}/amend`, { reason }); toast('Amendment started', 'ok'); await paint(); });
    on('#reload', async () => paint());
    const as = root.querySelector('#assign');
    if (as) as.onclick = async () => {
      const staff = await get('/users/staff');
      modal({ title: 'Assign investigation', body: html`<div class="fld"><label>Staff member</label><select name="user_id"><option value="">- unassigned -</option>${staff.map((s) => html`<option value="${s.id}">${s.full_name} (${s.role})</option>`)}</select></div>`,
        actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Assign', kind: '', onClick: async (h) => { const v = formObject(h.body).user_id; await post(`/results/items/${id}/assign`, { user_id: v ? Number(v) : null }); toast('Assigned', 'ok'); paint(); } }] });
    };
  }
  await paint();
  const refresh = async () => {
    if (!dirty) return paint();
    const s = root.querySelector('#stale'); if (s) s.classList.remove('hidden'); // never overwrite what the user is typing
  };
  return { refresh, watch: ['result', 'specimen'] };
}

export default { routes: [
  { path: '/results', title: 'Results', perm: () => can('results.view'), render: list },
  { path: '/results/:id', title: 'Result entry', perm: () => can('results.view'), render: entry },
] };
