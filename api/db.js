import { sql, init, allowed, fail } from '../lib/db.js';

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const okId = (v) => typeof v === 'string' && ID.test(v);
const strip = (o) => { const c = { ...(o || {}) }; delete c.id; return c; };
const tooBig = (o, max) => JSON.stringify(o).length > max;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowed(req)) return res.status(401).json({ error: 'Access code needed', code: 'locked' });
  try {
    await init();
    const op = String(req.query.op || '');
    const qid = String(req.query.id || '');

    if (req.method === 'GET') {
      if (op === 'ping') return res.json({ ok: true });
      if (op === 'tickets') {
        const rows = await sql`SELECT id, data FROM pp_tickets`;
        return res.json(rows.map((r) => ({ ...r.data, id: r.id })));
      }
      if (op === 'team') {
        const rows = await sql`SELECT data FROM pp_config WHERE key = 'team'`;
        const d = rows[0] ? rows[0].data : {};
        return res.json({ names: d.names || [], raisers: d.raisers || [] });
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
        return res.json(rows.map((r) => ({ ...r.data, id: r.id })));
      }
      return res.status(404).json({ error: 'Unknown request' });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};

    if (op === 'setTeam') {
      const clean = (l) => (Array.isArray(l) ? l : []).map((x) => String(x).slice(0, 40)).filter(Boolean).slice(0, 200);
      const d = { names: clean(b.names), raisers: clean(b.raisers) };
      await sql`INSERT INTO pp_config (key, data) VALUES ('team', ${JSON.stringify(d)}::jsonb)
                ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data`;
      return res.json({ ok: true });
    }

    if (!okId(b.id)) return res.status(400).json({ error: 'Bad id' });

    if (op === 'set') {
      const t = strip(b.t);
      if (tooBig(t, 60000)) return res.status(413).json({ error: 'Too large' });
      await sql`INSERT INTO pp_tickets (id, data) VALUES (${b.id}, ${JSON.stringify(t)}::jsonb)
                ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`;
      return res.json({ ok: true });
    }
    if (op === 'patch') {
      const f = strip(b.f);
      if (tooBig(f, 60000)) return res.status(413).json({ error: 'Too large' });
      const rows = await sql`UPDATE pp_tickets SET data = data || ${JSON.stringify(f)}::jsonb WHERE id = ${b.id} RETURNING id`;
      if (!rows.length) return res.status(404).json({ error: 'Ticket not found' });
      return res.json({ ok: true });
    }
    if (op === 'del') {
      const shots = await sql`SELECT data FROM pp_shots WHERE ticket_id = ${b.id}`;
      for (const s of shots) if (s.data && s.data.asset) await sql`DELETE FROM pp_images WHERE id = ${s.data.asset}`;
      await sql`DELETE FROM pp_log WHERE ticket_id = ${b.id}`;
      await sql`DELETE FROM pp_shots WHERE ticket_id = ${b.id}`;
      await sql`DELETE FROM pp_tickets WHERE id = ${b.id}`;
      return res.json({ ok: true });
    }
    if (op === 'addLog' || op === 'addShot') {
      const n = b.n || {};
      if (!okId(n.id)) return res.status(400).json({ error: 'Bad entry id' });
      const d = strip(n);
      if (tooBig(d, op === 'addShot' ? 400000 : 20000)) return res.status(413).json({ error: 'Too large', code: 'quota_exceeded' });
      const t = Number(d.t) || Date.now();
      if (op === 'addLog') {
        await sql`INSERT INTO pp_log (id, ticket_id, t, data) VALUES (${n.id}, ${b.id}, ${t}, ${JSON.stringify(d)}::jsonb) ON CONFLICT (id) DO NOTHING`;
      } else {
        await sql`INSERT INTO pp_shots (id, ticket_id, t, data) VALUES (${n.id}, ${b.id}, ${t}, ${JSON.stringify(d)}::jsonb) ON CONFLICT (id) DO NOTHING`;
      }
      return res.json({ ok: true });
    }
    if (op === 'delLog') {
      await sql`DELETE FROM pp_log WHERE id = ${String(b.lid || '')} AND ticket_id = ${b.id}`;
      return res.json({ ok: true });
    }
    if (op === 'delShot') {
      await sql`DELETE FROM pp_shots WHERE id = ${String(b.sid || '')} AND ticket_id = ${b.id}`;
      return res.json({ ok: true });
    }
    return res.status(404).json({ error: 'Unknown request' });
  } catch (e) {
    return fail(res, e);
  }
}
