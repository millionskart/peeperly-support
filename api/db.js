import { randomUUID } from 'node:crypto';
import { sql, init, allowed, tooMany, fail, userOf, same, isAdmin } from '../lib/db.js';

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const okId = (v) => typeof v === 'string' && ID.test(v);
const strip = (o) => { const c = { ...(o || {}) }; delete c.id; return c; };
const tooBig = (o, max) => JSON.stringify(o).length > max;

// Anyone on the desk can move a complaint along. These are the only fields that can change that way.
const WORKFLOW = ['status', 'assignee', 'followUp', 'priority', 'updatedAt', 'lastNote', 'lastBy', 'lastRole', 'resolution', 'resolvedAt', 'resolvedBy', 'shotCount'];
// What the customer said and who they are. Only the person who logged the complaint can change these.
const EDITABLE = { name: 'Customer name', channel: 'Channel', contact: 'Contact', order: 'Order ID', type: 'Issue', priority: 'Priority', concern: 'Concern' };
const KEPT = { error: 'Complaints and their history are never deleted', code: 'kept' };

const event = (who, kind, ticket, text) =>
  sql`INSERT INTO pp_events (id, t, who, kind, ticket_id, text) VALUES (${randomUUID()}, ${Date.now()}, ${who || 'Unknown'}, ${kind}, ${ticket}, ${text})`;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowed(req)) return tooMany(req) ? res.status(429).json({ error: 'Too many wrong codes. Try again in an hour.', code: 'slow' }) : res.status(401).json({ error: 'Access code needed', code: 'locked' });
  try {
    await init();
    const op = String(req.query.op || '');
    const qid = String(req.query.id || '');
    const me = userOf(req);

    if (req.method === 'GET') {
      if (op === 'ping') return res.json({ ok: true });
      if (op === 'sync') {
        // Only rows written since the caller's last sync. The snapshot number makes sure a row saved in between is sent next time, never skipped.
        const since = /^\d{1,18}$/.test(String(req.query.since || '')) ? String(req.query.since) : '0';
        const [r] = await sql`WITH s AS (SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint AS x),
            f AS (SELECT s.x, CASE WHEN ${since}::bigint > s.x THEN 0 ELSE ${since}::bigint END AS since FROM s)
          SELECT f.x::text AS x, f.since = 0 AS "full",
            (SELECT COALESCE(jsonb_agg(k.data || jsonb_build_object('id', k.id)), '[]'::jsonb) FROM pp_tickets k WHERE k.xmin::text::bigint >= f.since AND k.data->>'hidden' IS NULL) AS rows,
            (SELECT jsonb_agg(k.id) FROM pp_tickets k WHERE f.since > 0 AND k.xmin::text::bigint >= f.since AND k.data->>'hidden' IS NOT NULL) AS gone,
            (SELECT c.data FROM pp_config c WHERE c.key = 'team' AND c.xmin::text::bigint >= f.since) AS team
          FROM f`;
        return res.json({ x: r.x, full: r.full, rows: r.rows, gone: r.gone || undefined, team: r.team || (r.full ? { names: [], raisers: [] } : undefined) });
      }
      if (op === 'tickets') {
        const rows = await sql`SELECT id, data FROM pp_tickets WHERE data->>'hidden' IS NULL`;
        return res.json(rows.map((r) => ({ ...r.data, id: r.id })));
      }
      if (op === 'team') {
        const rows = await sql`SELECT data FROM pp_config WHERE key = 'team'`;
        const d = rows[0] ? rows[0].data : {};
        return res.json({ names: d.names || [], raisers: d.raisers || [] });
      }
      if (op === 'activity') {
        if (!isAdmin(me)) return res.status(403).json({ error: 'Only Akshay and Rohit can see the activity log', code: 'not_admin' });
        const who = String(req.query.who || '').toLowerCase().slice(0, 40);
        const like = '%' + String(req.query.q || '').trim().slice(0, 60).replace(/[\\%_]/g, '\\$&') + '%';
        const bt = Number(req.query.bt) || 9e15;
        const bid = String(req.query.bid || '');
        const rows = await sql`
          SELECT a.*, k.data->>'name' AS customer FROM (
            SELECT id, t, ticket_id, COALESCE(data->>'by', '') AS who, COALESCE(data->>'via', '') AS via, COALESCE(data->>'kind', '') AS kind, COALESCE(data->>'text', '') AS text FROM pp_log
            UNION ALL
            SELECT id, t, ticket_id, who, '' AS via, kind, text FROM pp_events
          ) a LEFT JOIN pp_tickets k ON k.id = a.ticket_id
          WHERE k.data->>'hidden' IS NULL AND (a.t < ${bt}::bigint OR (a.t = ${bt}::bigint AND a.id < ${bid}::text))
            AND (${who}::text = '' OR lower(a.who) = ${who}::text OR lower(a.via) = ${who}::text)
            AND (a.ticket_id ILIKE ${like}::text OR COALESCE(k.data->>'name', '') ILIKE ${like}::text OR a.text ILIKE ${like}::text)
          ORDER BY a.t DESC, a.id DESC LIMIT 101`;
        const people = req.query.bt ? [] : await sql`SELECT DISTINCT p FROM (SELECT data->>'by' AS p FROM pp_log UNION SELECT data->>'via' FROM pp_log UNION SELECT who FROM pp_events) x WHERE p <> ''`;
        return res.json({ people: people.map((r) => r.p), more: rows.length > 100, rows: rows.slice(0, 100).map((r) => ({ ...r, t: Number(r.t) })) });
      }
      if (!okId(qid)) return res.status(400).json({ error: 'Bad id' });
      if (op === 'exists') {
        const rows = await sql`SELECT 1 FROM pp_tickets WHERE id = ${qid}`;
        return res.json({ exists: rows.length > 0 });
      }
      if (op === 'log') {
        const rows = await sql`SELECT id, data FROM pp_log WHERE ticket_id = ${qid} ORDER BY t`;
        return res.json(rows.map((r) => ({ ...r.data, id: r.id })));
      }
      if (op === 'shots') {
        const rows = await sql`SELECT id, data FROM pp_shots WHERE ticket_id = ${qid} ORDER BY t`;
        return res.json(rows.filter((r) => !r.data.removed).map((r) => ({ ...r.data, id: r.id })));
      }
      return res.status(404).json({ error: 'Unknown request' });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};

    if (op === 'setTeam') {
      const clean = (l) => (Array.isArray(l) ? l : []).map((x) => String(x).slice(0, 40)).filter(Boolean).slice(0, 200);
      const d = { names: clean(b.names), raisers: clean(b.raisers) };
      const old = await sql`SELECT data FROM pp_config WHERE key = 'team'`;
      const was = old[0] ? old[0].data : {};
      await sql`INSERT INTO pp_config (key, data) VALUES ('team', ${JSON.stringify(d)}::jsonb)
                ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data`;
      const diff = [];
      for (const [k, l] of [['names', 'Support team'], ['raisers', 'Raising team']]) {
        for (const n of d[k]) if (!(was[k] || []).includes(n)) diff.push('Added ' + n + ' to ' + l);
        for (const n of was[k] || []) if (!d[k].includes(n)) diff.push('Removed ' + n + ' from ' + l);
      }
      if (diff.length) await event(me, 'team', '', diff.join('\n'));
      return res.json({ ok: true });
    }
    if (op === 'join') {
      // Adds one name. Never replaces the list, so a slow page cannot wipe it.
      const n = String(b.name || '').trim().slice(0, 40);
      const key = b.which === 'raise' ? 'raisers' : 'names';
      const rows = await sql`SELECT data FROM pp_config WHERE key = 'team'`;
      const d = { names: [], raisers: [], ...(rows[0] ? rows[0].data : {}) };
      if (!n || [...d.names, ...d.raisers].some((x) => same(x, n))) return res.json({ ok: true });
      d[key] = [...d[key], n];
      await sql`INSERT INTO pp_config (key, data) VALUES ('team', ${JSON.stringify(d)}::jsonb) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data`;
      await event(me, 'team', '', 'Added ' + n + ' to ' + (key === 'raisers' ? 'Raising team' : 'Support team'));
      return res.json({ ok: true });
    }
    if (op === 'renamed') {
      const from = String(b.from || '').slice(0, 40);
      const role = b.role === 'raise' ? 'Raising team' : 'Support team';
      await event(me, 'name', '', from && !same(from, me) ? 'Changed name on this device from ' + from + ' to ' + me + ' (' + role + ')' : 'Signed in on a device as ' + role);
      return res.json({ ok: true });
    }

    if (!okId(b.id)) return res.status(400).json({ error: 'Bad id' });

    if (op === 'set') {
      const t = strip(b.t);
      if (tooBig(t, 60000)) return res.status(413).json({ error: 'Too large' });
      if (me) t.enteredBy = me;
      // Creates only. An existing complaint can never be overwritten from here.
      const made = await sql`INSERT INTO pp_tickets (id, data) VALUES (${b.id}, ${JSON.stringify(t)}::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`;
      if (!made.length) return res.status(409).json({ error: 'That ticket number is already used' });
      return res.json({ ok: true });
    }
    if (op === 'patch') {
      const f = strip(b.f);
      if (tooBig(f, 60000)) return res.status(413).json({ error: 'Too large' });
      if (Object.keys(f).some((k) => !WORKFLOW.includes(k))) return res.status(403).json({ error: 'Only the person who logged this complaint can edit it', code: 'not_owner' });
      const rows = await sql`UPDATE pp_tickets SET data = data || ${JSON.stringify(f)}::jsonb WHERE id = ${b.id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'Ticket not found' });
      return res.json({ ok: true });
    }
    if (op === 'edit') {
      const rows = await sql`SELECT data FROM pp_tickets WHERE id = ${b.id}`;
      if (!rows.length) return res.status(404).json({ error: 'Ticket not found' });
      const old = rows[0].data;
      if (old.source === 'customer' || (!same(me, old.createdBy) && !same(me, old.enteredBy))) return res.status(403).json({ error: 'Only the person who logged this complaint can edit it', code: 'not_owner' });
      const f = {};
      const lines = [];
      for (const [k, label] of Object.entries(EDITABLE)) {
        if (!b.f || typeof b.f[k] !== 'string') continue;
        const v = b.f[k].trim().slice(0, k === 'concern' ? 3000 : 80);
        const o = String(old[k] ?? '');
        if (v === o) continue;
        if (!v && !['contact', 'order'].includes(k)) return res.status(400).json({ error: label + ' cannot be empty' });
        f[k] = v;
        lines.push(label + ': ' + (o || 'empty') + ' \u2192 ' + (v || 'empty'));
      }
      if (!lines.length) return res.json({ ok: true, changed: 0 });
      if (typeof b.f.ckey === 'string') f.ckey = b.f.ckey.slice(0, 100);
      const now = Date.now();
      Object.assign(f, { updatedAt: now, editedAt: now, lastBy: me, lastRole: b.role === 'raise' ? 'raise' : 'support' });
      const n = { t: now, by: me, kind: 'edited', text: 'Edited the complaint\n' + lines.join('\n') };
      // One statement, so an edit can never be saved without its history entry.
      await sql`WITH u AS (UPDATE pp_tickets SET data = data || ${JSON.stringify(f)}::jsonb WHERE id = ${b.id} RETURNING id)
                INSERT INTO pp_log (id, ticket_id, t, data) SELECT ${randomUUID()}, u.id, ${now}::bigint, ${JSON.stringify(n)}::jsonb FROM u`;
      return res.json({ ok: true, changed: lines.length });
    }
    if (op === 'opened') {
      await event(me, 'opened', b.id, 'Opened the complaint');
      return res.json({ ok: true });
    }
    if (op === 'del' || op === 'delLog') return res.status(403).json(KEPT);
    if (op === 'addLog' || op === 'addShot') {
      const n = b.n || {};
      if (!okId(n.id)) return res.status(400).json({ error: 'Bad entry id' });
      const d = strip(n);
      if (me && !same(me, d.by)) d.via = me; // entered by one person in another person's name
      if (tooBig(d, op === 'addShot' ? 400000 : 20000)) return res.status(413).json({ error: 'Too large', code: 'quota_exceeded' });
      const t = Number(d.t) || Date.now();
      if (op === 'addLog') {
        await sql`INSERT INTO pp_log (id, ticket_id, t, data) VALUES (${n.id}, ${b.id}, ${t}, ${JSON.stringify(d)}::jsonb) ON CONFLICT (id) DO NOTHING`;
      } else {
        await sql`INSERT INTO pp_shots (id, ticket_id, t, data) VALUES (${n.id}, ${b.id}, ${t}, ${JSON.stringify(d)}::jsonb) ON CONFLICT (id) DO NOTHING`;
      }
      return res.json({ ok: true });
    }
    if (op === 'delShot') {
      // Hidden from the ticket, never erased.
      await sql`UPDATE pp_shots SET data = data || ${JSON.stringify({ removed: true, removedBy: me, removedAt: Date.now() })}::jsonb WHERE id = ${String(b.sid || '')} AND ticket_id = ${b.id}`;
      return res.json({ ok: true });
    }
    return res.status(404).json({ error: 'Unknown request' });
  } catch (e) {
    return fail(res, e);
  }
}
