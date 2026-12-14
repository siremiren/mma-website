# Business Builder January 2027 checkout

This draft adds an invitation-only gate to the existing Netlify site. It is disabled by default. The changes depend on the approved agreement from the separate legal PR and the final Systeme.io onboarding URL.

## Operation

1. The operator assigns the expected payer email and one of four agreed routes, then privately sends the invitation. The invitation token lives in a URL fragment and is stored as a SHA-256 digest. The enrolment page clears the fragment before form submission. Treat the link as a bearer invitation. The participant enters a legal name and accepts the versioned document and the displayed schedule before checkout.
2. The server verifies the exact agreement PDF bytes and the active Stripe Price amount, currency, mode and type. A PostgreSQL transaction stores the acceptance timestamp, version, immutable PDF URL and hash, exact declaration, participant and offer snapshot. A shared advisory lock serialises both introductory routes. PostgreSQL is the source of truth for the 20 paid or reserved introductory places. The existing January register is the operator's reconciliation view.
3. The server creates a card-only, one-off GBP Stripe Checkout Session for the verified invitation, with a reusable Stripe Customer, a fixed expiry and no adaptive pricing or VAT. Retries reuse the same Stripe idempotency key and Session. The signed webhook and fresh Stripe lookups verify the mode, route, amount, currency, Customer, payer, PaymentIntent, paid status, agreement reference and event time. The return page only forwards a verified invitation holder to Systeme.io. Its Session ID is a reconciliation reference. Gate actual course access and operational onboarding messages on verified payment and agreement acceptance.
4. After a verified initial payment, the operator can create one unsent Stripe balance draft on the original Customer. Apply **Request in multiple instalments** in Stripe Dashboard and confirm two £449 payments for the £898 balance or two £499 payments for the £998 balance. Both are due on **30 January and 28 February 2027**. Verify the preview before sending. The implementation never auto-finalises, charges a saved card, or creates a subscription.

### Deadline and exceptions

Enrolment closes **28 December 2026 at 23:59 UK / UTC**. Sessions last an hour or expire at closure if sooner. Stripe requires at least 30 minutes to create a Session with an explicit expiry. This draft stops fresh issuance at **23:28 UK**, leaving one minute for API timing, while existing Sessions can continue until their displayed expiry. Approve and communicate that distinction before launch.

Verified expiry releases the reservation. Declines and uncertain outcomes hold it while payment is possible. A scheduled Netlify function sweeps remaining known Sessions from closure, with the Stripe Session's own expiry as the primary cutoff. Preview schedules require manual invocation. Late payment, amount/payer mismatch, or an unexpected second Session is an operator exception. No onboarding or automatic refund occurs in those cases. A fully cancelled and refunded introductory enrolment can be released before closure after the function verifies the Stripe refund and any voided, unpaid balance invoice.

Monitor enrolments in review and creating reservations without a Session ID. A lost Stripe create response can be retried with the original idempotency key. A Stripe completion or expiry event can bind the original Session if the response was lost. If Stripe never received the request, there is no expiry event. Resolve an uncertain reservation only after checking Stripe for open, paid, or expired Sessions. Keep the reusable test Payment Links away from the customer journey. They do not enforce agreement or capacity.

## Setup

Configure these server-side Netlify Functions environment variables in the intended deployment context. Use completely separate Stripe credentials, Prices, webhook and PostgreSQL data for sandbox tests and production.

