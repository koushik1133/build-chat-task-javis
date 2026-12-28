# Deploying KernelHub

Three supported shapes: **Docker / Compose** (self-hosted, plain Postgres), **Vercel** (serverless, Aurora DSQL or any reachable Postgres), and **any container host** (Cloud Run, ECS, Fly) using the same image. All of them need a Supabase project for authentication.

## Database setup and upgrades on a hosted deployment

The app reads many tables (organizations, memberships, contacts, invoices, ...). A database
created by an older version will not have them, and the app now says so plainly
("The database schema is out of date", HTTP 503, code `schema_outdated`) instead of
showing "unauthorized".

### Supabase as the database (recommended)

1. Supabase > Connect > Transaction pooler: put the address (port 6543) in `DATABASE_URL`, with symbols in the password
   URL-encoded. `SUPABASE_SERVICE_ROLE_KEY` is the *secret* key, not the public one.
2. `node scripts/run-migrations.mjs --remote` creates every table and closes all of them to the public key. Run it again
   after each release that changes `aws/*.sql`. It must end with "Every table is closed to the public Supabase key".
3. `node scripts/check-database.mjs` only reads, and should report that nothing is missing.
4. Set the same values in the hosting project and redeploy. Chat messages and website visits are then stored here too, so
   no AWS settings are needed; remove `DSQL_ENDPOINT` and the `AWS_*` and `DYNAMODB_*` values once the site works.

The free plan has no automatic backups and pauses unused projects: use a paid plan before real customers depend on it.

### Aurora DSQL

Required environment variables for the database: `DSQL_ENDPOINT` (cluster endpoint),
`AWS_REGION`, and AWS credentials that can connect as `admin`
(`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`), plus `CRON_SECRET`.

Apply the schema (it is idempotent and resumable; run it again after every deploy that
adds migrations):

```bash
# check what is pending
curl -s -H "Authorization: Bearer $CRON_SECRET" https://YOUR-APP/api/admin/migrate
# apply a batch (about 40 seconds); repeat until "remaining" is 0
curl -s -X POST -H "Authorization: Bearer $CRON_SECRET" https://YOUR-APP/api/admin/migrate
```

Or set `AUTO_MIGRATE=1` in the deployment: the worker tick (`/api/cron/agents`) then applies
pending migrations itself, about 20 seconds of work per tick. Use it only when the tick runs every
few minutes. With the once-a-day cron in `vercel.json` a large upgrade would take days, and pages
that need the new tables would be down until then: call the endpoint above instead. From a machine with AWS access,
`npm run migrate -- --remote` does the same thing. The command prints the database host
first, and writes to a host that is not `localhost`/`127.0.0.1` only with `--remote`.

Both runners apply the base schema (`aws/schema.sql`: chats, tasks, sites, agents, ...) first,
then `aws/migrations.sql`. Base-schema indexes are skipped for tables that already exist, so
upgrading an existing database does not create duplicate indexes.

On a hosted database both runners add new columns without a default, leave `ASC`/`DESC` out of
indexes, skip the few old index statements that a later one replaces, and carry on after a
statement that fails. Afterwards run `node scripts/check-database.mjs` (it only reads) and see
that nothing is missing.

**Order and time.** Tables come first, then columns, then data, then indexes (unique ones before
the rest), so the app's pages work again early in the run. The database builds indexes in the
background. The runners ask for all of them without waiting and check them together at the end. A
full upgrade is about 1,500 short statements sent one after another: expect a few minutes from the
command line, or several 40-second calls, and longer when existing tables hold many rows. This has
not been timed on a live cluster. In the answer, `building` is the number of indexes that are not
finished: wait a minute and call again.

**Stopping and starting again.** A run can be interrupted at any point and repeated. Only changes
that are really there are recorded, and a connection that closes is opened again.

