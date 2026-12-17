// FEFO (first-expiry-first-out) stock deduction. Never blocks clinical work; reports any shortfall.
async function consume(q, itemId, qty, { type = 'consume', reason = '', ref = '', userId = null } = {}) {
  let left = qty;
  const batches = await q.query(`SELECT id, qty FROM inv_batches WHERE item_id=$1 AND qty>0 AND (expiry IS NULL OR expiry >= CURRENT_DATE)
    ORDER BY expiry NULLS LAST, id FOR UPDATE`, [itemId]);
  for (const b of batches) {
    if (left <= 0) break;
    const take = Math.min(left, b.qty);
    await q.query('UPDATE inv_batches SET qty = qty - $2 WHERE id=$1', [b.id, take]);
    await q.query('INSERT INTO inv_transactions (item_id,batch_id,type,qty,reason,ref,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [itemId, b.id, type, -take, reason, ref, userId]);
    left -= take;
  }
  return left; // shortfall
}
async function onApproved(q, db, itemId, testId, userId, auto) {
  if (!auto) return;
  const map = await q.query('SELECT item_id, qty FROM test_consumption WHERE test_id=$1', [testId]);
  for (const m of map) {
    const short = await consume(q, m.item_id, m.qty, { reason: 'Test consumption', ref: `item:${itemId}`, userId });
    if (short > 0) await q.query(`INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES ($1,'stock.shortfall','inv_items',$2,$3)`,
      [userId, String(m.item_id), JSON.stringify({ shortfall: short, item: itemId })]);
  }
}
module.exports = { consume, onApproved };
