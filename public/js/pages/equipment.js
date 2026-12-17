import { get, post, put, can, qs } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, dt, badge, emptyRow, delegate, stat, icon, searchBox, tabs } from '../ui.js';

const KINDS = [['analyser', 'Laboratory analyser'], ['modality', 'Imaging machine (modality)'], ['pacs', 'PACS server']];
const KIND_LABEL = Object.fromEntries(KINDS);
const PROTOCOLS = [['hl7', 'HL7'], ['astm', 'ASTM'], ['serial', 'Serial (RS-232)'], ['dicom', 'DICOM'], ['http', 'HTTP / REST'], ['other', 'Other']];

async function page(root, _p, query) {
  if (query.tab === 'inbox') return inbox(root);
  const manage = can('equipment.manage');
  let list = [], kind = '';
  const paint = () => {
    const rows = kind ? list.filter((e) => e.kind === kind) : list, ok = list.filter((e) => e.active && e.last_test_ok === true).length, bad = list.filter((e) => e.active && e.last_test_ok === false).length, untested = list.filter((e) => e.active && e.last_test_ok === null).length;
    mount(root.querySelector('#out'), html`<div class="stats">${stat(list.length, 'Registered devices', 'info')}${stat(ok, 'Connection OK', 'ok')}${stat(bad, 'Not reachable', bad ? 'bad' : 'neutral')}${stat(untested, 'Not yet tested', untested ? 'warn' : 'neutral')}</div>
      <div class="tw"><table class="t"><thead><tr><th>Device</th><th>Type</th><th>Address</th><th>Protocol</th><th>Connection</th><th></th></tr></thead><tbody>
      ${rows.length ? rows.map((e) => html`<tr><td><b>${e.name}</b>${e.active ? '' : html` <span class="badge">Inactive</span>`}<div class="small mute">${[e.make, e.model].filter(Boolean).join(' ')} ${e.location ? '· ' + e.location : ''}</div></td><td>${KIND_LABEL[e.kind]}</td>
        <td class="mono small">${e.kind === 'pacs' ? e.base_url : e.listen_port ? html`from ${e.host || 'any address'}<div class="mute">listening on port ${e.listen_port}</div>` : `${e.host}${e.port ? ':' + e.port : ''}`}${e.ae_title ? html`<div class="mute">AE ${e.ae_title}</div>` : ''}</td><td>${(PROTOCOLS.find((p) => p[0] === e.protocol) || [0, e.protocol])[1]}</td>
        <td>${e.last_test_at ? html`${e.last_test_ok ? html`<span class="badge ok">Connected</span>` : html`<span class="badge bad">Failed</span>`}<div class="small mute" title="${e.last_test_msg}">${dt(e.last_test_at)}</div>` : html`<span class="badge warn">Not tested</span>`}</td>
        <td class="right nowrap">${manage && e.kind === 'analyser' ? html`<button class="btn sm sec" data-map="${e.id}">Result codes</button> ` : ''}${manage ? html`<button class="btn sm sec" data-test="${e.id}">Test connection</button> ` : ''}<button class="btn sm ghost" data-log="${e.id}">Log</button>${manage ? html` <button class="btn sm sec" data-edit="${e.id}">Edit</button>` : ''}</td></tr>`) : emptyRow(6, 'No equipment registered yet' + (manage ? ' - use "Add equipment".' : '.'))}</tbody></table></div>`);
  };
  const load = async () => { list = await get('/equipment'); paint(); };
  mount(root, html`<div class="page-h"><div><h1>Equipment</h1><div class="sub">Analysers, imaging machines and the PACS server this laboratory connects to</div></div><div class="grow"></div>${manage ? html`<button class="btn" id="new">${icon('cpu')} Add equipment</button>` : ''}</div>
    ${tabs([['devices', 'Devices'], ['inbox', 'Analyser messages']], 'devices')}
    <div class="toolbar"><div class="chip-row" id="chips">${[['', 'All'], ...KINDS.map(([k, l]) => [k, { analyser: 'Analysers', modality: 'Imaging machines', pacs: 'PACS' }[k]])].map(([k, l]) => html`<button class="chipb ${k === '' ? 'on' : ''}" data-k="${k}">${l}</button>`)}</div></div><div id="out"></div>`);
  delegate(root, 'click', '[data-k]', (e, el) => { kind = el.dataset.k; root.querySelectorAll('[data-k]').forEach((b) => b.classList.toggle('on', b === el)); paint(); });

  const editor = (e) => {
    const m = modal({ title: e ? `Edit ${e.name}` : 'Add equipment', wide: true, body: html`<div class="fg">
      ${selectField('Type *', 'kind', KINDS, e?.kind || 'analyser')}${field('Name *', 'name', e?.name, 'placeholder="e.g. Haematology analyser 1"')}${field('Make', 'make', e?.make)}${field('Model', 'model', e?.model)}${field('Serial number', 'serial_no', e?.serial_no)}${field('Location', 'location', e?.location, 'placeholder="e.g. Lab bench 2"')}
      <div class="fld full"><h3 style="margin:6px 0 0">Connection</h3></div>
      <div data-for="analyser modality">${selectField('Protocol', 'protocol', PROTOCOLS, e?.protocol || 'hl7')}</div><div data-for="analyser modality">${field('Device IP address', 'host', e?.host, 'placeholder="192.168.1.50"')}</div><div data-for="modality">${field('Device port', 'port', e?.port ?? '', 'type="number" min="1" max="65535"')}</div>
      <div data-for="analyser">${field('Port this system listens on', 'listen_port', e?.listen_port ?? '', 'type="number" min="1024" max="65535" placeholder="e.g. 5100"')}</div><div data-for="analyser" class="full"><div class="mute small">For an HL7 analyser: set the analyser to send results to <b>this PC's IP address</b> and the port above. Only the device IP address entered here is allowed to connect. Open the port in the Windows firewall.</div></div><div data-for="modality">${field('AE title (DICOM)', 'ae_title', e?.ae_title, 'maxlength="16"')}</div>
      <div data-for="pacs" class="full">${field('PACS web address (REST API) *', 'base_url', e?.base_url, 'placeholder="http://192.168.1.20:8042"', 'full')}</div><div data-for="pacs">${field('PACS username', 'username', e?.username, 'autocomplete="off"')}</div><div data-for="pacs">${field('PACS password', 'password', e?.password, 'type="password" autocomplete="new-password"')}</div>
      <div data-for="pacs" class="full">${field('Image viewer address (optional)', 'viewer_url', e?.viewer_url, 'placeholder="{base}/app/explorer.html#study?uuid={orthanc_id}"', 'full')}<div class="mute small">Placeholders: {base} {orthanc_id} {study_uid} {accession}. Leave blank for the Orthanc Explorer.</div></div>
      <div class="fld full"><label>Notes</label><textarea name="notes" rows="2">${e?.notes || ''}</textarea></div>
      <div class="fld"><label class="chk"><input type="checkbox" name="active" ${(e ? e.active : true) ? raw('checked') : ''}> Active</label></div></div>
      <div class="alert" style="margin-top:12px">Saving does not contact the device. Use <b>Test connection</b> afterwards. Analysers and imaging machines are checked for network reachability; the PACS is checked through its web API. Passwords are never shown again after saving.</div>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', onClick: async (h) => { const o = formObject(h.body); if (e) await put('/equipment/' + e.id, o); else await post('/equipment', o); toast('Saved', 'ok'); load(); } }] });
    const sync = () => { const k = m.body.querySelector('[name=kind]').value; m.body.querySelectorAll('[data-for]').forEach((d) => d.classList.toggle('hidden', !d.dataset.for.split(' ').includes(k))); };
    m.body.querySelector('[name=kind]').addEventListener('change', sync); sync();
  };
  delegate(root, 'click', '[data-edit]', (ev, el) => editor(list.find((x) => x.id === Number(el.dataset.edit))));
  const nw = root.querySelector('#new'); if (nw) nw.onclick = () => editor(null);
  delegate(root, 'click', '[data-map]', (ev, el) => mapping(list.find((x) => x.id === Number(el.dataset.map))).catch(fail));
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/equipment?tab=' + el.dataset.tab; });
  delegate(root, 'click', '[data-test]', async (ev, el) => { el.disabled = true; el.textContent = 'Testing…'; try { const r = await post(`/equipment/${el.dataset.test}/test`); toast(r.message, r.ok ? 'ok' : 'bad'); } catch (x) { fail(x); } load(); });
  delegate(root, 'click', '[data-log]', async (ev, el) => {
    const rows = await get(`/equipment/${el.dataset.log}/log`);
    modal({ title: 'Connection and activity log', wide: true, body: html`<div class="tw" style="max-height:60vh"><table class="t"><thead><tr><th>Time</th><th>Event</th><th>Result</th><th>Detail</th><th>User</th></tr></thead><tbody>${rows.length ? rows.map((l) => html`<tr><td class="nowrap">${dt(l.ts)}</td><td>${l.event}</td><td>${l.ok ? html`<span class="badge ok">OK</span>` : html`<span class="badge bad">Failed</span>`}</td><td class="small">${l.detail}</td><td>${l.user_name || ''}</td></tr>`) : emptyRow(5, 'Nothing logged yet')}</tbody></table></div>`, actions: [{ label: 'Close', onClick: () => {} }] });
  });
  await load();
}
async function mapping(e) {
  const [params, rows] = await Promise.all([get('/equipment/parameters/all'), get(`/equipment/${e.id}/map`)]);
  const opts = (sel) => html`<option value="">- choose parameter -</option>${[...new Set(params.map((p) => p.test_name))].map((t) => html`<optgroup label="${t}">${params.filter((p) => p.test_name === t).map((p) => html`<option value="${p.id}" ${p.id === sel ? raw('selected') : ''}>${p.name}${p.unit ? ' (' + p.unit + ')' : ''}</option>`)}</optgroup>`)}`;
  const row = (r = {}) => html`<tr><td><input data-code value="${r.code || ''}" placeholder="e.g. WBC" style="max-width:150px"></td><td><select data-par>${opts(r.parameter_id)}</select></td><td><button class="btn sm ghost" data-del>Remove</button></td></tr>`;
  const m = modal({ title: `Result codes - ${e.name}`, wide: true, body: html`<p class="mute">Match each result code the analyser sends (e.g. <span class="mono">WBC</span>, <span class="mono">HGB</span>) to the parameter in your test catalogue. Codes that are not listed are ignored. The unit sent by the analyser must match the catalogue unit, otherwise that value is held, not imported.</p>
    <table class="t" data-noenh><thead><tr><th>Analyser code</th><th>Catalogue parameter</th><th></th></tr></thead><tbody id="mrows">${rows.map(row)}</tbody></table><button class="btn sm sec" id="addrow" style="margin-top:10px">+ Add code</button>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save mapping', onClick: async (h) => { const out = [...h.body.querySelectorAll('#mrows tr')].map((tr) => ({ code: tr.querySelector('[data-code]').value.trim(), parameter_id: tr.querySelector('[data-par]').value })).filter((x) => x.code || x.parameter_id); if (out.some((x) => !x.code || !x.parameter_id)) throw new Error('Every row needs a code and a parameter'); await put(`/equipment/${e.id}/map`, { rows: out }); toast('Mapping saved', 'ok'); } }] });
  m.body.querySelector('#addrow').onclick = () => m.body.querySelector('#mrows').insertAdjacentHTML('beforeend', row().__raw);
  delegate(m.body, 'click', '[data-del]', (ev, b) => b.closest('tr').remove());
}

async function inbox(root) {
  const manage = can('equipment.manage'); let st = '';
  const load = async () => {
    const rows = await get('/equipment/inbox/list' + qs({ status: st }));
    mount(root.querySelector('#out'), html`<div class="tw"><table class="t"><thead><tr><th>Received</th><th>Analyser</th><th>Sample</th><th>Status</th><th>Detail</th><th></th></tr></thead><tbody>${rows.length ? rows.map((m) => html`<tr><td class="nowrap">${dt(m.received_at)}</td><td>${m.equipment_name}<div class="small mute">${m.remote}</div></td><td class="mono">${m.sample_id || '-'}</td><td>${badge(m.status)}</td><td class="small" style="max-width:520px">${m.detail}</td>
      <td class="right">${manage && !['imported', 'ignored'].includes(m.status) ? html`<button class="btn sm sec" data-re="${m.id}">Re-process</button>` : ''}</td></tr>`) : emptyRow(6, 'No messages received from analysers yet')}</tbody></table></div>`);
  };
  mount(root, html`<div class="page-h"><div><h1>Equipment</h1><div class="sub">Messages received from laboratory analysers</div></div></div>${tabs([['devices', 'Devices'], ['inbox', 'Analyser messages']], 'inbox')}
    <div class="toolbar"><div class="chip-row">${[['', 'All'], ['imported', 'Imported'], ['partial,held', 'Needs attention'], ['unmatched', 'No match'], ['error', 'Errors']].map(([k, l]) => html`<button class="chipb ${k === '' ? 'on' : ''}" data-s="${k}">${l}</button>`)}</div></div><div id="out"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/equipment?tab=' + el.dataset.tab; });
  delegate(root, 'click', '[data-s]', (e, el) => { st = el.dataset.s; root.querySelectorAll('[data-s]').forEach((b) => b.classList.toggle('on', b === el)); load().catch(fail); });
  delegate(root, 'click', '[data-re]', async (e, el) => { el.disabled = true; try { const r = await post(`/equipment/inbox/${el.dataset.re}/reprocess`); toast(`${r.status}: ${r.detail}`, r.imported ? 'ok' : ''); } catch (x) { fail(x); } load().catch(fail); });
  await load();
  return { refresh: load, watch: ['result'] };
}
export default { routes: [{ path: '/equipment', title: 'Equipment', perm: () => can('equipment.view'), render: page }] };
