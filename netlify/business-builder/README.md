# Business Builder payment and enrolment operations

## 23 December 2026 price and individual-delivery release (not yet activated)

The new standalone offer is opt-in through `BB_OFFER_VERSION=2026-12-23`. The old January configuration (including its Price IDs and immutable accepted schedules) remains the default unless this switch is explicitly set. **Do not activate the new offer before owner approval and hosted QA.** The version 1.2 agreement follows the owner-approved one-to-one delivery direction and individual agreement template: six months, six weekly 60-minute individual implementation sessions, recorded training and resources, WhatsApp responses within two working days and fortnightly follow-ups after week six. This is a new version for new enrolments only; no existing acceptance or contract changes.

- Full payment: 159600 pence (GBP £1,596). Deposit: 9900 pence (GBP £99), followed by three £499 instalments; remaining balance 149700 pence. There is no introductory tier or fixed enrolment deadline for the rolling option. Schedule the programme start individually and communicate it before acceptance.
- The server derives exact due dates from the UK calendar month and stores them in the accepted offer. Example: December 2026 enrolment → 31 January, 28 February and 31 March 2027; January 2027 enrolment → 28 February, 31 March and 30 April 2027. During the final hour of a UK month, new instalment Checkout issuance waits until the next month to prevent a 60-minute session from spanning two different enrolment months. Private rolling invitations expire after 24 hours; public expiry remains 30 minutes.
- `BB_PRICE_ROLLING_FULL` and `BB_PRICE_ROLLING_DEPOSIT` must be distinct new fixed, one-time GBP Stripe Price IDs with amounts 159600 and 9900 respectively. Use matching test IDs in the isolated QA context; retain old IDs, products, checkouts and customer records. Do not modify old Stripe prices. Keep `BB_ALLOW_INSTALMENTS` under the existing release control.
- `BB_AGREEMENT_VERSION=1.2`, `BB_AGREEMENT_URL=https://mindandmethodacademy.com/business-builder/terms/business-builder-participant-agreement-v1.2.pdf` and `BB_AGREEMENT_SHA256=68168c818bf9e6954f9492a92b5d5e97db5b27b94ae4aaf0c52d1d01b17c52a2` identify the revised individual-delivery agreement. Review the exact PDF before production. The test environment uses the isolated test agreement as before.
- The balance operator action now derives the outstanding amount from the immutable accepted offer, not a fixed count of two instalments. For new enrolments, apply three £499 payments with the three accepted dates via Stripe's existing manual invoice workflow and review the invoice before issuing. Existing accepted two-payment schedules are unchanged.
- Before activation: verify the final approved agreement, test both options in isolated Stripe test mode and both review/confirmation schedules, verify old paid and outstanding enrolments still reconcile, and coordinate the production configuration and merge only with owner authorisation. No live charges are needed. Do not publish a live config with the new programme flag and old agreement or old Price IDs.


Draft PR #30 supplies the Netlify functions and PostgreSQL schema. The payment feature is off with BB_MODE unset. Legal PR #29 is the separate source of the approved participant agreement. Systeme.io is the onboarding destination. Stripe is the sole payment and invoice platform.

## Customer flow and historical January payment schedule (pre-release; not the new offer)

Public enrolment starts at /business-builder/enrolment/. The prospective participant chooses an available payment option and verifies the email address using the short-lived link. The private route starts with a bearer invitation issued after a consultation. In both cases, the participant confirms their legal name and accepts an immutable PDF and exact fee schedule before checkout. An optional ref URL parameter or operator referral field records a candidate affiliate code for reconciliation. It grants no eligibility or commission.

| Route | Initial payment | 30 January 2027 | 28 February 2027 | Total |
| --- | ---: | ---: | ---: | ---: |
| intro-full | £997 | — | — | £997 |
| intro-deposit | £99 | £449 | £449 | £997 |
| standard-full | £1,497 | — | — | £1,497 |
| standard-first | £499 | £499 | £499 | £1,497 |

Two introductory routes share 20 places across both channels. A PostgreSQL advisory transaction lock serialises admission. An accepted reservation occupies a place until verified payment or expiry. When reservations temporarily fill the allocation, the page explains that situation. The standard price becomes available when 20 qualifying payments are verified. A price change always requires the customer to review and accept the new option. An introductory refund can reopen a place before the deadline when the original payment and related obligations are fully resolved.

