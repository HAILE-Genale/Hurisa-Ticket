# HURISA TICKET

A mobile-first lottery reservation app for Ethiopia. The public React/Vite site reads ticket state and submits reservations to a Cloudflare Worker backed by D1. Customer records are only returned through authenticated organizer endpoints; public reference lookup returns status and ticket numbers only.

## Local development

Requirements: Node.js 20+ and npm.

1. Install packages with `npm install`.
2. Apply the local database schema with `npm run db:migrate:local`.
3. Start the API and local D1 with `npm run dev:worker` in one terminal.
4. Start the site with `npm run dev` in another terminal. Vite proxies `/api` to the Worker on port 8787.

Create a local admin account before signing in. Generate a random salt and the SHA-256 digest of `salt:password`, then insert a record into the local D1 database:

```sql
INSERT INTO admins(id, username, password_hash)
VALUES ('admin-1', 'admin', '<sha256-of-salt-colon-password>');
```

The `ADMIN_PASSWORD_SALT` secret must match the salt used for the digest. For local Wrangler use, set it in `.dev.vars` (do not commit that file):

```text
ADMIN_PASSWORD_SALT=your-long-random-salt
PAYMENT_INSTRUCTIONS=Your business payment instructions
```

## Cloudflare deployment

1. Run `npx wrangler login` and create a D1 database with `npx wrangler d1 create hurisa-ticket`.
2. Replace the placeholder `database_id` in `wrangler.toml` with the created database ID.
3. Apply the schema using `npm run db:migrate:remote`.
4. Set secrets using `npx wrangler secret put ADMIN_PASSWORD_SALT`, `npx wrangler secret put TELEGRAM_BOT_TOKEN`, `npx wrangler secret put TELEGRAM_CHANNEL_ID`, and `npx wrangler secret put TELEGRAM_ADMIN_CHAT_ID`. Never put secrets in Vite environment variables or commit them.
5. Set `PUBLIC_ORIGIN` in `wrangler.toml` to the exact public site origin. Configure `PAYMENT_INSTRUCTIONS` as a Worker secret or variable.
6. Deploy the API with `npm run deploy:worker`.
7. Deploy the Vite `dist/` output to Cloudflare Pages. For separate Pages and Worker origins, set the Pages build variable `VITE_API_URL` to the Worker origin. The Worker CORS origin must match the Pages origin.

Use a unique administrator password and random salt. Basic authentication is suitable only as an MVP; put the admin API behind Cloudflare Access or replace it with a short-lived session flow before broad production use. Configure a real rate-limit binding for production; the Worker uses it when an `RATE` KV binding is present. D1 remains the source of truth.

## Features

- Public round details and live availability for all configured ticket numbers.
- Ticket search and multi-ticket reservations (up to 10) with a 24-hour hold.
- Private reservation references and public status lookup without customer details.
- Required JPG, PNG, or WebP payment screenshot upload (up to 1.5 MB), stored privately in D1 and visible only to authenticated organizers.
- Organizer sign-in, ticket assignment, reservation search, proof review, manual payment confirmation/rejection, and round management. Payment confirmation is blocked until screenshot proof is uploaded.
- Prize details, winner announcement for a paid ticket after the round closes, Telegram notifications, CSV export, and print-to-PDF reports.

Ticket and reservation records can be saved as PDF using the organizer's **Print / Save PDF** action and the browser's print dialog. No payment gateway is integrated; customers upload a payment screenshot and the organizer verifies it manually before confirming payment.

## Validation

Run `npm run build` for the frontend production build. Run `node --check worker/api.js` for a Worker syntax check. Cloudflare deployment, Telegram delivery, and the live D1 workflows require Cloudflare account credentials and configured bindings.
