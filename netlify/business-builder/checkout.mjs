import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { base, closeAt, cohort, declaration, introLimit, pounds, routes } from './config.mjs';

export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const digest = value => createHash('sha256').update(value).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const horizon = 31 * 60 * 1000; // Stripe requires at least 30 minutes plus request margin.
const hour = 60 * 60 * 1000;
const sqlOne = async (db, sql, params) => (await db.query(sql, params)).rows[0];
const liveCheckout = row => ['creating', 'open'].includes(row.state);

export function checkoutService({ db, stripe, settings, now = Date.now, fetchAgreement = fetch }) {
  async function invitation(token, q = db, lock = false) {
    if (!tokenPattern.test(token ?? '')) throw new UserError(404, 'Invitation unavailable.');
    const row = await sqlOne(q, 'SELECT * FROM bb_enrolments WHERE token_hash = $1' + (lock ? ' FOR UPDATE' : ''), [digest(token)]);
    if (!row) throw new UserError(404, 'Invitation unavailable.');
    return row;
  }

  async function invite(email, route) {
    if (now() >= closeAt - horizon) throw new UserError(409, 'New checkout invitations have closed.');
    email = email?.trim()?.toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !Object.hasOwn(routes, route)) {
      throw new UserError(400, 'Supply a valid email and payment route.');
    }
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const inserted = await sqlOne(db, `INSERT INTO bb_enrolments (id, token_hash, email, route)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`, [id, digest(token), email, route]);
    if (!inserted) throw new UserError(409, 'This email already has an active enrolment. Reuse the existing invitation.');
    return { id, url: settings.origin + base + '/#' + token };
  }

  async function checkPrice(route) {
    const price = await stripe.prices.retrieve(settings.prices[route]);
    if (!price.active || price.livemode !== settings.live || price.currency !== 'gbp' ||
        price.type !== 'one_time' || price.unit_amount !== routes[route].today) {
      throw new UserError(503, 'This payment option is temporarily unavailable.');
    }
  }

  async function checkAgreement() {
    const response = await fetchAgreement(settings.agreementUrl, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok || digest(Buffer.from(await response.arrayBuffer())) !== settings.agreementSha) {
      throw new UserError(503, 'The agreement is temporarily unavailable.');
    }
  }

  function requestFor(row, offer, time) {
    const expires = Math.floor(Math.min(closeAt, time + hour) / 1000);
    const breakdown = offer.later ?
      `Programme fee ${pounds(offer.total)}. Pay ${pounds(offer.today)} now, then ${pounds(offer.later)} on 30 January 2027 and ${pounds(offer.later)} on 28 February 2027.` :
      `Programme fee ${pounds(offer.total)}, payable in full today.`;
    return {
      mode: 'payment', payment_method_types: ['card'], adaptive_pricing: { enabled: false },
      automatic_tax: { enabled: false }, customer_creation: 'always', customer_email: row.email,
      line_items: [{ price: settings.prices[row.route], quantity: 1 }], expires_at: expires,
      client_reference_id: row.id,
      metadata: { cohort, enrolment_id: row.id, route: row.route, agreement_sha256: settings.agreementSha },
      custom_text: { submit: { message: breakdown } },
      success_url: settings.origin + base + '/return?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: settings.origin + base + '/',
    };
  }

  async function begin(token, input) {
    const before = await invitation(token);
    if (!['invited', 'creating', 'open'].includes(before.state)) throw new UserError(409, 'This invitation is no longer available for payment.');
    if (before.state === 'invited') {
      if (!input.agreed || input.version !== settings.agreementVersion || input.sha !== settings.agreementSha ||
          typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 150) {
        throw new UserError(400, 'Confirm the current agreement and enter your full legal name.');
      }
      await Promise.all([checkAgreement(), checkPrice(before.route)]);
    }
    const row = await db.transaction(async q => {
      const current = await invitation(token, q, true);
      const time = now();
      if (time >= closeAt) throw new UserError(409, 'Enrolment has closed.');
      if (liveCheckout(current)) return current;
      if (current.state !== 'invited' || before.state !== 'invited') throw new UserError(409, 'This invitation is no longer available.');
      if (time >= closeAt - horizon) throw new UserError(409, 'New checkouts have closed. Previously issued checkouts remain available until their displayed expiry.');
      const offer = routes[current.route];
      if (offer.intro) {
        await q.query('SELECT pg_advisory_xact_lock(20270112)');
        const { total } = await sqlOne(q, `SELECT count(*) AS total FROM bb_enrolments
          WHERE route IN ('intro-full', 'intro-deposit') AND state IN ('creating', 'open', 'paid', 'review')`);
        if (Number(total) >= introLimit) throw new UserError(409, 'All introductory places are reserved or paid. Contact MMA for availability.');
      }
      const request = requestFor(current, offer, time);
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
    if (now() >= Math.min(closeAt, request.expires_at * 1000)) {
      throw new UserError(409, 'This checkout has expired. Contact MMA for a replacement invitation.');
    }
    const session = row.session_id ? await stripe.checkout.sessions.retrieve(row.session_id) :
      await stripe.checkout.sessions.create(request, { idempotencyKey: 'bb-checkout-' + row.id });
    if (!row.session_id) {
      const bound = await sqlOne(db, `UPDATE bb_enrolments
        SET session_id=$2, state=CASE WHEN state='creating' THEN 'open' ELSE state END
        WHERE id=$1 AND (session_id IS NULL OR session_id=$2) RETURNING state`, [row.id, session.id]);
      if (!bound || bound.state !== 'open') throw new UserError(409, 'This checkout is no longer open.');
    }
    if (now() >= closeAt || session.status !== 'open' || !session.url) {
      throw new UserError(409, 'This checkout is no longer open.');
    }
    return session.url;
  }

  async function record(event) {
    const eventSession = event.data.object;
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type) ||
        eventSession.metadata?.cohort !== cohort || event.livemode !== settings.live) return;
    const session = await stripe.checkout.sessions.retrieve(eventSession.id);
    await db.transaction(async q => {
      async function flag(reason) {
        await q.query(`INSERT INTO bb_payment_exceptions (event_id, session_id, payment_intent, reason)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [event.id, session.id, session.payment_intent, reason]);
      }
      const id = session.client_reference_id;
      if (!uuid.test(id ?? '')) return flag('missing_or_invalid_reference');
      const row = await sqlOne(q, 'SELECT * FROM bb_enrolments WHERE id=$1 FOR UPDATE', [id]);
      const request = row?.checkout_request;
      if (!request || session.payment_link || session.livemode !== settings.live || session.mode !== 'payment' ||
          session.metadata?.enrolment_id !== id || session.metadata?.cohort !== cohort ||
          session.metadata?.route !== row.route || session.metadata?.agreement_sha256 !== request.metadata.agreement_sha256 ||
          session.expires_at !== request.expires_at ||
          session.currency !== 'gbp' || session.amount_total !== routes[row.route].today) return flag('unmatched_agreement_or_route');
      if (row.session_id && row.session_id !== session.id) return flag('second_checkout_session');
      if (session.status === 'expired' && session.payment_status === 'unpaid' && liveCheckout(row)) {
        await q.query(`UPDATE bb_enrolments SET state='expired', session_id=$2 WHERE id=$1`, [id, session.id]);
        return;
      }
      if (event.type === 'checkout.session.expired' || eventSession.payment_status !== 'paid' ||
          session.status !== 'complete' || session.payment_status !== 'paid') return;
      if (row.state === 'paid' && row.payment_intent === session.payment_intent) return;
      if (!liveCheckout(row)) return flag('unexpected_payment_after_resolution');
      const intent = await stripe.paymentIntents.retrieve(session.payment_intent);
      // Checkout can create a customer; verify the payment and its payer before opening access.
      const valid = intent.status === 'succeeded' && intent.amount_received === routes[row.route].today &&
        intent.currency === 'gbp' && intent.livemode === settings.live && typeof session.customer === 'string' &&
        intent.customer === session.customer && session.customer_details?.email?.toLowerCase() === row.email;
      const timely = event.created * 1000 < closeAt;
      if (!valid || !timely) {
        await flag(valid ? 'payment_at_or_after_cutoff' : 'payment_or_payer_mismatch');
        await q.query(`UPDATE bb_enrolments SET state='review', session_id=$2 WHERE id=$1`, [id, session.id]);
        return;
      }
      await q.query(`UPDATE bb_enrolments SET state='paid', session_id=$2, payment_intent=$3,
        customer_id=$4, payment_event=$5, paid_at=$6 WHERE id=$1`,
      [id, session.id, intent.id, session.customer, event.id, new Date(event.created * 1000)]);
    });
  }

  async function sweep() {
    const time = now();
    if (time < closeAt || time >= closeAt + 25 * hour) return;
    const { rows } = await db.query(`SELECT id, session_id FROM bb_enrolments
      WHERE state IN ('creating','open') AND session_id IS NOT NULL
      ORDER BY sweep_checked_at NULLS FIRST, created_at LIMIT 8`);
    const results = await Promise.allSettled(rows.map(async row => {
      await db.query('UPDATE bb_enrolments SET sweep_checked_at=$2 WHERE id=$1', [row.id, new Date(time)]);
      let session = await stripe.checkout.sessions.retrieve(row.session_id);
      if (session.status === 'open') {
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
    if (results.some(result => result.status === 'rejected')) throw new Error('One or more open Checkout Sessions could not be reconciled');
  }

  async function draftInvoice(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const row = await sqlOne(db, `UPDATE bb_enrolments
      SET invoice_started_at=COALESCE(invoice_started_at, $2) WHERE id=$1 AND state='paid'
      AND customer_id IS NOT NULL AND route IN ('intro-deposit', 'standard-first') RETURNING *`, [id, new Date(now())]);
    if (!row) throw new UserError(409, 'A verified instalment payment is required.');
    const offer = routes[row.route];
    if (row.invoice_item_id) return { invoice: row.invoice_id, amount: offer.later * 2, dueDates: offer.dueDates };
    if (now() - +new Date(row.invoice_started_at) >= 23 * hour) {
      throw new UserError(409, 'Check Stripe for an existing draft before retrying.');
    }
    const purpose = `Business Builder January 2027 balance. Apply two instalments of ${pounds(offer.later)} on 30 January and 28 February 2027 before sending.`;
    const invoice = row.invoice_id ? await stripe.invoices.retrieve(row.invoice_id) :
      await stripe.invoices.create({
        customer: row.customer_id, currency: 'gbp', collection_method: 'send_invoice', auto_advance: false,
        due_date: Date.parse('2027-02-28T23:59:00Z') / 1000,
        automatic_tax: { enabled: false }, pending_invoice_items_behavior: 'exclude',
        payment_settings: { payment_method_types: ['card'] },
        description: 'Business Builder January 2027 remaining balance',
        metadata: { cohort, enrolment_id: id, route: row.route, operator_schedule: purpose },
      }, { idempotencyKey: 'bb-invoice-' + id });
    if (invoice.status !== 'draft' || invoice.livemode !== settings.live || invoice.customer !== row.customer_id) {
      throw new UserError(409, 'Review the invoice in Stripe.');
    }
    await db.query('UPDATE bb_enrolments SET invoice_id=$2 WHERE id=$1', [id, invoice.id]);
    const item = await stripe.invoiceItems.create({
      customer: row.customer_id, invoice: invoice.id, currency: 'gbp', amount: offer.later * 2,
      description: 'Business Builder January 2027 remaining balance',
    }, { idempotencyKey: 'bb-invoice-item-' + id });
    await db.query('UPDATE bb_enrolments SET invoice_item_id=$2 WHERE id=$1', [id, item.id]);
    return { invoice: invoice.id, amount: offer.later * 2, dueDates: offer.dueDates };
  }

  async function status(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    const row = await sqlOne(db, `SELECT e.id, e.route, e.state, e.session_id, e.payment_intent, e.customer_id,
      e.payment_event, e.paid_at, e.invoice_id, e.invoice_item_id, a.participant_name, a.email, a.accepted_at,
      a.agreement_version, a.agreement_url, a.agreement_sha256, a.declaration, a.offer
      FROM bb_enrolments e LEFT JOIN bb_acceptances a ON a.enrolment_id=e.id WHERE e.id=$1`, [id]);
    if (!row) throw new UserError(404, 'Enrolment unavailable.');
    return row;
  }

  async function releaseRefund(id) {
    if (!uuid.test(id ?? '')) throw new UserError(404, 'Enrolment unavailable.');
    return db.transaction(async q => {
      const row = await sqlOne(q, `SELECT * FROM bb_enrolments WHERE id=$1 AND state='paid' FOR UPDATE`, [id]);
      if (!row || !routes[row.route].intro || now() >= closeAt || (row.invoice_started_at && !row.invoice_id)) {
        throw new UserError(409, 'This introductory place cannot be released.');
      }
      const intent = await stripe.paymentIntents.retrieve(row.payment_intent, { expand: ['latest_charge'] });
      const charge = intent.latest_charge;
      const invoice = row.invoice_id ? await stripe.invoices.retrieve(row.invoice_id) : null;
      if (!charge?.refunded || charge.amount_refunded !== charge.amount ||
          (invoice && (invoice.status !== 'void' || invoice.amount_paid !== 0))) {
        throw new UserError(409, 'Resolve the full refund and any balance invoice in Stripe first.');
      }
      await q.query(`UPDATE bb_enrolments SET state='released' WHERE id=$1`, [id]);
      return { released: true };
    });
  }

  return { invitation, invite, begin, record, sweep, draftInvoice, status, releaseRefund };
}
