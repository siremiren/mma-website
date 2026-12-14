import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import Stripe from 'stripe';
import { checkoutService, digest } from './checkout.mjs';
import { base, closeAt, cohort, config, routes } from './config.mjs';
import { handler } from './http.mjs';

const agreementBytes = 'non-contractual fixture bytes';
const settings = {
  origin: 'https://mma.test', agreementUrl: 'https://mma.test/terms/v1.pdf', agreementVersion: '1.0',
  agreementSha: digest(agreementBytes), live: false, onboarding: 'https://onboarding.test/start?cohort=january',
  prices: Object.fromEntries(Object.keys(routes).map((route, i) => [route, 'price_fixture' + i])),
  webhook: 'whsec_local_fixture', operatorToken: 'local-test-operator-token-never-for-production',
};
const input = { name: 'Test Participant', agreed: true, version: '1.0', sha: settings.agreementSha };
let db, engine, close, now, service, stripe, requests, payments, events;
const start = Date.parse('2026-12-18T10:00:00Z');
const testDatabase = process.env.BB_LOCAL_POSTGRES;

before(async () => {
  if (testDatabase) {
    const parsed = new URL(testDatabase);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.equal(parsed.pathname, '/bb_tests');
    const pool = new pg.Pool({ connectionString: testDatabase, max: 8 });
    engine = { exec: sql => pool.query(sql) };
    close = () => pool.end();
    db = {
      query: (sql, params) => pool.query(sql, params),
      async transaction(work) {
        const conn = await pool.connect();
        try {
          await conn.query('BEGIN');
          const result = await work(conn);
          await conn.query('COMMIT');
          return result;
        } catch (error) {
          await conn.query('ROLLBACK');
          throw error;
        } finally {
          conn.release();
        }
      },
    };
  } else {
    engine = new PGlite();
    db = engine;
    close = () => engine.close();
  }
  await engine.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
});

beforeEach(async () => {
  await engine.exec('TRUNCATE bb_payment_exceptions, bb_acceptances, bb_enrolments');
  now = start;
  requests = [];
  payments = new Map();
  events = 0;
  const issued = new Map();
  const sessionData = new Map();
  const invoiceData = new Map();
  const invoiceItems = new Map();
  stripe = {
    webhooks: new Stripe('sk_test_fixture').webhooks,
    checkout: { sessions: {
      async create(params, { idempotencyKey }) {
        if (issued.has(idempotencyKey)) return sessionData.get(issued.get(idempotencyKey));
        requests.push(params);
        const route = params.metadata.route;
        const id = 'cs_test_S' + requests.length;
        const session = {
          id, url: 'https://checkout.stripe.com/' + id, metadata: params.metadata, mode: 'payment',
          expires_at: params.expires_at, livemode: false, status: 'open', payment_status: 'unpaid',
          currency: 'gbp', amount_total: routes[route].today, client_reference_id: params.client_reference_id,
          customer_details: { email: params.customer_email },
        };
        issued.set(idempotencyKey, id);
        sessionData.set(id, session);
        return session;
      },
      async retrieve(id) { return sessionData.get(id); },
      async expire(id) {
        const row = sessionData.get(id);
        row.status = 'expired';
        return row;
      },
    } },
    prices: { async retrieve(price) {
      const route = Object.keys(settings.prices).find(key => settings.prices[key] === price);
      return { active: true, livemode: false, currency: 'gbp', type: 'one_time', unit_amount: routes[route].today };
    } },
    paymentIntents: { async retrieve(id) { return payments.get(id); } },
    invoices: {
      async create(params, { idempotencyKey }) {
        if (!invoiceData.has(idempotencyKey)) {
          invoiceData.set(idempotencyKey, { ...params, id: 'in_test_' + (invoiceData.size + 1), status: 'draft', livemode: false });
        }
        return invoiceData.get(idempotencyKey);
      },
      async retrieve(id) { return [...invoiceData.values()].find(invoice => invoice.id === id); },
    },
    invoiceItems: {
      async create(params, { idempotencyKey }) {
        if (!invoiceItems.has(idempotencyKey)) invoiceItems.set(idempotencyKey, { ...params, id: 'ii_test_' + (invoiceItems.size + 1) });
        return invoiceItems.get(idempotencyKey);
      },
    },
  };
  service = checkoutService({
    db, stripe, settings, now: () => now,
    fetchAgreement: async () => new Response(agreementBytes),
  });
});

after(() => close?.());

async function invite(route = 'intro-deposit', email = 'participant@example.test') {
  const row = await service.invite(email, route);
  return { id: row.id, token: new URL(row.url).hash.slice(1) };
}

async function issued(route, email) {
  const invitation = await invite(route, email);
  await service.begin(invitation.token, input);
  const status = await service.status(invitation.id);
  return { ...invitation, session: await stripe.checkout.sessions.retrieve(status.session_id) };
}

function eventFor(session, type = 'checkout.session.completed') {
  return { id: 'evt_fixture_' + ++events, livemode: false, created: Math.floor(now / 1000),
    type, data: { object: structuredClone(session) } };
}

