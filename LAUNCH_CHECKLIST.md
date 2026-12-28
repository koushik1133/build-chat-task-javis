# Javis Launch Checklist

## Local Verification

- Run `npm run dev:clean`.
- Open `http://localhost:3001`.
- Confirm `/login` loads.
- Confirm `/chat` redirects to `/login` when signed out.
- Confirm password sign-in, sign-up, magic link, and sign-out.
- Confirm `/api/auth/session` returns `{"authenticated":false}` when signed out.
- Run `npm run typecheck`.
- Run `npm run build`.

## Supabase Auth

In Supabase Auth URL configuration:

- Local Site URL: `http://localhost:3001`
- Local Redirect URL: `http://localhost:3001/auth/callback`
- Production Site URL: your deployed domain
- Production Redirect URL: `https://your-domain.com/**` (wildcard covers `/auth/callback`)

### Confirmation & magic-link emails

Signup and magic-link emails are sent by **Supabase**, not the Javis app.

- [Supabase → Authentication → Email Templates](https://supabase.com/dashboard/project/_/auth/templates) — customize copy
- [Supabase → Authentication → SMTP Settings](https://supabase.com/dashboard/project/_/auth/smtp) — add custom SMTP (e.g. Resend) for reliable delivery
- Free tier limits auth emails to ~4/hour; check spam if nothing arrives
- To skip confirmation emails during testing: Authentication → Providers → Email → disable **Confirm email**

For Google OAuth:

- Google OAuth redirect URI must be:
  `https://<your-supabase-project-ref>.supabase.co/auth/v1/callback`
- Add Google Client ID and Client Secret in Supabase Auth Providers.

## Database

- Point `DSQL_ENDPOINT` at the database (Aurora DSQL, or plain Postgres with `DB_USER` / `DB_PASSWORD`).
- Run `npm run migrate -- --remote` (leave out `--remote` for a local database). It creates a new database and upgrades an existing one; run it before every deploy that brings new code. Without a shell, use `POST /api/admin/migrate` or `AUTO_MIGRATE=1` (see `docs/DEPLOY.md`).
- `GET /api/ready` answers 200 once the tables are there.

## Production Env Vars

The full catalogue is `src/lib/env/vars.json`. Check your values with `node scripts/check-env.mjs --file <your env file> --strict`.

Required:

- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `DSQL_ENDPOINT` (with `AWS_REGION`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` for Aurora DSQL)
- `CRON_SECRET` (16 characters or more)
- `CREDENTIAL_ENCRYPTION_KEY`: without it no payment, phone or mailbox connection can be stored. Keep a copy; changing it makes stored keys unreadable.
- `MARKETING_TRACKING_SECRET`: tracked links in marketing emails fail in production without it.
- `RESEND_API_KEY` and `RESEND_FROM`, on a domain you verified with Resend: sign-in, quote, signing and customer portal emails all need it.
- An AI key (`GROQ_API_KEY`, or another provider from the catalogue) for the AI features.

Optional:

- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`: shared texting number for workspaces that did not connect their own.
- `RATE_LIMIT_STORE=db` when more than one instance runs (always the case on Vercel).
- Payments, push, mailbox and social publishing providers: see `docs/DEPLOY.md`.
- `DYNAMODB_*` (stored chat messages and site visit counts), `PINECONE_*` (document search) and `GITHUB_TOKEN` (repository features). Set up only the ones you use; for DynamoDB follow `aws/dynamodb-setup.md`. If you set `GITHUB_TOKEN`, use one without access to private repositories.

## Background Worker

Email, texts, reminders, automations, social posts, recurring invoices, mailbox sync and agent jobs all depend on it.

Local:

- `npm run dev` starts the scheduler automatically.

Production:

- Have something call `/api/cron/agents` every minute with the header `Authorization: Bearer <CRON_SECRET>`: an external pinger, or `* * * * *` in `vercel.json` on a Pro plan. This one route runs everything.
- `/api/cron/automations` runs only the automations. Calling it too is optional and safe.
- The `vercel.json` in this repository runs once a day, which is all the Hobby plan allows. It is a safety net, not a schedule.
- `.github/workflows/cron.yml` also calls both routes, but GitHub often starts it hours late. It needs the repository secrets `APP_URL` and `CRON_SECRET`; without them its runs fail.
- Confirm under Settings, System health, that the last background run is less than two minutes old.

## Final Production Smoke Test

- Sign up with password.
- Sign out.
- Sign in with password.
- Test Google sign-in.
- Create a chat.
- Upload a file.
- Create an automation.
- Send a test email.
- Open a quote link, ask for a code and check that it arrives within a minute.
- Make a daily automation for a few minutes from now and check that it runs once.
- Create a production task.
- Generate a strategy.
- Confirm production build logs are clean.