**Option C.** New enrolments close at **23:59 UK on Monday 28 December 2026**. There is no earlier checkout issuance cutoff. A Checkout Session created before closure remains payable until its own 60-minute expiry. A Stripe-confirmed payment from that Session may arrive after enrolment closes. The scheduler operates only on sessions at or past their individual expiry. Its fallback runs every 15 minutes during enrolment and for four days after closure, allowing idle database compute to suspend between runs. Monitor and resolve any outstanding exceptions or queued confirmations before retirement. The Stripe server creation timestamp determines whether a checkout was issued in time. The server removes a late-created open Session arising from a provider race and never authorises a new issuance after the cutoff. A previously issued checkout can be resumed with its original browser or invitation. Balance invoices remain payable.

## Financial and contractual records

- PostgreSQL is authoritative for reservations and enrolment state. The January enrolment register is the operational reconciliation view. Export or reconcile via the operator functions using the enrolment UUID. Store the UUID, agreement version/hash, Stripe Checkout Session, PaymentIntent and Customer IDs, verified amount/time, email confirmation result, balance invoice and exception outcome. The implementation does not write to the existing spreadsheet automatically.
- A participant has one active record per normalised verified email per cohort. Cross-address same-name records are flagged as operator candidates. Shared names are possible, so names alone cannot be used to merge or block real customers. Reconcile confirmed duplicates under the agreed cancellation and refund workflow.
- The stored acceptance includes the exact declaration, timestamp, participant name and email, immutable PDF URI/version/SHA-256, and the accepted offer and schedule. The database archives the exact PDF once per hash. Confirmation is queued only on verified payment, contains the total, initial amount and balance dates, and attaches the accepted PDF from the archive. Resend acceptance means submitted, not inbox delivery. Review the provider delivery activity and resolve bounces or unconfirmed sends. The email idempotency key is scoped to the enrolment. After 23 hours of uncertain attempts, automation stops for operator review.
- Stripe Checkout creates reusable Customers, uses one-off card payment, and disables VAT calculation and local currency conversion at Session level. The signed webhook and retrieved Stripe objects must agree with the reserved route and amount. The browser cannot grant enrolment. The same browser with the invitation cookie can reach Systeme.io only after verification. The redirected Session ID is a reconciliation reference. Course access depends on the verified register and an authorised operational access step, not the Systeme.io page itself.
- The operator status response distinguishes accepted, issuing, open, paid, review, expired, released and cancelled, and reports invoice state and whether the fee is complete. Review late-created, unexpected or mismatched payments in Stripe before making refund decisions.

## Operator steps

Use an authenticated POST to /business-builder/enrolment/operator from a trusted workstation. Supply the private bearer token without placing it in history, a document, a URL or a browser page. The endpoint has no public admin session.

| Action | Inputs and procedure |
| --- | --- |
| invite | Supply email, route and optional referral. Send the private URL to the intended payer through the existing consultation workflow. |
| status | Supply id. Match the authoritative result to the register. Look up the PaymentIntent and Customer in Stripe. Check the Resend message using the returned provider ID. |
| draft-invoice | Supply id for a verified instalment enrolment. Open the unsent linked draft. Select **Request in multiple instalments**, replace the default schedule with the exact accepted instalment amounts and dates (three £499 payments for new rolling enrolments, two payments for historical January enrolments), inspect tax, balance, Customer and invoice preview, then issue the invoice in Stripe only when authorised. |
| submit-confirmation | Supply id. Invokes the confirmation queue's protected submission path, useful for sandbox previews where scheduled functions do not run. Verify submission and PDF with synthetic evidence. |
| payment-exceptions | Reports the most recent 100 recorded exceptions with Stripe identifiers. Match the payment, agreement and refund evidence before taking action. |
| duplicate-candidates | Returns same-name records for the current cohort. Verify whether these are actually the same person before correcting the register. |
| resolve-unbound | Supply id at least five minutes after the expected expiry of an interrupted issuance. Searches the bounded Stripe issuance window. Releases only on a complete scan with no Session or a verified expired, unpaid Session. If a paid Session is found, arrange signed Stripe event redelivery and reconcile. An incomplete scan or multiple matches requires manual review. |
| release-refunded-place | Supply id after confirming cancellation, a full initial refund and any related voided unpaid invoice in Stripe. Before closure it releases a qualifying introductory reservation. A previously paid balance invoice or credit-note case requires manual reconciliation and authorised review rather than an automatic release. |