| Variable | Purpose |
| --- | --- |
| BB_MODE | Unset keeps the feature off. Set test in an isolated rehearsal, and live only after approval. |
| BB_SITE_ORIGIN | Exact HTTPS origin for the enrolment steps and return. |
| BB_AGREEMENT_URL, BB_AGREEMENT_VERSION, BB_AGREEMENT_SHA256 | Approved immutable PDF on the same origin, version identifier and lowercase SHA-256. |
| BB_ONBOARDING_URL | Final HTTPS Systeme.io onboarding page. The live configuration expects learn.mindandmethodacademy.com. |
| BB_DATABASE_URL | TLS connection string for transactional PostgreSQL, preferably pooled. |
| BB_STRIPE_KEY, BB_WEBHOOK_SECRET | Mode-specific, server-only Stripe credentials. Scope the API key for required Checkout, price, payment and invoice access. |
| BB_PRICE_INTRO_FULL, BB_PRICE_INTRO_DEPOSIT, BB_PRICE_STANDARD_FULL, BB_PRICE_STANDARD_FIRST | Four distinct one-time Prices for £997, £99, £1,497 and £499 respectively. |
| BB_OPERATOR_TOKEN | Random private bearer credential, at least 32 characters. |

Apply [schema.sql](schema.sql) with a migration role. Give the restricted application role SELECT/INSERT/UPDATE on bb_enrolments, SELECT/INSERT only on bb_acceptances, and INSERT on bb_payment_exceptions. Restrict operational exports to authorised staff and agree retention and backups before accepting real data. Netlify's existing publish directory is the repository root. A forced 404 excludes the server-source directory from public HTTP access.

Configure a Stripe snapshot webhook at /business-builder/enrolment/stripe for checkout.session.completed, checkout.session.async_payment_succeeded and checkout.session.expired. Confirm the webhook verifies the raw signature. Use the January register to match the consent record, Session, PaymentIntent, Customer and invoice IDs. Preserve the exact PDF bytes and send approved contract confirmation and the accepted document as part of the operational communications process.

The legal draft in PR #29 at commit ddd372443d15735bedfa13dc6f4c9a0721b0ff2e contains version 1.0 with SHA-256 72510bd36d196fdb03fe391f92e7b09e3117f265f79f5be546eee2b06e8b8194. This is a reference for the draft only. Recompute against the final approved PDF and archive the exact bytes. Use a new immutable URL for a new version.

### Operator API

POST JSON to /business-builder/enrolment/operator with the private bearer credential. Use an authorised workstation and keep the credential and participant data out of logs and shell history.

| Action | Input | Result |
| --- | --- | --- |
| invite | email and route | Enrolment ID and private invitation. Routes are intro-full, intro-deposit, standard-full and standard-first. |
| status | id | Agreement acceptance, status and Stripe references. |
| draft-invoice | id | One unsent balance draft, fixed dates and amount. |
| release-refunded-place | id | Releases a fully resolved introductory place before closure. |

## Tests and cost

Run npm ci and npm run test:business-builder. The 12 tests passed against PGlite and local PostgreSQL 18.3 with independent connections. They cover agreement version/hash, concurrent and duplicate requests (25 introductory attempts across both routes, exactly 20 reservations), signed webhooks, verification and exceptions, expiry and deadline, balance-invoice draft idempotency, refunds and verified redirect. Stripe responses were simulated in the repository tests. The earlier account sandbox tests separately verified payment amounts, payment events, and manually configured invoice plans.

Before release, provision the test database and mode-specific Stripe configuration on an isolated Netlify environment. Test the hosted browser flow against actual Stripe sandbox for all routes, including signed webhook delivery, actual Customer linkage, the closure sweep and the final redirect. No hosted deployment or new account-side infrastructure has been created with this branch.

One persistent transactional PostgreSQL database is the additional runtime dependency. Reuse an authorised database or use Netlify Database on an eligible credit-based plan. Netlify Database uses compute and bandwidth credits. A hosted PostgreSQL free tier is another option, subject to account allowances, backup requirements and data-processing terms. Existing Stripe Payments and Invoicing Starter charges apply. No separate web server, signature platform, paid workflow service or Stripe Billing subscription is needed.

- [Netlify Database](https://docs.netlify.com/build/data-and-storage/netlify-database/)
- [Netlify scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/)
- [Neon pricing](https://neon.com/pricing)
- [Stripe checkout expiry and configuration](https://docs.stripe.com/api/checkout/sessions/create)
- [Stripe invoice payment plans](https://docs.stripe.com/invoicing/payment-plans)
