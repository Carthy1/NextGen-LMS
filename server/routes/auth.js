const express = require('express');
const { wrap, HttpError, need } = require('../lib/http');
const A = require('../lib/auth');
const { audit } = require('../lib/audit');
const settings = require('../lib/settings');
const config = require('../config');

module.exports = (db) => {
  const pub = express.Router(), priv = express.Router();

  const cookie = (token, maxAge) => `lims_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`;

  pub.post('/login', wrap(async (req, res) => {
    const username = String(need(req.body.username, 'Username')).toLowerCase();
    const u = await db.one('SELECT * FROM users WHERE lower(username) = $1', [username]);
    const fail = async (why) => { await audit(db, { ip: req.ip, user: { id: u && u.id, username } }, 'login.failed', 'users', u && u.id, { why }); throw new HttpError(401, 'Invalid username or password'); };
    if (!u || !u.active) { await A.hashPassword('dummy-password-timing'); return fail('unknown_or_inactive'); }
    if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'Account temporarily locked. Try again later or ask an administrator.');
    if (!(await A.verifyPassword(String(req.body.password || ''), u.password_hash))) {
      const n = u.failed_attempts + 1;
      await db.query(`UPDATE users SET failed_attempts=$2, locked_until = CASE WHEN $2 >= 5 THEN now() + interval '15 minutes' ELSE NULL END WHERE id=$1`, [u.id, n]);
      return fail('bad_password');
    }
    await db.query('UPDATE users SET failed_attempts=0, locked_until=NULL, last_login=now() WHERE id=$1', [u.id]);
    const token = await A.createSession(db, u.id, req.ip);
    await audit(db, { ip: req.ip, user: u }, 'login', 'users', u.id);
    res.setHeader('Set-Cookie', cookie(token, 12 * 3600));
    res.json({ ok: true, token, must_change_password: u.must_change_password });
  }));

  priv.post('/logout', wrap(async (req, res) => {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [A.sha(A.readToken(req))]);
    await audit(db, req, 'logout', 'users', req.user.id);
    res.setHeader('Set-Cookie', cookie('', 0));
    res.json({ ok: true });
  }));

  priv.get('/me', wrap(async (req, res) => {
    const s = await settings.all(db);
    const { perms, ...u } = req.user;
    res.json({ user: u, permissions: [...perms],
      config: { lab_name: s['lab.name'], workflow_mode: s['workflow.mode'], currency: s['billing.currency'], payment_methods: s['billing.payment_methods'],
        delivery_methods: s['delivery.methods'], reject_reasons: s['specimen.reject_reasons'], auto_consume: s['inventory.auto_consume'] } });
  }));

  priv.post('/change-password', wrap(async (req, res) => {
    const u = await db.one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!(await A.verifyPassword(String(req.body.current_password || ''), u.password_hash))) throw new HttpError(403, 'Current password is incorrect');
    A.checkPasswordPolicy(req.body.new_password, u.username);
    if (req.body.new_password === req.body.current_password) throw new HttpError(422, 'New password must differ from the current one');
    await db.query('UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1', [u.id, await A.hashPassword(req.body.new_password)]);
    await db.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash <> $2', [u.id, A.sha(A.readToken(req))]);
    await audit(db, req, 'password.changed', 'users', u.id);
    res.json({ ok: true });
  }));
  return { pub, priv };
};
