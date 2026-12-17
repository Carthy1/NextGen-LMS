const { HttpError, money } = require('./http');
const numbers = require('./numbers');
const settings = require('./settings');

async function recalc(q, invoiceId) {
  const [t] = await q.query(`SELECT
    (SELECT COALESCE(SUM(amount),0) FROM invoice_lines WHERE invoice_id=$1) sub,
    (SELECT COALESCE(SUM(amount),0) FROM invoice_adjustments WHERE invoice_id=$1) adj,
    (SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END),0) FROM payments WHERE invoice_id=$1) paid`, [invoiceId]);
  const total = money(t.sub + t.adj), paid = money(t.paid), balance = money(total - paid);
  const status = balance < 0 ? 'overpaid' : balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
  await q.query('UPDATE invoices SET subtotal=$2, adjustments=$3, total=$4, paid=$5, balance=$6, status=$7 WHERE id=$1',
    [invoiceId, money(t.sub), money(t.adj), total, paid, balance, status]);
}
async function payMethods(db) { return settings.get(db, 'billing.payment_methods'); }

async function addPayment(db, q, { invoiceId, amount, method, reference, kind = 'payment', reason = '', userId }) {
  const methods = await payMethods(q);
  if (!methods.includes(method)) throw new HttpError(422, `Payment method must be one of: ${methods.join(', ')}`);
  const [inv] = await q.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [invoiceId]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  amount = money(amount);
  if (!(amount > 0)) throw new HttpError(422, 'Amount must be greater than zero');
  if (kind === 'payment' && amount > inv.balance + 0.001) throw new HttpError(422, `Amount exceeds outstanding balance (${inv.balance.toFixed(2)})`);
  if (kind === 'refund' && amount > inv.paid + 0.001) throw new HttpError(422, `Refund exceeds amount paid (${inv.paid.toFixed(2)})`);
  const receipt = await numbers.receiptNo(q);
  const [p] = await q.query(`INSERT INTO payments (receipt_no, invoice_id, kind, amount, method, reference, reason, received_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [receipt, invoiceId, kind, amount, method, reference || '', reason, userId]);
  await recalc(q, invoiceId);
  return p;
}
module.exports = { recalc, addPayment };
