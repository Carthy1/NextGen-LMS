const crypto = require('crypto');
const { DEFAULT_ROLES, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, PERMISSIONS } = require('../lib/perm');
const { hashPassword } = require('../lib/auth');
const config = require('../config');

// First-run bootstrap: roles, default settings, categories and ONE Super Administrator account.
async function seed(db) {
  for (const r of DEFAULT_ROLES) {
    const ex = await db.one('SELECT id FROM roles WHERE code = $1', [r.code]);
    if (ex) continue;
    const [{ id }] = await db.query('INSERT INTO roles (code, name, description, is_system) VALUES ($1,$2,$3,true) RETURNING id', [r.code, r.name, r.description]);
    for (const p of new Set(r.perms)) if (PERMISSIONS[p]) await db.query('INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)', [id, p]);
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) await db.query('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT DO NOTHING', [k, JSON.stringify(v)]);
  for (const c of DEFAULT_CATEGORIES) await db.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT DO NOTHING', [c]);
  // one-time grant of the labs.* permissions on installs created before the register existed (never re-applied, so removals stick)
  if (!(await db.one("SELECT 1 FROM settings WHERE key = 'migration.labs_perms'"))) {
    await db.query(`INSERT INTO role_permissions (role_id, permission) SELECT r.id, 'labs.view' FROM roles r WHERE r.code IN ('super_admin','lab_manager','scientist') ON CONFLICT DO NOTHING`);
    await db.query(`INSERT INTO role_permissions (role_id, permission) SELECT r.id, 'labs.manage' FROM roles r WHERE r.code IN ('super_admin','lab_manager') ON CONFLICT DO NOTHING`);
    await db.query("INSERT INTO settings (key, value) VALUES ('migration.labs_perms','true') ON CONFLICT DO NOTHING");
  }
  // one-time grants of the equipment/imaging permissions on installs created before they existed
  if (!(await db.one("SELECT 1 FROM settings WHERE key = 'migration.imaging_perms'"))) {
    const g = { super_admin: ['equipment.view', 'equipment.manage', 'imaging.view', 'imaging.order', 'imaging.report'], lab_manager: ['equipment.view', 'imaging.view', 'imaging.order', 'imaging.report'], receptionist: ['imaging.view', 'imaging.order'], scientist: ['imaging.view'], reviewer: ['imaging.view', 'imaging.report'] };
    for (const [code, ps] of Object.entries(g)) for (const p of ps) await db.query('INSERT INTO role_permissions (role_id, permission) SELECT id, $2 FROM roles WHERE code = $1 ON CONFLICT DO NOTHING', [code, p]);
    await db.query("INSERT INTO settings (key, value) VALUES ('migration.imaging_perms','true') ON CONFLICT DO NOTHING");
  }
  // one-time: Super Administrator holds every permission (an administrator can still narrow it in Roles afterwards)
  if (!(await db.one("SELECT 1 FROM settings WHERE key = 'migration.superadmin_all'"))) {
    for (const p of Object.keys(PERMISSIONS)) await db.query("INSERT INTO role_permissions (role_id, permission) SELECT id, $1 FROM roles WHERE code = 'super_admin' ON CONFLICT DO NOTHING", [p]);
    await db.query("INSERT INTO settings (key, value) VALUES ('migration.superadmin_all','true') ON CONFLICT DO NOTHING");
  }
  const users = await db.one('SELECT count(*)::int n FROM users');
  let created = null;
  if (users.n === 0) {
    const password = config.adminPassword || crypto.randomBytes(9).toString('base64url') + '7';
    const role = await db.one("SELECT id FROM roles WHERE code = 'super_admin'");
    await db.query('INSERT INTO users (username, full_name, password_hash, role_id, must_change_password) VALUES ($1,$2,$3,$4,true)',
      ['admin', 'System Administrator', await hashPassword(password), role.id]);
    created = { username: 'admin', password };
  }
  return created;
}
module.exports = { seed };
