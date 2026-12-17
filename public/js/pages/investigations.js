import { get, post, put, can, canAny, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, dd, money, badge, emptyRow, delegate, tabs, barcode, printHtml, today, esc, confirmDialog, searchBox, icon, stat } from '../ui.js';
import { registerPatient } from './patients.js';
import { specimenTable, bindSpecimenActions } from './specimens.js';
import { paymentModal } from './finance.js';

const DAY = 365.25;
const yrs = (days) => (days === null || days === undefined ? '' : +(days / DAY).toFixed(2));

// ---------------- request list ----------------
async function requestList(root) {
  let q = '', status = '';
  mount(root, html`<div class="toolbar">${searchBox('q', 'Search request no., patient name or number…')}
    <select id="st" style="width:auto"><option value="">All statuses</option><option value="open">Open</option><option value="in_progress">In progress</option><option value="completed">Completed</option></select><div class="grow"></div>
    ${can('requests.create') ? html`<a class="btn" href="#/requests/new">${icon('clipboard')} New request</a>` : ''}</div>
    <div class="stats" id="rstats"></div>
    <div class="tw"><table class="t"><thead><tr><th>Request</th><th>Date</th><th>Patient</th><th>Priority</th><th>Progress</th><th>Invoice</th><th class="num">Balance</th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const load = async () => {
    const rows = await get('/requests' + qs({ q, status }));
    const c = (s) => rows.filter((r) => r.status === s).length, owed = rows.reduce((a, r) => a + (r.balance > 0 ? r.balance : 0), 0);
    mount(root.querySelector('#rstats'), html`${stat(rows.length, 'Requests shown', 'info')}${stat(c('open'), 'Open', c('open') ? 'warn' : '')}${stat(c('in_progress'), 'In progress')}${stat(c('completed'), 'Completed', 'ok')}${can('billing.view') ? stat(money(owed, state.cfg.currency), 'Balance owed', owed ? 'bad' : 'ok') : ''}`);
    mount(root.querySelector('#rows'), html`${rows.length ? rows.map((r) => html`<tr class="click" data-href="#/requests/${r.id}"><td><b>${r.request_no}</b></td><td>${dt(r.created_at)}</td><td>${r.patient_name}<div class="small mute">${r.patient_no}</div></td>
      <td>${badge(r.priority)}</td><td>${r.approved_count}/${r.item_count} ${badge(r.status)}</td><td>${r.invoice_no} ${badge(r.invoice_status)}</td><td class="num">${money(r.balance)}</td></tr>`) : emptyRow(7, 'No requests found')}`);
  };
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  root.querySelector('#st').onchange = (e) => { status = e.target.value; load().catch(fail); };
  await load();
  return { refresh: load, watch: ['request', 'result', 'invoice'] };
}

// ---------------- catalogue ----------------
function paramBlock(p = {}, i = 0) {
  const ranges = p.ranges && p.ranges.length ? p.ranges : [];
  return html`<div class="card param" data-id="${p.id || ''}" style="background:#fafcff">
    <div class="row" style="margin-bottom:8px"><b>Parameter ${i + 1}</b><div class="grow"></div><label class="chk"><input type="checkbox" class="p-active" ${p.active === false ? '' : raw('checked')}> Active</label><button class="btn sm bad p-del" type="button">Remove</button></div>
    <div class="fg"><div class="fld"><label>Code</label><input class="p-code" value="${p.code || ''}"></div><div class="fld"><label>Name *</label><input class="p-name" value="${p.name || ''}"></div><div class="fld"><label>Unit</label><input class="p-unit" value="${p.unit || ''}"></div>
      <div class="fld"><label>Result type</label><select class="p-type">${['numeric', 'qualitative', 'text'].map((t) => html`<option ${(p.result_type || 'numeric') === t ? raw('selected') : ''}>${t}</option>`)}</select></div>
      <div class="fld"><label>Critical low (≤)</label><input class="p-cl" type="number" step="any" value="${p.critical_low ?? ''}"></div><div class="fld"><label>Critical high (≥)</label><input class="p-ch" type="number" step="any" value="${p.critical_high ?? ''}"></div>
      <div class="fld full"><label>Allowed values (qualitative; comma-separated)</label><input class="p-opts" value="${(p.options || []).join(', ')}"></div>
      <div class="fld full"><label>Values flagged abnormal (comma-separated)</label><input class="p-abn" value="${(p.abnormal_options || []).join(', ')}"></div></div>
    <h3 style="margin-top:12px">Reference intervals <button class="btn sm sec r-add" type="button">+ Add</button></h3>
    <table class="t"><thead><tr><th>Sex</th><th>Age from (yrs)</th><th>Age to (yrs)</th><th>Low</th><th>High</th><th>Text range</th><th></th></tr></thead><tbody class="ranges">${ranges.map(rangeRow)}</tbody></table></div>`;
}
const rangeRow = (r = {}) => html`<tr class="rr"><td><select class="r-sex">${[['A', 'Any'], ['M', 'Male'], ['F', 'Female']].map(([v, l]) => html`<option value="${v}" ${(r.sex || 'A') === v ? raw('selected') : ''}>${l}</option>`)}</select></td>
  <td><input class="r-amin" type="number" step="any" min="0" value="${yrs(r.age_min_days) === '' ? 0 : yrs(r.age_min_days)}"></td><td><input class="r-amax" type="number" step="any" min="0" value="${r.age_max_days === undefined || r.age_max_days >= 365000 ? '' : yrs(r.age_max_days)}" placeholder="no limit"></td>
  <td><input class="r-low" type="number" step="any" value="${r.low ?? ''}"></td><td><input class="r-high" type="number" step="any" value="${r.high ?? ''}"></td><td><input class="r-text" value="${r.text_range || ''}" placeholder="e.g. Negative"></td><td><button class="btn sm bad r-del" type="button">×</button></td></tr>`;

function collectTest(h) {
  const f = formObject(h.body.querySelector('#test-main'));
  const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
  const numOrNull = (v) => (v === '' ? null : Number(v));
  const parameters = [...h.body.querySelectorAll('.param')].map((el) => ({ id: el.dataset.id ? Number(el.dataset.id) : undefined, code: el.querySelector('.p-code').value.trim(), name: el.querySelector('.p-name').value.trim(), unit: el.querySelector('.p-unit').value.trim(),
    result_type: el.querySelector('.p-type').value, options: list(el.querySelector('.p-opts').value), abnormal_options: list(el.querySelector('.p-abn').value), critical_low: numOrNull(el.querySelector('.p-cl').value), critical_high: numOrNull(el.querySelector('.p-ch').value),
    active: el.querySelector('.p-active').checked,
    ranges: [...el.querySelectorAll('.rr')].map((r) => ({ sex: r.querySelector('.r-sex').value, age_min_days: Math.round((Number(r.querySelector('.r-amin').value) || 0) * DAY), age_max_days: r.querySelector('.r-amax').value === '' ? 365000 : Math.round(Number(r.querySelector('.r-amax').value) * DAY),
      low: numOrNull(r.querySelector('.r-low').value), high: numOrNull(r.querySelector('.r-high').value), text_range: r.querySelector('.r-text').value.trim() })).filter((r) => r.low !== null || r.high !== null || r.text_range) }));
  return { ...f, category_id: f.category_id ? Number(f.category_id) : null, price: Number(f.price), tat_hours: Number(f.tat_hours || 24), outsourced: !!f.outsourced, active: !!f.active, parameters };
}
async function testEditor(id, cats, done) {
  const t = id ? await get('/catalogue/tests/' + id) : { active: true, tat_hours: 24, parameters: [{}] };
  const priceOk = can('catalogue.price');
  const h = modal({ title: id ? `Edit test - ${t.code}` : 'New investigation', wide: true, body: html`<div id="test-main"><div class="fg">
      ${field('Test code *', 'code', t.code)}${field('Test name *', 'name', t.name, '', 'full')}
      ${selectField('Category', 'category_id', [['', '- none -'], ...cats.map((c) => [c.id, c.name])], t.category_id || '')}
      ${field(`Price (${state.cfg.currency}) *`, 'price', t.price ?? '', `type="number" step="0.01" min="0" ${priceOk ? '' : 'readonly title="Price authority required"'}`)}
      ${field('Specimen type *', 'specimen_type', t.specimen_type, 'placeholder="e.g. Serum, EDTA Blood, Urine"')}${field('Container / tube', 'container', t.container)}${field('Method', 'method', t.method)}
      ${field('Turnaround (hours)', 'tat_hours', t.tat_hours, 'type="number" min="0" step="0.5"')}${field('External laboratory (if outsourced)', 'external_lab', t.external_lab)}
      ${field('Collection / patient instructions', 'instructions', t.instructions, '', 'full')}
      <div class="fld"><label class="chk"><input type="checkbox" name="outsourced" ${t.outsourced ? raw('checked') : ''}> Outsourced to external laboratory</label></div>
      <div class="fld"><label class="chk"><input type="checkbox" name="active" ${t.active ? raw('checked') : ''}> Active (available for requests)</label></div>
      <input type="hidden" name="rev" value="${t.rev ?? ''}"></div></div>
    <h2 style="margin-top:16px">Result parameters <button class="btn sm sec" id="p-add" type="button">+ Add parameter</button></h2><div id="params">${t.parameters.map(paramBlock)}</div>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save test', kind: '', onClick: async (hh) => {
    const body = collectTest(hh); if (body.rev !== '') body.rev = Number(body.rev); else delete body.rev;
    if (id) await put('/catalogue/tests/' + id, body); else await post('/catalogue/tests', body);
    toast('Test saved', 'ok'); done();
  } }] });
  const params = h.body.querySelector('#params');
  h.body.querySelector('#p-add').onclick = () => { params.insertAdjacentHTML('beforeend', paramBlock({}, params.children.length).__raw); };
  delegate(h.body, 'click', '.r-add', (e, el) => el.closest('.param').querySelector('.ranges').insertAdjacentHTML('beforeend', rangeRow().__raw));
  delegate(h.body, 'click', '.r-del', (e, el) => el.closest('tr').remove());
  delegate(h.body, 'click', '.p-del', (e, el) => { if (params.children.length > 1) el.closest('.param').remove(); else toast('A test needs at least one parameter', 'bad'); });
}

