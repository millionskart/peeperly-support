# Peeperly Support Desk

"No customer left on read." A shared complaint tracker for the Peeperly raising team and support team.

## Stack (all free)
- `index.html`: the whole app, one page
- `api/db.js`: tickets, history, screenshots list, team list
- `api/img.js`: screenshot upload and serving
- Database: Neon Postgres, added from Vercel's Storage tab. Tables are created automatically on first load.

## Deploy
1. Vercel → Add New → Project → import `millionskart/peeperly-support` → Deploy (no build settings needed).
2. Project → Storage → Create Database → Neon (free, Singapore) → connect to this project. This adds `DATABASE_URL`.
3. Access code is set in `lib/db.js` (DEFAULT_CODE). To change it without editing code, add `ACCESS_CODE` in Vercel Environment Variables; that overrides the default.
4. Redeploy so the new variables load.
5. Settings → Domains → add `support.millionskart.com`, then in GoDaddy add a CNAME `support` → `cname.vercel-dns.com`.

## How data flows
- Every screen refreshes every 4 seconds, so both teams see new complaints, updates and resolutions without reloading.
- Screenshots are resized to 1600px JPG before upload (Neon free plan has 0.5 GB).
- If the database is not connected, the page says so and saves only in that browser.
