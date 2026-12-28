# CMT Brevo email and OTP setup

CMT uses Brevo's transactional SMTP API from Firebase Cloud Functions. The browser only calls trusted Firebase callable functions; it never receives the Brevo API key, OTP pepper, or a service-account credential.

## 1. Configure backend values

### Fastest path: setup script

After §1a — you have the Brevo API key and a Brevo-verified sender — run from the repository root (requires the Firebase CLI and `firebase login`):

```bash
./scripts/setup-brevo.sh            # interactive; secret entry is hidden
./scripts/setup-brevo.sh --dry-run  # preview masked values, changes nothing
./scripts/setup-brevo.sh --check       # verify sender vars (+ secret names if logged in)
```

Non-interactive equivalent:

```bash
BREVO_API_KEY='paste-key-here' BREVO_SENDER_EMAIL='notifications@your-domain.tld' ./scripts/setup-brevo.sh --yes
```

The script inserts `BREVO_API_KEY` and a freshly generated `CMT_OTP_PEPPER` into Firebase Secret Manager for project `cmt-97eeb` (override with `FIREBASE_PROJECT=...`), writes only the non-secret sender email/name into the git-ignored `functions/.env`, and prints the deploy + test steps. It never prints secret values.

Pepper only: `./scripts/setup-brevo.sh --pepper-only` generates and sets just `CMT_OTP_PEPPER` (no Brevo key or sender prompts). Replacing the pepper invalidates outstanding OTP codes (5-minute expiry), so users simply request new ones after rotation. Deploy Functions afterwards so they pick up the new secret version. The manual equivalent follows below.

> **Do not add Brevo variables to Vercel.** Values entered only on Vercel are invisible to Cloud Functions (the two hosts share no environment), so a deployment configured solely there still reports "not configured" — mirror the *same* three values into Firebase Secret Manager / `functions/.env` and redeploy Functions (see §1). No new Brevo values are needed, only the correct location. CMT on Vercel is a static Vite build that only reads `VITE_*` variables, and anything `VITE_`-prefixed is baked into the public JavaScript bundle. `BREVO_API_KEY`, `CMT_OTP_PEPPER`, and `BREVO_SENDER_*` belong to the Firebase Functions environment/secrets only (see also the Vercel table in README).

### 1a. Brevo account, API key, and sender (Brevo dashboard)

1. Create or sign in to the CMT Brevo account at brevo.com and complete account verification.
2. Go to **Settings → SMTP & API → API Keys** and generate a key named e.g. `CMT transactional email`. Restrict it to transactional email sending if Brevo offers scoped keys. Copy it once — Brevo does not show it again. This is the `BREVO_API_KEY` secret below; never commit it or paste it into chat or Vercel.
3. Go to **Settings → Senders, Domains, IPs**. Add the sending domain you own (preferred, e.g. `notifications@yourdomain.tld` — the exact domain is your choice) and complete the authentication in §2 until Brevo shows it verified. A single verified sender address also works for testing, but domain authentication (SPF/DKIM/DMARC) is required for reliable production delivery.
4. Note the exact sender email and display name Brevo accepts — they become `BREVO_SENDER_EMAIL` / `BREVO_SENDER_NAME` below.

Use the supplied Firebase project `cmt-97eeb`. For production, store the two secrets in Firebase Secret Manager (do not put them in `src`, Vercel, Git, or chat):

```bash
firebase functions:secrets:set BREVO_API_KEY
firebase functions:secrets:set CMT_OTP_PEPPER
```

Create a long random OTP pepper with a local secret generator, for example `openssl rand -hex 32`, when setting `CMT_OTP_PEPPER`. Changing the pepper invalidates outstanding OTP hashes; plan a resend during rotation.

Configure the sender as backend environment/parameters, never as `VITE_*` values:

```dotenv
BREVO_SENDER_EMAIL=notifications@your-own-sending-domain.example
BREVO_SENDER_NAME=CMT — Chama Mobility Transport
```

Copy `functions/.env.example` to the git-ignored `functions/.env` and fill in the sender email/name. At deploy time Firebase reads that file and bakes the (non-secret) sender parameters into the deployed function configuration; keep the real API key and pepper only in Secret Manager as above and never commit `functions/.env`. The sender address must belong to a domain you own and authenticate in Brevo. With no sender set, deploys still succeed but sends fail with a clear "Brevo is not configured" error in the Functions logs.