async function catalogue(root) {
  let q = '', cat = '';
  const cats = await get('/catalogue/categories');
  mount(root, html`<div class="toolbar">${searchBox('q', 'Search tests…')}<select id="cat" style="width:auto"><option value="">All categories</option>${cats.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select><div class="grow"></div>
    ${can('catalogue.manage') ? html`<button class="btn sec" id="newcat">+ Category</button><button class="btn" id="newtest">+ New test</button>` : ''}</div>
    <div class="tw"><table class="t"><thead><tr><th>Code</th><th>Test</th><th>Category</th><th>Specimen</th><th class="num">TAT (h)</th><th class="num">Price</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const load = async () => {
    const rows = await get('/catalogue/tests' + qs({ q, category_id: cat }));
    mount(root.querySelector('#rows'), html`${rows.length ? rows.map((t) => html`<tr><td class="mono">${t.code}</td><td><b>${t.name}</b> ${t.outsourced ? html`<span class="badge warn">Outsourced</span>` : ''} ${t.active ? '' : html`<span class="badge">Inactive</span>`}<div class="small mute">${t.parameter_count} parameter(s) ${t.method ? '· ' + t.method : ''}</div></td>
      <td>${t.category || ''}</td><td>${t.specimen_type}</td><td class="num">${t.tat_hours}</td><td class="num">${money(t.price)}</td><td class="right">${can('catalogue.manage') ? html`<button class="btn sm sec" data-edit="${t.id}">Edit</button>` : ''}</td></tr>`) : emptyRow(7, 'No tests configured yet')}`);
  };
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  root.querySelector('#cat').onchange = (e) => { cat = e.target.value; load().catch(fail); };
  delegate(root, 'click', '[data-edit]', (e, el) => testEditor(Number(el.dataset.edit), cats, load).catch(fail));
  const nt = root.querySelector('#newtest'); if (nt) nt.onclick = () => testEditor(null, cats, load).catch(fail);
  const nc = root.querySelector('#newcat'); if (nc) nc.onclick = () => modal({ title: 'New category', body: html`<div class="fld"><label>Category name</label><input name="name"></div>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Add', kind: '', onClick: async (h) => { await post('/catalogue/categories', formObject(h.body)); toast('Category added', 'ok'); catalogue(root); } }] });
  await load();
  return { refresh: load, watch: ['catalogue'] };
}

// ---------------- packages ----------------
async function packages(root) {
  const [pk, tests] = await Promise.all([get('/catalogue/packages'), get('/catalogue/tests?active=1')]);
  mount(root, html`<div class="row" style="margin-bottom:12px"><div class="grow"></div>${can('catalogue.manage') ? html`<button class="btn" id="new">+ New package / profile</button>` : ''}</div>
    <div class="tw"><table class="t"><thead><tr><th>Code</th><th>Package</th><th>Includes</th><th class="num">List price</th><th class="num">Package price</th><th></th></tr></thead><tbody>
    ${pk.length ? pk.map((p) => html`<tr><td class="mono">${p.code}</td><td><b>${p.name}</b> ${p.active ? '' : html`<span class="badge">Inactive</span>`}</td><td class="small">${p.tests.map((t) => t.name).join(', ')}</td><td class="num mute">${money(p.list_price)}</td><td class="num"><b>${money(p.price)}</b></td>
      <td>${can('catalogue.manage') ? html`<button class="btn sm sec" data-edit="${p.id}">Edit</button>` : ''}</td></tr>`) : emptyRow(6, 'No packages defined')}</tbody></table></div>`);
  const edit = (p) => {
    const sel = new Set((p?.tests || []).map((t) => t.test_id));
    modal({ title: p ? 'Edit package' : 'New package', wide: true, body: html`<div class="fg">${field('Code *', 'code', p?.code)}${field('Name *', 'name', p?.name)}${field(`Package price (${state.cfg.currency}) *`, 'price', p?.price ?? '', `type="number" step="0.01" min="0" ${can('catalogue.price') ? '' : 'readonly'}`)}
      <div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="active" ${p?.active === false ? '' : raw('checked')}> Active</label></div></div>
      <h3 style="margin-top:14px">Included tests</h3><div class="picker">${tests.map((t) => html`<label><input type="checkbox" value="${t.id}" ${sel.has(t.id) ? raw('checked') : ''}> ${t.name} <span class="mute small">${t.code} · ${money(t.price)}</span></label>`)}</div>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save package', kind: '', onClick: async (h) => {
      const f = formObject(h.body.querySelector('.fg')); const ids = [...h.body.querySelectorAll('.picker input:checked')].map((i) => Number(i.value));
      const body = { code: f.code, name: f.name, price: Number(f.price), active: f.active, test_ids: ids };
      if (p) await put('/catalogue/packages/' + p.id, body); else await post('/catalogue/packages', body);
      toast('Package saved', 'ok'); packages(root);
    } }] });
  };
  delegate(root, 'click', '[data-edit]', (e, el) => edit(pk.find((x) => x.id === Number(el.dataset.edit))));
  const n = root.querySelector('#new'); if (n) n.onclick = () => edit(null);
}

// ---------------- corporate clients ----------------
async function corporates(root) {
  const list = await get('/corporates');
  mount(root, html`<div class="row" style="margin-bottom:12px"><div class="grow"></div>${can('catalogue.manage') ? html`<button class="btn" id="new">+ New corporate client</button>` : ''}</div>
    <div class="tw"><table class="t"><thead><tr><th>Client</th><th>Contact</th><th class="num">Discount</th><th class="num">Credit limit</th><th class="num">Outstanding</th><th></th></tr></thead><tbody>
    ${list.length ? list.map((c) => html`<tr><td><b>${c.name}</b> ${c.active ? '' : html`<span class="badge">Inactive</span>`}</td><td>${c.contact} ${c.phone}</td><td class="num">${c.discount_pct}%</td><td class="num">${money(c.credit_limit)}</td><td class="num">${money(c.balance)}</td>
      <td class="right">${can('catalogue.manage') ? html`<button class="btn sm sec" data-edit="${c.id}">Edit</button>` : ''} ${can('catalogue.price') ? html`<button class="btn sm sec" data-prices="${c.id}">Negotiated prices</button>` : ''}</td></tr>`) : emptyRow(6, 'No corporate clients')}</tbody></table></div>`);
  const edit = (c) => modal({ title: c ? 'Edit corporate client' : 'New corporate client', body: html`<div class="fg">${field('Name *', 'name', c?.name, '', 'full')}${field('Contact person', 'contact', c?.contact)}${field('Phone', 'phone', c?.phone)}${field('Email', 'email', c?.email)}
    ${field('Default discount %', 'discount_pct', c?.discount_pct ?? 0, 'type="number" min="0" max="100" step="0.5"')}${field('Credit limit', 'credit_limit', c?.credit_limit ?? 0, 'type="number" min="0"')}
    <div class="fld"><label class="chk"><input type="checkbox" name="active" ${c?.active === false ? '' : raw('checked')}> Active</label></div></div>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { const b = formObject(h.body); if (c) await put('/corporates/' + c.id, b); else await post('/corporates', b); toast('Saved', 'ok'); corporates(root); } }] });
  delegate(root, 'click', '[data-edit]', (e, el) => edit(list.find((x) => x.id === Number(el.dataset.edit))));
  delegate(root, 'click', '[data-prices]', async (e, el) => {
    const cid = Number(el.dataset.prices); const [tests, cur] = await Promise.all([get('/catalogue/tests?active=1'), get('/catalogue/corporate-prices/' + cid)]);
    const m = Object.fromEntries(cur.map((x) => [x.test_id, x.price]));
    modal({ title: 'Negotiated prices (blank = standard price less client discount)', wide: true, body: html`<table class="t"><thead><tr><th>Test</th><th class="num">Standard</th><th>Negotiated price</th></tr></thead><tbody>${tests.map((t) => html`<tr><td>${t.name}</td><td class="num">${money(t.price)}</td><td><input data-t="${t.id}" type="number" step="0.01" min="0" value="${m[t.id] ?? ''}"></td></tr>`)}</tbody></table>`,
      actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save prices', kind: '', onClick: async (h) => { await put('/catalogue/corporate-prices/' + cid, { prices: [...h.body.querySelectorAll('input[data-t]')].filter((i) => i.value !== '').map((i) => ({ test_id: Number(i.dataset.t), price: Number(i.value) })) }); toast('Prices saved', 'ok'); } }] });
  });
  const n = root.querySelector('#new'); if (n) n.onclick = () => edit(null);
}

// ---------------- hub ----------------
async function hub(root, _p, query) {
  const t = query.tab || (can('requests.view') ? 'requests' : 'catalogue');
  const items = [['requests', 'Requests', () => can('requests.view')], ['catalogue', 'Test catalogue', () => can('catalogue.view')], ['packages', 'Packages & profiles', () => can('catalogue.view')], ['corporate', 'Corporate clients', () => can('catalogue.view')]].filter(([, , ok]) => ok());
  mount(root, html`<div class="page-h"><div><h1>Investigations</h1><div class="sub">Requests, the test catalogue, packages and corporate pricing</div></div></div>${tabs(items.map(([k, l]) => [k, l]), t)}<div id="tab"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/investigations?tab=' + el.dataset.tab; });
  const body = root.querySelector('#tab');
  return ({ requests: requestList, catalogue, packages, corporate: corporates }[t] || requestList)(body, {}, query);
}

// ---------------- new request ----------------
async function newRequest(root, _p, query) {
  const [tests, pkgs, corps] = await Promise.all([get('/catalogue/tests?active=1'), get('/catalogue/packages'), get('/corporates')]);
  const activePk = pkgs.filter((p) => p.active);
  let patient = null, cprices = {}, corp = null;
  const sel = { tests: new Set(), pk: new Set() };
  const setPatient = async (id) => {
    patient = (await get('/patients/' + id)).patient; corp = patient.corporate_id ? corps.find((c) => c.id === patient.corporate_id) : null;
    cprices = corp && can('catalogue.view') ? Object.fromEntries((await get('/catalogue/corporate-prices/' + corp.id)).map((x) => [x.test_id, x.price])) : {};
    paint();
  };
  const estimate = () => {
    const disc = corp ? corp.discount_pct : 0, covered = new Set(); let total = 0;
    for (const id of sel.pk) { const p = activePk.find((x) => x.id === id); total += p.price * (1 - disc / 100); p.tests.forEach((t) => covered.add(t.test_id)); }
    for (const id of sel.tests) if (!covered.has(id)) { const t = tests.find((x) => x.id === id); total += cprices[id] ?? t.price * (1 - disc / 100); }
    return Math.round(total * 100) / 100;
  };
  const paint = () => {
    const cats = [...new Set(tests.map((t) => t.category || 'Other'))];
    mount(root, html`<div class="page-h"><a href="#/investigations">&larr; Requests</a><h1>New investigation request</h1></div>
      <div class="card"><h2>1. Patient</h2>${patient ? html`<div class="row"><div><b>${patient.full_name}</b> <span class="badge info mono">${patient.patient_no}</span> ${corp ? html`<span class="badge warn">${corp.name}</span>` : ''}<div class="mute">${patient.age} · ${patient.sex} · ${patient.phone || 'no phone'}</div></div><div class="grow"></div><button class="btn sec sm" id="chg">Change patient</button></div>` :
        html`<div class="row"><input class="search" id="pq" placeholder="Search patient by name, number or phone…" autofocus><button class="btn sec" id="reg">+ Register new patient</button></div><div id="pres" class="tw" style="margin-top:10px;max-height:240px"></div>`}</div>
      <div class="cols c2" style="align-items:start"><div class="card"><h2>2. Investigations</h2><input id="tq" placeholder="Filter tests…" style="margin-bottom:8px"><div class="picker" id="tpick" style="max-height:480px">
        ${cats.map((c) => html`<div class="cat">${c}</div>${tests.filter((t) => (t.category || 'Other') === c).map((t) => html`<label data-n="${(t.name + t.code).toLowerCase()}"><input type="checkbox" data-t="${t.id}" ${sel.tests.has(t.id) ? raw('checked') : ''}> <span class="grow">${t.name} <span class="mute small">${t.code} · ${t.specimen_type}</span></span><b>${money(cprices[t.id] ?? t.price * (1 - (corp ? corp.discount_pct : 0) / 100))}</b></label>`)}`)}</div></div>
      <div><div class="card"><h2>Packages & profiles</h2><div class="picker">${activePk.length ? activePk.map((p) => html`<label><input type="checkbox" data-p="${p.id}" ${sel.pk.has(p.id) ? raw('checked') : ''}> <span class="grow">${p.name}<div class="mute small">${p.tests.map((t) => t.name).join(', ')}</div></span><b>${money(p.price * (1 - (corp ? corp.discount_pct : 0) / 100))}</b></label>`) : html`<div class="empty">No packages</div>`}</div></div>
      <div class="card"><h2>3. Request details</h2><div class="fg">${selectField('Priority', 'priority', [['routine', 'Routine'], ['urgent', 'Urgent'], ['stat', 'STAT']])}${field('Referring doctor', 'referring_doctor', patient?.referring_doctor)}${field('Referring facility', 'referring_facility', patient?.referring_facility)}
        ${field('Clinical notes / indication', 'clinical_notes', '', '', 'full')}
        ${can('billing.payment') ? html`${field(`Deposit / payment now (${state.cfg.currency})`, 'dep_amount', '', 'type="number" min="0" step="0.01"')}${selectField('Payment method', 'dep_method', state.cfg.payment_methods)}${field('Reference (MoMo/transaction no.)', 'dep_ref')}` : ''}</div></div></div></div>
      <div class="total-bar"><span>${sel.tests.size + sel.pk.size} selected</span><div class="grow"></div><span class="mute">Estimated total</span><b id="tot">${money(estimate(), state.cfg.currency)}</b><button class="btn" id="submit" ${patient && sel.tests.size + sel.pk.size ? '' : raw('disabled')}>Create request & invoice</button></div>`);
    wire();
  };
  const wire = () => {
    const c = root.querySelector('#chg'); if (c) c.onclick = () => { patient = null; paint(); };
    const pq = root.querySelector('#pq');
    if (pq) {
      const search = debounce(async () => { const rows = await get('/patients' + qs({ q: pq.value, limit: 8 })); mount(root.querySelector('#pres'), html`<table class="t"><tbody>${rows.length ? rows.map((p) => html`<tr class="click" data-pick="${p.id}"><td class="mono">${p.patient_no}</td><td><b>${p.full_name}</b></td><td>${p.age} / ${p.sex}</td><td>${p.phone}</td></tr>`) : emptyRow(4, 'No match - register the patient')}</tbody></table>`); }, 250);
      pq.addEventListener('input', search); search();
      delegate(root, 'click', '[data-pick]', (e, el) => setPatient(Number(el.dataset.pick)));
      root.querySelector('#reg').onclick = () => registerPatient((p) => setPatient(p.id));
    }
    root.querySelector('#tq').addEventListener('input', (e) => { const v = e.target.value.toLowerCase(); root.querySelectorAll('#tpick label').forEach((l) => { l.style.display = l.dataset.n.includes(v) ? '' : 'none'; }); });
    root.querySelectorAll('input[data-t]').forEach((i) => i.onchange = () => { i.checked ? sel.tests.add(Number(i.dataset.t)) : sel.tests.delete(Number(i.dataset.t)); recalc(); });
    root.querySelectorAll('input[data-p]').forEach((i) => i.onchange = () => { i.checked ? sel.pk.add(Number(i.dataset.p)) : sel.pk.delete(Number(i.dataset.p)); recalc(); });
    root.querySelector('#submit').onclick = async (e) => {
      const f = formObject(root); e.target.disabled = true;
      try {
        const body = { patient_id: patient.id, test_ids: [...sel.tests], package_ids: [...sel.pk], priority: f.priority, referring_doctor: f.referring_doctor, referring_facility: f.referring_facility, clinical_notes: f.clinical_notes };
        if (Number(f.dep_amount) > 0) body.deposit = { amount: Number(f.dep_amount), method: f.dep_method, reference: f.dep_ref };
        const r = await post('/requests', body); toast(`Request ${r.request_no} created - invoice ${r.invoice.invoice_no}`, 'ok'); location.hash = '#/requests/' + r.id;
      } catch (x) { fail(x); e.target.disabled = false; }
    };
  };
  const recalc = () => { root.querySelector('#tot').textContent = money(estimate(), state.cfg.currency); root.querySelector('#submit').disabled = !(patient && sel.tests.size + sel.pk.size); root.querySelector('.total-bar span').textContent = `${sel.tests.size + sel.pk.size} selected`; };
  if (query.patient) await setPatient(Number(query.patient)); else paint();
}

// ---------------- request detail ----------------
async function requestDetail(root, { id }) {
  const paint = async () => {
    const r = await get('/requests/' + id);
    const inv = r.invoice;
    mount(root, html`<div class="page-h"><a href="#/investigations">&larr; Requests</a><h1>${r.request_no}</h1>${badge(r.status)} ${badge(r.priority)}<div class="grow"></div>
      ${can('specimens.view') ? html`<button class="btn sec" id="labels">Print specimen labels</button>` : ''}${can('reports.generate') && r.items.some((i) => i.status === 'approved') ? html`<button class="btn sec" id="genrep">Generate / refresh report</button>` : ''}</div>
      <div class="stats">${stat(`${r.items.filter((i) => i.status === 'approved').length} / ${r.items.filter((i) => i.status !== 'cancelled').length}`, 'Tests approved', r.status === 'completed' ? 'ok' : 'info')}${stat(r.specimens.length, 'Specimens', 'neutral')}${can('billing.view') ? html`${stat(money(inv.total, state.cfg.currency), 'Invoice total')}${stat(money(inv.balance, state.cfg.currency), 'Balance', inv.balance > 0 ? 'bad' : 'ok')}` : ''}${stat(r.reports.length, 'Reports', r.reports.length ? 'ok' : 'neutral')}</div>
      <div class="cols c2"><div class="card"><h2>Patient</h2><dl class="kv"><dt>Name</dt><dd>${can('patients.view') ? html`<a href="#/patients/${r.patient_id}">${r.patient_name}</a>` : r.patient_name} <span class="mono mute">${r.patient_no}</span></dd><dt>Requested</dt><dd>${dt(r.created_at)} by ${r.created_by_name || '-'}</dd>
        <dt>Referred by</dt><dd>${[r.referring_doctor, r.referring_facility].filter(Boolean).join(', ') || '-'}</dd><dt>Clinical notes</dt><dd>${r.clinical_notes || '-'}</dd></dl></div>
      <div class="card"><h2>Invoice ${inv.invoice_no} ${badge(inv.status)}</h2><dl class="kv"><dt>Total</dt><dd>${money(inv.total, state.cfg.currency)}</dd><dt>Paid</dt><dd>${money(inv.paid, state.cfg.currency)}</dd><dt>Balance</dt><dd><b>${money(inv.balance, state.cfg.currency)}</b></dd></dl>
        <div class="row" style="margin-top:10px">${can('billing.payment') && inv.balance > 0 ? html`<button class="btn" id="pay">Record payment</button>` : ''}${can('billing.view') ? html`<a class="btn sec" target="_blank" href="/api/billing/invoices/${inv.id}/pdf">Invoice PDF</a><a class="btn sec" href="#/finance?invoice=${inv.id}">Payment history</a>` : ''}</div>
        ${can('billing.view') ? html`<h3 style="margin-top:14px">Receipts</h3>${r.payments.length ? html`<table class="t"><tbody>${r.payments.map((p) => html`<tr><td class="mono">${p.receipt_no}</td><td>${dt(p.ts)}</td><td>${p.method}${p.kind === 'refund' ? html` <span class="badge bad">REFUND</span>` : ''}</td><td class="num">${p.kind === 'refund' ? '-' : ''}${money(p.amount, state.cfg.currency)}</td><td class="right"><button class="btn sm" data-print-receipt="${p.id}">Print receipt</button></td></tr>`)}</tbody></table>` : html`<p class="mute small">No payment recorded yet. A receipt can be printed as soon as a payment is taken.</p>`}` : ''}</div></div>
      <div class="card"><h2>Investigations</h2><div class="tw"><table class="t"><thead><tr><th>Test</th><th>Specimen</th><th>Status</th><th>Assigned</th><th>Due</th><th class="num">Price</th><th></th></tr></thead><tbody>
        ${r.items.map((i) => html`<tr ${can('results.view') ? raw(`class="click" data-href="#/results/${i.id}"`) : ''}><td><b>${i.test_name}</b> ${i.package_id ? html`<span class="badge info">package</span>` : ''}</td><td class="mono small">${i.specimen_no} <span class="mute">${i.specimen_type}</span></td><td>${badge(i.status)}</td><td>${i.assigned_name || ''}</td><td>${dt(i.due_at)}</td><td class="num">${i.price ? money(i.price) : ''}</td><td>${can('requests.cancel') && !['approved', 'submitted', 'cancelled'].includes(i.status) ? html`<button class="btn sm ghost" data-cancel="${i.id}" data-n="${i.test_name}">Cancel</button>` : ''}</td></tr>`)}</tbody></table></div></div>
      ${can('specimens.view') ? html`<div class="card"><h2>Specimens</h2>${specimenTable(r.specimens.map((s) => ({ ...s, request_no: r.request_no, patient_name: r.patient_name, tests: r.items.filter((i) => i.specimen_id === s.id).map((i) => i.test_name).join(', ') })), { compact: true })}</div>` : ''}
      <div class="card"><h2>Reports</h2>${r.reports.length ? html`<table class="t"><tbody>${r.reports.map((p) => html`<tr><td>${p.report_no} <span class="badge info">v${p.version}</span> ${p.superseded ? badge('superseded') : ''}</td><td>${dt(p.created_at)}</td><td class="right">${can('reports.generate') ? html`<a class="btn sm sec" target="_blank" href="/api/reports/${p.id}/pdf">View PDF</a> <a class="btn sm sec" target="_blank" href="/api/reports/${p.id}/pdf?mode=print">Print</a>` : ''}</td></tr>`)}</tbody></table>` : html`<div class="empty">Reports are produced automatically when results are approved.</div>`}</div>`);
    const lb = root.querySelector('#labels'); if (lb) lb.onclick = () => printHtml('Specimen labels', html`${r.specimens.map((s) => html`<div class="lab"><b>${r.patient_name}</b><br>${r.patient_no} · ${s.specimen_type}<br>${barcode(s.specimen_no, 40)}</div>`)}`);
    const gr = root.querySelector('#genrep'); if (gr) gr.onclick = async () => { try { const x = await post('/reports/generate/' + id); toast(x.created ? `Report ${x.report_no} generated` : 'Report is already up to date', 'ok'); paint(); } catch (e) { fail(e); } };
    const pay = root.querySelector('#pay'); if (pay) pay.onclick = () => paymentModal(inv, paint);
    bindSpecimenActions(root, paint);
    delegate(root, 'click', '[data-cancel]', async (e, el) => {
      const reason = await confirmDialog(`Cancel ${el.dataset.n}? The invoice is reduced by its price. Refund any money already paid separately in Finance.`, { title: 'Cancel investigation', ok: 'Cancel test', danger: true, input: 'Reason' });
      if (!reason) return;
      try { await post(`/requests/${id}/items/${el.dataset.cancel}/cancel`, { reason }); toast('Investigation cancelled', 'ok'); paint(); } catch (x) { fail(x); }
    });
  };
  await paint();
  return { refresh: paint, watch: ['request', 'specimen', 'result', 'invoice', 'report'] };
}

export default { routes: [
  { path: '/investigations', title: 'Investigations', perm: () => canAny('requests.view', 'catalogue.view'), render: hub },
  { path: '/requests/new', title: 'New request', perm: () => can('requests.create'), render: newRequest },
  { path: '/requests/:id', title: 'Request', perm: () => can('requests.view'), render: requestDetail },
] };
