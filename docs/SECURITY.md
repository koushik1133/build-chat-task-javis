# Security model

This document summarises how KernelHub protects tenant data and which controls
are real versus simulated. It is the reference for reviewers and for anyone
extending the platform in Phase 3+.

## Threat model (summary)

| Threat | Primary control |
|---|---|
| Cross-tenant data access | Every data query keys on `scope.dataId` from `requireScope()`; org membership + role checked per request |
| Credential stuffing / signup abuse | Per-IP rate limits (5/hour, 20/day) on signup, login, reset; optional Turnstile on signup; generic error messages |
| Account enumeration | Signup, login and reset return identical bodies whether or not the email exists |
| XSS on app pages | CSP (report-only by default, `CSP_ENFORCE=1` to enforce), `X-Content-Type-Options`, generated-site HTML never rendered inside the app origin |
| Clickjacking | `X-Frame-Options: DENY` + `frame-ancestors 'none'` everywhere except public embed routes (`/p/*`, `/book/*`, widget script) |
| Public endpoint abuse (lead forms, widget, analytics) | Body size cap (16 KB), payload sanitiser, per-site enrichment throttle, CORS allow-list |
| Forged webhooks (payments, Twilio) | Provider signature verification (`src/lib/payments/*`, `src/lib/twilio-webhook.ts`) |
| Token leakage for public links | Only `sha256(token)` is stored (`share_tokens.token_hash`, `memberships.invite_token_hash`); raw token appears once in the response |
| Service-role key exposure | `requireScope()` never returns a Supabase client; the admin client is created lazily only in the few routes that need it |

## Authentication

* Supabase Auth via `@supabase/ssr`. Session cookies are refreshed in `src/proxy.ts`.
* API routes call `requireUser()` (validates with `auth.getUser()`, never trusts the cookie alone).
* Sign-up: `POST /api/auth/signup` → `supabase.auth.signUp` with `emailRedirectTo` → user confirms by email → `/auth/callback` exchanges the code. No admin `createUser` / auto-confirm.
* Password policy (`src/lib/auth/password-policy.ts`): minimum 10 characters, max 128, must not equal the email or its local part. Enforced server-side and mirrored in the UI.
* Login: `POST /api/auth/login` (server-side `signInWithPassword`, rate limited). Magic link and Google OAuth still go directly through the Supabase browser client.
* Password reset: `POST /api/auth/reset` — always `200 { ok: true }`.
* Optional bot check: Cloudflare Turnstile on signup when `TURNSTILE_SECRET_KEY` is set (`src/lib/auth/turnstile.ts`). Unset = skipped silently.

## Two step sign in, sessions and step up (`src/lib/security`)

* **Identity** always comes from the auth server. `session.user` is editable cookie JSON and a token is only a claim until its signature is checked, so `getServerSession()` asks the auth server (an accepted token is remembered for 30 seconds) and refuses a cookie that disagrees with its own token. Public pages depend on this: the middleware lets them through. The middleware matcher skips images only at the site root, `/brand` and `/icons`, so no page path avoids the check.
* **Second factor** is Supabase TOTP. The auth server also accepts a factor enrolled straight from a browser session, so a factor only counts once `account_factors` says this app accepted it (after a step up), and `aal2` or a fresh code only counts once `account_sessions.second_factor_at` says this app checked it. A stray factor cannot satisfy a workspace rule or a step up and cannot lock the owner out; adding an authenticator removes it (needs a real service role key when the session is not `aal2`). If the last authenticator disappears at the auth server the person is emailed. `requireUser()` and `getServerSession()` refuse an `aal1` session of an account that has a verified factor (JSON 403 `two_step_required`); the middleware redirect to `/auth/two-step` is a convenience, not the check. Factors are read from the auth server in `requireUser()`; `account_security` mirrors them for pages.
* **Recovery codes**: ten, 80 bits, stored as user-bound SHA-256, spent by a conditional UPDATE. One lets one session in for 12 hours. Guesses (authenticator, recovery, password, emailed code) share a counter that is taken before the check: 6 per 15 minutes.
* **Workspace rule** (`org_security_policies`): checked in `requireScope()` and `resolveDataId()` (403 `two_step_setup_required`, or a redirect to `/auth/two-step/setup`). An unreadable rule stops the request. Grace date at most 90 days. API keys and cron never pass through these functions.
* **Admin reset** needs the member's own request (made after the first factor, 24 hours, one workspace), an owner/admin above the member's role, a step up, and a real service role key. `requireAdminAuth()` rejects a missing or public key (503 `admin_key_unusable`) before anything changes. It is audited, emails the member and signs them out.
* **Sessions**: `account_sessions` records sign ins this app has seen (coarse device label, /24 or /48 network). Revoking one is enforced on the next request by session id; "sign out everywhere" and an admin reset also refuse every session that began earlier, seen or not (`signed_out_before`). The auth server itself is only told by "sign out everywhere". A new device (httpOnly `kh_device` cookie) sends one email. Security emails are filed under the person's own workspace.
* **Step up** (`requireStepUp`): a proof within 10 minutes for API key and SCIM token creation, bank feeds, full export, ownership transfer, security rule changes, member resets and authenticator changes. With a factor, only the factor counts. The browser helper is `fetchWithStepUp`.

