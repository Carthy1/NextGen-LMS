// Restore a backup file into the configured database (new machine / disaster recovery).
//   node scripts/restore.js C:\path\to\lims-20261208-manual.json.gz
// Stop the LIMS server first. Refuses to overwrite a database that already holds patients unless --force is given.
const config = require('../server/config');
const { createDb } = require('../server/db');
const backup = require('../server/services/backup');

(async () => {
  const file = process.argv[2], force = process.argv.includes('--force');
  if (!file) { console.error('Usage: node scripts/restore.js <backup-file.json.gz> [--force]'); process.exit(1); }
  const db = await createDb({ url: config.databaseUrl, dataDir: config.databaseUrl ? null : config.dataDir });
  await db.migrate();
  const [{ n }] = await db.query('SELECT count(*)::int n FROM patients');
  if (n > 0 && !force) { console.error(`This database already contains ${n} patients. Re-run with --force to REPLACE all data.`); process.exit(2); }
  const counts = await backup.restoreFile(db, file);
  console.log('Restored. Rows per table:', counts);
  await db.close();
})().catch((e) => { console.error('Restore failed:', e.message); process.exit(1); });
