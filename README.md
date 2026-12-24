# Peeperly Support Desk

"No customer left on read." A shared complaint tracker for the Peeperly raising team and support team.

## Stack (all free)
- `index.html`: first window (customer or team) and the team desk
- `raise.html`: customer complaint form, served at `/raise`
- `api/customer.js`: public endpoint for that form. It can only add a complaint, never read or change one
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
- Every open screen asks for changes every 6 seconds and receives only the complaints that changed. Left alone it slows to 20, then 60 seconds, and rests after 30 minutes until someone touches the page. This keeps a full team inside the free Neon and Vercel limits.
- Functions run in Singapore (`vercel.json`), next to the database.
- Screenshots are resized to 1600px JPG before upload (Neon free plan has 0.5 GB).
- If the server or database cannot be reached, the page says so and keeps trying. Nothing is saved privately in one browser.

## Rules
- First window on every new visit: Customer goes to `/raise`, Team enters the access code. Use `/raise` as the direct customer link.
- On the customer form, name, mobile number, order ID and concern are mandatory. Issue type and photos are optional.
- Customers are told: a call or message within 24 to 48 hours.
- Every complaint must be assigned within 24 hours of being logged. After that it turns red, shows in "Not assigned in 24h" and raises an alert on top of the page.
- Red = open, orange = working (hollow orange = waiting for customer), green = resolved.
- Resolved complaints leave the main page and stay in the Resolved tab.
- Agent report: handled = assigned to or resolved by that person. Resolving time = logged to resolved.
- Customer form limits: 8 a day per number, 30 an hour per connection, 3 photos. Photos stop being accepted when the free database nears its limit; complaints are still saved.
- Nothing is ever deleted. There is no delete button and the server has no delete query. A removed screenshot is only hidden.
- Everyone sees every complaint. Filters reset to "Everyone" on each visit.
- Only the person who logged a complaint can edit its details (checked on the server). Status, assignee, priority and updates work as before.
- Activity log: visible to first names listed in `ADMINS` in `lib/db.js` (and `isAdmin` in `index.html`). Shows who opened, logged, edited, updated and resolved what.
- Names are picked, not password protected. Name changes on a device are logged.
