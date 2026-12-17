import { get, can, state } from '../api.js';
import { html, mount, money, dt, badge, emptyRow, delegate, icon, lineChart, donut, stackBar } from '../ui.js';

const card = (ic, n, label, tone = '') => html`<div class="kpi ${tone}"><span class="kic">${icon(ic)}</span><b>${n}</b><span>${label}</span></div>`;
export const kpis = (d, cur) => html`<div class="kpis">
  ${card('users', d.patients_total, 'Total patients')}${card('clipboard', d.investigations_today ?? d.investigations_total, d.investigations_today === undefined ? 'Investigations requested' : "Today's investigations")}
  ${card('tube', d.specimens_pending ?? d.awaiting_collection, 'Pending specimens', (d.specimens_pending ?? d.awaiting_collection) ? 'warn' : '')}${card('hourglass', d.investigations_processing, 'Tests in progress')}
  ${card('eye', d.awaiting_review, 'Results awaiting approval', d.awaiting_review ? 'warn' : '')}${card('checkc', d.investigations_completed, 'Completed results', 'ok')}
  ${card('wallet', money(d.revenue_today), `Today's revenue (${cur})`, 'ok')}${card('coin', money(d.outstanding), `Outstanding payments (${cur})`, d.outstanding ? 'warn' : '')}</div>`;

export const bars = (rows, key, label) => { const max = Math.max(1, ...rows.map((r) => Number(r[key]))); return html`<div class="bars">${rows.map((r) => html`<div style="height:${(Number(r[key]) / max) * 100}%" data-t="${r.day}: ${label(r[key])}"></div>`)}</div>
  <div class="bar-l">${rows.map((r) => html`<span>${r.day.slice(8)}</span>`)}</div>`; };

const SPEC = { awaiting_collection: ['Awaiting collection', '#D99A18'], collected: ['Collected', '#2583C5'], received: ['Received', '#2aa6b8'], accepted: ['Accepted', '#1769AA'], processing: ['Processing', '#7a5bd0'], completed: ['Completed', '#16865B'], rejected: ['Rejected', '#D9363E'], referred: ['Referred out', '#737D89'] };
const FEED = { request: ['New request', '#1769AA'], approved: ['Result approved', '#16865B'], payment: ['Payment', '#D99A18'] };