function pay(session) {
  const n = payments.size + 1;
  Object.assign(session, { status: 'complete', payment_status: 'paid', customer: 'cus_fixture_' + n, payment_intent: 'pi_fixture_' + n });
  payments.set(session.payment_intent, {
    id: session.payment_intent, status: 'succeeded', amount_received: session.amount_total,
    customer: session.customer, currency: 'gbp', livemode: false,
  });
  return eventFor(session);
}

test('requires an invitation and explicit acceptance of the exact agreement before Stripe', async () => {
  const row = await invite();
  await assert.rejects(service.begin('x', input), { status: 404 });
  await assert.rejects(service.begin(row.token, { ...input, agreed: false }), { status: 400 });
  await assert.rejects(service.begin(row.token, { ...input, sha: 'wrong' }), { status: 400 });
  const unavailable = checkoutService({ db, stripe, settings, now: () => now, fetchAgreement: async () => new Response('changed') });
  await assert.rejects(unavailable.begin(row.token, input), { status: 503 });
  const retrieve = stripe.prices.retrieve;
  stripe.prices.retrieve = async price => ({ ...await retrieve(price), unit_amount: 500 });
  await assert.rejects(service.begin(row.token, input), { status: 503 });
  stripe.prices.retrieve = retrieve;
  assert.equal(requests.length, 0);
  await service.begin(row.token, input);
  const record = await service.status(row.id);
  assert.equal(record.agreement_version, '1.0');
  assert.equal(record.agreement_sha256, settings.agreementSha);
  assert.equal(record.offer.total, 99700);
  assert.equal(record.participant_name, input.name);
  assert.ok(record.accepted_at);
});

test('creates one fixed card-only GBP Checkout Session for each route with unique references', async () => {
  const results = await Promise.all(Object.keys(routes).map((route, n) => issued(route, 'buyer' + n + '@example.test')));
  assert.equal(new Set(results.map(row => row.id)).size, 4);
  for (const row of results) {
    const request = requests.find(params => params.client_reference_id === row.id);
    assert.equal(request.mode, 'payment');
    assert.deepEqual(request.payment_method_types, ['card']);
    assert.equal(request.customer_creation, 'always');
    assert.equal(request.adaptive_pricing.enabled, false);
    assert.equal(request.automatic_tax.enabled, false);
    assert.equal(request.line_items[0].price, settings.prices[request.metadata.route]);
    assert.match(request.success_url, /\{CHECKOUT_SESSION_ID\}$/);
  }
});

test('parallel retries reuse the same session after a Stripe response is lost', async () => {
  const row = await invite();
  const create = stripe.checkout.sessions.create;
  stripe.checkout.sessions.create = async (...args) => {
    await create(...args);
    throw new Error('simulated lost response');
  };
  await assert.rejects(service.begin(row.token, input), /lost response/);
  stripe.checkout.sessions.create = create;
  const urls = await Promise.all([service.begin(row.token, input), service.begin(row.token, input)]);
  assert.equal(urls[0], urls[1]);
  assert.equal(requests.length, 1);
  await assert.rejects(service.invite('PARTICIPANT@example.test', 'standard-full'), { status: 409 });
});

test('allocates exactly 20 across concurrent mixed introductory routes and releases a Stripe-expired place', async () => {
  const invitations = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    invite(i % 2 ? 'intro-full' : 'intro-deposit', 'buyer' + i + '@example.test')));
  const result = await Promise.allSettled(invitations.map(row => service.begin(row.token, input)));
  assert.equal(result.filter(row => row.status === 'fulfilled').length, 20);
  assert.equal(result.filter(row => row.status === 'rejected' && row.reason.status === 409).length, 5);
  const active = await service.status(invitations[result.findIndex(r => r.status === 'fulfilled')].id);
  const expired = await stripe.checkout.sessions.expire(active.session_id);
  await service.record(eventFor(expired, 'checkout.session.expired'));
  assert.equal((await service.status(active.id)).state, 'expired');
  await service.begin(invitations[result.findIndex(r => r.status === 'rejected')].token, input);
  await issued('standard-full', 'standard@example.test');
  assert.equal(requests.length, 22);
});

test('reconciles paid agreement, intent and customer once and ignores unrelated Stripe payments', async () => {
  const row = await issued();
  const signedEvent = pay(row.session);
  await service.record({ ...signedEvent, data: { object: { ...row.session, metadata: {} } } });
  assert.equal((await service.status(row.id)).state, 'open');
  await service.record(signedEvent);
  await service.record(signedEvent);
  const stored = await service.status(row.id);
  assert.equal(stored.state, 'paid');
  assert.equal(stored.payment_intent, row.session.payment_intent);
  assert.equal(stored.payment_event, signedEvent.id);
  assert.equal(stored.customer_id, row.session.customer);
  assert.equal(stored.agreement_url, settings.agreementUrl);
  await assert.rejects(service.begin(row.token, input), { status: 409 });
});

