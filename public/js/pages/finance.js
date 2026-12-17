import { get, post, can, qs, state } from '../api.js';
import { html, raw, mount, modal, toast, fail, formObject, field, selectField, debounce, dt, dd, money, badge, emptyRow, delegate, tabs, today, daysAgo, confirmDialog, printReceipt, donut, searchBox, icon } from '../ui.js';

const cur = () => state.cfg.currency;

export function paymentModal(inv, done) {
  modal({ title: `Record payment - ${inv.invoice_no}`, body: html`<div class="alert">Total ${money(inv.total, cur())} · Paid ${money(inv.paid, cur())} · <b>Balance ${money(inv.balance, cur())}</b></div>
    <div class="fg">${field(`Amount (${cur()}) *`, 'amount', inv.balance, `type="number" min="0.01" max="${inv.balance}" step="0.01"`)}${selectField('Method', 'method', state.cfg.payment_methods)}${field('Reference (MoMo / transaction / cheque no.)', 'reference', '', '', 'full')}</div>
    <p class="mute small">Part-payments and deposits are allowed. The amount cannot exceed the outstanding balance.</p>`,
  actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Record & print receipt', kind: 'ok', onClick: async (h) => {
    const f = formObject(h.body); const p = await post(`/billing/invoices/${inv.id}/payments`, { amount: Number(f.amount), method: f.method, reference: f.reference });
    toast(`Receipt ${p.receipt_no} issued`, 'ok'); printReceipt(p.id).catch(fail); done && done();
  } }] });
}

