// Safe templating: every interpolated value is HTML-escaped unless wrapped in raw()/html``.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const raw = (s) => ({ __raw: String(s) });
const render = (v) => (v === null || v === undefined || v === false ? '' : Array.isArray(v) ? v.map(render).join('') : typeof v === 'object' && v.__raw !== undefined ? v.__raw : esc(v));
export const html = (s, ...v) => raw(s.reduce((a, str, i) => a + str + (i < v.length ? render(v[i]) : ''), ''));
export const mount = (el, tpl) => { el.innerHTML = tpl.__raw; return el; };
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export const money = (n, cur = '') => `${cur ? cur + ' ' : ''}${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const dt = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
export const dd = (d) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
export const today = () => new Date().toISOString().slice(0, 10);
export const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const STATUS = {
  awaiting_collection: ['warn', 'Awaiting collection'], collected: ['info', 'Collected'], received: ['info', 'Received'], accepted: ['ok', 'Accepted'], rejected: ['bad', 'Rejected'], processing: ['info', 'Processing'],
  completed: ['ok', 'Completed'], referred: ['warn', 'Referred externally'], pending: ['warn', 'Pending'], in_progress: ['info', 'In progress'], submitted: ['info', 'Awaiting verification'], approved: ['ok', 'Approved'],
  cancelled: ['', 'Cancelled'], open: ['warn', 'Open'], draft: ['warn', 'Draft'], returned: ['bad', 'Returned'], superseded: ['', 'Superseded'], unpaid: ['bad', 'Unpaid'], partial: ['warn', 'Part-paid'], paid: ['ok', 'Paid'], overpaid: ['info', 'Overpaid'],
  routine: ['', 'Routine'], urgent: ['warn', 'Urgent'], stat: ['bad', 'STAT'], ok: ['ok', 'OK'], warning: ['warn', 'Warning'], verified: ['ok', 'Verified'], failed: ['bad', 'Failed'], ordered: ['info', 'Ordered'], imported: ['ok', 'Imported'], partial: ['warn', 'Partly imported'], held: ['warn', 'Held for review'], unmatched: ['warn', 'No match'], error: ['bad', 'Error'], ignored: ['', 'Ignored'], performed: ['info', 'Performed'], reported: ['ok', 'Reported'], received_po: ['ok', 'Received'],
};
export const badge = (s, label) => { const [k, t] = STATUS[s] || ['', s]; return html`<span class="badge ${k}">${label || t}</span>`; };
export const flag = (f) => (f ? html`<span class="flag ${f}">${f === 'LL' ? 'LL!' : f === 'HH' ? 'HH!' : f}</span>` : '');

// ---- toasts
export function toast(msg, kind = '') {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.textContent = msg;
  document.getElementById('toasts').append(el); setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 3500);
}
export const fail = (e) => toast(e.message || String(e), 'bad');

// ---- modal
export function modal({ title, body, actions = [], wide = false, onMount, persistent = false }) {
  const root = document.createElement('div'); root.className = 'overlay';
  root.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true"><header><h2></h2><button class="x" aria-label="Close">&times;</button></header><div class="body"></div><footer></footer></div>`;
  root.querySelector('h2').textContent = title;
  const bodyEl = root.querySelector('.body'); if (body && body.__raw !== undefined) bodyEl.innerHTML = body.__raw; else if (body) bodyEl.append(body);
  const foot = root.querySelector('footer');
  const close = () => { root.remove(); document.removeEventListener('keydown', esc_); };
  const esc_ = (e) => { if (e.key === 'Escape' && !persistent) close(); };
  document.addEventListener('keydown', esc_);
  root.querySelector('.x').onclick = close;
  if (persistent) root.querySelector('.x').style.display = 'none';
  root.addEventListener('mousedown', (e) => { if (e.target === root && !persistent) close(); });
  const handle = { el: root, body: bodyEl, close, buttons: {} };
  for (const a of actions) {
    const b = document.createElement('button'); b.className = 'btn ' + (a.kind || 'sec'); b.textContent = a.label; handle.buttons[a.label] = b;
    b.onclick = async () => { b.disabled = true; try { const keep = await a.onClick(handle); if (keep !== false && !a.stay) close(); } catch (e) { fail(e); } finally { b.disabled = false; } };
    foot.append(b);
  }
  if (!actions.length) foot.remove();
  document.getElementById('modals').append(root);
  const first = bodyEl.querySelector('input:not([type=hidden]),select,textarea'); if (first) first.focus();
  if (onMount) onMount(handle);
  return handle;
}
export function confirmDialog(message, { title = 'Please confirm', ok = 'Confirm', danger = false, input } = {}) {
  return new Promise((resolve) => {
    const m = modal({ title, body: html`<p>${message}</p>${input ? html`<div class="fld"><label>${input}</label><textarea id="cf-in" rows="3" required></textarea></div>` : ''}`,
      actions: [{ label: 'Cancel', onClick: () => resolve(null) }, { label: ok, kind: danger ? 'bad' : '', onClick: (h) => {
        const v = input ? h.body.querySelector('#cf-in').value.trim() : true;
        if (input && !v) { toast('A reason is required', 'bad'); return false; }
        resolve(v);
      } }] });
    m.el.querySelector('.x').addEventListener('click', () => resolve(null));
  });
}

