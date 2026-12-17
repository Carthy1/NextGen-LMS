const express = require('express');
const { wrap, HttpError, need, oneOf, id, bad, num, money } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const { emit } = require('../lib/events');

async function loadTest(q, tid) {
  const [t] = await q.query(`SELECT t.*, c.name category FROM tests t LEFT JOIN categories c ON c.id=t.category_id WHERE t.id=$1`, [tid]);
  if (!t) return null;
  const params = await q.query('SELECT * FROM test_parameters WHERE test_id=$1 ORDER BY sort_order, id', [tid]);
  const ranges = await q.query('SELECT * FROM reference_ranges WHERE parameter_id = ANY($1::int[]) ORDER BY id', [params.map((p) => p.id)]);
  t.parameters = params.map((p) => ({ ...p, ranges: ranges.filter((r) => r.parameter_id === p.id) }));
  t.consumption = await q.query('SELECT tc.item_id, tc.qty, i.name, i.unit FROM test_consumption tc JOIN inv_items i ON i.id=tc.item_id WHERE tc.test_id=$1', [tid]);
  return t;
}
const nz = (v) => (v === '' || v === undefined || v === null ? null : Number(v));

function cleanParam(p, i) {
  const type = oneOf(p.result_type || 'numeric', ['numeric', 'qualitative', 'text'], 'Result type');
  const o = { id: p.id || null, code: need(p.code || `P${i + 1}`, 'Parameter code'), name: need(p.name, 'Parameter name'), unit: p.unit || '', result_type: type,
    options: Array.isArray(p.options) ? p.options.map(String) : [], abnormal_options: Array.isArray(p.abnormal_options) ? p.abnormal_options.map(String) : [],
    decimals: Number.isInteger(p.decimals) ? p.decimals : 1, critical_low: nz(p.critical_low), critical_high: nz(p.critical_high), sort_order: i, active: p.active !== false };
  o.ranges = (p.ranges || []).map((r) => {
    const lo = nz(r.low), hi = nz(r.high);
    if (lo !== null && hi !== null && lo > hi) throw bad(`${o.name}: reference low is above high`);
    const a = nz(r.age_min_days) ?? 0, b = nz(r.age_max_days) ?? 365000;
    if (a > b) throw bad(`${o.name}: age range is invalid`);
    return { sex: oneOf(r.sex || 'A', ['M', 'F', 'A'], 'Range sex'), age_min_days: a, age_max_days: b, low: lo, high: hi, text_range: r.text_range || '', notes: r.notes || '' };
  });
  return o;
}

