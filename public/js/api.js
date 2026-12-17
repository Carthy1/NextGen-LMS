export const state = { me: null, perms: new Set(), cfg: {} };
export const can = (...p) => p.every((x) => state.perms.has(x));
export const canAny = (...p) => p.some((x) => state.perms.has(x));

export class ApiError extends Error { constructor(message, status, body) { super(message); this.status = status; this.body = body || {}; } }
const listeners = { unauth: [] };
export const onUnauth = (fn) => listeners.unauth.push(fn);

export async function api(method, path, body) {
  const res = await fetch('/api' + path, { method, credentials: 'same-origin', headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => ({})) : {};
  if (res.status === 401 && !path.startsWith('/auth/login')) listeners.unauth.forEach((f) => f());
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const qs = (o) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v !== null && v !== undefined && v !== false) u.set(k, v === true ? '1' : v); const s = u.toString(); return s ? '?' + s : ''; };

// ---- live updates (WebSocket with automatic reconnect)
const subs = new Set();
let ws, retry = 0, stopped = false;
export const onLive = (fn) => { subs.add(fn); return () => subs.delete(fn); };
function indicator(on) {
  const el = document.getElementById('live'); if (!el) return;
  el.querySelector('.dot').className = 'dot' + (on ? ' on' : '');
  el.lastElementChild.textContent = on ? 'Live' : 'Reconnecting…';
}
export function connectLive() {
  stopped = false; if (ws && ws.readyState <= 1) return;
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => { retry = 0; indicator(true); subs.forEach((f) => f({ type: 'reconnected', entity: '*' })); };
  ws.onmessage = (m) => { try { const e = JSON.parse(m.data); subs.forEach((f) => f(e)); } catch (e) { /* ignore */ } };
  ws.onclose = () => { indicator(false); if (!stopped) setTimeout(connectLive, Math.min(1000 * 2 ** retry++, 15000)); };
}
export function disconnectLive() { stopped = true; if (ws) ws.close(); }