No Brevo value is required by the React build. Firebase Authentication and Firestore remain the account and verification-status systems; Cloudinary remains the only media store.

## 2. Authenticate the sending domain

A free Gmail/Yahoo address cannot be authenticated as a professional CMT sender. Add the actual sending domain to Brevo under **Settings → Senders, Domains, IPs → Domains**, then choose automatic authentication when available. If your DNS provider does not support that flow, copy the exact records shown by Brevo into your domain provider.

The required authentication categories are:

| Authentication | DNS action |
| --- | --- |
| Brevo ownership code | Add the Brevo-provided TXT record at the domain/root name shown by Brevo. |
| DKIM | Add the one TXT record or two CNAME records shown by Brevo. Use the provider-issued selector and value; do not invent a DKIM key. |
| SPF | Keep exactly one SPF policy for the sending domain and merge Brevo authorization with any existing email providers. |
| DMARC | Add or merge one TXT record at `_dmarc`; start with monitoring and strengthen only after authentication passes. |

For a domain without an existing SPF policy, Brevo's shared-sending SPF mechanism is commonly represented as:

```text
v=spf1 include:spf.brevo.com ~all
```

This is only a starting point, not an instruction to overwrite an existing policy. If the domain already sends through Google Workspace, another mail provider, or a dedicated IP/branded subdomain, merge the appropriate mechanisms and follow the exact branded/return-path records shown in Brevo. A domain can have only one SPF record.

For an initial DMARC monitoring policy, Brevo documents:

```text
v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com
```

If a DMARC record already exists, merge the `rua` reporting addresses into that single record rather than creating duplicates. After consistent SPF/DKIM/DMARC alignment, move to `p=quarantine` and then `p=reject` according to your operational risk policy.

Brevo may take up to 48 hours for DNS changes to propagate. Use Brevo's authentication status and DNS tools to verify; do not mark the setup complete merely because records were entered.