module.exports = (db) => {
  const r = express.Router();

  // ---- categories
  r.get('/categories', can('catalogue.view'), wrap(async (req, res) => res.json(await db.query('SELECT * FROM categories ORDER BY name'))));
  r.post('/categories', can('catalogue.manage'), wrap(async (req, res) => {
    const [c] = await db.query('INSERT INTO categories (name) VALUES ($1) RETURNING *', [need(req.body.name, 'Name')]).catch((e) => { throw /unique/i.test(e.message) ? new HttpError(409, 'Category exists') : e; });
    await audit(db, req, 'category.created', 'categories', c.id, { name: c.name });
    res.status(201).json(c);
  }));
  r.put('/categories/:id', can('catalogue.manage'), wrap(async (req, res) => {
    await db.query('UPDATE categories SET name=COALESCE($2,name), active=COALESCE($3,active) WHERE id=$1', [id(req.params.id), req.body.name || null, req.body.active ?? null]);
    res.json({ ok: true });
  }));

  // ---- tests
  r.get('/tests', can('catalogue.view'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const params = [`%${q}%`];
    let w = `(lower(t.name) LIKE $1 OR lower(t.code) LIKE $1)`;
    if (req.query.category_id) { params.push(id(req.query.category_id)); w += ` AND t.category_id=$${params.length}`; }
    if (req.query.active === '1') w += ' AND t.active';
    res.json(await db.query(`SELECT t.*, c.name category, (SELECT count(*)::int FROM test_parameters WHERE test_id=t.id AND active) parameter_count
      FROM tests t LEFT JOIN categories c ON c.id=t.category_id WHERE ${w} ORDER BY c.name NULLS LAST, t.name`, params));
  }));
  r.get('/tests/:id', can('catalogue.view'), wrap(async (req, res) => {
    const t = await loadTest(db, id(req.params.id));
    if (!t) throw new HttpError(404, 'Test not found');
    res.json(t);
  }));

  async function saveTest(req, res, tid) {
    const b = req.body;
    const o = { code: String(need(b.code, 'Test code')).toUpperCase(), name: need(b.name, 'Name'), category_id: b.category_id ? id(b.category_id) : null,
      price: money(num(b.price, 'Price', { min: 0 })), specimen_type: need(b.specimen_type, 'Specimen type'), container: b.container || '', method: b.method || '',
      tat_hours: num(b.tat_hours ?? 24, 'Turnaround time', { min: 0 }), outsourced: !!b.outsourced, external_lab: b.external_lab || '', instructions: b.instructions || '', active: b.active !== false };
    const params = (b.parameters || []).map(cleanParam);
    if (!params.length) throw bad('At least one result parameter is required');
    if (new Set(params.map((p) => p.code)).size !== params.length) throw bad('Parameter codes must be unique within a test');
    let old = null;
    if (tid) {
      old = await db.one('SELECT * FROM tests WHERE id=$1', [tid]);
      if (!old) throw new HttpError(404, 'Test not found');
      if (money(old.price) !== o.price && !req.user.perms.has('catalogue.price')) throw new HttpError(403, 'Permission denied (catalogue.price): you may not change prices');
      if (b.rev !== undefined && b.rev !== old.rev) throw new HttpError(409, 'Test was changed by another user. Reload and try again.', { code: 'conflict' });
    } else if (!req.user.perms.has('catalogue.price')) throw new HttpError(403, 'Permission denied (catalogue.price): setting a price requires price authority');
    const out = await db.tx(async (q) => {
      let t;
      try {
        if (tid) [t] = await q.query(`UPDATE tests SET code=$2,name=$3,category_id=$4,price=$5,specimen_type=$6,container=$7,method=$8,tat_hours=$9,outsourced=$10,external_lab=$11,instructions=$12,active=$13,rev=rev+1
          WHERE id=$1 AND rev=$14 RETURNING id`, [tid, ...Object.values(o), old.rev]);
        else [t] = await q.query(`INSERT INTO tests (code,name,category_id,price,specimen_type,container,method,tat_hours,outsourced,external_lab,instructions,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, Object.values(o));
      } catch (e) { throw /unique/i.test(e.message) ? new HttpError(409, 'Test code already exists') : e; }
      if (!t) throw new HttpError(409, 'Test was changed by another user. Reload and try again.', { code: 'conflict' });
      const existing = await q.query('SELECT id FROM test_parameters WHERE test_id=$1', [t.id]);
      const keep = new Set();
      for (const p of params) {
        let pid = p.id && existing.some((e) => e.id === p.id) ? p.id : null;
        const vals = [p.code, p.name, p.unit, p.result_type, JSON.stringify(p.options), JSON.stringify(p.abnormal_options), p.decimals, p.critical_low, p.critical_high, p.sort_order, p.active];
        if (pid) await q.query(`UPDATE test_parameters SET code=$2,name=$3,unit=$4,result_type=$5,options=$6,abnormal_options=$7,decimals=$8,critical_low=$9,critical_high=$10,sort_order=$11,active=$12 WHERE id=$1`, [pid, ...vals]);
        else [{ id: pid }] = await q.query(`INSERT INTO test_parameters (test_id,code,name,unit,result_type,options,abnormal_options,decimals,critical_low,critical_high,sort_order,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [t.id, ...vals]);
        keep.add(pid);
        await q.query('DELETE FROM reference_ranges WHERE parameter_id=$1', [pid]);
        for (const rg of p.ranges) await q.query('INSERT INTO reference_ranges (parameter_id,sex,age_min_days,age_max_days,low,high,text_range,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [pid, rg.sex, rg.age_min_days, rg.age_max_days, rg.low, rg.high, rg.text_range, rg.notes]);
      }
      for (const e of existing) if (!keep.has(e.id)) await q.query('UPDATE test_parameters SET active=false WHERE id=$1', [e.id]); // soft: history keeps FK
      const changes = old ? Object.fromEntries(Object.keys(o).filter((k) => String(old[k] ?? '') !== String(o[k] ?? '')).map((k) => [k, { from: old[k], to: o[k] }])) : { created: o.code };
      await audit(q, req, tid ? 'test.updated' : 'test.created', 'tests', t.id, changes);
      return t.id;
    });
    emit('updated', 'catalogue', out);
    res.status(tid ? 200 : 201).json(await loadTest(db, out));
  }
  r.post('/tests', can('catalogue.manage'), wrap((req, res) => saveTest(req, res, null)));
  r.put('/tests/:id', can('catalogue.manage'), wrap((req, res) => saveTest(req, res, id(req.params.id))));

  // ---- packages
  r.get('/packages', can('catalogue.view'), wrap(async (req, res) => {
    const pk = await db.query('SELECT * FROM packages ORDER BY name');
    const links = await db.query('SELECT pt.package_id, t.id test_id, t.code, t.name, t.price FROM package_tests pt JOIN tests t ON t.id=pt.test_id');
    res.json(pk.map((p) => ({ ...p, tests: links.filter((l) => l.package_id === p.id), list_price: money(links.filter((l) => l.package_id === p.id).reduce((s, l) => s + l.price, 0)) })));
  }));
  async function savePackage(req, res, pid) {
    const b = req.body;
    const o = { code: String(need(b.code, 'Code')).toUpperCase(), name: need(b.name, 'Name'), price: money(num(b.price, 'Price', { min: 0 })), active: b.active !== false };
    const tests = [...new Set((b.test_ids || []).map(Number))];
    if (!tests.length) throw bad('A package needs at least one test');
    if (!req.user.perms.has('catalogue.price')) {
      const old = pid ? await db.one('SELECT price FROM packages WHERE id=$1', [pid]) : null;
      if (!old || money(old.price) !== o.price) throw new HttpError(403, 'Permission denied (catalogue.price): you may not change prices');
    }
    const out = await db.tx(async (q) => {
      let row;
      try {
        if (pid) [row] = await q.query('UPDATE packages SET code=$2,name=$3,price=$4,active=$5 WHERE id=$1 RETURNING id', [pid, ...Object.values(o)]);
        else [row] = await q.query('INSERT INTO packages (code,name,price,active) VALUES ($1,$2,$3,$4) RETURNING id', Object.values(o));
      } catch (e) { throw /unique/i.test(e.message) ? new HttpError(409, 'Package code already exists') : e; }
      if (!row) throw new HttpError(404, 'Package not found');
      await q.query('DELETE FROM package_tests WHERE package_id=$1', [row.id]);
      for (const t of tests) await q.query('INSERT INTO package_tests (package_id,test_id) VALUES ($1,$2)', [row.id, t]);
      await audit(q, req, pid ? 'package.updated' : 'package.created', 'packages', row.id, { ...o, tests });
      return row.id;
    });
    res.status(pid ? 200 : 201).json({ id: out });
  }
  r.post('/packages', can('catalogue.manage'), wrap((req, res) => savePackage(req, res, null)));
  r.put('/packages/:id', can('catalogue.manage'), wrap((req, res) => savePackage(req, res, id(req.params.id))));

  // ---- corporate price list
  r.get('/corporate-prices/:corporateId', can('catalogue.view'), wrap(async (req, res) =>
    res.json(await db.query('SELECT cp.test_id, t.code, t.name, t.price base_price, cp.price FROM corporate_prices cp JOIN tests t ON t.id=cp.test_id WHERE cp.corporate_id=$1 ORDER BY t.name', [id(req.params.corporateId)]))));
  r.put('/corporate-prices/:corporateId', can('catalogue.price'), wrap(async (req, res) => {
    const cid = id(req.params.corporateId);
    await db.tx(async (q) => {
      await q.query('DELETE FROM corporate_prices WHERE corporate_id=$1', [cid]);
      for (const p of req.body.prices || []) await q.query('INSERT INTO corporate_prices (corporate_id,test_id,price) VALUES ($1,$2,$3)', [cid, id(p.test_id), money(num(p.price, 'Price', { min: 0 }))]);
      await audit(q, req, 'corporate_prices.updated', 'corporate_clients', cid, { count: (req.body.prices || []).length });
    });
    res.json({ ok: true });
  }));
  return r;
};
