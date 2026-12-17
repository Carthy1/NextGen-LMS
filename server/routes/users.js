const express = require('express');
const { wrap, HttpError, need, oneOf, id } = require('../lib/http');
const { can, hashPassword, checkPasswordPolicy } = require('../lib/auth');
const { audit } = require('../lib/audit');
const { PERMISSIONS } = require('../lib/perm');

module.exports = (db) => {
  const r = express.Router();

  r.get('/permissions', can('roles.manage'), (req, res) => res.json(PERMISSIONS));
  // staff directory (names only) for assignment dropdowns
  r.get('/staff', wrap(async (req, res) => res.json(await db.query(`SELECT u.id, u.full_name, u.title, r.name role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.active ORDER BY u.full_name`))));

  r.get('/roles', can('users.manage'), wrap(async (req, res) => {
    const roles = await db.query('SELECT * FROM roles ORDER BY id');
    const perms = await db.query('SELECT * FROM role_permissions');
    res.json(roles.map((x) => ({ ...x, permissions: perms.filter((p) => p.role_id === x.id).map((p) => p.permission) })));
  }));
  r.post('/roles', can('roles.manage'), wrap(async (req, res) => {
    const code = String(need(req.body.code, 'Code')).toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const [row] = await db.query('INSERT INTO roles (code,name,description) VALUES ($1,$2,$3) RETURNING *', [code, need(req.body.name, 'Name'), req.body.description || '']);
    await audit(db, req, 'role.created', 'roles', row.id, { code });
    res.status(201).json(row);
  }));
  r.put('/roles/:id', can('roles.manage'), wrap(async (req, res) => {
    const rid = id(req.params.id);
    const role = await db.one('SELECT * FROM roles WHERE id=$1', [rid]);
    if (!role) throw new HttpError(404, 'Role not found');
    const perms = (req.body.permissions || []).filter((p) => PERMISSIONS[p]);
    if (role.code === 'super_admin') for (const must of ['users.manage', 'roles.manage', 'backup.manage'])
      if (!perms.includes(must)) throw new HttpError(422, `The Super Administrator role must keep ${must} (lock-out protection)`);
    const before = (await db.query('SELECT permission FROM role_permissions WHERE role_id=$1', [rid])).map((p) => p.permission);
    await db.tx(async (q) => {
      await q.query('DELETE FROM role_permissions WHERE role_id=$1', [rid]);
      for (const p of perms) await q.query('INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)', [rid, p]);
      if (req.body.name) await q.query('UPDATE roles SET name=$2, description=$3 WHERE id=$1', [rid, req.body.name, req.body.description ?? role.description]);
      await audit(q, req, 'role.permissions', 'roles', rid, { added: perms.filter((p) => !before.includes(p)), removed: before.filter((p) => !perms.includes(p)) });
    });
    res.json({ ok: true });
  }));

  r.get('/', can('users.manage'), wrap(async (req, res) => res.json(await db.query(
    `SELECT u.id, u.username, u.full_name, u.email, u.title, u.active, u.role_id, r.name role_name, u.last_login, u.locked_until, u.created_at
     FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.full_name`))));

  r.post('/', can('users.manage'), wrap(async (req, res) => {
    const username = String(need(req.body.username, 'Username')).toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new HttpError(422, 'Username: 3-32 letters, digits, . _ -');
    checkPasswordPolicy(req.body.password, username);
    const [u] = await db.query('INSERT INTO users (username, full_name, email, title, password_hash, role_id, must_change_password) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
      [username, need(req.body.full_name, 'Full name'), req.body.email || '', req.body.title || '', await hashPassword(req.body.password), id(req.body.role_id)])
      .catch((e) => { throw /unique/i.test(e.message) ? new HttpError(409, 'Username already exists') : e; });
    await audit(db, req, 'user.created', 'users', u.id, { username, role_id: req.body.role_id });
    res.status(201).json({ id: u.id });
  }));

  r.put('/:id', can('users.manage'), wrap(async (req, res) => {
    const uid = id(req.params.id);
    const u = await db.one('SELECT * FROM users WHERE id=$1', [uid]);
    if (!u) throw new HttpError(404, 'User not found');
    if (uid === req.user.id && (req.body.active === false || (req.body.role_id && req.body.role_id !== u.role_id))) throw new HttpError(422, 'You cannot deactivate or change the role of your own account');
    const n = { full_name: req.body.full_name ?? u.full_name, email: req.body.email ?? u.email, title: req.body.title ?? u.title,
      role_id: req.body.role_id ?? u.role_id, active: req.body.active ?? u.active };
    await db.query('UPDATE users SET full_name=$2, email=$3, title=$4, role_id=$5, active=$6, failed_attempts=0, locked_until=NULL WHERE id=$1',
      [uid, n.full_name, n.email, n.title, n.role_id, n.active]);
    if (!n.active || n.role_id !== u.role_id) await db.query('DELETE FROM sessions WHERE user_id=$1', [uid]);
    await audit(db, req, 'user.updated', 'users', uid, { role_id: n.role_id, active: n.active });
    res.json({ ok: true });
  }));

  r.post('/:id/reset-password', can('users.manage'), wrap(async (req, res) => {
    const uid = id(req.params.id);
    const u = await db.one('SELECT username FROM users WHERE id=$1', [uid]);
    if (!u) throw new HttpError(404, 'User not found');
    checkPasswordPolicy(req.body.password, u.username);
    await db.query('UPDATE users SET password_hash=$2, must_change_password=true, failed_attempts=0, locked_until=NULL WHERE id=$1', [uid, await hashPassword(req.body.password)]);
    await db.query('DELETE FROM sessions WHERE user_id=$1', [uid]);
    await audit(db, req, 'user.password_reset', 'users', uid);
    res.json({ ok: true });
  }));
  return r;
};
