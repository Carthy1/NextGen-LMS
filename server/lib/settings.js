const { DEFAULT_SETTINGS } = require('./perm');
let cache = null, at = 0;
async function all(db) {
  if (cache && Date.now() - at < 5000) return cache;
  const rows = await db.query('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = r.value;
  cache = s; at = Date.now();
  return s;
}
const invalidate = () => { cache = null; };
const get = async (db, key) => (await all(db))[key];
module.exports = { all, get, invalidate };
