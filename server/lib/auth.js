const crypto = require('crypto');
const { HttpError, bad } = require('./http');
const settings = require('./settings');

const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scrypt(pw, salt)).toString('hex')}`;
}
async function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const k = await scrypt(pw, Buffer.from(salt, 'hex'));
  const h = Buffer.from(hash, 'hex');
  return k.length === h.length && crypto.timingSafeEqual(k, h);
}
function checkPasswordPolicy(pw, username = '') {
  if (typeof pw !== 'string' || pw.length < 10) throw bad('Password must be at least 10 characters');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Password must contain letters and digits');
  if (username && pw.toLowerCase().includes(username.toLowerCase())) throw bad('Password must not contain the username');
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

async function createSession(db, userId, ip) {
  const token = newToken();
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at, ip) VALUES ($1,$2, now() + interval '12 hours', $3)`, [sha(token), userId, ip || null]);
  return token;
}
function readToken(req) {
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) return h.slice(7);
  const m = /(?:^|;\s*)lims_session=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
async function loadUser(db, token) {
  if (!token) return null;
  const row = await db.one(`SELECT s.token_hash, s.last_seen, s.expires_at, u.id, u.username, u.full_name, u.title, u.active, u.must_change_password,
      r.id role_id, r.code role_code, r.name role_name
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id WHERE s.token_hash = $1`, [sha(token)]);
  if (!row || !row.active) return null;
  const idle = Number(await settings.get(db, 'session.idle_minutes')) || 30;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() < now || now - new Date(row.last_seen).getTime() > idle * 60000) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [row.token_hash]);
    return null;
  }
  if (now - new Date(row.last_seen).getTime() > 30000) await db.query('UPDATE sessions SET last_seen = now() WHERE token_hash = $1', [row.token_hash]);
  const perms = (await db.query('SELECT permission FROM role_permissions WHERE role_id = $1', [row.role_id])).map((p) => p.permission);
  return { id: row.id, username: row.username, full_name: row.full_name, title: row.title, role: row.role_code, role_name: row.role_name,
    must_change_password: row.must_change_password, perms: new Set(perms) };
}
const authenticate = (db) => async (req, res, next) => {
  try {
    const u = await loadUser(db, readToken(req));
    if (!u) return next(new HttpError(401, 'Authentication required'));
    req.user = u;
    if (u.must_change_password && !req.path.startsWith('/auth')) return next(new HttpError(403, 'Password change required', { code: 'must_change_password' }));
    next();
  } catch (e) { next(e); }
};
const can = (...perms) => (req, res, next) => {
  const missing = perms.filter((p) => !req.user.perms.has(p));
  if (missing.length) return next(new HttpError(403, `Permission denied (${missing.join(', ')})`));
  next();
};
module.exports = { hashPassword, verifyPassword, checkPasswordPolicy, createSession, loadUser, authenticate, can, readToken, sha, newToken };
