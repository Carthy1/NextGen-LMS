// Browser smoke test: signs in as each role, visits every page they can see, fails on any script error,
// failed request, unexpected HTTP error or request to a non-local host; also drives cancel and merge dialogs.
// Needs Edge or Chrome (set BROWSER=path if not in the default location).   npm run test:ui
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const { startDemo, newRequest } = require('../tests/helpers');
const { PASS } = require('./demo-data');

const CANDIDATES = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGES = {
  reception: ['#/', '#/patients', '#/investigations', '#/requests/new', '#/specimens', '#/reports', '#/finance', '#/imaging'],
  sci1: ['#/', '#/results', '#/specimens', '#/inventory'], reviewer: ['#/results?tab=review', '#/reports'], cashier: ['#/', '#/finance', '#/finance?tab=invoices'], stock: ['#/inventory', '#/inventory?tab=alerts', '#/inventory?tab=link', '#/inventory?tab=orders', '#/inventory?tab=tx', '#/inventory?tab=suppliers'],
  mgmt: ['#/', '#/analytics', '#/backup'], manager: ['#/', '#/imaging', '#/equipment', '#/equipment?tab=inbox', '#/analytics', '#/investigations?tab=catalogue', '#/investigations?tab=packages', '#/investigations?tab=corporate', '#/finance', '#/settings', '#/backup?tab=audit'],
};
(async () => {
  const exe = CANDIDATES.find((p) => fs.existsSync(p)); if (!exe) throw new Error('No Edge/Chrome found; set BROWSER');
  const S = await startDemo(); const c = S.c, T = S.demo.tests;
  const { request } = await newRequest(c, [T.cbc, T.fbs], { name: 'Smoke Patient' });
  const dup = await newRequest(c, [T.fbs], { name: 'Smoke Duplicate' });
  const browser = await puppeteer.launch({ executablePath: exe, headless: 'new', args: ['--no-sandbox'] });
  const problems = [];
  const login = async (user, pass) => {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage(); await page.setViewport({ width: 1366, height: 850 });
    page.on('pageerror', (e) => problems.push(`[${user}] pageerror ${e.message}`));
    page.on('requestfailed', (r) => problems.push(`[${user}] requestfailed ${r.url()}`));
    page.on('request', (r) => { if (!r.url().startsWith(S.base) && !r.url().startsWith('data:') && !r.url().startsWith('blob:') && !r.url().startsWith('about:')) problems.push(`[${user}] EXTERNAL request ${r.url()}`); });
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/api/auth/me') && user !== 'newbie') problems.push(`[${user}] HTTP ${r.status()} ${r.url()}`); });
    await page.goto(S.base, { waitUntil: 'networkidle0' }); await page.type('#lu', user); await page.type('#lp', pass); await page.click('#login-form button'); await sleep(1200);
    return page;
  };
  for (const [user, pages] of Object.entries(PAGES)) {
    const page = await login(user, PASS + '!');
    for (const h of pages) { await page.evaluate((x) => { location.hash = x; }, h); await sleep(700); const t = await page.$eval('#view', (e) => e.innerText);
      if (/Loading…\s*$/.test(t.trim()) || /Request failed|is not defined|Cannot read/.test(t)) problems.push(`[${user}] ${h}: ${t.slice(0, 120)}`); }
  }
  // cancel dialog (manager)
  let page = await login('manager', PASS + '!');
  await page.evaluate((id) => { location.hash = '#/requests/' + id; }, request.id); await sleep(1000);
  await page.click('[data-cancel]'); await sleep(400);
  await page.type('#cf-in', 'Smoke test'); await page.evaluate(() => [...document.querySelectorAll('.modal footer button')].find((b) => b.textContent === 'Cancel test').click()); await sleep(1000);
  if (!(await page.$eval('#view', (e) => e.innerText)).includes('Cancelled')) problems.push('cancel dialog did not cancel');
  // redesigned shell: global search, notifications, theme toggle, sidebar collapse, sortable tables
  { await page.evaluate(() => { location.hash = '#/'; }); await sleep(600);
    await page.type('#gs', 'Smoke Patient'); await sleep(1200);
    if (!(await page.$eval('#gs-drop', (e) => !e.classList.contains('hidden') && e.innerText.includes('Smoke Patient')))) problems.push('global search found nothing');
    await page.click('#theme'); if ((await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) !== 'dark') problems.push('dark theme did not apply'); await page.click('#theme');
    await page.click('#menu'); if (!(await page.$eval('#app', (e) => e.classList.contains('collapsed')))) problems.push('sidebar did not collapse'); await page.click('#menu');
    await page.click('#bell'); if (await page.$eval('#notif-drop', (e) => e.classList.contains('hidden'))) problems.push('notification panel did not open');
    await page.evaluate(() => { location.hash = '#/investigations'; }); await sleep(900);
    const first = () => page.$eval('table.t tbody tr td', (e) => e.innerText); const a = await first(); await page.click('table.t th.sortable'); await sleep(200); await page.click('table.t th.sortable'); await sleep(200);
    if (!(await page.$eval('table.t th.sortable', (e) => e.classList.contains('desc')))) problems.push('table sort not applied'); void a; }
  // receipt printing opens the print preview with an 80 mm receipt (the print dialog itself is a no-op in headless mode)
  { const pr = await c.reception.post('/api/patients', { full_name: 'Receipt Smoke', sex: 'F', age_years: 30, phone: '0200111222', force: true });
    const rq = await c.reception.post('/api/requests', { patient_id: pr.body.id, test_ids: [S.demo.tests.fbs.id], deposit: { amount: 10, method: 'Cash' } });
    await page.evaluate((id) => { location.hash = '#/requests/' + id; }, rq.body.id); await sleep(1000);
    await page.click('[data-print-receipt]'); await sleep(1200);
    const txt = await page.evaluate(() => { const f = document.getElementById('rcpt-frame'); return f && f.contentDocument.body.innerText; });
    if (!txt || !txt.includes('PAYMENT RECEIPT') || !txt.includes('Receipt Smoke') || !txt.includes('Balance')) problems.push('receipt print preview not built: ' + txt); }
  // merge dialog
  await page.evaluate((id) => { location.hash = '#/patients/' + id; }, dup.patient.id); await sleep(900);
  await page.click('#merge'); await sleep(300); await page.type('#mq', 'Smoke Patient'); await sleep(900);
  await page.click('[data-t]'); await page.evaluate(() => [...document.querySelectorAll('.modal footer button')].find((b) => b.textContent.startsWith('Merge')).click()); await sleep(1200);
  if (!(await page.$eval('#view', (e) => e.innerText)).includes('Smoke Patient')) problems.push('merge dialog did not merge');
  // forced password dialog cannot be dismissed
  await c.admin.post('/api/users', { username: 'newbie', full_name: 'New Bie', password: 'Temp-Pass-4321', role_id: S.demo.clients.roles.cashier });
  page = await login('newbie', 'Temp-Pass-4321');
  await page.mouse.click(5, 5); await page.keyboard.press('Escape'); await sleep(400);
  if (!(await page.$('.modal'))) problems.push('forced password dialog was dismissible');
  await browser.close(); await S.close();
  if (problems.length) { console.error('UI SMOKE FAILED:\n' + [...new Set(problems)].join('\n')); process.exit(1); }
  console.log('UI smoke test passed: all roles/pages clean, no external requests, cancel + merge + forced-password dialogs work.');
})().catch((e) => { console.error(e); process.exit(1); });