Official provider guidance: [Authenticate your domain with Brevo](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC) and [Merge multiple SPF records](https://help.brevo.com/hc/en-us/articles/4414335084434-Merge-multiple-SPF-records).

**Current status:** the sending code, secret wiring, branded templates, delivery logging, OTP flows, and an admin-only test-email function (`testBrevoEmail`, with a one-click button on the Admin dashboard) are implemented and unit-tested with mocked providers. What remains is account-side provisioning that only the CMT owner can do: create/verify the Brevo account and sender domain, add the DNS records Brevo shows you, set the two Firebase secrets and the sender parameters, deploy the Functions, and send the test email. No real Brevo message has been sent yet and no DNS has been changed by this codebase.

### Vercel-hosted fallback endpoint (`api/email-otp.js`)

The site also ships a same-host serverless endpoint that sends the email-verification code using the **same three Brevo values when they are configured on Vercel** (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, server-only, no public prefix), plus `CMT_OTP_PEPPER` if set. The browser calls the Firebase callable first and automatically falls back to this endpoint only when the Firebase backend reports it is not configured/unavailable — so a deployment whose Brevo values exist on Vercel verifies email with no additional setup, while the Firebase path (identical OTP security contract: hashed, 5-minute, single-use, attempt-limited, email-bound) takes over once Functions secrets are deployed. If a Firebase-admin service-account credential is also present on Vercel (`FIREBASE_SERVICE_ACCOUNT_JSON` or aliases), the endpoint stores codes in the same `email_otps` documents and marks `users/{uid}` verified in Firestore; otherwise codes travel in a short-lived HMAC-signed token and verification is confirmed for the session, with Firestore persistence completed by the Firebase path once deployed. Visit `https://<deployment>/api/email-otp` for a presence-only configuration report (never values).

## 3. Deploy and verify

1. Set the non-secret sender parameters in `functions/.env` (`BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`) and deploy with `firebase deploy --only functions` (add `--only firestore:rules` if rules changed). The `email_otps` and `email_deliveries` collections are server-only for writes; users can read only their own delivery records and administrators can audit them.
2. As an active admin, open the deployed CMT Admin dashboard → Security → **Send Brevo test email to me** (calls the admin-only `testBrevoEmail` function). If Brevo is not configured yet it now fails with a specific message (missing key/sender, rejected credentials, unverified sender, or provider unavailable); the full detail is in the Functions logs.
3. Confirm the message uses the CMT navy/orange HTML template and a readable text alternative. The six-digit code must appear only in the message body, never in the subject.
4. Check Brevo's message logs and Firestore `email_deliveries`: `pending → sent`, or `failed` with a sanitized error. Temporary provider/transport failures are retried a bounded number of times; permanent errors are not repeatedly sent.
5. Test registration, email verification, password reset, and optional email-code sign-in. A code expires after 5 minutes, has a 60-second resend cooldown, is limited to three sends per hour and five validation attempts, and is consumed after successful validation.
6. Confirm Firestore `users/{uid}.emailVerified` remains false until the trusted `verifyEmailOtp` function validates the code. Legacy Firebase Auth email-link verification flags are not treated as CMT verification.
7. Exercise booking creation, driver assignment, trip/delivery completion, receipts, manual-payment review/status, driver application decisions, and administrator support alerts. Email failure is logged and must not roll back or block the underlying Firebase workflow.

### Troubleshooting: a bare "INTERNAL" error on email verification

The Brevo endpoint (`https://api.brevo.com/v3/smtp/email`), the `api-key`
header and the payload shape in `functions/emailService.js` are correct, so
an `INTERNAL` failure means the deployed Functions cannot complete the send.
In order of likelihood:

1. **Backend secrets/params not present on the deployed Functions.** Any of
   `BREVO_API_KEY`, `CMT_OTP_PEPPER` (Secret Manager) or `BREVO_SENDER_EMAIL`
   (`functions/.env`, baked in at deploy time) missing makes every OTP request
   fail. Run `./scripts/setup-brevo.sh --check`, then redeploy with
   `firebase deploy --only functions` (setting a secret alone does not update
   already-deployed functions).
2. **Sender not verified in Brevo** (Settings → Senders, Domains, IPs), or the
   `BREVO_SENDER_EMAIL` value differs from the verified sender. Brevo answers
   400/403; domain authentication is §2 above.
3. **Wrong/expired API key**, or a key created on a different Brevo account
   than the verified sender. Brevo answers 401.
4. **Functions deployed to a different region/project** than the web app calls
   (`getFunctions` defaults to `us-central1` in project `cmt-97eeb`).

Since the error-mapping repair, these cases return an actionable
`failed-precondition`/`unavailable` message to the user (never the API key)
and log `Brevo API <status>: <detail>` server-side. The Admin dashboard
Brevo test button is the fastest end-to-end check.

**If the user still sees "CMT email service hit an unexpected problem and no
code was sent":** that is the browser's wording for a callable that failed
without a usable answer (backend not deployed, wrong region, or a transient
Firestore/Auth transport error). Two paths now cover it:

1. The transport failures above are mapped to retryable
   `unavailable`/`deadline-exceeded` replies, so the message says the service
   is temporarily unavailable instead of "unexpected problem".
2. `src/lib/email.js` falls back to this deployment's `/api/email-otp`
   endpoint whenever the callable reports not-configured/unavailable/internal
   (a missing import previously made that fallback throw before it sent its
   request, so no code was sent and the generic wording was all the user saw).
   Open `https://<deployment>/api/email-otp` — it reports presence only — and
   check that the page is JSON with `"ok": true` rather than the app shell.

A code the endpoint issued is verified by the endpoint (its signed token
travels with the request), so verification does not fail with "invalid code"
if the callable becomes reachable again in between. The frontend only reports
"code sent" when the chosen backend answers `ok: true`; an unconfirmed or
rewritten response is reported as a failure.

## 4. Security and privacy notes

- OTPs are random six-digit values, HMAC-hashed with the backend pepper before storage, and never stored as plaintext in Firestore.
- Validation is bound to the email address the code was issued for. A mismatched request fails before any attempt is counted and never consumes the code, so an address change between issue and verify cannot burn a valid one.
- OTP and delivery collections deny client writes. Verification fields on `users/{uid}` cannot be changed by the profile owner; only trusted backend functions set them.
- Password reset and email-code sign-in requests use generic public responses to reduce account enumeration. Authenticated verification requests return actionable errors.
- Email templates escape names, references, messages, and other untrusted values before placing them in HTML.
- Brevo delivery logs contain recipient and operational metadata, not the API key or raw OTP. Restrict access accordingly and retain them according to CMT's privacy/audit policy.
- Email delivery is independent of Firebase Storage. No Firebase Storage SDK or bucket is used for email or media.