## Authorization and org scoping

`src/lib/auth/scope.ts`:

* Each user gets a personal organization on first request (`ensurePersonalOrg`).
* The active org comes from the `kh_org` cookie (or an explicit `orgId`); an unknown/foreign org id silently falls back to the personal org.
* `requireScope({ area, edit })` resolves the caller's role and effective permission matrix (`DEFAULT_MATRIX` + `role_area_overrides`) and throws `ScopeError("FORBIDDEN")` → 403 when the check fails.
* `scope.dataId` is the `user_id` under which the org's rows live. Routes must use it instead of `user.id`.
* The returned `Scope` object contains only ids, role, permissions and `can()` — never a Supabase client (guarded by `src/lib/__tests__/scope.test.ts`).

## Public token endpoints

* Client portal (`/p/*`), quotes/invoices/pay pages and booking (`/book/*`) are reached through random 32-byte tokens. The database stores only the SHA-256 hash; lookups hash the presented token.
* Team invites (`/invite/<token>`) work the same way (`memberships.invite_token_hash`) and are rate limited per inviter (20/hour).
* These routes are embeddable (`frame-ancestors *`) and must never expose data beyond the single record the token references.

## Webhook verification

* Platform payments (`/api/payments/webhook/[provider]`, platform plans and AI credits only): Stripe signature (five minute tolerance, no SDK) with `STRIPE_WEBHOOK_SECRET`, Razorpay HMAC-SHA256 with `RAZORPAY_WEBHOOK_SECRET`, both compared with `timingSafeEqual` before anything is parsed.
* Workspace payments (`/api/payments/webhook/[provider]/[accountId]`): the same schemes with that account's own secret. See "Workspace payment accounts".
* Simulated provider: HMAC with `PAYMENTS_SIMULATED_SECRET`; no money moves.
* Twilio (SMS / voice / WhatsApp): request signature validated in `src/lib/twilio-webhook.ts`; `TWILIO_SKIP_SIGNATURE_VERIFICATION=true` is for local development only.
* Cron: `CRON_SECRET` bearer check.

## Workspace payment accounts

Customers pay into each workspace's own Stripe or Razorpay account (`src/lib/payments/accounts.ts`, `resolve.ts`). The platform's `STRIPE_*` and `RAZORPAY_*` keys are never used for a new customer payment.

* **Keys**: encrypted with `secure-store` and refused without `CREDENTIAL_ENCRYPTION_KEY`. Checked with read calls before they are saved. No route, export, audit entry, event or log line contains one; provider error text is redacted, and refused keys are answered with a fixed message. Disconnecting erases them.
* **Who**: owner or admin only, reading included. Connecting, replacing keys or the signing secret, choosing the account in use and disconnecting all need step up and are audited. Replacement keys have to belong to the same account.
* **Workspace of a payment**: always taken from a server side record (session scope, share token, stored row), never from the request. `payment_account_id` is stored on payments, deposits, gifts and saved methods; refunds, lookups and later charges go through that account or fail.
* **Webhooks**: a workspace knows its own signing secret, so a valid signature only proves "this workspace". An account event can therefore only reach records of that workspace: a checkout opened through another account, another workspace's invoice, deposit, gift, card setup, charge, refund or dispute is ignored (200, no change). It never reaches platform plans or AI credits. Event ids are stored as `<account id>:<event id>`, so one account cannot use up another's. Mode and account mismatches are ignored. Razorpay replay protection hashes the signed body because its event id header is not signed. The stored payload is the event type and object id only.
* **Platform route**: settles a customer checkout only when its pending row was opened on the platform account (no `payment_account_id`) and the signed metadata names the same invoice or deposit.
* **Old payments** without an account are refunded on the platform account only when the provider's own metadata names the invoice being refunded. The public API cannot record a payment under a provider's name (`stripe` becomes `external_stripe`), so a made up reference never reaches a provider.
* **Charges and refunds** have one row per key before the provider is called (`payment_charges`, `payment_refunds`). A lost answer is `unknown`: it keeps every claim, counts against nobody, blocks new payment links for that invoice, and is looked up with the provider before anything is repeated.
* **Saved cards**: a card is only stored after the provider itself says it was saved for that customer. `payment_charges.payment_ref` is blanked once a charge has an outcome.
* **Test mode**: an account in test mode lets anyone with a test card number mark an invoice as paid. The settings page and the staff screens say so.

