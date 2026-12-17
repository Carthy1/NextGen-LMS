const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

// Optional .env file in the project root (KEY=value per line). Real environment variables win.
try {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env: fine */ }

module.exports = {
  root,
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || '',
  dataDir: process.env.DATA_DIR || path.join(root, 'data'),
  storageDir: process.env.STORAGE_DIR || path.join(root, 'storage'),
  httpsKey: process.env.HTTPS_KEY || '',
  httpsCert: process.env.HTTPS_CERT || '',
  adminPassword: process.env.LIMS_ADMIN_PASSWORD || '',
  secureCookies: process.env.SECURE_COOKIES === '1',
};
