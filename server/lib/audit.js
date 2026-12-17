async function audit(q, req, action, entity, entityId, details) {
  const u = req && req.user;
  await q.query('INSERT INTO audit_log (user_id, username, action, entity, entity_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [u ? u.id : null, u ? u.username : null, action, entity || null, entityId === undefined || entityId === null ? null : String(entityId),
      details === undefined ? null : JSON.stringify(details), req ? req.ip : null]);
}
module.exports = { audit };