**When an index fails.** It is listed under `failed` with the reason, for example two rows with the
same value under a unique index. The runners never remove anything themselves: correct the data,
run `DROP INDEX <name>`, and run the upgrade again.

**After the new version is live, run the upgrade once more.** The version before it saves website
enquiries without their owner until it is replaced. Every run fills these in, also when nothing
else is pending.

### Upgrading a site that is already in use

- **Payments.** Before deploying, check whether the live site takes real payments through one
  Stripe or Razorpay account for everyone. If it does, set `CREDENTIAL_ENCRYPTION_KEY`, and have
  each business connect its own account in Settings > Payments straight after the upgrade. Keep
  the old keys and webhook in place. Saved cards have to be added again.
- **Unpaid online orders.** Orders placed before the upgrade are not cancelled for being unpaid.
  Look through them and record any that were paid outside the app.
- **Bookkeeping.** It is off after the upgrade and starts from the day it is switched on. On the
  Books page, choose the date of the earliest invoice as the start and run the backfill.
- **Assistants and automations.** Ones made before the upgrade, in a workspace with staff, keep
  running with a manager's access until they are saved again. Open and save the important ones.

## 0. Before anything: environment

```bash
cp .env.example .env.production   # or set the same keys in your host's secret store
node scripts/check-env.mjs --file .env.production --strict
```

`--strict` turns misconfigurations into failures: a `SUPABASE_SERVICE_ROLE_KEY` whose JWT role is not `service_role`, dev-only switches (`WEBHOOKS_ALLOW_INSECURE`, `TWILIO_SKIP_SIGNATURE_VERIFICATION`) left on, a `CRON_SECRET` under 16 characters, a provider selected by a flag (`PAYMENTS_PROVIDER=stripe`) without its keys. After deploy, `GET /api/health?verbose=1` with `Authorization: Bearer $CRON_SECRET` returns the same report from inside the running process.

### Supabase setup

1. Create a project. **Settings → API**: copy the project URL, the anon/publishable key and the **service_role secret** (legacy JWT with `"role":"service_role"`, or the new `sb_secret_…` key). The anon key in `SUPABASE_SERVICE_ROLE_KEY` is the most common misconfiguration — invites, SCIM provisioning and DSR exports fail with 401/403.
2. **Authentication → URL configuration**: Site URL = `NEXT_PUBLIC_APP_URL`; Redirect URLs = `https://your-domain/**` (covers `/auth/callback`).
3. **Authentication → Providers → Email**: keep *Confirm email* on in production; add custom SMTP (Authentication → SMTP) so confirmation and magic-link mail is reliable — Supabase's built-in sender is rate limited to a few messages per hour.
4. Optional OAuth (Google etc.): configure in Supabase; the redirect URI is `https://<project-ref>.supabase.co/auth/v1/callback`.
5. **SAML SSO** (Settings → SSO in the app): enable SAML in Supabase (Pro plan), add your IdP, then set `SSO_ENABLED=1` and `SSO_PROVIDER_NAME`. Verified domains (`src/lib/sso/domains.ts`) map email domains to the provider; `/api/auth/sso` starts the Supabase SAML flow. SCIM tokens are issued under Settings → SSO.

### Database: Aurora DSQL vs plain Postgres

