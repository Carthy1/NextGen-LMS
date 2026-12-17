import { get, post, put, can, qs } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dd, badge, emptyRow, delegate } from '../ui.js';

// Suggestions only (free text is accepted): the regulator's own register is the source of truth, entered by the administrator.
const REGIONS = ['Greater Accra', 'Ashanti', 'Central', 'Eastern', 'Western', 'Western North', 'Volta', 'Oti', 'Northern', 'Savannah', 'North East', 'Upper East', 'Upper West', 'Bono', 'Bono East', 'Ahafo'];
const REGULATORS = ['Health Facilities Regulatory Agency (HeFRA)', 'Ghana Health Service', 'Allied Health Professions Council', 'Ghana Standards Authority', 'Ministry of Health'];
const STATUS = [['approved', 'Approved'], ['pending', 'Pending approval'], ['suspended', 'Suspended'], ['revoked', 'Revoked']];
const COLS = ['name', 'license_no', 'regulator', 'lab_type', 'accreditation', 'region', 'town', 'address', 'phone', 'email', 'specialties', 'approval_status', 'approved_on', 'approval_expiry', 'notes'];

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
const stateBadge = (l) => (l.expired ? html`<span class="badge bad">Approval expired</span>` : l.approval_status === 'approved' ? html`<span class="badge ok">Approved</span>` : badge(l.approval_status === 'pending' ? 'pending' : 'failed', STATUS.find((s) => s[0] === l.approval_status)[1]));