// ---- forms
export function formObject(root) {
  const o = {};
  for (const el of root.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') o[el.name] = el.checked; else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; } else o[el.name] = el.value;
  }
  return o;
}
export const field = (label, name, value = '', attrs = '', cls = '') => html`<div class="fld ${cls}"><label>${label}</label><input name="${name}" value="${value ?? ''}" ${raw(attrs)}></div>`;
export const selectField = (label, name, options, value = '', cls = '') => html`<div class="fld ${cls}"><label>${label}</label><select name="${name}">${options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return html`<option value="${v}" ${String(v) === String(value) ? raw('selected') : ''}>${l}</option>`; })}</select></div>`;

// Idempotent: re-registering the same (event, selector) on an element replaces the handler instead of stacking a second one.
export function delegate(root, type, selector, fn) {
  const reg = root.__dg || (root.__dg = new Map());
  const key = type + '|' + selector;
  if (!reg.has(key)) root.addEventListener(type, (e) => { const t = e.target.closest(selector); if (t && root.contains(t)) reg.get(key)(e, t); });
  reg.set(key, fn);
}
export const emptyRow = (cols, msg = 'Nothing to show') => html`<tr><td colspan="${cols}" class="empty">${msg}</td></tr>`;

// ---- Code 39 barcode (scanner-compatible, fully offline)
const C39 = { 0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw', 5: 'wnnwwnnnn', 6: 'nnwwwnnnn', 7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn', K: 'wnnnnnnww', L: 'nnwnnnnww',
  M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn', U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw',
  Y: 'wwnnwnnnn', Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn' };
export function barcode(text, h = 46) {
  const s = '*' + String(text).toUpperCase().replace(/[^0-9A-Z\-. ]/g, '-') + '*';
  let x = 0, bars = '';
  for (const ch of s) {
    [...C39[ch]].forEach((w, i) => { const wd = w === 'w' ? 3 : 1; if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${wd}" height="${h}"/>`; x += wd; });
    x += 1;
  }
  return raw(`<span class="barcode"><svg xmlns="http://www.w3.org/2000/svg" width="${x * 1.1}" height="${h}" viewBox="0 0 ${x} ${h}" fill="#000" shape-rendering="crispEdges">${bars}</svg><br>${esc(text)}</span>`);
}
export function printHtml(title, body) {
  const w = window.open('', '_blank', 'width=700,height=600');
  if (!w) return toast('Allow pop-ups to print labels', 'bad');
  w.document.write(`<!doctype html><title>${esc(title)}</title><style>body{font-family:Segoe UI,Arial;margin:12px}.lab{display:inline-block;border:1px dashed #999;padding:8px 12px;margin:4px;text-align:center;font-size:12px}</style>${body.__raw}`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
}
export const tabs = (items, cur) => html`<div class="tabs">${items.map(([k, l]) => html`<button data-tab="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`)}</div>`;

// ---- receipt printing: renders an 80 mm receipt in a hidden frame and opens the browser print preview (choose the receipt printer there)
export async function printReceipt(paymentId) {
  const { get } = await import('./api.js');
  const d = await get(`/billing/payments/${paymentId}/receipt-data`);
  const m = (n) => `${d.currency} ${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const p = d.payment, refund = p.kind === 'refund';
  const row = (k, v) => `<div class="r"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  const body = `<div class="c"><img src="/api/settings/logo" alt=""><h1>${esc(d.lab.name)}</h1><div>${esc(d.lab.address)}</div><div>${esc(d.lab.phone)}</div></div><hr>
    <div class="c"><b>${refund ? 'REFUND RECEIPT' : 'PAYMENT RECEIPT'}</b><div>${esc(p.receipt_no)}</div><div>${esc(dt(p.ts))}</div></div><hr>
    ${row('Patient', d.patient.full_name)}${row('Patient No.', d.patient.patient_no)}${row('Invoice', d.invoice.invoice_no)}<hr>
    ${d.lines.map((l) => `<div class="r"><span>${esc(l.description)}</span><span>${esc(money(l.amount))}</span></div>`).join('')}<hr>
    ${row('Invoice total', m(d.invoice.total))}${row(refund ? 'Refunded' : 'Paid now', (refund ? '-' : '') + m(p.amount))}${row('Method', p.method + (p.reference ? ' (' + p.reference + ')' : ''))}${row('Total paid', m(d.invoice.paid))}${row('Balance', m(d.invoice.balance))}${p.reason ? row('Reason', p.reason) : ''}<hr>
    <div class="c">Served by: ${esc(p.cashier || '')}<br>${esc(d.lab.footer || '')}<br>Thank you</div>`;
  const css = '@page{size:80mm auto;margin:3mm}body{font:12px/1.35 "Segoe UI",Arial,sans-serif;width:74mm;margin:0;color:#000}h1{font-size:15px;margin:2px 0}img{max-height:40px;max-width:60mm}.c{text-align:center}.r{display:flex;justify-content:space-between;gap:6px}hr{border:0;border-top:1px dashed #000;margin:6px 0}';
  const old = document.getElementById('rcpt-frame'); if (old) old.remove();
  const f = document.createElement('iframe'); f.id = 'rcpt-frame'; f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(`<!doctype html><title>${esc(p.receipt_no)}</title><style>${css}</style><body>${body}</body>`); f.contentDocument.close();
  const go = () => { f.contentWindow.focus(); f.contentWindow.print(); };
  const imgs = [...f.contentDocument.images]; await Promise.all(imgs.map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
  go();
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-print-receipt]'); if (b) { e.preventDefault(); printReceipt(b.dataset.printReceipt).catch(fail); } });

// ---- icons (Lucide-style, inline so the system stays fully offline)
export const ICON = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', users: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0', flask: 'M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3',
  tube: 'M8 3h8M9 3v15a3 3 0 0 0 6 0V3', check: 'M4 12l5 5L20 6', doc: 'M7 3h8l4 4v14H7zM14 3v5h5', coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v10M9.5 9.5h4a1.7 1.7 0 0 1 0 3.5h-3a1.7 1.7 0 0 0 0 3.5h4',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  building: 'M4 21V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v17M15 9h4a1 1 0 0 1 1 1v11M2 21h20M8 7h3M8 11h3M8 15h3',
  db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',

  search: 'M21 21l-4.3-4.3M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', bell: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0', moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  panel: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 3v18', logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4', activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  alert: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01', trend: 'M22 7l-8.5 8.5-5-5L2 17M16 7h6v6',
  wallet: 'M20 12V8H6a2 2 0 0 1 0-4h12v4M4 6v12a2 2 0 0 0 2 2h14v-4M18 12a2 2 0 0 0 0 4h4v-4z', clipboard: 'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2',
  hourglass: 'M5 22h14M5 2h14M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2',
  userplus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6', checkc: 'M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4L12 14l-3-3',
  scan: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10', cpu: 'M4 4h16v16H4zM9 9h6v6H9zM9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3',
  print: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z', eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
};
export const icon = (name, cls = '') => raw(`<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name] || ''}"/></svg>`);

// ---- theme (light is the default; the choice is remembered on this workstation)
export function applyTheme(t) { if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark'); else document.documentElement.removeAttribute('data-theme'); }
export const theme = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
export function toggleTheme() { const t = theme() === 'dark' ? 'light' : 'dark'; try { localStorage.setItem('lims.theme', t); } catch (e) { /* storage blocked */ } applyTheme(t); return t; }
try { applyTheme(localStorage.getItem('lims.theme')); } catch (e) { /* storage blocked */ }

// ---- charts (SVG, no library)
export const PALETTE = ['#1769AA', '#16865B', '#D99A18', '#7a5bd0', '#D9363E', '#2aa6b8', '#737D89', '#c0568c'];
export function lineChart(rows, key, label = (v) => v, { w = 560, h = 190 } = {}) {
  const vals = rows.map((r) => Number(r[key]) || 0), max = Math.max(1, ...vals), pad = { l: 34, r: 10, t: 12, b: 24 };
  const x = (i) => pad.l + (rows.length < 2 ? (w - pad.l - pad.r) / 2 : (i * (w - pad.l - pad.r)) / (rows.length - 1)), y = (v) => pad.t + (h - pad.t - pad.b) * (1 - v / max);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const grid = [0, 0.5, 1].map((f) => `<line class="grid" x1="${pad.l}" x2="${w - pad.r}" y1="${y(max * f)}" y2="${y(max * f)}"/><text x="${pad.l - 6}" y="${y(max * f) + 3}" text-anchor="end">${Number.isInteger(max * f) ? max * f : (max * f).toFixed(0)}</text>`).join('');
  const lbl = rows.map((r, i) => (i % Math.ceil(rows.length / 7) === 0 ? `<text x="${x(i)}" y="${h - 6}" text-anchor="middle">${esc(String(r.day || r.label || '').slice(5))}</text>` : '')).join('');
  const dots = vals.map((v, i) => `<circle class="pt" cx="${x(i)}" cy="${y(v)}" r="3.4"><title>${esc(rows[i].day || rows[i].label)}: ${esc(label(v))}</title></circle>`).join('');
  return raw(`<svg class="chart" viewBox="0 0 ${w} ${h}" role="img">${grid}${vals.length ? `<path class="ar" d="M${x(0)},${y(0)} L${pts.join(' L')} L${x(vals.length - 1)},${y(0)}Z"/><path class="ln" d="M${pts.join(' L')}"/>` : ''}${dots}${lbl}</svg>`);
}
export function donut(items, { center = '' } = {}) {
  const total = items.reduce((a, b) => a + b.value, 0), R = 54, C = 2 * Math.PI * R; let off = 0;
  const segs = total ? items.map((it, i) => { const len = (it.value / total) * C; const s = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${it.color || PALETTE[i % PALETTE.length]}" stroke-width="18" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${esc(it.label)}: ${it.value}</title></circle>`; off += len; return s; }).join('') : `<circle cx="70" cy="70" r="${R}" fill="none" stroke="var(--line)" stroke-width="18"/>`;
  return raw(`<div class="donut-wrap"><svg class="donut" viewBox="0 0 140 140" role="img">${segs}<text x="70" y="68" text-anchor="middle" font-size="22" font-weight="700">${esc(center === '' ? total : center)}</text><text x="70" y="84" text-anchor="middle" font-size="9.5" style="fill:var(--mute)">total</text></svg>
    <div class="legend">${items.map((it, i) => `<div><i style="background:${it.color || PALETTE[i % PALETTE.length]}"></i>${esc(it.label)}<b>${it.value}</b></div>`).join('') || '<span class="mute">No data yet</span>'}</div></div>`);
}
export function stackBar(items) {
  const total = items.reduce((a, b) => a + b.value, 0);
  return raw(`<div class="stack">${total ? items.map((it) => `<div style="width:${(it.value / total) * 100}%;background:${it.color}" title="${esc(it.label)}: ${it.value}"></div>`).join('') : ''}</div><div class="legend">${items.map((it) => `<div><i style="background:${it.color}"></i>${esc(it.label)}<b>${it.value}</b></div>`).join('')}</div>`);
}

// ---- tables: every table.t gets click-to-sort headers and pagination (25 rows/page) without per-page code.
// Purely a presentation layer: it only hides/reorders rows already rendered by the page.
const PAGE = 25;
function enhanceTable(t) {
  const body = t.tBodies[0]; if (!body || !t.tHead || t.dataset.noenh !== undefined) return;
  const rows = [...body.rows]; if (rows.length < 2 || rows.some((r) => r.querySelector('td.empty'))) return;
  if (t.__enh && t.__enh.n === rows.length && t.__enh.first === rows[0] && t.__enh.last === rows[rows.length - 1]) return;
  const st = t.__st || (t.__st = { col: -1, dir: 1, page: 0 });
  const ths = [...t.tHead.rows[t.tHead.rows.length - 1].cells];
  const cellVal = (r, i) => { const c = r.cells[i]; const v = (c ? c.innerText : '').trim(); const n = parseFloat(v.replace(/,/g, '').replace(/[^\d.-]/g, '')); return c && /num/.test(c.className) && !isNaN(n) ? n : v.toLowerCase(); };
  const draw = () => {
    let list = [...rows];
    if (st.col >= 0) list.sort((a, b) => { const x = cellVal(a, st.col), y = cellVal(b, st.col); return (x > y ? 1 : x < y ? -1 : 0) * st.dir; });
    const pages = Math.max(1, Math.ceil(list.length / PAGE)); st.page = Math.min(st.page, pages - 1);
    t.__busy = true; list.forEach((r, i) => { r.hidden = i < st.page * PAGE || i >= (st.page + 1) * PAGE; body.append(r); });
    ths.forEach((th, i) => { th.classList.toggle('asc', i === st.col && st.dir === 1); th.classList.toggle('desc', i === st.col && st.dir === -1); });
    let pg = t.__pager; const host = t.closest('.tw') || t;
    if (pages > 1) {
      if (!pg) { pg = t.__pager = document.createElement('div'); pg.className = 'pager no-print'; pg.__t = t; host.after(pg); }
      pg.innerHTML = `<button class="btn sm sec" data-pg="-1" ${st.page === 0 ? 'disabled' : ''}>&larr; Previous</button><span>Page ${st.page + 1} of ${pages} &middot; ${list.length} rows</span><button class="btn sm sec" data-pg="1" ${st.page >= pages - 1 ? 'disabled' : ''}>Next &rarr;</button>`;
    } else if (pg) { pg.remove(); t.__pager = null; }
    setTimeout(() => { t.__busy = false; }, 0);
  };
  if (!t.__enh) {
    ths.forEach((th, i) => { if (!th.textContent.trim()) return; th.classList.add('sortable'); th.addEventListener('click', () => { st.dir = st.col === i ? -st.dir : 1; st.col = i; st.page = 0; t.__redraw(); }); });
  }
  t.__redraw = draw; draw();
  const after = [...body.rows]; t.__enh = { n: after.length, first: after[0], last: after[after.length - 1] };
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-pg]'); const pg = b && b.closest('.pager'); if (pg && pg.__t) { pg.__t.__st.page += Number(b.dataset.pg); pg.__t.__redraw(); } });
export function watchTables(view) {
  let timer; const run = () => { clearTimeout(timer); timer = setTimeout(() => view.querySelectorAll('table.t').forEach((t) => { if (!t.__busy) enhanceTable(t); }), 30); };
  new MutationObserver(run).observe(view, { childList: true, subtree: true }); run();
}

// ---- small shared building blocks
export const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
export const avatar = (name, cls = '') => html`<span class="avatar ${cls}">${initials(name)}</span>`;
export const searchBox = (id, placeholder, extra = '') => html`<div class="sbox">${icon('search')}<input id="${id}" class="search" placeholder="${placeholder}" autocomplete="off" ${raw(extra)}></div>`;
export const stat = (value, label, tone = '', attrs = '') => html`<div class="stat ${tone}" ${raw(attrs)}><b>${value}</b><span>${label}</span></div>`;
