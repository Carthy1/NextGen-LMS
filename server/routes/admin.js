const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { wrap, HttpError, id } = require('../lib/http');
const { can } = require('../lib/auth');
const { audit } = require('../lib/audit');
const settings = require('../lib/settings');
const { DEFAULT_SETTINGS } = require('../lib/perm');
const { MODES } = require('../lib/workflow');
const backup = require('../services/backup');
const config = require('../config');
const { bus } = require('../lib/events');

const zlib = require('zlib');
const crc32 = (buf) => { let c, crc = 0xffffffff; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
// a genuinely transparent 1x1 PNG, used when no logo has been uploaded (the UI then shows its own mark)
const TRANSPARENT_PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000001000000010806000000', 'hex')), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
const startedAt = Date.now();
module.exports = (db, ctx = {}) => {
  const r = express.Router();

  // ---- settings
  r.get('/settings', wrap(async (req, res, next) => {
    if (!req.user.perms.has('settings.manage') && !req.user.perms.has('workflow.configure')) return next(new HttpError(403, 'Permission denied (settings.manage)'));
    res.json({ ...(await settings.all(db)), 'smtp.password': (await settings.get(db, 'smtp.password')) ? '********' : '' });
  }));
  r.put('/settings', wrap(async (req, res) => {
    if (!req.user.perms.has('settings.manage') && !req.user.perms.has('workflow.configure')) throw new HttpError(403, 'Permission denied (settings.manage)');
    const changes = {};
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!(k in DEFAULT_SETTINGS)) throw new HttpError(422, `Unknown setting: ${k}`);
      if (k === 'smtp.password' && v === '********') continue; // unchanged placeholder
      const need = k.startsWith('workflow.') ? 'workflow.configure' : 'settings.manage';
      if (!req.user.perms.has(need)) throw new HttpError(403, `Permission denied (${need}) for ${k}`);
      const d = DEFAULT_SETTINGS[k];
      if (typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d)) throw new HttpError(422, `${k} has the wrong type`);
      if (k === 'workflow.mode' && !MODES.includes(v)) throw new HttpError(422, `workflow.mode must be one of ${MODES.join(', ')}`);
      if (Array.isArray(d) && !v.every((x) => typeof x === 'string' && x.trim())) throw new HttpError(422, `${k} must be a list of non-empty text values`);
      if (typeof d === 'number' && !(v >= 0)) throw new HttpError(422, `${k} must be zero or more`);
      changes[k] = v;
    }
    const before = await settings.all(db);
    await db.tx(async (q) => {
      for (const [k, v] of Object.entries(changes)) await q.query('INSERT INTO settings (key,value,updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()', [k, JSON.stringify(v)]);
      await audit(q, req, 'settings.updated', 'settings', null, Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, k === 'smtp.password' ? 'changed' : { from: before[k], to: v }])));
    });
    settings.invalidate();
    res.json({ ok: true });
  }));
  r.post('/settings/logo', can('settings.manage'), wrap(async (req, res) => {
    const buf = Buffer.from(String(req.body.data || '').replace(/^data:image\/png;base64,/, ''), 'base64');
    if (buf.length < 100 || buf.length > 1.5e6 || buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new HttpError(422, 'Logo must be a PNG image under 1.5 MB');
    fs.mkdirSync(config.storageDir, { recursive: true });
    fs.writeFileSync(path.join(config.storageDir, 'logo.png'), buf);
    await audit(db, req, 'settings.logo', 'settings', 'logo');
    res.json({ ok: true });
  }));
  r.get('/settings/logo', wrap(async (req, res) => {
    const p = path.join(config.storageDir, 'logo.png');
    // no logo yet: a transparent 1x1 PNG keeps the UI quiet (no broken image)
    const blank = TRANSPARENT_PNG;
    res.type('png').send(fs.existsSync(p) ? fs.readFileSync(p) : blank);
  }));

  // ---- health
  r.get('/admin/health', can('system.health'), wrap(async (req, res) => {
    const t0 = Date.now();
    await db.query('SELECT 1');
    const dbMs = Date.now() - t0;
    let disk = null;
    try { const s = fs.statfsSync(config.storageDir.length && fs.existsSync(config.storageDir) ? config.storageDir : config.root); disk = { free_gb: +(s.bavail * s.bsize / 1e9).toFixed(1), total_gb: +(s.blocks * s.bsize / 1e9).toFixed(1) }; } catch (e) { /* unsupported */ }
    const lastBackup = await db.one("SELECT id, filename, created_at, status, kind, verified_at FROM backups WHERE status <> 'failed' ORDER BY created_at DESC LIMIT 1");
    const lastVerified = await db.one('SELECT max(verified_at) t FROM backups WHERE status=$1', ['verified']);
    const interval = Number(await settings.get(db, 'backup.interval_hours')) || 0;
    const ageH = lastBackup ? (Date.now() - new Date(lastBackup.created_at).getTime()) / 3600e3 : null;
    const sessions = await db.one("SELECT count(*)::int n FROM sessions WHERE last_seen > now() - interval '30 minutes'");
    res.json({ status: !lastBackup || (interval && ageH > interval * 2.5) ? 'warning' : 'ok', database: { engine: db.kind, latency_ms: dbMs }, uptime_s: Math.round((Date.now() - startedAt) / 1000),
      memory_mb: Math.round(process.memoryUsage().rss / 1048576), host: os.hostname(), node: process.version, disk, active_sessions: sessions.n, live_connections: ctx.liveClients ? ctx.liveClients() : 0,
      backup: { last: lastBackup, age_hours: ageH === null ? null : +ageH.toFixed(1), interval_hours: interval, last_verified_at: lastVerified.t } });
  }));

  // ---- backups
  r.get('/admin/backups', can('backup.manage'), wrap(async (req, res) => res.json(await db.query('SELECT * FROM backups ORDER BY created_at DESC LIMIT 100'))));
  r.post('/admin/backups', can('backup.manage'), wrap(async (req, res) => {
    const b = await backup.create(db, { kind: 'manual', userId: req.user.id });
    await audit(db, req, 'backup.created', 'backups', b.id, { filename: b.filename });
    res.status(201).json(b);
  }));
  r.post('/admin/backups/:id/verify', can('backup.manage'), wrap(async (req, res) => {
    const out = await backup.verify(db, id(req.params.id));
    await audit(db, req, 'backup.verified', 'backups', req.params.id, out);
    res.json(out);
  }));
  r.post('/admin/backups/:id/restore', can('backup.manage'), wrap(async (req, res) => {
    if (req.body.confirm !== 'RESTORE') throw new HttpError(422, 'Type RESTORE to confirm. This replaces ALL current data with the backup.');
    await audit(db, req, 'backup.restore_started', 'backups', req.params.id);
    await backup.restore(db, id(req.params.id), req.user.id);
    res.json({ ok: true, note: 'Data restored. All users must sign in again.' });
  }));

  // ---- audit
  r.get('/admin/audit', can('audit.view'), wrap(async (req, res) => {
    const w = ['TRUE'], params = [];
    const add = (sql, v) => { params.push(v); w.push(sql.replaceAll('?', `$${params.length}`)); };
    if (req.query.user) add('lower(username) LIKE ?', `%${String(req.query.user).toLowerCase()}%`);
    if (req.query.action) add('action LIKE ?', `${req.query.action}%`);
    if (req.query.entity) add('entity = ?', req.query.entity);
    if (req.query.entity_id) add('entity_id = ?', String(req.query.entity_id));
    if (req.query.from) add('ts >= ?::date', req.query.from);
    if (req.query.to) add('ts < ?::date + 1', req.query.to);
    res.json(await db.query(`SELECT * FROM audit_log WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ${Math.min(Number(req.query.limit) || 200, 1000)}`, params));
  }));
  return r;
};