test('holds unpaid snapshots, mismatched amounts, and payers with a different checkout email', async () => {
  const row = await issued();
  const unpaid = eventFor(row.session);
  const paid = pay(row.session);
  await service.record(unpaid);
  assert.equal((await service.status(row.id)).state, 'open');
  row.session.amount_total++;
  await service.record(paid);
  assert.equal((await service.status(row.id)).state, 'open');
  row.session.amount_total--;
  row.session.customer_details.email = 'other@example.test';
  await service.record(eventFor(row.session));
  assert.equal((await service.status(row.id)).state, 'review');
  assert.equal((await db.query('SELECT reason FROM bb_payment_exceptions ORDER BY reason')).rows.length, 2);
});

test('flags a second paid Session for a single reference', async () => {
  const row = await issued();
  await service.record(pay(row.session));
  const second = await stripe.checkout.sessions.create(requests[0], { idempotencyKey: 'independent-fixture' });
  await service.record(pay(second));
  assert.equal((await service.status(row.id)).session_id, row.session.id);
  const { rows } = await db.query('SELECT reason FROM bb_payment_exceptions');
  assert.equal(rows[0].reason, 'second_checkout_session');
});

test('expires Stripe Sessions by the deadline and rejects a payment timestamp at the cutoff', async () => {
  now = closeAt - 40 * 60 * 1000;
  const row = await issued();
  const late = await issued('standard-full', 'late@example.test');
  assert.equal(row.session.expires_at * 1000, closeAt);
  const candidate = await invite('standard-full', 'pending@example.test');
  now = closeAt - 20 * 60 * 1000;
  await assert.rejects(service.begin(candidate.token, input), { status: 409 });
  now = closeAt;
  await service.record(pay(late.session));
  await service.sweep();
  assert.equal((await service.status(row.id)).state, 'expired');
  assert.equal((await service.status(late.id)).state, 'review');
  await assert.rejects(service.invite('new@example.test', 'standard-full'), { status: 409 });
});

test('creates one unsent balance draft against the verified original Customer and none for paid-in-full', async () => {
  for (const [route, amount] of [['intro-deposit', 89800], ['standard-first', 99800]]) {
    const row = await issued(route, route + '@example.test');
    await assert.rejects(service.draftInvoice(row.id), { status: 409 });
    await service.record(pay(row.session));
    const results = await Promise.all([service.draftInvoice(row.id), service.draftInvoice(row.id)]);
    assert.deepEqual(results[0], results[1]);
    const invoice = await stripe.invoices.retrieve(results[0].invoice);
    assert.equal(invoice.customer, row.session.customer);
    assert.equal(invoice.auto_advance, false);
    assert.equal(invoice.collection_method, 'send_invoice');
    assert.equal(results[0].amount, amount);
    assert.deepEqual(results[0].dueDates, ['2027-01-30', '2027-02-28']);
  }
  const full = await issued('intro-full', 'full@example.test');
  await service.record(pay(full.session));
  await assert.rejects(service.draftInvoice(full.id), { status: 409 });
});

test('only releases an introductory paid place after Stripe confirms a full refund', async () => {
  const row = await issued('intro-full');
  await service.record(pay(row.session));
  await assert.rejects(service.releaseRefund(row.id), { status: 409 });
  payments.get(row.session.payment_intent).latest_charge = { amount: 99700, amount_refunded: 99700, refunded: true };
  await service.releaseRefund(row.id);
  assert.equal((await service.status(row.id)).state, 'released');
  await invite();
});

test('validates webhook signatures and redirects verified invitation holders through the server', async () => {
  const portal = handler({ service, stripe, settings, now: () => now });
  const row = await invite();
  const post = (data, origin = settings.origin) => portal(new Request(settings.origin + base + '/', {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams(data),
  }));
  const review = await post({ token: row.token, action: 'review' });
  assert.match(await review.text(), /30 January 2027/);
  assert.equal((await post({ token: row.token, action: 'review' }, 'https://other.test')).status, 404);
  const started = await post({ token: row.token, action: 'accept', name: input.name, agreed: 'yes', version: input.version, sha: input.sha });
  assert.equal(started.status, 303);
  const cookie = started.headers.get('set-cookie').split(';')[0];
  const stored = await service.status(row.id);
  const url = settings.origin + base + '/return?session_id=' + stored.session_id;
  assert.equal((await portal(new Request(url))).status, 404);
  assert.equal((await portal(new Request(url, { headers: { Cookie: cookie } }))).status, 202);
  const payload = JSON.stringify(pay(await stripe.checkout.sessions.retrieve(stored.session_id)));
  const webhook = signature => portal(new Request(settings.origin + base + '/stripe', {
    method: 'POST', headers: { 'stripe-signature': signature }, body: payload,
  }));
  assert.equal((await webhook('invalid')).status, 400);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: settings.webhook });
  assert.equal((await webhook(signature)).status, 200);
  const completed = await portal(new Request(url, { headers: { Cookie: cookie } }));
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.get('location'), settings.onboarding + '&session_id=' + stored.session_id);
});

test('has no active configuration by default and rejects a mismatched Stripe key mode', () => {
  assert.equal(config({}), null);
  assert.throws(() => config({ BB_MODE: 'test', BB_STRIPE_KEY: 'sk_live_fixture' }), /do not match/);
  assert.equal(cohort, 'business-builder-2027-01');
});
