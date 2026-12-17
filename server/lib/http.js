class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (m, details) => new HttpError(422, m, { details });
const need = (v, name) => { if (v === undefined || v === null || String(v).trim() === '') throw bad(`${name} is required`); return typeof v === 'string' ? v.trim() : v; };
const num = (v, name, { min, max, int } = {}) => {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n)) throw bad(`${name} must be a number`);
  if (min !== undefined && n < min) throw bad(`${name} must be at least ${min}`);
  if (max !== undefined && n > max) throw bad(`${name} must be at most ${max}`);
  if (int && !Number.isInteger(n)) throw bad(`${name} must be a whole number`);
  return n;
};
const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`); return v; };
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found'); return n; };
const money = (n) => Math.round(n * 100) / 100;
module.exports = { HttpError, wrap, bad, need, num, oneOf, id, money };
