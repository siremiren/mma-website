import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { base, day, declaration, enrolmentMonth, january, offerAt, pounds, startDescription, windowEnd } from './config.mjs';
import { confirmationFor } from './mail.mjs';

export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const digest = value => createHash('sha256').update(value).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const hour = 60 * 60 * 1000;
const sqlOne = async (db, sql, params) => (await db.query(sql, params)).rows[0];
const liveCheckout = row => ['creating', 'open'].includes(row.state);

export function checkoutService({ db, stripe, settings, now = Date.now, fetchAgreement = fetch, sendMail }) {
  const programme = settings.programme ?? january;
  const { routes, id: cohort, introLimit } = programme;
  const closes = windowEnd(programme);
  const opens = Date.parse(programme.opensAt);
  const normaliseEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
  const linkFor = token => settings.origin + base + '/#' + token;
  const routeEnabled = route => Object.hasOwn(routes, route) && (!routes[route].later || settings.allowInstalments !== false);
  function checkRoute(route) {
    if (!routeEnabled(route)) throw new UserError(409, 'This payment option is currently unavailable.');
  }

  async function availability(q = db) {
    if (programme.rolling) return { intro: false, standard: true, temporary: false };
    const { paid, reserved } = await sqlOne(q, `SELECT
      count(*) FILTER (WHERE state='paid') AS paid,
      count(*) FILTER (WHERE state IN ('creating','open','paid','review')) AS reserved
      FROM bb_enrolments WHERE cohort=$1 AND route IN ('intro-full','intro-deposit')`, [cohort]);
    return { intro: Number(reserved) < introLimit, standard: Number(paid) >= introLimit,
      temporary: Number(reserved) >= introLimit && Number(paid) < introLimit };
  }

  function checkWindow(at) {
    if (settings.paused) throw new UserError(503, 'New enrolments are temporarily paused.');
    if (at < opens) throw new UserError(409, 'Enrolment has not opened.');
    if (at >= closes) throw new UserError(410, 'New enrolments have closed. Existing Stripe checkouts remain payable until they expire.');
  }

  async function issueInvitation(email, route, source, ip, referral) {
    checkWindow(now());
    email = normaliseEmail(email);
    if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) || !Object.hasOwn(routes, route)) {
      throw new UserError(400, 'Supply a valid email and payment route.');
    }
    checkRoute(route);
    if (settings.captureMail && !email.endsWith('@example.test')) {
      throw new UserError(400, 'Use a synthetic @example.test address in this test environment.');
    }
    if (referral && (typeof referral !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(referral))) {
      throw new UserError(400, 'The referral code is invalid.');
    }
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const result = await db.transaction(async q => {
      const time = now();
      checkWindow(time);
      if (source === 'public') {
        if (!ip) throw new UserError(503, 'Enrolment is temporarily unavailable.');
        const bucket = Math.floor(time / (10 * 60 * 1000));
        for (const [scope, value, max] of [['site', cohort, 75], ['ip', ip, 6], ['email', email, 2]]) {
          const key = createHmac('sha256', settings.operatorToken).update(`bb-rate:${scope}:${bucket}:${value}`).digest('hex');
          const rate = await sqlOne(q, `INSERT INTO bb_rate_limits VALUES ($1,1,$2)
            ON CONFLICT (key) DO UPDATE SET hits=bb_rate_limits.hits+1 RETURNING hits`,
          [key, new Date((bucket + 2) * 10 * 60 * 1000)]);
          if (rate.hits > max) return null;
        }
      }
      await q.query(`UPDATE bb_enrolments SET state='expired' WHERE cohort=$1 AND email=$2
        AND state='invited' AND invite_expires_at <= $3`, [cohort, email, new Date(time)]);
      const accessExpiry = new Date(Math.min(closes, time + (source === 'public' ? 30 * 60 * 1000 : programme.rolling ? 24 * hour : Infinity)));
      return sqlOne(q, `INSERT INTO bb_enrolments (id,token_hash,email,cohort,source,invite_expires_at,route,referral_code)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
      [id, digest(token), email, cohort, source, accessExpiry, route, referral || null]);
    });
    if (!result) {
      if (source === 'public') return { requested: true };
      throw new UserError(409, 'This email already has an active enrolment. Reuse the existing invitation.');
    }
    if (source === 'public') {
      try {
        await sendMail({
          to: email, subject: 'Review your Business Builder enrolment',
          text: 'Open this link to review your selected payment option and Participant Agreement. It is valid for up to 30 minutes.\n\n' + linkFor(token) +
            '\n\nIf you did not request this, you can ignore this email.',
        }, 'bb-invitation-' + id);
      } catch (error) {
        // Let the participant retry with a fresh token. The older link cannot reserve capacity.
        await db.query(`UPDATE bb_enrolments SET state='expired' WHERE id=$1 AND state='invited'`, [id]);
        throw error;
      }
      return { requested: true };
    }
    return { id, url: linkFor(token) };
  }

  const invite = (email, route, referral) => issueInvitation(email, route, 'private', null, referral);
  const requestLink = (email, route, ip, referral) => issueInvitation(email, route, 'public', ip, referral);

  async function invitation(token, q = db, lock = false) {
    if (!tokenPattern.test(token ?? '')) throw new UserError(404, 'Invitation unavailable.');
    const row = await sqlOne(q, 'SELECT * FROM bb_enrolments WHERE token_hash = $1' + (lock ? ' FOR UPDATE' : ''), [digest(token)]);
    if (row?.state === 'invited' && row.cohort === cohort && now() >= closes) checkWindow(now());
    if (!row || (row.state === 'invited' && +new Date(row.invite_expires_at) <= now())) {
      throw new UserError(404, 'Invitation unavailable or expired.');
    }
    return row;
  }

  async function checkPrice(route) {
    const price = await stripe.prices.retrieve(settings.prices[route]);
    if (!price.active || price.livemode !== settings.live || price.currency !== 'gbp' ||
        price.type !== 'one_time' || price.unit_amount !== routes[route].today) {
      throw new UserError(503, 'This payment option is temporarily unavailable.');
    }
  }

  async function checkAgreement() {
    const headers = settings.sandboxAccess && new URL(settings.agreementUrl).pathname === base + '/sandbox/fixture.pdf' ?
      { Authorization: 'Basic ' + Buffer.from('qa:' + settings.sandboxAccess).toString('base64') } : {};
    const response = await fetchAgreement(settings.agreementUrl, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok || Number(response.headers.get('content-length')) > 5_000_000) {
      throw new UserError(503, 'The agreement is temporarily unavailable.');
    }
    const pdf = Buffer.from(await response.arrayBuffer());
    if (pdf.length > 5_000_000 || pdf.subarray(0, 5).toString() !== '%PDF-' || digest(pdf) !== settings.agreementSha) {
      throw new UserError(503, 'The agreement is temporarily unavailable.');
    }
    return pdf;
  }

  function requestFor(row, offer, time) {
    const expires = Math.floor((time + hour) / 1000);
    const breakdown = offer.later ?
      `Programme fee ${pounds(offer.total)}. Pay ${pounds(offer.today)} now, then ${offer.dueDates.map(due => pounds(offer.later) + ' on ' + day(due)).join(' and ')}.` :
      `Programme fee ${pounds(offer.total)}, payable in full today.`;
    return {
      mode: 'payment', allowed_payment_method_types: ['card'], adaptive_pricing: { enabled: false },
      automatic_tax: { enabled: false }, customer_creation: 'always', customer_email: row.email,
      line_items: [{ price: settings.prices[row.route], quantity: 1 }], expires_at: expires,
      client_reference_id: row.id,
      metadata: { integration: 'mma-business-builder', cohort, enrolment_id: row.id, route: row.route,
        agreement_sha256: settings.agreementSha, issuance_deadline: programme.closesAt ?? new Date(expires * 1000).toISOString() },
      payment_intent_data: { metadata: { integration: 'mma-business-builder', cohort, enrolment_id: row.id } },
      custom_text: { submit: { message: `${offer.programmeLabel}. ${startDescription(offer)} Six-week intensive, six months of education and support, and 12 months of access to learning materials. ${breakdown}` } },
      success_url: settings.origin + base + '/return?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: settings.origin + base + '/',
    };
  }

  async function begin(token, input) {
    const before = await invitation(token);
    if (!['invited', 'creating', 'open'].includes(before.state)) throw new UserError(409, 'This invitation is no longer available for payment.');
    let pdf;
    if (before.state === 'invited') {
      checkWindow(now());
      if (before.cohort !== cohort) throw new UserError(409, 'This invitation belongs to a different cohort.');
      if (!input.agreed || input.version !== settings.agreementVersion || input.sha !== settings.agreementSha ||
          typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 150 || /[\u0000-\u001f\u007f]/.test(input.name)) {
        throw new UserError(400, 'Confirm the current agreement and enter your full legal name.');
      }
      checkRoute(before.route);
      [pdf] = await Promise.all([checkAgreement(), checkPrice(before.route)]);
    }
    const row = await db.transaction(async q => {
      const current = await invitation(token, q, true);
      if (liveCheckout(current)) return current;
      if (current.state !== 'invited' || before.state !== 'invited' || current.cohort !== cohort) {
        throw new UserError(409, 'This invitation is no longer available.');
      }
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [cohort]);
      const time = now();
      checkWindow(time);
      checkRoute(current.route);
      const offer = { ...offerAt(programme, current.route, time), programmeLabel: programme.label, startsOn: programme.startsOn, onboarding: settings.onboarding };
      if (programme.rolling && offer.later) {
        // The reviewed exact dates must be the dates accepted and payable.
        // A normal 60-minute checkout must not cross a UK calendar month.
        if (input.enrolmentMonth !== enrolmentMonth(time)) throw new UserError(409, 'The payment dates have changed. Return to the agreement and review the new schedule.');
        if (enrolmentMonth(time + hour) !== enrolmentMonth(time)) throw new UserError(409, 'The month is about to end. Please reopen your agreement after midnight UK time to confirm the new payment dates.');
      }
      const available = await availability(q);
      if (offer.intro ? !available.intro : !available.standard) {
        throw new UserError(409, offer.intro ?
          (available.temporary ? 'The remaining introductory places are temporarily reserved. Please check again shortly.' :
            'The introductory places have been taken. Review the standard offer to continue.') :
          'Introductory enrolment is still open. Return to the enrolment page to select an available option.');
      }
      const request = requestFor(current, offer, time);
      await q.query('INSERT INTO bb_agreements (sha256,pdf) VALUES ($1,$2) ON CONFLICT DO NOTHING', [settings.agreementSha, pdf]);
      await q.query(`INSERT INTO bb_acceptances VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [current.id, new Date(time), input.name.trim(), current.email, settings.agreementVersion,
          settings.agreementUrl, settings.agreementSha, declaration, JSON.stringify(offer)]);
      await q.query(`UPDATE bb_enrolments SET state='creating', checkout_request=$2 WHERE id=$1`, [current.id, JSON.stringify(request)]);
      return { ...current, state: 'creating', checkout_request: request };
    });
    return issue(row);
  }

  async function issue(row) {
    const request = row.checkout_request;
    if (now() >= request.expires_at * 1000) {
      throw new UserError(409, 'This checkout has expired. Contact MMA for a replacement invitation.');
    }
    const issuanceDeadline = Date.parse(request.metadata.issuance_deadline);
    if (!row.session_id && settings.paused) throw new UserError(503, 'New enrolments are temporarily paused.');
    if (!row.session_id && row.cohort === cohort) checkRoute(row.route);
    if (!row.session_id && now() >= issuanceDeadline) {
      throw new UserError(410, 'New enrolments have closed. No new checkout can be issued.');
    }
    const session = row.session_id ? await stripe.checkout.sessions.retrieve(row.session_id) :
      await stripe.checkout.sessions.create(request, { idempotencyKey: 'bb-checkout-' + row.id });
    if (!row.session_id) {
      const bound = await sqlOne(db, `UPDATE bb_enrolments
        SET session_id=$2, state=CASE WHEN state='creating' THEN 'open' ELSE state END
        WHERE id=$1 AND (session_id IS NULL OR session_id=$2) RETURNING state`, [row.id, session.id]);
      if (!bound || bound.state !== 'open') throw new UserError(409, 'This checkout is no longer open.');
    }
    if (session.created * 1000 >= issuanceDeadline && session.status === 'open') {
      await stripe.checkout.sessions.expire(session.id);
      throw new UserError(410, 'New enrolments have closed. This checkout was issued after the deadline.');
    }
    if (session.status !== 'open' || !session.url || new URL(session.url).origin !== 'https://checkout.stripe.com') {
      throw new UserError(409, 'This checkout is no longer open.');
    }
    return session.url;
  }

  async function record(event) {
    const eventSession = event.data.object;
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type) ||
        eventSession.metadata?.integration !== 'mma-business-builder' || event.livemode !== settings.live) return;
    const session = await stripe.checkout.sessions.retrieve(eventSession.id);
    await db.transaction(async q => {
      async function flag(reason) {
        await q.query(`INSERT INTO bb_payment_exceptions (event_id, session_id, payment_intent, reason)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [event.id, session.id, session.payment_intent, reason]);
      }
      const id = session.client_reference_id;
      if (!uuid.test(id ?? '')) return flag('missing_or_invalid_reference');
      const row = await sqlOne(q, `SELECT e.*,a.offer FROM bb_enrolments e
        LEFT JOIN bb_acceptances a ON a.enrolment_id=e.id WHERE e.id=$1 FOR UPDATE OF e`, [id]);
      const request = row?.checkout_request;
      if (!request || session.payment_link || session.livemode !== settings.live || session.mode !== 'payment' ||
          session.metadata?.enrolment_id !== id || session.metadata?.cohort !== row.cohort ||
          session.metadata?.route !== row.route || session.metadata?.agreement_sha256 !== request.metadata.agreement_sha256 ||
          session.expires_at !== request.expires_at ||
          session.currency !== 'gbp' || session.amount_total !== row.offer?.today) return flag('unmatched_agreement_or_route');
      if (row.session_id && row.session_id !== session.id) return flag('second_checkout_session');
      if (session.status === 'expired' && session.payment_status === 'unpaid' && liveCheckout(row)) {
        await q.query(`UPDATE bb_enrolments SET state='expired', session_id=$2 WHERE id=$1`, [id, session.id]);
        return;
      }
      if (event.type === 'checkout.session.expired' || eventSession.payment_status !== 'paid' ||
          session.status !== 'complete' || session.payment_status !== 'paid') return;
      if (row.paid_at && row.payment_intent === session.payment_intent) return;
      if (!liveCheckout(row)) return flag('unexpected_payment_after_resolution');
      const intent = await stripe.paymentIntents.retrieve(session.payment_intent, { expand: ['latest_charge'] });
      // Checkout can create a customer; verify the payment and its payer before opening access.
      const valid = intent.status === 'succeeded' && intent.amount_received === row.offer.today && intent.latest_charge?.amount_refunded === 0 &&
        intent.currency === 'gbp' && intent.livemode === settings.live && typeof session.customer === 'string' &&
        intent.customer === session.customer && session.customer_details?.email?.toLowerCase() === row.email;
      const timely = Number.isInteger(session.created) && session.created * 1000 < Date.parse(request.metadata.issuance_deadline) &&
        Number.isInteger(intent.latest_charge?.created) && intent.latest_charge.created <= session.expires_at;
      if (!valid || !timely) {
        await flag(valid ? 'issued_after_closure_or_paid_after_session_expiry' : 'payment_or_payer_mismatch');
        await q.query(`UPDATE bb_enrolments SET state='review', session_id=$2 WHERE id=$1`, [id, session.id]);
        return;
      }
      await q.query(`UPDATE bb_enrolments SET state='paid', session_id=$2, payment_intent=$3,
        customer_id=$4, payment_event=$5, paid_at=$6 WHERE id=$1`,
      [id, session.id, intent.id, session.customer, event.id, new Date(intent.latest_charge.created * 1000)]);
      await q.query('INSERT INTO bb_confirmation_queue (enrolment_id,next_at) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id, new Date(now())]);
    });
  }

  async function sweep() {
    const time = now();

    const { rows } = await db.query(`SELECT id, session_id FROM bb_enrolments
      WHERE state IN ('creating','open') AND session_id IS NOT NULL
      AND (checkout_request->>'expires_at')::bigint <= $1
      ORDER BY sweep_checked_at NULLS FIRST, created_at LIMIT 8`, [Math.floor(time / 1000)]);
    const results = await Promise.allSettled(rows.map(async row => {
      await db.query('UPDATE bb_enrolments SET sweep_checked_at=$2 WHERE id=$1', [row.id, new Date(time)]);
      let session = await stripe.checkout.sessions.retrieve(row.session_id);
      if (session.status === 'open' && session.expires_at * 1000 <= time) {
        try {
          session = await stripe.checkout.sessions.expire(row.session_id);
        } catch (error) {
          session = await stripe.checkout.sessions.retrieve(row.session_id);
          if (session.status === 'open') throw error;
        }
      }
      if (session.status === 'expired' && session.payment_status === 'unpaid') {
        await db.query(`UPDATE bb_enrolments SET state='expired' WHERE id=$1 AND session_id=$2
          AND state IN ('creating','open')`, [row.id, row.session_id]);
      }
    }));
    const emailResults = await Promise.allSettled((await db.query(`SELECT enrolment_id AS id FROM bb_confirmation_queue
      JOIN bb_enrolments e ON e.id=bb_confirmation_queue.enrolment_id
      WHERE e.state='paid' AND sent_at IS NULL AND NOT review AND next_at <= $1 ORDER BY next_at LIMIT 8`, [new Date(time)])).rows.map(row => sendConfirmation(row.id)));
    // Rate buckets contain scoped digests. Drop expired buckets in bounded batches.
    await db.query(`DELETE FROM bb_rate_limits WHERE key IN (SELECT key FROM bb_rate_limits WHERE expires_at <= $1 LIMIT 200)`, [new Date(time)]);
    await db.query(`UPDATE bb_enrolments SET state='expired' WHERE id IN (
      SELECT id FROM bb_enrolments WHERE state='invited' AND invite_expires_at <= $1 LIMIT 100)`, [new Date(time)]);
    if ([...results, ...emailResults].some(result => result.status === 'rejected')) throw new Error('A checkout or confirmation reconciliation task needs retry');
  }

  async function sendConfirmation(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const time = now();
    // Lease concurrent sends and respect Resend's 24-hour idempotency window.
    const row = await sqlOne(db, `UPDATE bb_confirmation_queue q
      SET first_attempt_at=COALESCE(first_attempt_at,$2), next_at=$3, attempts=attempts+1
      FROM bb_acceptances a, bb_agreements g, bb_enrolments e
      WHERE e.id=q.enrolment_id AND e.state='paid' AND q.enrolment_id=$1 AND a.enrolment_id=q.enrolment_id AND g.sha256=a.agreement_sha256
      AND q.sent_at IS NULL AND NOT q.review AND q.next_at <= $2
      AND (q.first_attempt_at IS NULL OR q.first_attempt_at > $4)
      RETURNING a.*, g.pdf, e.paid_at`, [id, new Date(time), new Date(time + 5 * 60 * 1000), new Date(time - 23 * hour)]);
    if (!row) {
      await db.query(`UPDATE bb_confirmation_queue SET review=true WHERE enrolment_id=$1
        AND sent_at IS NULL AND first_attempt_at <= $2`, [id, new Date(time - 23 * hour)]);
      return { submitted: false };
    }
    if (digest(Buffer.from(row.pdf)) !== row.agreement_sha256) {
      await db.query('UPDATE bb_confirmation_queue SET review=true WHERE enrolment_id=$1', [id]);
      throw new Error('Archived agreement failed the digest check');
    }
    const providerId = await sendMail(confirmationFor(row), 'bb-contract-' + id);
    await db.query('UPDATE bb_confirmation_queue SET sent_at=$2,provider_id=$3 WHERE enrolment_id=$1',
      [id, new Date(now()), providerId]);
    return { submitted: true };
  }

  async function draftInvoice(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const row = await sqlOne(db, `UPDATE bb_enrolments
      SET invoice_started_at=COALESCE(invoice_started_at, $2) WHERE id=$1 AND state='paid'
      AND customer_id IS NOT NULL AND route IN ('intro-deposit', 'standard-first') RETURNING *`, [id, new Date(now())]);
    if (!row) throw new UserError(409, 'A verified instalment payment is required.');
    const { offer } = await sqlOne(db, 'SELECT offer FROM bb_acceptances WHERE enrolment_id=$1', [id]);
    if (row.invoice_item_id) return { invoice: row.invoice_id, amount: offer.total - offer.today, dueDates: offer.dueDates };
    if (now() - +new Date(row.invoice_started_at) >= 23 * hour) {
      throw new UserError(409, 'Check Stripe for an existing draft before retrying.');
    }
    const purpose = `Apply ${offer.dueDates.map(due => pounds(offer.later) + ' on ' + day(due)).join(' and ')} before sending.`;
    const invoice = row.invoice_id ? await stripe.invoices.retrieve(row.invoice_id) :
      await stripe.invoices.create({
        customer: row.customer_id, currency: 'gbp', collection_method: 'send_invoice', auto_advance: false,
        due_date: Date.parse(offer.dueDates.at(-1) + 'T12:00:00Z') / 1000,
        automatic_tax: { enabled: false }, pending_invoice_items_behavior: 'exclude',
        payment_settings: { payment_method_types: ['card'] },
        description: offer.programmeLabel + ' remaining balance',
        metadata: { cohort: row.cohort, enrolment_id: id, route: row.route, operator_schedule: purpose },
      }, { idempotencyKey: 'bb-invoice-' + id });
    if (invoice.status !== 'draft' || invoice.livemode !== settings.live || invoice.customer !== row.customer_id) {
      throw new UserError(409, 'Review the invoice in Stripe.');
    }
    await db.query('UPDATE bb_enrolments SET invoice_id=$2 WHERE id=$1', [id, invoice.id]);
    const item = await stripe.invoiceItems.create({
      customer: row.customer_id, invoice: invoice.id, currency: 'gbp', amount: offer.total - offer.today,
      description: offer.programmeLabel + ' remaining balance',
    }, { idempotencyKey: 'bb-invoice-item-' + id });
    await db.query('UPDATE bb_enrolments SET invoice_item_id=$2 WHERE id=$1', [id, item.id]);
    return { invoice: invoice.id, amount: offer.total - offer.today, dueDates: offer.dueDates };
  }

  async function status(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const row = await sqlOne(db, `SELECT e.id, e.cohort, e.source, e.referral_code, e.route, e.state, e.session_id, e.payment_intent, e.customer_id,
      e.payment_event, e.paid_at, e.invoice_id, e.invoice_item_id, a.participant_name, a.email, a.accepted_at,
      a.agreement_version, a.agreement_url, a.agreement_sha256, a.declaration, a.offer,
      c.sent_at AS confirmation_submitted_at, c.provider_id AS confirmation_provider_id, c.review AS confirmation_needs_review
      FROM bb_enrolments e LEFT JOIN bb_acceptances a ON a.enrolment_id=e.id
      LEFT JOIN bb_confirmation_queue c ON c.enrolment_id=e.id WHERE e.id=$1`, [id]);
    if (!row) throw new UserError(404, 'Enrolment unavailable.');
    const invoice = row.invoice_id ? await stripe.invoices.retrieve(row.invoice_id) : null;
    const balance = !row.offer?.later ? null : invoice ? {
      status: invoice.status, amountRemaining: invoice.amount_remaining ?? null, amountPaid: invoice.amount_paid ?? null,
    } : { status: 'awaiting-invoice', amountRemaining: row.offer.total - row.offer.today, amountPaid: 0 };
    const enrolled = row.state === 'paid';
    return { ...row, enrolled, paymentVerified: Boolean(row.paid_at), balance,
      paymentsComplete: enrolled && (!balance || balance.status === 'paid') };
  }

  async function releaseRefund(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    return db.transaction(async q => {
      const row = await sqlOne(q, `SELECT * FROM bb_enrolments WHERE id=$1 AND state='paid' FOR UPDATE`, [id]);
      if (!row || (row.invoice_started_at && !row.invoice_id)) {
        throw new UserError(409, 'This enrolment cannot be reconciled as refunded.');
      }
      const intent = await stripe.paymentIntents.retrieve(row.payment_intent, { expand: ['latest_charge'] });
      const charge = intent.latest_charge;
      const invoice = row.invoice_id ? await stripe.invoices.retrieve(row.invoice_id) : null;
      if (!charge?.refunded || charge.amount_refunded !== charge.amount ||
          (invoice && (invoice.status !== 'void' || invoice.amount_paid !== 0))) {
        throw new UserError(409, 'Resolve the full refund and any balance invoice in Stripe first.');
      }
      const cut = Date.parse(row.checkout_request.metadata.issuance_deadline);
      const released = row.route.startsWith('intro-') && now() < cut;
      await q.query(`UPDATE bb_enrolments SET state=$2,cancelled_at=$3 WHERE id=$1`,
        [id, released ? 'released' : 'cancelled', new Date(now())]);
      return { released, cancelled: true };
    });
  }

  async function onboardingFor(id) {
    const row = await sqlOne(db, `SELECT a.offer FROM bb_acceptances a JOIN bb_enrolments e
      ON e.id=a.enrolment_id WHERE a.enrolment_id=$1 AND e.state='paid'`, [id]);
    if (!row) throw new UserError(409, 'Onboarding is unavailable for this payment.');
    return row.offer.onboarding ?? null;
  }

  async function resolveUnbound(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const row = await sqlOne(db, `SELECT * FROM bb_enrolments WHERE id=$1 AND state='creating'
      AND session_id IS NULL`, [id]);
    if (!row || now() < row.checkout_request.expires_at * 1000 + 5 * 60 * 1000) {
      throw new UserError(409, 'Wait until five minutes after expected expiry before reconciling an interrupted issuance.');
    }
    const request = row.checkout_request;
    let scanned = 0;
    const matches = [];
    for await (const session of stripe.checkout.sessions.list({
      created: { gte: request.expires_at - 3600, lte: request.expires_at }, limit: 100,
    })) {
      if (++scanned > 500) throw new UserError(409, 'Search Stripe manually. The bounded Session scan was incomplete.');
      if (session.client_reference_id === id) matches.push(session);
    }
    if (matches.length > 1) throw new UserError(409, 'Review multiple Stripe Sessions against this reference.');
    if (matches.length === 1 && !(matches[0].status === 'expired' && matches[0].payment_status === 'unpaid')) {
      return { released: false, sessionId: matches[0].id, status: matches[0].status };
    }
    const result = await sqlOne(db, `UPDATE bb_enrolments SET state='expired',session_id=$2
      WHERE id=$1 AND state='creating' AND session_id IS NULL RETURNING id`, [id, matches[0]?.id ?? null]);
    return { released: Boolean(result) };
  }

  async function sandboxMail(email) {
    if (settings.live || !settings.captureMail) throw new UserError(404, 'Unavailable.');
    email = normaliseEmail(email);
    if (!email.endsWith('@example.test')) throw new UserError(400, 'Use a synthetic test address.');
    return (await db.query(`SELECT id,message,recorded_at FROM bb_sandbox_mail
      WHERE message->>'to'=$1 ORDER BY recorded_at DESC LIMIT 5`, [email])).rows;
  }

  async function duplicateCandidates() {
    return (await db.query(`SELECT lower(regexp_replace(a.participant_name,'[[:space:]]+',' ','g')) AS normalised_name,
      array_agg(e.id ORDER BY e.created_at) AS enrolment_ids FROM bb_acceptances a
      JOIN bb_enrolments e ON e.id=a.enrolment_id
      WHERE e.cohort=$1 AND e.state IN ('creating','open','paid','review')
      GROUP BY 1 HAVING count(*) > 1 LIMIT 100`, [cohort])).rows;
  }

  async function exceptions() {
    return (await db.query(`SELECT event_id,session_id,payment_intent,reason,recorded_at
      FROM bb_payment_exceptions ORDER BY recorded_at DESC LIMIT 100`)).rows;
  }

  return { programme, availability, routeEnabled, invitation, invite, requestLink, begin, record, sweep,
    sendConfirmation, draftInvoice, status, releaseRefund, exceptions, duplicateCandidates, sandboxMail, resolveUnbound, onboardingFor };
}
