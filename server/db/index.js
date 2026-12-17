// Database access layer. PostgreSQL (DATABASE_URL) in production, embedded PostgreSQL (PGlite) otherwise.
const fs = require('fs');
const path = require('path');

const parsers = { 1700: (v) => parseFloat(v), 20: (v) => parseInt(v, 10), 1082: (v) => v };

async function createDb({ url, dataDir } = {}) {
  let impl;
  if (url) {
    const pg = require('pg');
    pg.types.setTypeParser(1700, parsers[1700]);
    pg.types.setTypeParser(20, parsers[20]);
    pg.types.setTypeParser(1082, parsers[1082]);
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    impl = {
      kind: 'postgres',
      query: async (sql, p) => (await pool.query(sql, p)).rows,
      exec: async (sql) => { await pool.query(sql); },
      tx: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const r = await fn({ query: async (s, p) => (await c.query(s, p)).rows });
          await c.query('COMMIT');
          return r;
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = require('@electric-sql/pglite');
    let dir;
    if (dataDir) { fs.mkdirSync(dataDir, { recursive: true }); dir = path.join(dataDir, 'pgdata'); }
    const db = new PGlite(dir ? { dataDir: dir, parsers } : { parsers });
    await db.waitReady;
    impl = {
      kind: 'pglite',
      query: async (sql, p) => (await db.query(sql, p)).rows,
      exec: async (sql) => { await db.exec(sql); },
      tx: (fn) => db.transaction((t) => fn({ query: async (s, p) => (await t.query(s, p)).rows })),
      close: () => db.close(),
    };
  }
  impl.one = async (sql, p) => (await impl.query(sql, p))[0] || null;
  impl.migrate = async () => impl.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  return impl;
}
module.exports = { createDb };