async function invoiceDetail(id, refresh) {
  const i = await get('/billing/invoices/' + id);
  const reload = async () => { h.close(); await refresh(); invoiceDetail(id, refresh); };
  const h = modal({ title: `Invoice ${i.invoice_no}`, wide: true, body: html`<div class="row" style="margin-bottom:10px"><b>${i.patient_name}</b><span class="mono mute">${i.patient_no}</span>${i.corporate_name ? html`<span class="badge info">${i.corporate_name}</span>` : ''}${badge(i.status)}<div class="grow"></div><span class="mute">${i.request_no}</span></div>
    <table class="t"><thead><tr><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${i.lines.map((l) => html`<tr><td>${l.description}</td><td class="num">${money(l.amount)}</td></tr>`)}
      ${i.adjustment_log.map((a) => html`<tr><td class="mute">${a.kind === 'discount' ? 'Discount' : 'Adjustment'}: ${a.reason} <span class="small">(${a.user_name}, ${dt(a.ts)})</span></td><td class="num">${money(a.amount)}</td></tr>`)}
      <tr><td><b>Total</b></td><td class="num"><b>${money(i.total, cur())}</b></td></tr><tr><td>Paid</td><td class="num">${money(i.paid, cur())}</td></tr><tr><td><b>Balance</b></td><td class="num"><b>${money(i.balance, cur())}</b></td></tr></tbody></table>
    <h3 style="margin-top:16px">Payments</h3>${i.payments.length ? html`<table class="t"><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Cashier</th><th class="num">Amount</th><th></th></tr></thead><tbody>${i.payments.map((p) => html`<tr><td class="mono">${p.receipt_no}</td><td>${dt(p.ts)}</td><td>${p.method} ${p.reference ? html`<span class="mute small">${p.reference}</span>` : ''}${p.kind === 'refund' ? html` <span class="badge bad">REFUND</span> <span class="small mute">${p.reason}</span>` : ''}</td><td>${p.cashier || ''}</td><td class="num">${p.kind === 'refund' ? '-' : ''}${money(p.amount)}</td><td><button class="btn sm sec" data-print-receipt="${p.id}">Print receipt</button></td></tr>`)}</tbody></table>` : html`<div class="mute">No payments yet.</div>`}`,
  actions: [{ label: 'Close', onClick: () => {} }, { label: 'Invoice PDF', kind: 'sec', stay: true, onClick: () => { window.open(`/api/billing/invoices/${id}/pdf`, '_blank'); return false; } },
    ...(can('billing.discount') ? [{ label: 'Discount / adjust', kind: 'sec', stay: true, onClick: () => {
      modal({ title: 'Discount or adjustment', body: html`<div class="fg">${selectField('Type', 'kind', [['discount', 'Discount'], ['adjustment', 'Adjustment (+/- amount)']])}${field('Percent (discount only)', 'percent', '', 'type="number" min="0" max="100" step="0.5"')}${field('…or amount', 'amount', '', 'type="number" step="0.01"')}${field('Reason (required) *', 'reason', '', '', 'full')}</div>`,
        actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Apply', kind: '', onClick: async (m) => { const f = formObject(m.body); const b = { kind: f.kind, reason: f.reason }; if (f.percent !== '' && f.kind === 'discount') b.percent = Number(f.percent); else b.amount = Number(f.amount); await post(`/billing/invoices/${id}/adjust`, b); toast('Applied and recorded', 'ok'); reload(); } }] }); return false; } }] : []),
    ...(can('billing.refund') && i.paid > 0 ? [{ label: 'Refund', kind: 'bad', stay: true, onClick: () => {
      modal({ title: 'Refund', body: html`<div class="fg">${field(`Amount (max ${money(i.paid)})`, 'amount', '', `type="number" step="0.01" max="${i.paid}"`)}${selectField('Method', 'method', state.cfg.payment_methods)}${field('Reason (required) *', 'reason', '', '', 'full')}</div>`,
        actions: [{ label: 'Cancel', onClick: () => {} }, { label: 'Issue refund', kind: 'bad', onClick: async (m) => { const f = formObject(m.body); await post(`/billing/invoices/${id}/refund`, { amount: Number(f.amount), method: f.method, reason: f.reason }); toast('Refund recorded', 'ok'); reload(); } }] }); return false; } }] : []),
    ...(can('billing.payment') && i.balance > 0 ? [{ label: 'Record payment', kind: 'ok', stay: true, onClick: () => { paymentModal(i, reload); return false; } }] : [])] });
}

async function summary(root) {
  let from = today(), to = today();
  const paint = async () => {
    const s = await get('/billing/summary' + qs({ from, to }));
    mount(root.querySelector('#body'), html`<div class="kpis"><div class="kpi"><span class="kic">${icon('doc')}</span><b>${money(s.billed)}</b><span>Total billed (${cur()})</span></div><div class="kpi ok"><span class="kic">${icon('wallet')}</span><b>${money(s.received)}</b><span>Payments received (net of refunds)</span></div>
      <div class="kpi warn"><span class="kic">${icon('alert')}</span><b>${money(s.outstanding)}</b><span>Outstanding balances (all time)</span></div><div class="kpi"><span class="kic">${icon('activity')}</span><b>${s.transactions}</b><span>Transactions</span></div></div>
      <div class="cols c3"><div class="card"><h2>By payment method</h2>${s.methods.length ? html`${donut(s.methods.map((m) => ({ label: m.method, value: Math.max(0, m.amount) })), { center: money(s.methods.reduce((a, m) => a + m.amount, 0)) })}<table class="t" style="margin-top:12px"><tbody>${s.methods.map((m) => html`<tr><td>${m.method}</td><td class="num">${m.n}</td><td class="num"><b>${money(m.amount)}</b></td></tr>`)}</tbody></table>` : html`<div class="empty">No payments</div>`}</div>
      <div class="card"><h2>Cashier accountability</h2>${s.cashiers.length ? html`<table class="t"><tbody>${s.cashiers.map((m) => html`<tr><td>${m.cashier || '-'}</td><td class="num">${m.n}</td><td class="num"><b>${money(m.amount)}</b></td></tr>`)}</tbody></table>` : html`<div class="empty">No payments</div>`}</div>
      <div class="card"><h2>Corporate account balances</h2>${s.corporates.length ? html`<table class="t"><tbody>${s.corporates.map((m) => html`<tr><td>${m.name}</td><td class="num">${money(m.billed)}</td><td class="num"><b>${money(m.balance)}</b></td></tr>`)}</tbody></table>` : html`<div class="empty">No corporate clients</div>`}</div></div>
      <div class="card"><h2>Transactions</h2><div class="tw"><table class="t"><thead><tr><th>Time</th><th>Receipt</th><th>Invoice</th><th>Method</th><th>Cashier</th><th class="num">Amount</th></tr></thead><tbody>${s.transactions_list.length ? s.transactions_list.map((p) => html`<tr><td>${dt(p.ts)}</td><td class="mono">${p.receipt_no}</td><td>${p.invoice_no}</td><td>${p.method}</td><td>${p.cashier || ''}</td><td class="num">${p.kind === 'refund' ? html`<span class="badge bad">refund</span> -` : ''}${money(p.amount)}</td></tr>`) : emptyRow(6, 'No transactions in this period')}</tbody></table></div></div>`);
  };
  const monthStart = today().slice(0, 8) + '01';
  mount(root, html`<div class="toolbar"><button class="btn sm sec" data-r="today">Today</button><button class="btn sm sec" data-r="month">This month</button><button class="btn sm sec" data-r="year">This year</button>
    <label style="margin:0">From</label><input type="date" id="f" value="${from}" style="width:auto"><label style="margin:0">To</label><input type="date" id="t" value="${to}" style="width:auto">
    ${can('analytics.export') ? html`<div class="grow"></div><a class="btn sm sec" id="csv" target="_blank">Export revenue (Excel)</a>` : ''}</div><div id="body"></div>`);
  const setR = (a, b) => { from = a; to = b; root.querySelector('#f').value = a; root.querySelector('#t').value = b; const c = root.querySelector('#csv'); if (c) c.href = `/api/analytics/reports/revenue?format=xlsx&group=day&from=${a}&to=${b}`; paint().catch(fail); };
  delegate(root, 'click', '[data-r]', (e, el) => { const r = el.dataset.r; if (r === 'today') setR(today(), today()); else if (r === 'month') setR(monthStart, today()); else setR(today().slice(0, 4) + '-01-01', today()); });
  root.querySelector('#f').onchange = (e) => setR(e.target.value, to); root.querySelector('#t').onchange = (e) => setR(from, e.target.value);
  setR(today(), today());
  return { refresh: paint, watch: ['invoice', 'request'] };
}

async function invoices(root, query) {
  let q = '', status = '', outstanding = false;
  mount(root, html`<div class="toolbar">${searchBox('q', 'Search invoice, patient or request…')}<select id="st" style="width:auto"><option value="">All</option><option value="unpaid">Unpaid</option><option value="partial">Part-paid</option><option value="paid">Paid</option></select>
    <label class="chk"><input type="checkbox" id="out"> Outstanding only</label></div><div class="tw"><table class="t"><thead><tr><th>Invoice</th><th>Date</th><th>Patient</th><th>Status</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const load = async () => {
    const rows = await get('/billing/invoices' + qs({ q, status, outstanding }));
    mount(root.querySelector('#rows'), html`${rows.length ? rows.map((r) => html`<tr class="click" data-inv="${r.id}"><td><b>${r.invoice_no}</b></td><td>${dt(r.created_at)}</td><td>${r.patient_name}<div class="small mute">${r.patient_no} ${r.corporate_name || ''}</div></td><td>${badge(r.status)}</td><td class="num">${money(r.total)}</td><td class="num">${money(r.paid)}</td><td class="num"><b>${money(r.balance)}</b></td></tr>`) : emptyRow(7, 'No invoices')}`);
  };
  delegate(root, 'click', '[data-inv]', (e, el) => invoiceDetail(Number(el.dataset.inv), load).catch(fail));
  root.querySelector('#q').addEventListener('input', debounce((e) => { q = e.target.value; load().catch(fail); }));
  root.querySelector('#st').onchange = (e) => { status = e.target.value; load().catch(fail); };
  root.querySelector('#out').onchange = (e) => { outstanding = e.target.checked; load().catch(fail); };
  await load();
  if (query.invoice) invoiceDetail(Number(query.invoice), load).catch(fail);
  return { refresh: load, watch: ['invoice', 'request'] };
}

async function page(root, _p, query) {
  const tab = query.tab || (can('billing.reports') && !query.invoice ? 'summary' : 'invoices');
  mount(root, html`<div class="page-h"><div><h1>Finance</h1><div class="sub">Invoices, payments, receipts and balances</div></div></div>${tabs([...(can('billing.reports') ? [['summary', 'Financial dashboard']] : []), ...(can('billing.view') ? [['invoices', 'Invoices & payments']] : [])], tab)}<div id="tab"></div>`);
  delegate(root, 'click', '[data-tab]', (e, el) => { location.hash = '#/finance?tab=' + el.dataset.tab; });
  return (tab === 'summary' ? summary : (r) => invoices(r, query))(root.querySelector('#tab'));
}
export default { routes: [{ path: '/finance', title: 'Finance', perm: () => can('billing.view') || can('billing.reports'), render: page }] };
