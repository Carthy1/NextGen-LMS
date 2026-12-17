const express = require('express');
const { wrap, HttpError, need, id, num, oneOf, bad, money } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const numbers = require('../lib/numbers');
const settings = require('../lib/settings');
const inv = require('../lib/inventory');
const { emit } = require('../lib/events');

const STOCK = `COALESCE((SELECT SUM(b.qty) FROM inv_batches b WHERE b.item_id=i.id AND (b.expiry IS NULL OR b.expiry >= CURRENT_DATE)),0)`;

module.exports = (db) => {
  const r = express.Router();

  r.get('/items', can('inventory.view'), wrap(async (req, res) => {
    const q = `%${String(req.query.q || '').toLowerCase()}%`;
    res.json(await db.query(`SELECT i.*, ${STOCK} stock,
      COALESCE((SELECT SUM(b.qty) FROM inv_batches b WHERE b.item_id=i.id AND b.expiry < CURRENT_DATE),0) expired_qty,
      (SELECT MIN(b.expiry) FROM inv_batches b WHERE b.item_id=i.id AND b.qty>0 AND b.expiry >= CURRENT_DATE) next_expiry,
      (${STOCK} <= i.reorder_level AND i.active) low
      FROM inv_items i WHERE (lower(i.name) LIKE $1 OR lower(i.code) LIKE $1) ORDER BY i.category, i.name`, [q]));
  }));
  const itemBody = (b) => ({ code: String(need(b.code, 'Code')).toUpperCase(), name: need(b.name, 'Name'), category: b.category || 'Consumable', unit: b.unit || 'unit',
    reorder_level: num(b.reorder_level ?? 0, 'Reorder level', { min: 0 }), active: b.active !== false });
  r.post('/items', can('inventory.manage'), wrap(async (req, res) => {
    const o = itemBody(req.body);
    const [row] = await db.query('INSERT INTO inv_items (code,name,category,unit,reorder_level,active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', Object.values(o))
      .catch((e) => { throw /unique/i.test(e.message) ? new HttpError(409, 'Item code already exists') : e; });
    await audit(db, req, 'inventory.item_created', 'inv_items', row.id, o);
    res.status(201).json(row);
  }));
  r.put('/items/:id', can('inventory.manage'), wrap(async (req, res) => {
    const o = itemBody(req.body); const iid = id(req.params.id);
    await db.query('UPDATE inv_items SET code=$2,name=$3,category=$4,unit=$5,reorder_level=$6,active=$7 WHERE id=$1', [iid, ...Object.values(o)]);
    await audit(db, req, 'inventory.item_updated', 'inv_items', iid, o);
    res.json({ ok: true });
  }));
  r.get('/items/:id/batches', can('inventory.view'), wrap(async (req, res) =>
    res.json(await db.query('SELECT b.*, s.name supplier FROM inv_batches b LEFT JOIN suppliers s ON s.id=b.supplier_id WHERE b.item_id=$1 ORDER BY b.expiry NULLS LAST, b.id', [id(req.params.id)]))));

  r.get('/suppliers', can('inventory.view'), wrap(async (req, res) => res.json(await db.query('SELECT * FROM suppliers ORDER BY name'))));
  r.post('/suppliers', can('inventory.manage'), wrap(async (req, res) => {
    const [s] = await db.query('INSERT INTO suppliers (name,contact,phone,email) VALUES ($1,$2,$3,$4) RETURNING *', [need(req.body.name, 'Name'), req.body.contact || '', req.body.phone || '', req.body.email || ''])
      .catch((e) => { throw /unique/i.test(e.message) ? new HttpError(409, 'Supplier exists') : e; });
    await audit(db, req, 'supplier.created', 'suppliers', s.id, { name: s.name });
    res.status(201).json(s);
  }));

  // Direct receipt of stock (creates a batch + transaction)
  const receiveLine = async (q, req, line, supplierId, ref) => {
    const qty = num(line.qty, 'Quantity', { min: 0.01 });
    const expiry = line.expiry || null;
    if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw bad('Expiry must be YYYY-MM-DD');
    const [b] = await q.query('INSERT INTO inv_batches (item_id, lot_no, expiry, qty, unit_cost, supplier_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [id(line.item_id), line.lot_no || '', expiry, qty, money(num(line.unit_cost ?? 0, 'Unit cost', { min: 0 })), supplierId || null]);
    await q.query("INSERT INTO inv_transactions (item_id,batch_id,type,qty,reason,ref,user_id) VALUES ($1,$2,'receive',$3,$4,$5,$6)", [b.item_id, b.id, qty, 'Stock received', ref || '', req.user.id]);
    return b;
  };
  r.post('/receive', can('inventory.manage'), wrap(async (req, res) => {
    const lines = Array.isArray(req.body.lines) ? req.body.lines : [req.body];
    if (!lines.length) throw bad('Nothing to receive');
    const out = await db.tx(async (q) => {
      const bs = [];
      for (const l of lines) bs.push(await receiveLine(q, req, l, req.body.supplier_id ? id(req.body.supplier_id) : null, req.body.ref));
      await audit(q, req, 'inventory.received', 'inv_batches', bs.map((b) => b.id).join(','), { lines: lines.length, ref: req.body.ref });
      return bs;
    });
    emit('updated', 'inventory', 0);
    res.status(201).json(out);
  }));

  // Purchase orders
  r.get('/purchase-orders', can('inventory.view'), wrap(async (req, res) => {
    const pos = await db.query('SELECT po.*, s.name supplier FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id ORDER BY po.created_at DESC LIMIT 100');
    const lines = await db.query('SELECT l.*, i.name item_name, i.unit FROM po_lines l JOIN inv_items i ON i.id=l.item_id');
    res.json(pos.map((p) => ({ ...p, lines: lines.filter((l) => l.po_id === p.id) })));
  }));
  r.post('/purchase-orders', can('inventory.manage'), wrap(async (req, res) => {
    const lines = req.body.lines || [];
    if (!lines.length) throw bad('Add at least one line');
    const po = await db.tx(async (q) => {
      const [p] = await q.query('INSERT INTO purchase_orders (po_no, supplier_id, created_by) VALUES ($1,$2,$3) RETURNING *', [await numbers.poNo(q), id(req.body.supplier_id), req.user.id]);
      for (const l of lines) await q.query('INSERT INTO po_lines (po_id,item_id,qty,unit_cost) VALUES ($1,$2,$3,$4)', [p.id, id(l.item_id), num(l.qty, 'Quantity', { min: 0.01 }), num(l.unit_cost ?? 0, 'Unit cost', { min: 0 })]);
      await audit(q, req, 'purchase_order.created', 'purchase_orders', p.id, { po_no: p.po_no });
      return p;
    });
    res.status(201).json(po);
  }));
  // receive a PO: body {lines:[{po_line_id, lot_no, expiry, qty?}]} - creates batches, closes PO
  r.post('/purchase-orders/:id/receive', can('inventory.manage'), wrap(async (req, res) => {
    const pid = id(req.params.id);
    await db.tx(async (q) => {
      const [po] = await q.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [pid]);
      if (!po) throw new HttpError(404, 'Purchase order not found');
      if (po.status !== 'ordered') throw new HttpError(409, `Purchase order is already ${po.status}`);
      const lines = await q.query('SELECT * FROM po_lines WHERE po_id=$1', [pid]);
      const given = new Map((req.body.lines || []).map((l) => [Number(l.po_line_id), l]));
      for (const l of lines) {
        const g = given.get(l.id) || {};
        await receiveLine(q, req, { item_id: l.item_id, qty: g.qty ?? l.qty, unit_cost: l.unit_cost, lot_no: g.lot_no, expiry: g.expiry }, po.supplier_id, po.po_no);
      }
      await q.query("UPDATE purchase_orders SET status='received', received_at=now() WHERE id=$1", [pid]);
      await audit(q, req, 'purchase_order.received', 'purchase_orders', pid);
    });
    emit('updated', 'inventory', 0);
    res.json({ ok: true });
  }));

  // Manual consumption / adjustment / damage / expiry write-off
  r.post('/consume', can('inventory.consume'), wrap(async (req, res) => {
    const itemId = id(req.body.item_id), qty = num(req.body.qty, 'Quantity', { min: 0.01 });
    const short = await db.tx(async (q) => {
      const s = await inv.consume(q, itemId, qty, { reason: req.body.reason || 'Consumption', userId: req.user.id });
      if (s > 0) throw new HttpError(422, `Insufficient stock: short by ${s}`);
      await audit(q, req, 'inventory.consumed', 'inv_items', itemId, { qty });
      return s;
    });
    emit('updated', 'inventory', itemId);
    res.status(201).json({ ok: true, short });
  }));
  r.post('/adjust', can('inventory.manage'), wrap(async (req, res) => {
    const type = oneOf(req.body.type, ['adjust', 'damage', 'expire'], 'Type');
    const batchId = id(req.body.batch_id);
    const reason = need(req.body.reason, 'Reason');
    await db.tx(async (q) => {
      const [b] = await q.query('SELECT * FROM inv_batches WHERE id=$1 FOR UPDATE', [batchId]);
      if (!b) throw new HttpError(404, 'Batch not found');
      let delta;
      if (type === 'adjust') delta = num(req.body.delta, 'Change'); // + or -
      else delta = -(req.body.qty !== undefined ? num(req.body.qty, 'Quantity', { min: 0.01 }) : b.qty);
      if (b.qty + delta < 0) throw bad(`Batch only holds ${b.qty}`);
      await q.query('UPDATE inv_batches SET qty = qty + $2 WHERE id=$1', [batchId, delta]);
      await q.query('INSERT INTO inv_transactions (item_id,batch_id,type,qty,reason,user_id) VALUES ($1,$2,$3,$4,$5,$6)', [b.item_id, batchId, type, delta, reason, req.user.id]);
      await audit(q, req, `inventory.${type}`, 'inv_batches', batchId, { delta, reason });
    });
    emit('updated', 'inventory', 0);
    res.status(201).json({ ok: true });
  }));

  r.get('/alerts', can('inventory.view'), wrap(async (req, res) => {
    const days = Number(await settings.get(db, 'inventory.expiry_alert_days')) || 60;
    const low = await db.query(`SELECT i.id, i.code, i.name, i.unit, i.reorder_level, ${STOCK} stock FROM inv_items i WHERE i.active AND ${STOCK} <= i.reorder_level ORDER BY i.name`);
    const expiring = await db.query(`SELECT b.id batch_id, i.id item_id, i.name, i.unit, b.lot_no, b.expiry, b.qty, (b.expiry - CURRENT_DATE)::int days_left
      FROM inv_batches b JOIN inv_items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry IS NOT NULL AND b.expiry <= CURRENT_DATE + $1::int ORDER BY b.expiry`, [days]);
    res.json({ low_stock: low, expiring: expiring.filter((e) => e.days_left >= 0), expired: expiring.filter((e) => e.days_left < 0), expiry_alert_days: days });
  }));
  r.get('/transactions', can('inventory.view'), wrap(async (req, res) => {
    const params = [], w = ['TRUE'];
    if (req.query.item_id) { params.push(id(req.query.item_id)); w.push(`t.item_id=$${params.length}`); }
    res.json(await db.query(`SELECT t.*, i.name item_name, i.unit, b.lot_no, u.full_name user_name FROM inv_transactions t JOIN inv_items i ON i.id=t.item_id LEFT JOIN inv_batches b ON b.id=t.batch_id LEFT JOIN users u ON u.id=t.user_id
      WHERE ${w.join(' AND ')} ORDER BY t.id DESC LIMIT 300`, params));
  }));

  // test -> reagent consumption mapping (optional linkage)
  r.get('/consumption/:testId', can('inventory.view'), wrap(async (req, res) =>
    res.json(await db.query('SELECT tc.item_id, tc.qty, i.name, i.unit FROM test_consumption tc JOIN inv_items i ON i.id=tc.item_id WHERE tc.test_id=$1', [id(req.params.testId)]))));
  r.put('/consumption/:testId', can('inventory.manage'), wrap(async (req, res) => {
    const tid = id(req.params.testId);
    await db.tx(async (q) => {
      await q.query('DELETE FROM test_consumption WHERE test_id=$1', [tid]);
      for (const l of req.body.lines || []) await q.query('INSERT INTO test_consumption (test_id,item_id,qty) VALUES ($1,$2,$3)', [tid, id(l.item_id), num(l.qty, 'Quantity', { min: 0.01 })]);
      await audit(q, req, 'inventory.consumption_map', 'tests', tid, { lines: (req.body.lines || []).length });
    });
    res.json({ ok: true });
  }));
  return r;
};
