import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export let sql = url ? neon(url) : null;
export function __setSql(s) { sql = s; } // used only by local tests

let ready = null;
export function init() {
  if (!sql) {
    const e = new Error('Database is not connected. Add Neon from the Vercel Storage tab.');
    e.code = 'no_db';
    return Promise.reject(e);
  }
  if (!ready) {
    ready = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS pp_tickets (id text PRIMARY KEY, data jsonb NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_log (id text PRIMARY KEY, ticket_id text NOT NULL, t bigint NOT NULL, data jsonb NOT NULL)`;
      await sql`CREATE INDEX IF NOT EXISTS pp_log_ticket ON pp_log (ticket_id)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_shots (id text PRIMARY KEY, ticket_id text NOT NULL, t bigint NOT NULL, data jsonb NOT NULL)`;
      await sql`CREATE INDEX IF NOT EXISTS pp_shots_ticket ON pp_shots (ticket_id)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_config (key text PRIMARY KEY, data jsonb NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_images (id text PRIMARY KEY, mime text NOT NULL, b64 text NOT NULL, created bigint NOT NULL)`;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

// Team access code. Every read and write needs it. An ACCESS_CODE variable in Vercel overrides this default.
const DEFAULT_CODE = '18273645';
export function allowed(req) {
  const code = process.env.ACCESS_CODE || DEFAULT_CODE;
  return String(req.headers['x-access-code'] || '') === code;
}

export function fail(res, e) {
  if (e && e.code === 'no_db') return res.status(503).json({ error: e.message, code: 'no_db' });
  console.error(e);
  return res.status(500).json({ error: 'Server error' });
}
