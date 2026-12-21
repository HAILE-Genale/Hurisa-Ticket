# HURISA TICKET

Mobile-first lottery reservations for Ethiopia, with English UI, ETB pricing, private customer lookup, organizer payment review, and a private Telegram channel record for every reservation.

The customer and organizer interfaces support English, Afaan Oromo, and Amharic. The first visit uses the browser language when supported; the selector stores the choice in local storage. Resource files are under `locales/`, and locale tests check translation-key and interpolation parity.

## Architecture and consistency

- `App.jsx` is the customer and organizer interface. It polls public ticket state every 15 seconds, uses an idempotency key when submitting a reservation, and never confirms payment from customer actions.
- `worker/api.js` validates requests, guards ticket claims, handles private organizer operations, expires holds, and serves the Telegram webhook.
- `worker/telegram.js` formats private reservation messages, escapes customer-supplied text, and controls Telegram inline buttons.
- The private Telegram channel contains one structured message per reservation. It includes the customer details, round, ticket numbers, amount, payment-proof status, reservation status, and organizer buttons. Customer phone numbers and proofs must never be placed in a public channel.
- Cloudflare D1 is retained as the smallest practical coordination/index layer: round inventory, the conditional ticket-claim lock, idempotency key, Telegram chat/message ID mapping, and a retryable Telegram sync marker. D1 also holds payment proof images so they remain accessible only through organizer-authenticated routes. Telegram has no message-history search, uniqueness constraints, or multi-ticket transactions, so it cannot safely replace this durable index. Organizer decisions are applied through Telegram callbacks or the authenticated organizer desk, then reflected in the message and the D1 availability projection.
- Conditional ticket updates prevent two requests from claiming the same number. Multi-ticket reservations release any partial claims if one number is no longer available. D1 batches status, ticket, and payment updates. Duplicate requests reuse the same reservation; repeated organizer actions are idempotent.
- A five-minute Worker cron expires holds and retries messages marked out of sync. Telegram and D1 cannot share a transaction: a rare process failure after Telegram accepts `sendMessage` but before D1 stores the returned message ID can leave an orphan Telegram post. Telegram does not offer a send idempotency key or arbitrary message lookup to close this gap. D1 idempotency still prevents a duplicate ticket reservation; inspect the private channel if this rare delivery boundary is encountered.
- New reservations fail closed with HTTP 503 when Telegram cannot be configured or cannot accept the reservation record. A screenshot only updates the proof indicator. Only an authorized organizer's explicit confirmation marks tickets taken. Rejection, expiry, or release makes tickets available again.

## Local setup

Requirements: Node.js 20+ and npm.

1. Install dependencies and apply the schema:

	```powershell
	npm install
	npm run db:migrate:local
	```

2. Copy `.env.example` values into the ignored `.dev.vars` file for the Worker. Set a real bot token, private channel ID, bot username, a random webhook secret, comma-separated Telegram organizer user IDs, a long random admin salt, payment instructions, and the local public origin. Never put bot or webhook credentials in Vite variables.
3. Create an organizer account in local D1. Hash `salt:password` with SHA-256, using the same salt as `ADMIN_PASSWORD_SALT`, then insert the digest:

	```sql
	INSERT INTO admins(id, username, password_hash)
	VALUES ('admin-1', 'admin', '<sha256-of-salt-colon-password>');
	```

4. Start the API and frontend in separate terminals:

	```powershell
	npm run dev:worker
	npm run dev
	```

	Open the Vite URL printed by the second command. Vite proxies `/api` to the local Worker on port 8787.

## Telegram configuration