async function page(root) {
  const manage = can('labs.manage');
  let list = [], f = { q: '', status: '', region: '' };
  mount(root, html`<div class="page-h"><div><h1>Approved Laboratories</h1><div class="sub">Regulator-approved laboratories you can refer specimens to</div></div><div class="grow"></div>${manage ? html`<button class="btn sec" id="imp">Import list (CSV)</button> <button class="btn" id="new">+ Add laboratory</button>` : ''}</div>
    <p class="mute">Laboratories approved by the Ghanaian regulator(s) that this laboratory may refer specimens to. Specimens can only be sent to a laboratory that is active, marked Approved and not past its approval expiry. ${manage ? '' : 'Ask an administrator to add or change entries.'}</p>
    <div class="row" id="fl" style="margin-bottom:12px"><input name="q" placeholder="Search name, licence, town, speciality" style="min-width:280px"><select name="status"><option value="">All statuses</option><option value="usable">Can receive referrals</option>${STATUS.map(([k, l]) => html`<option value="${k}">${l}</option>`)}<option value="expired">Approval expired</option></select>
      <select name="region"><option value="">All regions</option>${REGIONS.map((x) => html`<option>${x}</option>`)}</select></div><div id="out"></div>`);
  const paint = () => mount(root.querySelector('#out'), html`<div class="tw"><table class="t"><thead><tr><th>Laboratory</th><th>Licence / accreditation</th><th>Location</th><th>Contact</th><th>Approval</th><th class="num">Sent</th><th></th></tr></thead><tbody>
    ${list.length ? list.map((l) => html`<tr><td><b>${l.name}</b>${l.active ? '' : html` <span class="badge">Inactive</span>`}<div class="small mute">${l.lab_type} ${l.specialties ? '· ' + l.specialties : ''}</div></td><td><span class="mono">${l.license_no || '-'}</span><div class="small mute">${l.regulator}${l.accreditation ? ' · ' + l.accreditation : ''}</div></td>
      <td>${l.town}${l.town && l.region ? ', ' : ''}${l.region}<div class="small mute">${l.address}</div></td><td>${l.phone}<div class="small mute">${l.email}</div></td><td>${stateBadge(l)}<div class="small mute">${l.approved_on ? 'Since ' + dd(l.approved_on) : ''}${l.approval_expiry ? ' · until ' + dd(l.approval_expiry) : ''}</div></td><td class="num">${l.specimens_sent}</td>
      <td class="right nowrap">${manage ? html`<button class="btn sm sec" data-edit="${l.id}">Edit</button>` : ''}</td></tr>`) : emptyRow(7, 'No laboratories registered yet' + (manage ? ' - use "Add laboratory" or "Import list".' : '.'))}</tbody></table></div><p class="mute small">${list.length} laboratory(ies)</p>`);
  const load = async () => { list = await get('/labs' + qs(f)); paint(); };
  const sync = debounce(() => { f = formObject(root.querySelector('#fl')); load().catch(fail); }, 250);
  root.querySelector('#fl').addEventListener('input', sync);
  const edit = (l) => modal({ title: l ? 'Edit laboratory' : 'Add laboratory', wide: true, body: html`<datalist id="dl-reg">${REGULATORS.map((x) => html`<option value="${x}">`)}</datalist><datalist id="dl-regions">${REGIONS.map((x) => html`<option value="${x}">`)}</datalist>
    <div class="fg">${field('Laboratory name *', 'name', l?.name, '', 'full')}${field('Licence / registration no.', 'license_no', l?.license_no)}${field('Approving body', 'regulator', l?.regulator, 'list="dl-reg"')}${field('Type (e.g. Medical laboratory, Reference lab)', 'lab_type', l?.lab_type)}${field('Accreditation (e.g. ISO 15189)', 'accreditation', l?.accreditation)}
    ${field('Region', 'region', l?.region, 'list="dl-regions"')}${field('Town / city', 'town', l?.town)}${field('Address', 'address', l?.address, '', 'full')}${field('Phone', 'phone', l?.phone)}${field('Email', 'email', l?.email)}${field('Specialties / tests offered', 'specialties', l?.specialties, '', 'full')}
    ${selectField('Approval status', 'approval_status', STATUS, l?.approval_status || 'approved')}${field('Approved on', 'approved_on', l?.approved_on || '', 'type="date"')}${field('Approval expires', 'approval_expiry', l?.approval_expiry || '', 'type="date"')}
    <div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="active" ${(l ? l.active : true) ? raw('checked') : ''}> Active (can be chosen for referrals)</label></div>${field('Notes', 'notes', l?.notes, '', 'full')}</div>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', onClick: async (h) => { const o = formObject(h.body); if (l) await put('/labs/' + l.id, o); else await post('/labs', o); toast('Saved', 'ok'); load(); } }] });
  delegate(root, 'click', '[data-edit]', (e, el) => edit(list.find((x) => x.id === Number(el.dataset.edit))));
  if (manage) {
    root.querySelector('#new').onclick = () => edit(null);
    root.querySelector('#imp').onclick = () => modal({ title: 'Import approved laboratories (CSV)', wide: true, body: html`<p>Prepare a CSV (e.g. exported from Excel) from the regulator's published register. First row must be these column names:</p><p class="mono small">${COLS.join(',')}</p>
      <p class="mute small">Only <b>name</b> is required. Dates as YYYY-MM-DD. approval_status: approved, pending, suspended or revoked (blank = approved). A laboratory with the same name and town is updated instead of duplicated. If any row is invalid, nothing is imported.</p>
      <div class="row"><a href="#" id="tpl">Download blank template</a></div><div class="fld"><label>CSV file</label><input type="file" id="csv" accept=".csv,text/csv"></div><div id="prev" class="small mute"></div>`,
    onMount: (h) => {
      h.rows = null;
      h.body.querySelector('#tpl').onclick = (e) => { e.preventDefault(); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([COLS.join(',') + '\n'], { type: 'text/csv' })); a.download = 'approved-laboratories-template.csv'; a.click(); };
      h.body.querySelector('#csv').onchange = async (e) => {
        const t = await e.target.files[0].text(); const all = parseCsv(t.replace(/^\uFEFF/, '')); const head = all[0].map((x) => x.trim().toLowerCase());
        const unknown = head.filter((x) => !COLS.includes(x));
        h.rows = all.slice(1).map((r) => Object.fromEntries(head.map((k, i) => [k, (r[i] || '').trim()]).filter(([k]) => COLS.includes(k))));
        h.body.querySelector('#prev').textContent = `${h.rows.length} row(s) ready${unknown.length ? '. Ignored unknown column(s): ' + unknown.join(', ') : ''}.`;
      };
    },
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Import', onClick: async (h) => { if (!h.rows || !h.rows.length) { toast('Choose a CSV file first', 'bad'); return false; } try { const r = await post('/labs/import', { rows: h.rows }); toast(`Imported: ${r.added} added, ${r.updated} updated`, 'ok'); load(); } catch (e) { toast(e.message + (e.body && e.body.details ? ' - ' + e.body.details.map((d) => `row ${d.row}: ${d.error}`).join('; ') : ''), 'bad'); return false; } } }] });
  }
  await load();
}
export default { routes: [{ path: '/labs', title: 'Approved Laboratories', perm: () => can('labs.view') || can('labs.manage'), render: page }] };
