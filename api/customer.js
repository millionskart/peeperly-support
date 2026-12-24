import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql, init, fail, ipOf } from '../lib/db.js';

// Public: customers send a concern from /raise without the team access code.
// This file can only add. It never returns, changes or removes anything already on the desk.

const TYPES = ['Not delivered / late', 'Damaged', 'Wrong item', 'Return / exchange', 'Refund', 'Payment / COD', 'Product question', 'Other'];
const REFC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const HOUR = 3600e3;
const MAX_PHOTOS = 3;
const MB = 1024 * 1024;

const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const phoneOf = (v) => {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('0')) d = d.replace(/^0+/, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
};

// Complaint numbers carry the Indian date, like the ones the desk makes: PP-2412-AB3D
function newRef(now) {
  const d = new Date(now + 5.5 * HOUR);
  const two = (n) => String(n).padStart(2, '0');
  return 'PP-' + two(d.getUTCDate()) + two(d.getUTCMonth() + 1) + '-' + Array.from({ length: 4 }, () => REFC[randomInt(REFC.length)]).join('');
}

// Counts tries in a window. Only a hash is stored, never the address or number itself.
async function under(kind, value, limit, ms, now) {
  const k = kind + ':' + createHash('sha256').update('pp|' + value).digest('hex').slice(0, 32);
  const old = now - ms;
  const r = await sql`INSERT INTO pp_limits (k, t, n) VALUES (${k}, ${now}, 1)
    ON CONFLICT (k) DO UPDATE SET
      n = CASE WHEN pp_limits.t < ${old}::bigint THEN 1 ELSE pp_limits.n + 1 END,
      t = CASE WHEN pp_limits.t < ${old}::bigint THEN ${now}::bigint ELSE pp_limits.t END
    RETURNING n`;
  return Number(r[0].n) <= limit;
}

// The free database is 0.5 GB and the whole desk lives in it, so photos stop well before it is full. The complaint itself is always saved.
async function roomForPhotos(now) {
  const r = await sql`SELECT pg_database_size(current_database())::bigint AS total,
    (SELECT COALESCE(SUM((data->>'size')::bigint), 0) FROM pp_shots WHERE t > ${now - 24 * HOUR}::bigint AND data->>'from' = 'customer')::bigint AS day`;
  return Number(r[0].total) < 400 * MB && Number(r[0].day) < 60 * MB;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const name = line(b.name, 60);
    const phone = phoneOf(b.phone);
    const order = line(b.order, 30).toUpperCase();
    const type = TYPES.includes(b.type) ? b.type : 'Other';
    const concern = String(b.concern ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 3000);

    const errors = {};
    if (name.length < 2) errors.name = 'Enter your name';
    if (!phone) errors.phone = 'Enter a 10-digit mobile number';
    if (order.length < 3 || !/\d/.test(order)) errors.order = 'Enter your order ID, like PE-123456';
    if (concern.length < 5) errors.concern = 'Tell us what went wrong';
    if (Object.keys(errors).length) return res.status(400).json({ error: 'Please check the form', code: 'invalid', errors });

    // A hidden box people never see. Only bots fill it.
    if (b.website) return res.json({ id: newRef(Date.now()), photos: 0 });

    await init();
    const now = Date.now();

    // Same person, same words, within 10 minutes: a double tap or a retry on weak internet.
    const twin = await sql`SELECT id, data->>'shotCount' AS n FROM pp_tickets WHERE data->>'source' = 'customer' AND data->>'hidden' IS NULL AND data->>'contact' = ${phone}
      AND data->>'concern' = ${concern} AND (data->>'createdAt')::numeric > ${now - 600e3}::numeric LIMIT 1`;
    if (twin.length) return res.json({ id: twin[0].id, photos: Number(twin[0].n) || 0, repeat: true });

    if (!(await under('phone', phone, 8, 24 * HOUR, now)))
      return res.status(429).json({ error: 'We already have several concerns from this number today. Our team will contact you about them.', code: 'slow' });
    if (!(await under('ip', ipOf(req), 30, HOUR, now)) || !(await under('all', 'all', 400, HOUR, now)))
      return res.status(429).json({ error: 'Too many concerns are coming in right now. Please try again in a while.', code: 'slow' });

    const t = {
      name, channel: 'Customer form', contact: phone, ckey: 'p:' + phone, order, brand: 'Peeperly', type, priority: 'normal', concern,
      status: 'open', assignee: '', followUp: '', createdAt: now, updatedAt: now, createdBy: 'Customer', source: 'customer',
      lastNote: '', resolution: '', resolvedAt: 0, shotCount: 0
    };
    const n = { t: now, by: 'Customer', kind: 'created', text: 'Sent by the customer from the complaint form' };

    let id = '';
    for (let i = 0; i < 6 && !id; i++) {
      const ref = newRef(now);
      // One statement, so a complaint is never saved without its first history entry.
      const made = await sql`WITH k AS (INSERT INTO pp_tickets (id, data) VALUES (${ref}, ${JSON.stringify(t)}::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id)
        INSERT INTO pp_log (id, ticket_id, t, data) SELECT ${randomUUID()}::text, k.id, ${now}::bigint, ${JSON.stringify(n)}::jsonb FROM k RETURNING ticket_id`;
      if (made.length) id = ref;
    }
    if (!id) throw new Error('Could not create a complaint number');

    // The complaint is safe from here on. A photo that fails must not make the customer send it all again.
    let photos = 0;
    try {
      const list = (Array.isArray(b.photos) ? b.photos : []).slice(0, MAX_PHOTOS).map((p) => /^data:image\/jpeg;base64,(\/9j\/[A-Za-z0-9+/=]+)$/.exec(String(p || ''))).filter((m) => m && m[1].length < 1.4 * MB);
      if (list.length && (await roomForPhotos(now))) {
        for (const m of list) {
          const img = randomBytes(18).toString('base64url');
          const s = { t: now + photos, by: name, from: 'customer', url: '/api/img?id=' + img, asset: img, size: m[1].length };
          await sql`WITH i AS (INSERT INTO pp_images (id, mime, b64, created) VALUES (${img}, 'image/jpeg', ${m[1]}, ${now}) RETURNING id)
            INSERT INTO pp_shots (id, ticket_id, t, data) SELECT ${randomUUID()}::text, ${id}::text, ${now + photos}::bigint, ${JSON.stringify(s)}::jsonb FROM i`;
          photos++;
        }
      }
      if (photos) await sql`UPDATE pp_tickets SET data = data || ${JSON.stringify({ shotCount: photos })}::jsonb WHERE id = ${id}`;
    } catch (e) { console.error(e); }

    return res.json({ id, photos });
  } catch (e) {
    return fail(res, e);
  }
}