For a test example, read the operator credential into a non-echoed environment variable or your approved secret manager, POST JSON with action and arguments, and unset local session credentials afterward. Test admin operations should use synthetic participants. Do not trigger refunds or live communications merely to check integration wiring.

### Hosted QA fixtures

Set BB_MAIL_MODE=sandbox-capture in an isolated test deployment to use the operator-only mailbox. This requires BB_SANDBOX_ACCESS_TOKEN, a separate browser password of at least 32 characters (username qa), plus the test-only database grant in permissions.sql. Use synthetic @example.test addresses only. The protected fixture PDF is at /business-builder/enrolment/sandbox/fixture.pdf with SHA-256 65be77104a4b4f8e9e11ca348812aa56bcf240d1ae1a1f9f341b5bb204e03ca8. The protected test onboarding page is at /business-builder/enrolment/sandbox/onboarding. Use the sandbox-mail operator action with the synthetic email to inspect link and attachment evidence. This capture mode sends no mail. A real provider delivery rehearsal still requires a sandbox sender and simulator with capture mode absent. Production refuses the sandbox-capture configuration.

### Invoice reminders and scheduled dates

The existing Stripe sandbox showed each customer's tested invoice/Customer linkage, a declined instalment, a successful retry and the correct outstanding second instalment for both balances. To verify future-date reminder delivery under the replacement integration, use a dedicated Stripe sandbox test invoice with dates spaced near the test window, select payment reminders only in that sandbox and inspect Stripe delivery and reminder settings against a synthetic recipient. Verify the missed-payment and follow-up reminder state, then retry successfully and confirm the remaining balance. The actual January/February reminder delivery still needs monitoring. A balance draft created by this app deliberately has no active instalment schedule until the operator applies and checks it. No subscriptions or automatic debit are configured.

## Isolated sandbox and production prerequisites

1. Apply [schema.sql](schema.sql) to a dedicated empty PostgreSQL database for the sandbox. Use [permissions.sql](permissions.sql) with a restricted application login separate from the migration/backup role. Before production, use a different database/branch and credentials, verify TLS and enable suitable backup retention. This is the consolidated schema for a new deployment. If an earlier PR #30 prototype database exists with actual records, preserve it and migrate deliberately, including PDF archives. CREATE IF NOT EXISTS is not a migration of an older schema.
2. Use an isolated, access-controlled Netlify sandbox or approved deploy context. The production project and preview settings require authorised Netlify access. Keep all variables server-side and context-scoped. Use test Stripe credentials, four verified test Prices, a test snapshot webhook, and the Resend delivered simulator. Use a synthetic fixture PDF and an HTTPS test onboarding page. The live cohort must use the reviewed, immutable PDF and real final onboarding URL. Do not link the public offer page to the new route before production authorisation.
3. Set these Netlify Functions variables.

| Variable | Value |
| --- | --- |
| BB_MODE | Leave unset until an approved test or live activation. Test accepts only test/restricted test Stripe keys. |
| BB_ALLOW_INSTALMENTS | Instalments are off for new live enrolments unless set to true after separate clearance. This does not change already-issued checkouts or existing payment obligations. |
| BB_PAUSE_ISSUANCE | Set true to stop new enrolments while keeping existing Checkout, Stripe webhook, balance drafts, confirmation and reconciliation working. |
| BB_SITE_ORIGIN | Exact HTTPS application origin. The live origin is mindandmethodacademy.com. |
| BB_AGREEMENT_URL, BB_AGREEMENT_VERSION, BB_AGREEMENT_SHA256 | Immutable PDF URL on the same origin, approved version and SHA-256 of the exact bytes. |
| BB_ONBOARDING_URL | Optional HTTPS destination. Leave unset for a verified payment confirmation page and joining details sent manually by MMA. Live redirects, if configured, must use learn.mindandmethodacademy.com. |
| BB_DATABASE_URL | Separate managed PostgreSQL URL, with sslmode=verify-full for production. |
| BB_STRIPE_KEY, BB_WEBHOOK_SECRET | Mode-matched Stripe secret and endpoint signing secret. Scope API access to required Prices, Checkout, PaymentIntents and Invoices. |
| BB_PRICE_INTRO_FULL, BB_PRICE_INTRO_DEPOSIT, BB_PRICE_STANDARD_FULL, BB_PRICE_STANDARD_FIRST | Distinct matching fixed GBP Stripe Price IDs. An upfront-only live release needs only the two full-payment Prices. Test mode needs all four. |
| BB_OPERATOR_TOKEN | Dedicated random bearer credential, minimum 32 characters. |
| BB_RESEND_KEY, BB_EMAIL_FROM, BB_TEST_EMAIL_SINK | Scoped transactional Resend key and sender. In test mode, every message goes to the configured Resend simulator or the single approved test inbox. An inbox test requires private browser access via BB_SANDBOX_ACCESS_TOKEN. Omit the sink and sandbox access token in live. |
| BB_COHORT_CONFIG | Optional JSON with id, label, startsOn, opensAt and closesAt (timezone required), introLimit, and the four routes (label, today, total, later in pence, intro boolean and dueDates array). Defaults to the January configuration in config.mjs. |