async function render(root) {
  const cur = state.cfg.currency;
  const parts = [html`<div class="page-h"><h1>Welcome, ${state.me.full_name.split(' ')[0]}</h1><span class="sub">${state.me.role_name}</span></div>`];
  const jobs = [];

  async function paint() {
    const out = [...parts];
    if (can('analytics.view')) {
      const [d, cat] = await Promise.all([get('/analytics/dashboard'), get('/analytics/reports/category?from=' + new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) + '&to=' + new Date().toISOString().slice(0, 10)).catch(() => ({ rows: [] }))]);
      out.push(kpis(d, cur));
      const urgent = [];
      if (d.critical_pending) urgent.push(html`<div class="alert bad"><b>${d.critical_pending}</b> result(s) with critical values are awaiting verification. <a href="#/results?tab=review">Open results</a></div>`);
      if (d.overdue_items) urgent.push(html`<div class="alert warn"><b>${d.overdue_items}</b> investigation(s) are past their expected turnaround time. <a href="#/results">View</a></div>`);
      if (d.low_stock || d.expiring) urgent.push(html`<div class="alert warn">${d.low_stock ? html`<b>${d.low_stock}</b> low-stock item(s)` : ''}${d.low_stock && d.expiring ? ' and ' : ''}${d.expiring ? html`<b>${d.expiring}</b> reagent lot(s) expiring soon` : ''}. <a href="#/inventory?tab=alerts">Review</a></div>`);
      if (d.rejected_specimens) urgent.push(html`<div class="alert">${d.rejected_specimens} rejected specimen(s) on record. <a href="#/specimens?tab=issues">View</a></div>`);
      out.push(html`<div class="cols c-main"><div class="card"><div class="row"><h2 class="grow">Daily investigation trend</h2><span class="mute small">Requests, last 14 days</span></div>${lineChart(d.trend, 'requests', (v) => v + ' requests')}</div>
        <div class="card"><h2>Urgent notifications</h2>${urgent.length ? urgent : html`<div class="alert ok">Nothing urgent right now.</div>`}<div class="small mute">Average turnaround (30 d): <b>${d.avg_tat_hours ?? '-'}${d.avg_tat_hours ? ' h' : ''}</b></div></div></div>
        <div class="cols c2"><div class="card"><div class="row"><h2 class="grow">Revenue trend</h2><span class="mute small">Collections net of refunds (${cur})</span></div>${lineChart(d.trend, 'revenue', (v) => money(v, cur))}</div>
        <div class="card"><h2>Investigations by category</h2><div class="mute small" style="margin:-6px 0 10px">Last 30 days</div>${donut(cat.rows.filter((r) => r.requested).map((r) => ({ label: r.category, value: r.requested })))}</div></div>
        <div class="cols c3"><div class="card"><h2>Pending vs completed tests</h2>${stackBar([{ label: 'Pending', value: d.investigations_pending, color: '#D99A18' }, { label: 'In progress', value: d.investigations_processing, color: '#2583C5' }, { label: 'Completed', value: d.investigations_completed, color: '#16865B' }])}</div>
        <div class="card"><h2>Specimen processing</h2><div class="mute small" style="margin:-6px 0 10px">Last 30 days</div>${donut(d.specimen_status.map((x) => ({ label: (SPEC[x.status] || [x.status])[0], value: x.n, color: (SPEC[x.status] || [])[1] })))}</div>
        <div class="card"><h2>Recent activity</h2><div class="feed">${d.recent.length ? d.recent.map((a) => html`<div class="f"><i style="background:${FEED[a.kind][1]}"></i><div><b>${FEED[a.kind][0]}</b> <span class="mono">${a.ref}</span>${a.detail ? html` <span class="mute">${a.detail}</span>` : ''}<small>${dt(a.ts)}</small></div></div>`) : html`<div class="empty">No activity yet</div>`}</div></div></div>
        <div class="card"><h2>Most requested tests (30 days)</h2>${d.top_tests.length ? html`<table class="t" data-noenh><tbody>${d.top_tests.map((t) => html`<tr><td>${t.name}</td><td class="num">${t.n}</td></tr>`)}</tbody></table>` : html`<div class="empty">No requests yet</div>`}</div>`);
    }
    if (can('requests.create')) {
      const reqs = await get('/requests?from=' + new Date().toISOString().slice(0, 10));
      const owing = can('billing.view') ? await get('/billing/invoices?outstanding=1') : [];
      out.push(html`<div class="card"><div class="row"><h2 class="grow" style="margin:0">Reception desk</h2><a class="btn" href="#/patients?new=1">+ Register patient</a><a class="btn sec" href="#/requests/new">+ New investigation request</a><a class="btn sec" href="#/patients">Find patient</a></div></div>
        <div class="cols c2"><div class="card"><h2>Today's requests (${reqs.length})</h2><div class="tw"><table class="t"><thead><tr><th>Request</th><th>Patient</th><th>Progress</th><th>Payment</th></tr></thead><tbody>
          ${reqs.length ? reqs.slice(0, 12).map((r) => html`<tr class="click" data-href="#/requests/${r.id}"><td>${r.request_no}</td><td>${r.patient_name}</td><td>${r.approved_count}/${r.item_count} ${badge(r.status)}</td><td>${badge(r.invoice_status)}</td></tr>`) : emptyRow(4, 'No requests yet today')}</tbody></table></div></div>
        <div class="card"><h2>Awaiting payment (${owing.length})</h2><div class="tw"><table class="t"><thead><tr><th>Invoice</th><th>Patient</th><th class="num">Balance</th></tr></thead><tbody>
          ${owing.length ? owing.slice(0, 12).map((i) => html`<tr class="click" data-href="#/finance?invoice=${i.id}"><td>${i.invoice_no}</td><td>${i.patient_name}</td><td class="num">${money(i.balance)}</td></tr>`) : emptyRow(3, 'No outstanding invoices')}</tbody></table></div></div></div>`);
    }
    if (can('results.view')) {
      const [queue, review, sp] = await Promise.all([get('/results/worklist?tab=queue'), get('/results/worklist?tab=review'), can('specimens.view') ? get('/specimens?status=awaiting_collection,collected,received') : []]);
      out.push(html`<div class="kpis"><div class="kpi warn"><b>${sp.length}</b><span>Specimens to collect / receive</span></div><div class="kpi"><b>${queue.length}</b><span>Ready for result entry</span></div>
        <div class="kpi ${review.length ? 'warn' : ''}"><b>${review.length}</b><span>Awaiting verification</span></div></div>
        <div class="cols c2"><div class="card"><h2>Result-entry queue</h2><div class="tw"><table class="t"><thead><tr><th>Patient</th><th>Test</th><th>Priority</th><th>Due</th></tr></thead><tbody>
        ${queue.length ? queue.slice(0, 10).map((w) => html`<tr class="click" data-href="#/results/${w.id}"><td>${w.patient_name}</td><td>${w.test_name}</td><td>${badge(w.priority)}</td><td class="${w.overdue ? 'mute' : ''}">${w.overdue ? html`<span class="badge bad">Overdue</span>` : dt(w.due_at)}</td></tr>`) : emptyRow(4, 'Queue is empty')}</tbody></table></div></div>
        <div class="card"><h2>Awaiting verification</h2><div class="tw"><table class="t"><thead><tr><th>Patient</th><th>Test</th><th></th></tr></thead><tbody>
        ${review.length ? review.slice(0, 10).map((w) => html`<tr class="click" data-href="#/results/${w.id}"><td>${w.patient_name}</td><td>${w.test_name}</td><td>${w.has_critical ? html`<span class="badge bad">CRITICAL</span>` : ''}</td></tr>`) : emptyRow(3, 'Nothing to verify')}</tbody></table></div></div></div>`);
    }
    if (!can('analytics.view') && can('billing.reports')) {
      const s = await get('/billing/summary');
      out.push(html`<div class="kpis"><div class="kpi ok"><b>${money(s.received)}</b><span>Collected today (${cur})</span></div><div class="kpi"><b>${s.transactions}</b><span>Transactions today</span></div><div class="kpi warn"><b>${money(s.outstanding)}</b><span>Outstanding</span></div></div>
        <div class="card"><a class="btn" href="#/finance">Open finance</a></div>`);
    }
    if (out.length === 1) out.push(html`<div class="card">Use the menu on the left to start working.</div>`);
    mount(root, html`${out}`);
  }
  await paint();
  return { refresh: paint, watch: ['request', 'result', 'specimen', 'invoice', 'inventory', 'patient'] };
}
export default { routes: [{ path: '/', title: 'Dashboard', render }] };