Nothing in this module has been run against a live Stripe or Razorpay account. Requests are asserted against mocks only.

## Response headers

Defined once in `src/lib/security-headers.ts` and wired through `next.config.ts` `headers()`.

| Header | Value |
|---|---|
| `Content-Security-Policy[-Report-Only]` | `default-src 'self'`; scripts `'self' 'unsafe-inline'` (+ `'unsafe-eval'` in dev, + Turnstile origin when enabled); styles `'self' 'unsafe-inline' fonts.googleapis.com`; fonts `'self' data: fonts.gstatic.com`; images `'self' data: blob: https:`; connect `'self'` + Supabase URL (+ `ws:`/`wss:` in dev); `frame-ancestors 'none'` (or `*` on embed routes); `object-src 'none'`; `base-uri 'self'`; `form-action 'self'` |
| `X-Frame-Options` | `DENY` (omitted on `/p/*`, `/book/*`, `/api/leads/widget/*`) |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(self), microphone=(), geolocation=(self)` (all off on embed routes) |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` (production only) |

CSP ships **report-only** so a stray inline script cannot take the app down. Watch the browser console for violations, then set `CSP_ENFORCE=1`.

## CORS for public endpoints

`src/lib/cors.ts` applies to `/api/leads/[siteId]`, `/api/leads/widget/[siteId]` and `/api/analytics/[siteId]`:

1. `sites.allowed_origins` (JSON array or comma list) for the site, else
2. `PUBLIC_WIDGET_ORIGINS` env, else
3. wildcard `*` (anonymous form endpoints; an empty list must not break existing embeds).

Non-matching origins receive no `Access-Control-Allow-Origin` header, so the browser blocks the response. Preflights answer `204`.

## Rate limits

In-process fixed windows (`src/lib/request-limits.ts`). They bound a single instance and are a cost/abuse guard, not a hard security control; move to the datastore if multi-instance enforcement is required.

| Endpoint | Key | Limit |
|---|---|---|
| `POST /api/auth/signup` | IP | 5/hour, 20/day |
| `POST /api/auth/login` | IP | 5/hour, 20/day |
| `POST /api/auth/reset` | IP | 5/hour, 20/day |
| `POST /api/team/invite` | user | 20/hour |
| Lead enrichment (LLM) | site | 20/hour |
| Free event orders, attendee and transfer emails | recipient address per workspace | 6/hour |
| Free event orders | workspace | 1,000/hour |
| Attendee and transfer emails | workspace | 500/hour |
| `POST /api/dine/:org/reservations` | IP per restaurant | 20/hour (plus 6/hour per email, 120/hour per restaurant) |

Caps counted in the database (they hold across instances): free tickets per event (10 per email over several orders, 60 per network a day), unpaid shop orders per visitor (3 at once, and no more units of a product than one cart allows), upcoming online table reservations per guest (3). The visitor is stored only as a hash of the network address (`ticket_holds.client_key`, `orders.client_key`).

### Client IP and trusted proxy hops

`clientIp()` reads `X-Forwarded-For` from the right. Each trusted reverse proxy appends the address it saw, so with `TRUSTED_PROXY_HOPS=N` the client is the Nth entry from the right; entries further left are client-supplied and ignored (a spoofed leading hop cannot rotate rate-limit keys). The default is 1 on Vercel / `NODE_ENV=production` and 0 elsewhere (0 = first hop, for local dev without a proxy). Set it to the real number of proxies (for example 2 behind a CDN plus a load balancer).

### Marketing tracking links

Open/click/unsubscribe links are HMAC-signed with `MARKETING_TRACKING_SECRET` (required in production; signing throws if unset). To rotate, move the old value to `MARKETING_TRACKING_SECRET_PREVIOUS` and set a new current value; verification accepts current, previous, then the legacy `CRON_SECRET`-derived key so links already sent keep working.

## What is simulated

* Payments: a workspace without its own account uses the simulated provider where `simulatedPaymentsAllowed()` is true (not in production unless `PAYMENTS_ALLOW_SIMULATED=true`); otherwise its customers see that online payment is not available. `PAYMENTS_PROVIDER` only chooses the provider of platform plans and AI credits.
* Rate limits are per process (see above).
* CSP is report-only until `CSP_ENFORCE=1`.
* Turnstile is inactive unless both keys are set.
