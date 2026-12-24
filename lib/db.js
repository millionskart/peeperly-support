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
      // Set up already? The last table made below answers for all of them, so a cold start costs one quick question.
      const [have] = await sql`SELECT to_regclass('pp_limits') IS NOT NULL AS yes`;
      if (have.yes) {
        // One time, asked for by Akshay on 24 Dec 2026: take his own test entry (sent 9:17 pm) off the desk.
        await sql`UPDATE pp_tickets SET data = data || '{"hidden":"test entry"}'::jsonb
          WHERE data->>'source' = 'customer' AND data->>'name' = 'Akshay | Test' AND data->>'hidden' IS NULL
            AND (data->>'createdAt')::numeric BETWEEN ${Date.UTC(2026, 11, 24, 15, 40)}::numeric AND ${Date.UTC(2026, 11, 24, 15, 55)}::numeric`;
        return;
      }
      await sql`CREATE TABLE IF NOT EXISTS pp_tickets (id text PRIMARY KEY, data jsonb NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_log (id text PRIMARY KEY, ticket_id text NOT NULL, t bigint NOT NULL, data jsonb NOT NULL)`;
      await sql`CREATE INDEX IF NOT EXISTS pp_log_ticket ON pp_log (ticket_id)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_shots (id text PRIMARY KEY, ticket_id text NOT NULL, t bigint NOT NULL, data jsonb NOT NULL)`;
      await sql`CREATE INDEX IF NOT EXISTS pp_shots_ticket ON pp_shots (ticket_id)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_config (key text PRIMARY KEY, data jsonb NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS pp_images (id text PRIMARY KEY, mime text NOT NULL, b64 text NOT NULL, created bigint NOT NULL)`;
      // Who opened what, name changes and team changes. Everything else is already in pp_log.
      await sql`CREATE TABLE IF NOT EXISTS pp_events (id text PRIMARY KEY, t bigint NOT NULL, who text NOT NULL, kind text NOT NULL, ticket_id text NOT NULL DEFAULT '', text text NOT NULL DEFAULT '')`;
      await sql`CREATE INDEX IF NOT EXISTS pp_events_t ON pp_events (t)`;
      // Counters that stop the public customer form from being flooded. Holds hashes only.
      await sql`CREATE TABLE IF NOT EXISTS pp_limits (k text PRIMARY KEY, t bigint NOT NULL, n int NOT NULL)`;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

// Team access code. Every read and write needs it. An ACCESS_CODE variable in Vercel overrides this default.
const DEFAULT_CODE = '18273645';

// Vercel sets this header itself, so a visitor cannot fake it.
export const ipOf = (req) => String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown').trim();

// The link is public now, so guessing the code has to be slow. Counts different wrong codes per address, so an old tab repeating one wrong code never locks an office out.
const GUESSES = new Map();
const guesses = (ip) => {
  const g = GUESSES.get(ip);
  return g && Date.now() - g.t < 3600e3 ? g : null;
};
export const tooMany = (req) => (guesses(ipOf(req))?.codes.size || 0) >= 25;
export function allowed(req) {
  const code = process.env.ACCESS_CODE || DEFAULT_CODE;
  const given = String(req.headers['x-access-code'] || '');
  if (tooMany(req)) return false;
  if (given === code) return true;
  if (given) {
    const ip = ipOf(req);
    const g = guesses(ip) || { t: Date.now(), codes: new Set() };
    g.codes.add(given.slice(0, 64));
    if (GUESSES.size > 5000) GUESSES.clear();
    GUESSES.set(ip, g);
  }
  return false;
}

// The name the person picked on this device. The desk has no passwords, so this is a name, not a proven login.
export function userOf(req) {
  let n = String(req.headers['x-user'] || '');
  try { n = decodeURIComponent(n); } catch (e) { n = ''; }
  return n.trim().replace(/\s+/g, ' ').slice(0, 40);
}
export const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// People who can see the activity log, matched on first name.
const ADMINS = ['akshay', 'rohit'];
export const isAdmin = (name) => ADMINS.includes(String(name || '').trim().toLowerCase().split(' ')[0]);

export function fail(res, e) {
  if (e && e.code === 'no_db') return res.status(503).json({ error: e.message, code: 'no_db' });
  console.error(e);
  return res.status(500).json({ error: 'Server error' });
}
