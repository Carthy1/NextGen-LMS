const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const config = require('./config');
const { createDb } = require('./db');
const { seed } = require('./db/seed');
const { createApp } = require('./app');
const backup = require('./services/backup');

// Builds a fully-initialised server (used by index and by the tests).
async function build({ url = config.databaseUrl, dataDir = config.dataDir, schedule = false } = {}) {
  const db = await createDb({ url, dataDir: url ? null : dataDir });
  await db.migrate();
  const bootstrap = await seed(db);
  const { app, attachWs } = createApp(db);
  const useTls = config.httpsKey && config.httpsCert;
  const server = useTls ? https.createServer({ key: fs.readFileSync(config.httpsKey), cert: fs.readFileSync(config.httpsCert) }, app) : http.createServer(app);
  const detach = attachWs(server);
  if (schedule) { backup.schedule(db); require('./services/integrations').schedule(db); require('./services/analysers').start(db).catch((e) => console.error('Analyser listeners failed to start:', e.message)); }
  return { db, server, bootstrap, useTls, close: async () => { detach(); backup.stop(); require('./services/integrations').stop(); await require('./services/analysers').stop(); await new Promise((r) => server.close(r)); await db.close(); } };
}
module.exports = { build };

if (require.main === module) {
  build({ schedule: true }).then(({ db, server, bootstrap, useTls }) => {
    server.listen(config.port, '0.0.0.0', () => {
      const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
      const proto = useTls ? 'https' : 'http';
      console.log(`LIMS running (${db.kind}). Open on this PC: ${proto}://localhost:${config.port}`);
      for (const ip of ips) console.log(`  Workstations on the LAN: ${proto}://${ip}:${config.port}`);
      if (bootstrap) console.log(`\n  FIRST RUN - administrator account created.\n  Username: ${bootstrap.username}\n  Password: ${bootstrap.password}\n  (You must change it at first sign-in. This is shown only once.)\n`);
    });
    const stop = () => server.close(() => db.close().then(() => process.exit(0)));
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }).catch((e) => { console.error('Failed to start:', e); process.exit(1); });
}
