// Shared state-sync rules between items, specimens and requests.
async function syncSpecimen(q, specimenId) {
  if (!specimenId) return;
  const [s] = await q.query('SELECT status FROM specimens WHERE id=$1', [specimenId]);
  if (!s || ['rejected', 'awaiting_collection', 'collected', 'received', 'referred'].includes(s.status)) return;
  const items = await q.query("SELECT status FROM request_items WHERE specimen_id=$1 AND status <> 'cancelled'", [specimenId]);
  if (items.length && items.every((i) => i.status === 'approved') && s.status !== 'completed') {
    await q.query("UPDATE specimens SET status='completed', rev=rev+1 WHERE id=$1", [specimenId]);
    await q.query("INSERT INTO specimen_events (specimen_id,status,note) VALUES ($1,'completed','All results approved')", [specimenId]);
  }
}
async function syncRequest(q, requestId) {
  const items = (await q.query('SELECT status FROM request_items WHERE request_id=$1', [requestId])).map((i) => i.status);
  const live = items.filter((s) => s !== 'cancelled');
  let status = 'open';
  if (!live.length) status = 'cancelled';
  else if (live.every((s) => s === 'approved')) status = 'completed';
  else if (live.some((s) => s !== 'pending')) status = 'in_progress';
  await q.query('UPDATE requests SET status=$2 WHERE id=$1', [requestId, status]);
  return status;
}
module.exports = { syncSpecimen, syncRequest };
