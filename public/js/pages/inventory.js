import { get, post, put, can, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, dd, money, badge, emptyRow, delegate, tabs, today, searchBox, icon, stat } from '../ui.js';

const CATS = ['Reagent', 'Test kit', 'Specimen collection', 'Consumable', 'PPE', 'Other'];

async function items(root, reload) {
  let q = '';
  mount(root, html`<div class="toolbar">${searchBox('q', 'Search items…')}<div class="grow"></div>
    ${can('inventory.manage') ? html`<button class="btn sec" id="rcv">Receive stock</button><button class="btn" id="new">+ New item</button>` : ''}</div>
    <div class="stats" id="istats"></div><div class="tw"><table class="t"><thead><tr><th>Code</th><th>Item</th><th>Category</th><th class="num">In stock</th><th class="num">Reorder at</th><th>Next expiry</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>`);
  let data = [];
  const load = async () => {
    data = await get('/inventory/items' + qs({ q }));
    const act = data.filter((i) => i.active), low = act.filter((i) => i.low).length, exp = data.filter((i) => i.expired_qty > 0).length;
    mount(root.querySelector('#istats'), html`${stat(act.length, 'Active items', 'info')}${stat(act.length - low, 'Adequately stocked', 'ok')}${stat(low, 'Low stock', low ? 'warn' : 'neutral')}${stat(exp, 'Items with expired lots', exp ? 'bad' : 'neutral')}`);
    mount(root.querySelector('#rows'), html`${data.length ? data.map((i) => html`<tr><td class="mono">${i.code}</td><td><b>${i.name}</b> ${i.active ? '' : html`<span class="badge">Inactive</span>`}</td><td>${i.category}</td>
      <td class="num" style="min-width:150px"><b>${i.stock}</b> ${i.unit} ${i.low ? html`<span class="badge bad">LOW</span>` : ''}<div class="stockbar ${i.low ? 'bad' : i.stock <= i.reorder_level * 1.5 ? 'warn' : ''}"><i style="width:${i.reorder_level > 0 ? Math.max(4, Math.min(100, (i.stock / (i.reorder_level * 3)) * 100)) : 100}%"></i></div>${i.expired_qty > 0 ? html`<div class="small"><span class="badge bad">${i.expired_qty} expired</span></div>` : ''}</td><td class="num">${i.reorder_level}</td><td>${i.next_expiry ? dd(i.next_expiry) : ''}</td>
      <td class="right nowrap"><button class="btn sm sec" data-batches="${i.id}">Batches</button> ${can('inventory.consume') ? html`<button class="btn sm sec" data-use="${i.id}">Use</button> ` : ''}${can('inventory.manage') ? html`<button class="btn sm sec" data-edit="${i.id}">Edit</button>` : ''}</td></tr>`) : emptyRow(7, 'No inventory items')}`);
  };
  const itemModal = (i) => modal({ title: i ? 'Edit item' : 'New inventory item', body: html`<div class="fg">${field('Code *', 'code', i?.code)}${field('Name *', 'name', i?.name)}${selectField('Category', 'category', CATS, i?.category || 'Consumable')}${field('Unit (e.g. test, pcs, box)', 'unit', i?.unit || 'unit')}
    ${field('Reorder level (low-stock alert)', 'reorder_level', i?.reorder_level ?? 0, 'type="number" min="0" step="0.01"')}<div class="fld"><label class="chk" style="margin-top:22px"><input type="checkbox" name="active" ${i?.active === false ? '' : raw('checked')}> Active</label></div></div>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { const b = formObject(h.body); if (i) await put('/inventory/items/' + i.id, b); else await post('/inventory/items', b); toast('Saved', 'ok'); load(); } }] });
  delegate(root, 'click', '[data-edit]', (e, el) => itemModal(data.find((x) => x.id === Number(el.dataset.edit))));
  delegate(root, 'click', '[data-use]', (e, el) => { const i = data.find((x) => x.id === Number(el.dataset.use)); modal({ title: `Record consumption - ${i.name}`, body: html`<div class="fg">${field(`Quantity (${i.unit}) *`, 'qty', '', 'type="number" min="0.01" step="0.01"')}${field('Reason', 'reason', 'Routine use', '', 'full')}</div>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Record', kind: '', onClick: async (h) => { const f = formObject(h.body); await post('/inventory/consume', { item_id: i.id, qty: Number(f.qty), reason: f.reason }); toast('Consumption recorded (earliest-expiry lots first)', 'ok'); load(); } }] }); });
  delegate(root, 'click', '[data-batches]', async (e, el) => {
    const id = Number(el.dataset.batches); const b = await get(`/inventory/items/${id}/batches`);
    modal({ title: 'Batches / lots', wide: true, body: html`<table class="t"><thead><tr><th>Lot</th><th>Expiry</th><th class="num">Qty</th><th>Supplier</th><th>Received</th><th></th></tr></thead><tbody>${b.length ? b.map((x) => html`<tr><td class="mono">${x.lot_no || '-'}</td><td>${x.expiry ? dd(x.expiry) : '-'} ${x.expiry && x.expiry < today() ? html`<span class="badge bad">EXPIRED</span>` : ''}</td><td class="num">${x.qty}</td><td>${x.supplier || ''}</td><td>${dt(x.received_at)}</td>
      <td>${can('inventory.manage') && x.qty > 0 ? html`<button class="btn sm sec" data-adj="${x.id}" data-q="${x.qty}">Adjust / write-off</button>` : ''}</td></tr>`) : emptyRow(6, 'No batches')}</tbody></table>`, actions: [{ label: 'Close', onClick: () => {} }],
    onMount: (h) => delegate(h.body, 'click', '[data-adj]', (ev, a) => { h.close(); modal({ title: 'Stock adjustment', body: html`<div class="fg">${selectField('Type', 'type', [['damage', 'Damaged'], ['expire', 'Expired - write off'], ['adjust', 'Count correction (+/-)']])}${field('Quantity (damaged) / change (correction)', 'qty', '', 'type="number" step="0.01"')}${field('Reason *', 'reason', '', '', 'full')}</div>`,
      actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Apply', kind: '', onClick: async (m) => { const f = formObject(m.body); const body = { batch_id: Number(a.dataset.adj), type: f.type, reason: f.reason }; if (f.type === 'adjust') body.delta = Number(f.qty); else if (f.qty !== '') body.qty = Number(f.qty); await post('/inventory/adjust', body); toast('Adjustment recorded', 'ok'); load(); } }] }); }) });
  });
  const rcv = root.querySelector('#rcv');
  if (rcv) rcv.onclick = async () => {
    const sup = await get('/inventory/suppliers');
    modal({ title: 'Receive stock', body: html`<div class="fg">${selectField('Item *', 'item_id', data.filter((i) => i.active).map((i) => [i.id, `${i.name} (${i.unit})`]))}${selectField('Supplier', 'supplier_id', [['', '-'], ...sup.map((s) => [s.id, s.name])])}
      ${field('Quantity *', 'qty', '', 'type="number" min="0.01" step="0.01"')}${field('Lot / batch no.', 'lot_no')}${field('Expiry date', 'expiry', '', 'type="date"')}${field('Unit cost', 'unit_cost', '', 'type="number" min="0" step="0.01"')}${field('Delivery note / invoice ref.', 'ref', '', '', 'full')}</div>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Receive', kind: '', onClick: async (h) => { const f = formObject(h.body); await post('/inventory/receive', { supplier_id: f.supplier_id ? Number(f.supplier_id) : undefined, ref: f.ref, lines: [{ item_id: Number(f.item_id), qty: Number(f.qty), lot_no: f.lot_no, expiry: f.expiry || undefined, unit_cost: Number(f.unit_cost || 0) }] }); toast('Stock received', 'ok'); load(); } }] });
  };
  const nw = root.querySelector('#new'); if (nw) nw.onclick = () => itemModal(null);
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  await load();
  return load;
}

async function alerts(root) {
  const a = await get('/inventory/alerts');
  mount(root, html`<div class="cols c2"><div class="card"><h2>Low stock (${a.low_stock.length})</h2>${a.low_stock.length ? html`<table class="t"><thead><tr><th>Item</th><th class="num">In stock</th><th class="num">Reorder at</th></tr></thead><tbody>${a.low_stock.map((i) => html`<tr><td>${i.name}</td><td class="num"><span class="badge bad">${i.stock} ${i.unit}</span></td><td class="num">${i.reorder_level}</td></tr>`)}</tbody></table>` : html`<div class="alert ok">All items are above their reorder level.</div>`}</div>
    <div class="card"><h2>Expiring within ${a.expiry_alert_days} days (${a.expiring.length})</h2>${a.expiring.length ? html`<table class="t"><thead><tr><th>Item</th><th>Lot</th><th>Expiry</th><th class="num">Qty</th></tr></thead><tbody>${a.expiring.map((i) => html`<tr><td>${i.name}</td><td class="mono">${i.lot_no}</td><td>${dd(i.expiry)} <span class="badge warn">${i.days_left} d</span></td><td class="num">${i.qty}</td></tr>`)}</tbody></table>` : html`<div class="alert ok">Nothing is about to expire.</div>`}</div></div>
    <div class="card"><h2>Expired stock still on hand (${a.expired.length})</h2>${a.expired.length ? html`<table class="t"><tbody>${a.expired.map((i) => html`<tr><td>${i.name}</td><td class="mono">${i.lot_no}</td><td>${dd(i.expiry)} <span class="badge bad">expired</span></td><td class="num">${i.qty}</td></tr>`)}</tbody></table><p class="mute small">Expired lots are excluded from usable stock. Write them off from the item's Batches view.</p>` : html`<div class="mute">None</div>`}</div>`);
}

async function suppliers(root) {
  const l = await get('/inventory/suppliers');
  mount(root, html`<div class="row" style="margin-bottom:12px"><div class="grow"></div>${can('inventory.manage') ? html`<button class="btn" id="new">+ New supplier</button>` : ''}</div><div class="tw"><table class="t"><thead><tr><th>Supplier</th><th>Contact</th><th>Phone</th><th>Email</th></tr></thead><tbody>${l.length ? l.map((s) => html`<tr><td><b>${s.name}</b></td><td>${s.contact}</td><td>${s.phone}</td><td>${s.email}</td></tr>`) : emptyRow(4, 'No suppliers')}</tbody></table></div>`);
  const n = root.querySelector('#new'); if (n) n.onclick = () => modal({ title: 'New supplier', body: html`<div class="fg">${field('Name *', 'name', '', '', 'full')}${field('Contact person', 'contact')}${field('Phone', 'phone')}${field('Email', 'email', '', '', 'full')}</div>`, actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { await post('/inventory/suppliers', formObject(h.body)); toast('Supplier added', 'ok'); suppliers(root); } }] });
}

async function orders(root) {
  const [pos, sup, its] = await Promise.all([get('/inventory/purchase-orders'), get('/inventory/suppliers'), get('/inventory/items')]);
  mount(root, html`<div class="row" style="margin-bottom:12px"><div class="grow"></div>${can('inventory.manage') ? html`<button class="btn" id="new">+ New purchase order</button>` : ''}</div>
    ${pos.length ? pos.map((p) => html`<div class="card"><div class="row"><b>${p.po_no}</b><span>${p.supplier}</span><span class="mute">${dt(p.created_at)}</span>${badge(p.status === 'received' ? 'received_po' : p.status)}<div class="grow"></div>${can('inventory.manage') && p.status === 'ordered' ? html`<button class="btn sm ok" data-recv="${p.id}">Mark received</button>` : ''}</div>
      <table class="t" style="margin-top:8px"><tbody>${p.lines.map((l) => html`<tr><td>${l.item_name}</td><td class="num">${l.qty} ${l.unit}</td><td class="num">${money(l.unit_cost)}</td></tr>`)}</tbody></table></div>`) : html`<div class="card empty">No purchase orders</div>`}`);
  delegate(root, 'click', '[data-recv]', async (e, el) => {
    const p = pos.find((x) => x.id === Number(el.dataset.recv));
    modal({ title: `Receive ${p.po_no}`, wide: true, body: html`<p class="mute">Enter lot numbers and expiry dates for what arrived. Stock batches are created from these lines.</p><table class="t"><thead><tr><th>Item</th><th>Qty</th><th>Lot</th><th>Expiry</th></tr></thead><tbody>${p.lines.map((l) => html`<tr data-l="${l.id}"><td>${l.item_name}</td><td><input class="q" type="number" value="${l.qty}" step="0.01" style="width:90px"></td><td><input class="lot"></td><td><input class="ex" type="date"></td></tr>`)}</tbody></table>`,
      actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Receive into stock', kind: 'ok', onClick: async (h) => { const lines = [...h.body.querySelectorAll('tr[data-l]')].map((r) => ({ po_line_id: Number(r.dataset.l), qty: Number(r.querySelector('.q').value), lot_no: r.querySelector('.lot').value, expiry: r.querySelector('.ex').value || undefined })); await post(`/inventory/purchase-orders/${p.id}/receive`, { lines }); toast('Stock received', 'ok'); orders(root); } }] });
  });
  const n = root.querySelector('#new'); if (n) n.onclick = () => modal({ title: 'New purchase order', wide: true, body: html`<div class="fg">${selectField('Supplier *', 'supplier_id', sup.map((s) => [s.id, s.name]))}</div><h3 style="margin-top:12px">Lines</h3><div id="lines"></div><button class="btn sm sec" id="addl" type="button">+ Add line</button>`,
    actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Create order', kind: '', onClick: async (h) => { const lines = [...h.body.querySelectorAll('.pl')].map((r) => ({ item_id: Number(r.querySelector('.it').value), qty: Number(r.querySelector('.q').value), unit_cost: Number(r.querySelector('.c').value || 0) })).filter((l) => l.qty > 0); await post('/inventory/purchase-orders', { supplier_id: Number(h.body.querySelector('[name=supplier_id]').value), lines }); toast('Order created', 'ok'); orders(root); } }],
    onMount: (h) => { const add = () => h.body.querySelector('#lines').insertAdjacentHTML('beforeend', html`<div class="row pl" style="margin-bottom:6px"><select class="it" style="flex:2">${its.map((i) => html`<option value="${i.id}">${i.name}</option>`)}</select><input class="q" type="number" placeholder="Qty" step="0.01" style="width:100px"><input class="c" type="number" placeholder="Unit cost" step="0.01" style="width:110px"></div>`.__raw); h.body.querySelector('#addl').onclick = add; add(); } });
}

async function transactions(root) {
  const t = await get('/inventory/transactions');
  mount(root, html`<div class="tw"><table class="t"><thead><tr><th>Time</th><th>Item</th><th>Lot</th><th>Type</th><th class="num">Qty</th><th>Reason / ref</th><th>User</th></tr></thead><tbody>${t.length ? t.map((x) => html`<tr><td>${dt(x.ts)}</td><td>${x.item_name}</td><td class="mono">${x.lot_no || ''}</td><td>${x.type}</td><td class="num">${x.qty > 0 ? '+' : ''}${x.qty} ${x.unit}</td><td class="small">${x.reason} ${x.ref}</td><td>${x.user_name || 'system'}</td></tr>`) : emptyRow(7, 'No stock movements')}</tbody></table></div>`);
}

async function linkage(root) {
  if (!can('catalogue.view')) return mount(root, html`<div class="alert warn">Linking reagents to tests needs the "View test catalogue" permission.</div>`);
  const [tests, its] = await Promise.all([get('/catalogue/tests?active=1'), get('/inventory/items')]);
  mount(root, html`<div class="alert ${state.cfg.auto_consume ? 'ok' : ''}">Automatic deduction when a result is approved is <b>${state.cfg.auto_consume ? 'ON' : 'OFF'}</b>. ${state.cfg.auto_consume ? '' : 'Mappings below are stored but only applied when this is switched on in Settings (stock can always be recorded manually).'}</div>
    <div class="tw"><table class="t"><thead><tr><th>Test</th><th>Consumes per test</th><th></th></tr></thead><tbody id="lk"></tbody></table></div>`);
  const maps = await Promise.all(tests.map((t) => get('/inventory/consumption/' + t.id)));
  mount(root.querySelector('#lk'), html`${tests.map((t, i) => html`<tr><td><b>${t.name}</b></td><td class="small">${maps[i].length ? maps[i].map((m) => `${m.qty} × ${m.name}`).join(', ') : html`<span class="mute">not linked</span>`}</td><td class="right">${can('inventory.manage') ? html`<button class="btn sm sec" data-map="${i}">Edit</button>` : ''}</td></tr>`)}`);
  delegate(root, 'click', '[data-map]', (e, el) => {
    const i = Number(el.dataset.map), t = tests[i], cur = Object.fromEntries(maps[i].map((m) => [m.item_id, m.qty]));
    modal({ title: `Reagent / consumable use - ${t.name}`, body: html`<p class="mute">Quantity consumed each time this test is approved. Leave blank for none.</p><table class="t"><tbody>${its.filter((x) => x.active).map((x) => html`<tr><td>${x.name}</td><td><input data-i="${x.id}" type="number" min="0" step="0.01" value="${cur[x.id] ?? ''}" style="width:110px"> ${x.unit}</td></tr>`)}</tbody></table>`,
      actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Save', kind: '', onClick: async (h) => { await put('/inventory/consumption/' + t.id, { lines: [...h.body.querySelectorAll('input[data-i]')].filter((x) => Number(x.value) > 0).map((x) => ({ item_id: Number(x.dataset.i), qty: Number(x.value) })) }); toast('Saved', 'ok'); linkage(root); } }] });
  });
}

async function page(root, _p, query) {
  const t = query.tab || 'items';
  mount(root, html`<div class="page-h"><div><h1>Inventory</h1><div class="sub">Reagents, consumables, batches and expiry</div></div></div>${tabs([['items', 'Stock'], ['alerts', 'Alerts'], ['suppliers', 'Suppliers'], ['orders', 'Purchase orders'], ['tx', 'Transactions'], ['link', 'Test linkage']], t)}<div id="tab"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/inventory?tab=' + el.dataset.tab; });
  const body = root.querySelector('#tab');
  const fn = { items, alerts, suppliers, orders, tx: transactions, link: linkage }[t] || items;
  const r = await fn(body);
  return { refresh: typeof r === 'function' ? r : () => fn(body), watch: ['inventory'] };
}
export default { routes: [{ path: '/inventory', title: 'Inventory', perm: () => can('inventory.view'), render: page }] };
