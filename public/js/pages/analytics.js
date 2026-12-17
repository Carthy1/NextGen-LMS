import { get, can, qs, state } from '../api.js';
import { html, mount, fail, formObject, money, badge, emptyRow, delegate, tabs, today, daysAgo, lineChart } from '../ui.js';
import { kpis, bars } from './dashboard.js';

async function page(root, _p, query) {
  const [list, cats, staff, d] = await Promise.all([get('/analytics/reports'), get('/catalogue/categories').catch(() => []), get('/users/staff').catch(() => []), get('/analytics/dashboard')]);
  let key = query.report || list[0].key;
  const filt = { from: daysAgo(30), to: today(), category_id: '', staff_id: '', group: 'month' };
  const run = async () => {
    const f = { ...filt, ...formObject(root.querySelector('#filters')) };
    const r = await get(`/analytics/reports/${key}` + qs(f));
    root.querySelector('#exports').innerHTML = can('analytics.export') ? ['xlsx', 'csv', 'pdf'].map((x) => `<a class="btn sm sec" target="_blank" href="/api/analytics/reports/${key}${qs({ ...f, format: x })}">${{ xlsx: 'Export Excel (.xlsx)', csv: 'Export CSV', pdf: 'Export PDF' }[x]}</a>`).join(' ') : '';
    const tcol = r.columns[0].key, ncol = r.columns.find((c, i) => i > 0 && c.num), series = ['day', 'period'].includes(tcol) && ncol && r.rows.length > 1;
    mount(root.querySelector('#out'), html`<h2>${r.title}</h2>${series ? html`<div class="card" style="box-shadow:none"><div class="mute small">${ncol.label} by ${r.columns[0].label.toLowerCase()}</div>${lineChart(r.rows.map((x) => ({ label: String(x[tcol]), day: String(x[tcol]), v: Number(x[ncol.key]) || 0 })), 'v', (v) => `${v}`)}</div>` : ''}<div class="tw"><table class="t"><thead><tr>${r.columns.map((c) => html`<th class="${c.num ? 'num' : ''}">${c.label}</th>`)}</tr></thead><tbody>
      ${r.rows.length ? r.rows.map((row) => html`<tr>${r.columns.map((c) => html`<td class="${c.num ? 'num' : ''}">${typeof row[c.key] === 'number' && /billed|received|revenue|balance|total|paid|value/.test(c.key) ? money(row[c.key]) : row[c.key] ?? ''}</td>`)}</tr>`) : emptyRow(r.columns.length, 'No records for these filters')}</tbody></table></div><p class="mute small">${r.rows.length} row(s)</p>`);
  };
  mount(root, html`<div class="page-h"><div><h1>Analytics</h1><div class="sub">Trends, turnaround, revenue and management reports</div></div></div>${kpis(d, state.cfg.currency)}
    <div class="cols c2"><div class="card"><h2>Requests - last 14 days</h2>${bars(d.trend, 'requests', (v) => v + ' requests')}</div><div class="card"><h2>Collections - last 14 days</h2>${bars(d.trend, 'revenue', (v) => money(v))}</div></div>
    <div class="card"><h2>Management reports</h2><div class="row" id="filters" style="margin-bottom:14px"><div class="fld"><label>Report</label><select name="_r" id="rsel" style="min-width:250px">${list.map((r) => html`<option value="${r.key}" ${r.key === key ? 'selected' : ''}>${r.title}</option>`)}</select></div>
      <div class="fld"><label>From</label><input type="date" name="from" value="${filt.from}"></div><div class="fld"><label>To</label><input type="date" name="to" value="${filt.to}"></div>
      <div class="fld"><label>Category</label><select name="category_id"><option value="">All</option>${cats.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select></div>
      <div class="fld"><label>Staff member</label><select name="staff_id"><option value="">All</option>${staff.map((s) => html`<option value="${s.id}">${s.full_name}</option>`)}</select></div>
      <div class="fld"><label>Group by</label><select name="group"><option value="day">Day</option><option value="month" selected>Month</option><option value="year">Year</option></select></div>
      <div style="align-self:end"><button class="btn" id="go">Run report</button></div></div><div class="row" id="exports" style="margin-bottom:10px"></div><div id="out"></div></div>`);
  root.querySelector('#rsel').onchange = (e) => { key = e.target.value; run().catch(fail); };
  root.querySelector('#go').onclick = () => run().catch(fail);
  await run();
}
export default { routes: [{ path: '/analytics', title: 'Analytics', perm: () => can('analytics.view'), render: page }] };
