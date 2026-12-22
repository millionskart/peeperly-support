import { randomBytes } from 'node:crypto';
import { sql, init, allowed, fail } from '../lib/db.js';

const ID = /^[A-Za-z0-9_-]{20,40}$/;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export default async function handler(req, res) {
  try {
    await init();

    // Images load in <img> tags, so reading needs only the long random id.
    if (req.method === 'GET') {
      const id = String(req.query.id || '');
      if (!ID.test(id)) return res.status(400).end();
      const rows = await sql`SELECT mime, b64 FROM pp_images WHERE id = ${id}`;
      if (!rows.length) return res.status(404).end();
      res.setHeader('Content-Type', rows[0].mime);
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      return res.end(Buffer.from(rows[0].b64, 'base64'));
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (!allowed(req)) return res.status(401).json({ error: 'Access code needed', code: 'locked' });
    const b = req.body || {};

    // Screenshots are kept for good. Pages opened before this change may still ask, so answer without deleting.
    if (req.query.op === 'del') return res.json({ ok: true, kept: true });

    const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data || ''));
    if (!m || !TYPES.includes(m[1])) return res.status(415).json({ error: 'Only JPG, PNG or WebP images are allowed', code: 'unsupported_type' });
    if (m[2].length > 3_000_000) return res.status(413).json({ error: 'Image too large', code: 'quota_exceeded' });
    const id = randomBytes(18).toString('base64url');
    await sql`INSERT INTO pp_images (id, mime, b64, created) VALUES (${id}, ${m[1]}, ${m[2]}, ${Date.now()})`;
    return res.json({ id });
  } catch (e) {
    return fail(res, e);
  }
}
