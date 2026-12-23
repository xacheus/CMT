# CMT Brevo email and OTP setup

CMT uses Brevo's transactional SMTP API from Firebase Cloud Functions. The browser only calls trusted Firebase callable functions; it never receives the Brevo API key, OTP pepper, or a service-account credential.

## 1. Configure backend values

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

For local emulator/development, `functions/.env.example` shows the expected backend-only names; copy it to the ignored `functions/.env` and fill in real values. For deployment, provide the string parameters through the Firebase Functions environment/parameter workflow. The sender address must belong to a domain you own and authenticate in Brevo.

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

**Current sandbox limitation:** no CMT sending domain or DNS-provider credentials were supplied, so these DNS records have not been changed and no real Brevo email has been sent. The values above are a configuration runbook, not a claim of completed DNS authentication.

## 3. Deploy and verify

1. Deploy Firestore rules and Functions after reviewing the diff. The new `email_otps` and `email_deliveries` collections are server-only for writes; users can read only their own delivery records and administrators can audit them.
2. Send a real test to a controlled recipient from the authenticated sender address.
3. Confirm the message uses the CMT navy/orange HTML template and a readable text alternative. The six-digit code must appear only in the message body, never in the subject.
4. Check Brevo's message logs and Firestore `email_deliveries`: `pending → sent`, or `failed` with a sanitized error. Temporary provider/transport failures are retried a bounded number of times; permanent errors are not repeatedly sent.
5. Test registration, email verification, password reset, and optional email-code sign-in. A code expires after 10 minutes, has a 60-second resend cooldown, is limited to three sends per hour and five validation attempts, and is consumed after successful validation.
6. Confirm Firestore `users/{uid}.emailVerified` remains false until the trusted `verifyEmailOtp` function validates the code. Legacy Firebase Auth email-link verification flags are not treated as CMT verification.
7. Exercise booking creation, driver assignment, trip/delivery completion, receipts, manual-payment review/status, driver application decisions, and administrator support alerts. Email failure is logged and must not roll back or block the underlying Firebase workflow.

## 4. Security and privacy notes

- OTPs are random six-digit values, HMAC-hashed with the backend pepper before storage, and never stored as plaintext in Firestore.
- OTP and delivery collections deny client writes. Verification fields on `users/{uid}` cannot be changed by the profile owner; only trusted backend functions set them.
- Password reset and email-code sign-in requests use generic public responses to reduce account enumeration. Authenticated verification requests return actionable errors.
- Email templates escape names, references, messages, and other untrusted values before placing them in HTML.
- Brevo delivery logs contain recipient and operational metadata, not the API key or raw OTP. Restrict access accordingly and retain them according to CMT's privacy/audit policy.
- Email delivery is independent of Firebase Storage. No Firebase Storage SDK or bucket is used for email or media.