4. Register the context-specific Stripe snapshot webhook at /business-builder/enrolment/stripe for checkout.session.completed, checkout.session.async_payment_succeeded and checkout.session.expired. Verify mode, signing secret and delivery with the signed webhook. Use the normal test-card success and decline paths. Run through desktop/mobile, both signup channels, both price tiers, Option C with a separately configured test close, expiry and payment failure/recovery. Preview scheduled functions must run on demand. Inspect sandbox Resend message content and attachment, and the redirect in a private browser. Keep source protection via netlify.toml. Production requires successful hosted verification.
5. For legal PR #29, draft commit ddd372443d15735bedfa13dc6f4c9a0721b0ff2e contains version 1.0 with SHA-256 72510bd36d196fdb03fe391f92e7b09e3117f265f79f5be546eee2b06e8b8194. This is draft evidence. Obtain the approved version and recompute the SHA-256 from the final published bytes. Agree contract confirmation wording and applicable consumer-rights steps with the legal workstream. Changes to the offer must be separately accepted by the participant.
6. For activation, merge the approved legal PR and approved checkout PR only with explicit owner authorisation. Provision the live fixed Price IDs, restrict database and Stripe keys, configure production webhook, approved PDF and onboarding URL, and verified sender. Deploy with issuance paused, verify legal PDF bytes and signed webhook operation, then unpause and connect the offer link only after the release checklist passes. Monitor capacity, exceptions, delivery, pending invoices, and register reconciliation daily. Reconfirm the scheduled function and closure timing. Never expose reusable Payment Links as the public route.

### Rollback, data and future cohorts

Pause issuance first with BB_PAUSE_ISSUANCE=true and redeploy that context. Remove the sales entry point if necessary. Keep webhook and job available until all issued checkouts and email drafts reconcile. Do not revoke keys prematurely or expire legitimate Option C checkouts early. Keep Stripe invoice pages usable for existing obligations. Revert the deployment only after preserving the database, agreement archive, audit references and operational ability to settle any outstanding sessions. A suspected key compromise requires defensive rotation and reconciliation.

The application role has no deletion/update access to agreement archives or acceptance rows. Treat the database, exports, backup and Resend delivery logs as restricted personal data. Write and approve the retention periods for abandoned verification records, accepted contracts, payment references, exception logs and backups separately. The job removes short-lived rate buckets and marks stale unused links expired. Purge abandoned records under the approved retention schedule using a privileged maintenance role, not the application. Encrypt backups, record the backup window, perform a restore to a private test database and verify hashes and reconciliation before launch. Review processor terms, regions, subprocessors, UK transfer tools and contract-specific privacy notice. Reference providers below and have MMA confirm the actual account options and terms.

Each enrolment records a cohort and immutable offer. The accepted schedule and PDF remain the source for older confirmations and balance invoices. Do not repoint prices or documents to revise obligations. Set a fresh cohort configuration, price IDs, offer dates and version when starting a new cohort. Keep active old Stripe events and existing balance invoices reconcilable. Only one new intake is configured at a time.

- [Stripe UK pricing](https://stripe.com/gb/pricing)
- [Stripe Invoicing Starter pricing](https://stripe.com/gb/invoicing/pricing)
- [Stripe Privacy Centre and transfer terms](https://stripe.com/gb/legal/privacy-center)
- [Netlify Database eligibility and metering](https://docs.netlify.com/build/data-and-storage/netlify-database/)
- [Netlify DPA](https://www.netlify.com/pdf/netlify-dpa.pdf)
- [Neon pricing and free-tier limits](https://neon.com/pricing)
- [Neon commercial terms](https://neon.com/platform-terms)
- [Resend DPA](https://resend.com/legal/dpa)
- [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)