| | Aurora DSQL | Plain Postgres 17 |
|---|---|---|
| `DSQL_ENDPOINT` | `<cluster>.dsql.<region>.on.aws` | `localhost` or `127.0.0.1` (anything else is treated as DSQL) |
| Auth | IAM (instance role or `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, `AWS_REGION`) via `@aws/aurora-dsql-node-postgres-connector` | `DB_USER`, `DB_PASSWORD`, `DB_NAME`, port 5432 |
| Migrations | `node scripts/run-migrations.mjs --remote` (admin token) | same script without `--remote`; it strips `CREATE INDEX ASYNC` |
| Backups | DSQL snapshots / AWS Backup | `scripts/backup-db.sh` (pg_dump custom format) |

The schema is DSQL-constrained (no FKs/triggers/sequences), so it runs unchanged on both. Because `src/lib/dsql.ts` only recognises `localhost`/`127.0.0.1` as the password-auth path, a Postgres on another host must be reached through a local proxy/sidecar or shared network namespace (this is what `docker-compose.yml` does). Set `RATE_LIMIT_STORE=db` whenever more than one app instance runs.

### Payments

Each workspace connects its own account under Settings, Payments (owner or admin). The deployment needs:

1. `CREDENTIAL_ENCRYPTION_KEY`: without it no key can be stored. Changing it makes stored keys unreadable; they then have to be entered again.
2. `NEXT_PUBLIC_APP_URL`: webhook and return URLs are built from it. Webhook URLs have the form `https://<app>/api/payments/webhook/<provider>/<account id>` and are shown on the page with the events to send.
3. `runPaymentsTick` on the 5 to 10 minute schedule.
4. `PAYMENTS_PROVIDER`, `STRIPE_*`, `RAZORPAY_*`: the platform's own account for platform plans and AI credits. Keep `/api/payments/webhook/<provider>` configured there. Keep the keys if earlier versions took customer payments with them: those are still refunded on that account.

Upgrading a deployment that took customer payments with the platform keys: apply `aws/phase14/payments.sql` first. Existing payments keep working. New customer payments are refused in production until a workspace connects its account.

A restricted Stripe key needs: read Balance; write Checkout Sessions, Customers, PaymentIntents, SetupIntents, Refunds; read PaymentMethods; read Account (optional, names the account and lets a disconnected account be recognised). Saved cards with Razorpay need recurring payments enabled on the account.

**Not verified live**: no request of this module has been run against a real Stripe or Razorpay account, in test or live mode. Before go-live, run with a test mode account: a payment link, a saved card, an off session charge, a card that needs confirmation (it must fail and send the link), a partial refund, a dashboard refund, a dispute, and for Razorpay a registration link, a recurring charge and a refund. Check the Razorpay request and event shapes first: recurring payments and registration links in particular.

## 1. Docker

```bash
docker build -t kernelhub \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://xyz.supabase.co \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_… \
  --build-arg NEXT_PUBLIC_APP_URL=https://app.example.com .
docker run -d --name kernelhub -p 3001:3001 --env-file .env.production kernelhub
curl -fsS localhost:3001/api/health
```

- Multi-stage `node:24-alpine`; the build stage sets `NEXT_OUTPUT=standalone` (this is the only place `output: "standalone"` is meant to be on — `next.config.ts` reads the flag). Runtime runs as the non-root `nextjs` user with a `HEALTHCHECK` on `/api/health`, `PORT=3001`.
- `NEXT_PUBLIC_*` values are inlined at build time → pass them as build args. Everything else is runtime env.
- The image also carries `scripts/`, `aws/` and `src/lib/env/vars.json`, so the same image runs migrations, the cron sidecar and `check-env`:
  `docker run --rm --env-file .env.production kernelhub node scripts/run-migrations.mjs --remote`
  (leave `--remote` out only when `DSQL_ENDPOINT` is `localhost`/`127.0.0.1`).

### Docker Compose (app + Postgres 17 + migrate + cron)

```bash
cp .env.example .env.docker          # Supabase keys, CRON_SECRET, LLM key; DB_* optional
docker compose --env-file .env.docker up --build -d
docker compose logs -f app cron
```

Services: `postgres` (volume `pgdata`, host port 5433 for psql/backups), `migrate` (one-shot `run-migrations.mjs`, app waits for it), `app`, `cron` (`scripts/cron-tick.mjs` POSTs `/api/cron/agents` every `CRON_INTERVAL_MS`, default 60 s). `app`, `migrate` and `cron` share the `postgres` network namespace so `DSQL_ENDPOINT=127.0.0.1` selects password auth; to publish the app on the host add `"3001:3001"` to the `postgres` service's `ports`, or put a reverse proxy in front.

## 2. Vercel

1. Import the repository (framework auto-detected; `vercel.json` only adds crons and function durations). Do **not** set `NEXT_OUTPUT` — standalone output is for Docker only.
2. Add every variable from `.env.example` you use (Settings → Environment Variables). `NEXT_PUBLIC_APP_URL` must be the production domain.
3. Database: Aurora DSQL with `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` (serverless functions have no instance role), or a managed Postgres fronted so that it is reachable — see the table above. Set `RATE_LIMIT_STORE=db` (functions do not share memory).
4. Cron: `vercel.json` schedules `/api/cron/agents` once a day (`0 3 * * *`) because the Hobby plan rejects anything more frequent and fails the whole build. For frequent ticks use `.github/workflows/cron.yml` (every 5 minutes, free on public repos; set repository secrets `APP_URL` and `CRON_SECRET`), an external pinger such as cron-job.org, or on a Pro plan change the schedule to `* * * * *`. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET` is set in the project. **Hobby plan runs crons at most once per day and caps functions at 60 s**; per-minute schedules need Pro. The cron route exports `maxDuration = 60`; import/PDF/export routes get 60 s via `vercel.json`.
5. Migrations are not run by Vercel: run `node scripts/run-migrations.mjs --remote` from CI or a laptop with the production `DSQL_ENDPOINT` before promoting a build that needs new tables.

## 3. Other container hosts (Cloud Run, ECS, Fly)

Use the Docker image; set `PORT` if the platform requires a different one (Cloud Run injects `PORT=8080` — the standalone server honours it). Schedule the cron externally, e.g. Cloud Scheduler → `POST https://host/api/cron/agents` with `Authorization: Bearer $CRON_SECRET` every minute (`deploy/cloud-scheduler.yaml` has the gcloud commands). `deploy/deploy.sh` is the legacy Cloud Run script and still works with the new Dockerfile.

## Cron options summary

| Host | Mechanism |
|---|---|
| Local dev | `npm run dev` (`scripts/dev.mjs`) ticks automatically; or `node scripts/cron-tick.mjs` |
| Compose | `cron` sidecar service |
| Vercel | daily `vercel.json` cron + `.github/workflows/cron.yml` every 5 min (Pro: per-minute in vercel.json) |
| Cloud Run / anything | external scheduler hitting `/api/cron/agents` with the bearer secret |

One tick drains: automations, agent jobs, notification outbox, webhook fan-out, mail sync, helpdesk SLA, quote expiry, accounting push/pull, voice calls; once an hour it also runs privacy reminders, retention and rate-limit pruning. Ticks are idempotent and safe to overlap (per-row claims), but the sidecar never overlaps on purpose.

## Backups and restore

- Plain Postgres: `npm run backup:db` → `backups/kernelhub-YYYYMMDD-HHMMSS.dump` (pg_dump custom format, prunes files older than `KEEP_DAYS`, default 30). Restore: `pg_restore -h HOST -U USER -d DB --clean --if-exists file.dump`. In Compose point it at the published port: `DSQL_ENDPOINT=127.0.0.1 PGPORT=5433 DB_USER=kernelhub …`.
- Aurora DSQL: use cluster snapshots / AWS Backup; the script refuses non-local hosts on purpose.
- Supabase holds only auth users (export from the dashboard). Uploaded files live in Supabase Storage; Pinecone vectors can be rebuilt from the `files` table by re-ingesting.

## Release checklist

1. `node scripts/check-env.mjs --file .env.production --strict`
2. `npm run migrate -- --remote` against the target database (no `--remote` for a local Postgres); check the host it prints
3. Deploy; `node scripts/smoke.mjs https://your-domain`
4. Confirm `GET /api/health?verbose=1` (bearer) has `env.ok: true` and the providers you expect are `configured`
5. Settings → System health shows a recent cron tick within two minutes