1. Create a bot with [@BotFather](https://t.me/BotFather) and keep its token server-side.
2. Create a **private** channel for reservation records. Add the bot as an administrator with permission to post and edit messages. Configure its channel ID as `TELEGRAM_CHANNEL_ID` (typically a negative ID beginning `-100`). Set `TELEGRAM_BOT_USERNAME` to the bot username (without `@`) to show customers a deep link for optional status notifications.
3. Collect the numeric Telegram user IDs for trusted organizers and set `TELEGRAM_ORGANIZER_IDS` as a comma-separated list. Channel membership alone does not authorize callback actions.
4. Deploy the Worker, then set its HTTPS webhook. Use a high-entropy secret matching `TELEGRAM_WEBHOOK_SECRET`:

	```powershell
	curl.exe --request POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" --data-urlencode "url=https://<WORKER_HOST>/api/telegram/webhook" --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
	```

	Telegram sends the secret in `X-Telegram-Bot-Api-Secret-Token`; the Worker rejects webhook calls without it. Callback messages are additionally checked against the configured private channel, organizer IDs, and indexed Telegram message ID.

Organizer buttons appear only where appropriate: confirm payment appears after proof upload, reject appears while pending, and release appears after confirmation. The organizer desk uses the same server-side transition rules.

## Cloudflare deployment

1. Authenticate and create a D1 database:

	```powershell
	npx wrangler login
	npx wrangler d1 create hurisa-ticket
	```

2. Put the created database ID in `wrangler.toml`, set `PUBLIC_ORIGIN` to the exact public site origin, and apply migrations:

	```powershell
	npm run db:migrate:remote
	```

3. Set server-only values as Worker secrets (do not add them to `[vars]` or Vite build variables):

	```powershell
	npx wrangler secret put TELEGRAM_BOT_TOKEN
	npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
	npx wrangler secret put ADMIN_PASSWORD_SALT
	npx wrangler secret put PAYMENT_INSTRUCTIONS
	```

	Set `TELEGRAM_CHANNEL_ID`, `TELEGRAM_BOT_USERNAME`, and `TELEGRAM_ORGANIZER_IDS` as Worker variables in `wrangler.toml` or the Cloudflare dashboard. Deploy with `npm run deploy:worker`.
4. Build and deploy the frontend `dist/` directory to Cloudflare Pages. If Pages and Worker use different origins, define `VITE_API_URL` as a Pages build variable and set Worker `PUBLIC_ORIGIN` to the Pages origin.
5. Register the webhook using the deployed Worker HTTPS URL and the same webhook secret using the command above. Create the initial admin row in the remote D1 database.

## Environment variables

- `TELEGRAM_BOT_TOKEN`: BotFather token; server-only secret.
- `TELEGRAM_CHANNEL_ID`: ID of the private reservation channel.
- `TELEGRAM_BOT_USERNAME`: optional bot username used in the customer status-update deep link.
- `TELEGRAM_WEBHOOK_SECRET`: random value used to verify Telegram webhook requests.
- `TELEGRAM_ORGANIZER_IDS`: comma-separated numeric Telegram user IDs allowed to press organizer buttons.
- `ADMIN_PASSWORD_SALT`: salt used to verify the organizer password hash.
- `PAYMENT_INSTRUCTIONS`: customer-facing payment guidance.
- `PUBLIC_ORIGIN`: exact frontend origin allowed by Worker CORS.
- `VITE_API_URL`: optional frontend API origin, only when not using the same-origin/Vite proxy setup.

## Testing

```powershell
npm test
npm run build
node --check worker/api.js
```

Unit tests cover Telegram message escaping, private reservation fields, proof-gated confirmation controls, release controls, and terminal statuses. The full live Telegram confirmation/rejection flow requires a configured bot, private channel, webhook, and Cloudflare environment; those external credentials are intentionally not included here.

## Existing features

Lottery rounds, ticket selection/search, 24-hour reservations, status lookup, payment proof upload/review, organizer assignment, reservation history, winner announcements, CSV export, and print/PDF reports remain in place. Proof images are limited to JPEG, PNG, or WebP up to 1.5 MB and are only served to authenticated organizers. No payment gateway is integrated; the organizer verifies payment manually.

Basic authentication is retained for the organizer desk as an MVP. Before broad production use, put those routes behind Cloudflare Access or replace Basic auth with short-lived sessions, and configure a production rate-limit binding.
