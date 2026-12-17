const express = require('express');
const helmet = require('helmet');
const path = require('path');
const { WebSocketServer } = require('ws');
const config = require('./config');
const { HttpError } = require('./lib/http');
const A = require('./lib/auth');
const { bus } = require('./lib/events');

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({
    hsts: false,
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'", 'ws:', 'wss:'], frameSrc: ["'self'"], objectSrc: ["'self'"], upgradeInsecureRequests: null } },
  }));
  app.use(express.json({ limit: '2mb' }));

  // CSRF guard: state-changing requests must be JSON or carry a custom header (cross-site forms cannot do either); cookies are SameSite=Strict as well.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.is('application/json') || req.headers['x-requested-with']) return next();
    next(new HttpError(415, 'JSON body required'));
  });

  const live = { clients: new Set() };
  const authRoutes = require('./routes/auth')(db);
  const reportsRoute = require('./routes/reports');
  app.use('/api/auth', authRoutes.pub);
  app.get('/public/r/:token', reportsRoute.publicRoute(db));
  app.get('/api/health', (req, res) => res.json({ ok: true })); // unauthenticated liveness probe (no data)

  const api = express.Router();
  api.use(A.authenticate(db));
  api.use('/auth', authRoutes.priv);
  api.use('/users', require('./routes/users')(db));
  api.use('/patients', require('./routes/patients')(db));
  api.use('/corporates', require('./routes/patients').corporates(db));
  api.use('/catalogue', require('./routes/catalogue')(db));
  api.use('/requests', require('./routes/requests')(db));
  api.use('/specimens', require('./routes/specimens')(db));
  api.use('/results', require('./routes/results')(db));
  api.use('/reports', reportsRoute(db));
  api.use('/billing', require('./routes/billing')(db));
  api.use('/inventory', require('./routes/inventory')(db));
  api.use('/labs', require('./routes/labs')(db));
  api.use('/equipment', require('./routes/equipment')(db));
  api.use('/imaging', require('./routes/imaging')(db));
  api.use('/analytics', require('./routes/analytics')(db));
  api.use('/', require('./routes/admin')(db, { liveClients: () => live.clients.size }));
  api.use((req, res, next) => next(new HttpError(404, 'Not found')));
  app.use('/api', api);

  app.use(express.static(path.join(config.root, 'public'), { extensions: ['html'], maxAge: 0 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || 500, body = { error: err.message };
    if (err.code === '23505') { status = 409; body = { error: 'A record with these details already exists' }; }
    else if (err.code === '23503') { status = 409; body = { error: 'This record is linked to other records and cannot be changed this way' }; }
    else if (err.code === '23514' || err.code === '22P02' || err.code === '22007' || err.code === '22008') { status = 422; body = { error: 'Invalid value supplied' }; }
    else if (err.type === 'entity.parse.failed') { status = 400; body = { error: 'Malformed JSON' }; }
    else if (!err.status) { console.error(err); body = { error: 'Internal server error' }; }
    if (err.code && typeof err.code === 'string' && err.status) body.code = err.code;
    for (const k of ['duplicates', 'details', 'missing']) if (err[k]) body[k] = err[k];
    res.status(status).json(body);
  });

  // Live updates: WebSocket at /ws, session-authenticated, PHI-free event payloads
  function attachWs(server) {
    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', async (req, socket, head) => {
      try {
        if (!req.url.startsWith('/ws')) return socket.destroy();
        const user = await A.loadUser(db, A.readToken(req));
        if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
        wss.handleUpgrade(req, socket, head, (ws) => { ws.user = user; live.clients.add(ws); ws.on('close', () => live.clients.delete(ws)); ws.on('error', () => live.clients.delete(ws)); });
      } catch (e) { socket.destroy(); }
    });
    const onEvent = (ev) => { const msg = JSON.stringify(ev); for (const c of live.clients) if (c.readyState === 1) c.send(msg); };
    bus.on('event', onEvent);
    const ping = setInterval(() => { for (const c of live.clients) if (c.readyState === 1) c.ping(); }, 25000); ping.unref();
    return () => { bus.off('event', onEvent); clearInterval(ping); for (const c of live.clients) c.terminate(); wss.close(); };
  }
  return { app, attachWs, live };
}
module.exports = { createApp };
