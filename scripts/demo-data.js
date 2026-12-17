// Realistic sample data loaded THROUGH THE API (so every rule is exercised). Used by tests and `npm run seed:demo`.
class Client {
  constructor(base) { this.base = base; this.token = null; }
  async req(method, path, body, headers = {}) {
    const res = await fetch(this.base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : type.includes('pdf') || type.includes('csv') ? Buffer.from(await res.arrayBuffer()) : await res.text();
    return { status: res.status, body: data, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  async login(username, password) {
    const r = await this.post('/api/auth/login', { username, password });
    if (r.status !== 200) throw new Error(`login ${username} failed: ${r.status} ${JSON.stringify(r.body)}`);
    this.token = r.body.token; return r;
  }
}
const PASS = 'Demo-Pass-2026';

async function ok(r, what) { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; }

async function makeUsers(base, adminUser, adminPass) {
  const admin = new Client(base);
  await admin.login(adminUser, adminPass);
  if ((await admin.get('/api/auth/me')).body.user.must_change_password) {
    await ok(await admin.post('/api/auth/change-password', { current_password: adminPass, new_password: PASS + 'x' }), 'change pw');
  }
  const roles = await ok(await admin.get('/api/users/roles'), 'roles');
  const byCode = Object.fromEntries(roles.map((r) => [r.code, r.id]));
  const spec = { manager: 'lab_manager', reception: 'receptionist', sci1: 'scientist', sci2: 'scientist', reviewer: 'reviewer', reviewer2: 'reviewer', cashier: 'cashier', stock: 'inventory_officer', mgmt: 'management' };
  const clients = { admin };
  for (const [u, role] of Object.entries(spec)) {
    const r = await admin.post('/api/users', { username: u, full_name: `${u[0].toUpperCase()}${u.slice(1)} Demo`, title: role === 'reviewer' ? 'Medical Laboratory Scientist' : '', password: PASS, role_id: byCode[role] });
    if (r.status !== 201 && r.status !== 409) throw new Error('create user ' + u + JSON.stringify(r.body));
    const c = new Client(base);
    await c.login(u, PASS);
    if ((await c.get('/api/auth/me')).body.user.must_change_password) await ok(await c.post('/api/auth/change-password', { current_password: PASS, new_password: PASS + '!' }), 'pw ' + u);
    clients[u] = c;
  }
  clients.roles = byCode;
  return clients;
}

const num = (code, name, unit, ranges, extra = {}) => ({ code, name, unit, result_type: 'numeric', decimals: 1, ranges, ...extra });
const MF = (m, f) => [{ sex: 'M', age_min_days: 6570, low: m[0], high: m[1] }, { sex: 'F', age_min_days: 6570, low: f[0], high: f[1] }];
const qual = (code, name, options, abnormal, normal) => ({ code, name, result_type: 'qualitative', options, abnormal_options: abnormal, ranges: [{ sex: 'A', text_range: normal }] });

async function loadCatalogue(manager) {
  const cats = Object.fromEntries((await ok(await manager.get('/api/catalogue/categories'), 'cats')).map((c) => [c.name, c.id]));
  const mk = async (t) => ok(await manager.post('/api/catalogue/tests', t), 'test ' + t.code);
  const t = {};
  t.cbc = await mk({ code: 'CBC', name: 'Full Blood Count', category_id: cats.Haematology, price: 60, specimen_type: 'EDTA Blood', container: 'Purple top', method: 'Automated analyser', tat_hours: 4,
    parameters: [
      num('HB', 'Haemoglobin', 'g/dL', MF([13, 17], [12, 15.5]), { critical_low: 6, critical_high: 20 }),
      num('WBC', 'White Cell Count', 'x10^9/L', [{ sex: 'A', age_min_days: 6570, low: 4, high: 11 }], { critical_low: 1, critical_high: 30 }),
      num('PLT', 'Platelets', 'x10^9/L', [{ sex: 'A', low: 150, high: 450 }], { decimals: 0, critical_low: 20 }),
      num('HCT', 'Haematocrit', '%', MF([40, 52], [36, 47])),
    ] });
  t.malaria = await mk({ code: 'MP', name: 'Malaria Parasite (RDT)', category_id: cats.Parasitology, price: 25, specimen_type: 'Whole Blood', tat_hours: 1,
    parameters: [qual('MP', 'Malaria parasite', ['Not seen', 'Seen +', 'Seen ++', 'Seen +++'], ['Seen +', 'Seen ++', 'Seen +++'], 'Not seen')] });
  t.fbs = await mk({ code: 'FBS', name: 'Fasting Blood Glucose', category_id: cats['Clinical Chemistry'], price: 20, specimen_type: 'Serum', tat_hours: 2,
    parameters: [num('GLU', 'Glucose (fasting)', 'mmol/L', [{ sex: 'A', low: 3.9, high: 5.6 }], { critical_low: 2.5, critical_high: 25 })] });
  t.lft = await mk({ code: 'LFT', name: 'Liver Function Tests', category_id: cats['Clinical Chemistry'], price: 90, specimen_type: 'Serum', tat_hours: 6,
    parameters: [num('ALT', 'ALT', 'U/L', [{ sex: 'A', low: 7, high: 40 }], { decimals: 0 }), num('AST', 'AST', 'U/L', [{ sex: 'A', low: 8, high: 40 }], { decimals: 0 }),
      num('TBIL', 'Total bilirubin', 'umol/L', [{ sex: 'A', low: 3, high: 21 }])] });
  t.urine = await mk({ code: 'UR', name: 'Urinalysis (dipstick)', category_id: cats.Urinalysis, price: 30, specimen_type: 'Urine', tat_hours: 2,
    parameters: [qual('PRO', 'Protein', ['Negative', 'Trace', '+', '++', '+++'], ['+', '++', '+++'], 'Negative'), qual('GLU', 'Glucose', ['Negative', '+', '++', '+++'], ['+', '++', '+++'], 'Negative')] });
  t.hiv = await mk({ code: 'HIV', name: 'HIV 1&2 Screening', category_id: cats.Serology, price: 40, specimen_type: 'Serum', tat_hours: 3,
    parameters: [qual('HIV', 'HIV 1&2 antibody', ['Non-reactive', 'Reactive'], ['Reactive'], 'Non-reactive')] });
  t.histo = await mk({ code: 'HIST', name: 'Histopathology (outsourced)', category_id: cats.Histopathology, price: 250, specimen_type: 'Tissue', tat_hours: 120, outsourced: true, external_lab: 'Reference Path Lab',
    parameters: [{ code: 'DX', name: 'Diagnosis', result_type: 'text' }] });
  const pk = await ok(await manager.post('/api/catalogue/packages', { code: 'ANC', name: 'Antenatal Profile', price: 110, test_ids: [t.cbc.id, t.hiv.id, t.urine.id] }), 'package');
  return { cats, tests: t, package: pk };
}

async function loadInventory(stock, tests) {
  const sup = await ok(await stock.post('/api/inventory/suppliers', { name: 'MedSupplies Ltd', phone: '0302000000' }), 'supplier');
  const mkItem = async (code, name, category, unit, reorder) => ok(await stock.post('/api/inventory/items', { code, name, category, unit, reorder_level: reorder }), 'item ' + code);
  const items = { cbc: await mkItem('RG-CBC', 'CBC Reagent Pack', 'Reagent', 'test', 20), tube: await mkItem('TB-EDTA', 'EDTA Tubes', 'Consumable', 'pcs', 50), gloves: await mkItem('GL-M', 'Gloves (M)', 'Consumable', 'pair', 100) };
  const exp = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
  await ok(await stock.post('/api/inventory/receive', { supplier_id: sup.id, ref: 'DN-1001', lines: [
    { item_id: items.cbc.id, qty: 100, lot_no: 'LOT-A1', expiry: exp(20), unit_cost: 1.5 }, { item_id: items.cbc.id, qty: 100, lot_no: 'LOT-A2', expiry: exp(300), unit_cost: 1.5 },
    { item_id: items.tube.id, qty: 40, lot_no: 'T-77', expiry: exp(400), unit_cost: 0.3 }, { item_id: items.gloves.id, qty: 500, lot_no: 'G-12', expiry: exp(700), unit_cost: 0.2 }] }), 'receive');
  await ok(await stock.put(`/api/inventory/consumption/${tests.cbc.id}`, { lines: [{ item_id: items.cbc.id, qty: 1 }, { item_id: items.tube.id, qty: 1 }] }), 'consumption');
  return { supplier: sup, items };
}

async function seedDemo(base, adminUser, adminPass) {
  const clients = await makeUsers(base, adminUser, adminPass);
  const cat = await loadCatalogue(clients.manager);
  const inv = await loadInventory(clients.stock, cat.tests);
  return { clients, ...cat, inv };
}
module.exports = { Client, seedDemo, makeUsers, PASS, ok };

if (require.main === module) {
  const base = process.env.LIMS_URL || 'http://localhost:3000';
  const [u, p] = [process.env.LIMS_ADMIN_USER || 'admin', process.env.LIMS_ADMIN_PASSWORD];
  if (!p) { console.error('Set LIMS_ADMIN_PASSWORD (current admin password) and optionally LIMS_URL.'); process.exit(1); }
  seedDemo(base, u, p).then(() => console.log(`Demo data loaded. Demo users (password ${PASS}!): manager, reception, sci1, sci2, reviewer, reviewer2, cashier, stock, mgmt`)).catch((e) => { console.error(e.message); process.exit(1); });
}
