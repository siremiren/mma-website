import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import Stripe from 'stripe';
import { checkoutService, digest } from './checkout.mjs';
import { base, closeAt, cohort, config, enrolmentMonth, january, monthEndSchedule, offerAt, rolling, routes } from './config.mjs';
import { handler } from './http.mjs';
import { captureMailer, sandboxPdf } from './sandbox.mjs';

const agreementBytes = '%PDF-1.4 synthetic contract fixture';
const settings = {
  origin: 'https://mma.test', agreementUrl: 'https://mma.test/terms/v1.pdf', agreementVersion: '1.0',
  agreementSha: digest(agreementBytes), live: false, onboarding: 'https://onboarding.test/start?cohort=january',
  prices: Object.fromEntries(Object.keys(routes).map((route, i) => [route, 'price_fixture' + i])),
  webhook: 'whsec_local_fixture', operatorToken: 'local-test-operator-token-never-for-production',
};
const input = { name: 'Test Participant', agreed: true, version: '1.0', sha: settings.agreementSha };
let db, engine, close, now, service, stripe, requests, payments, events, mail, deliver;
const start = Date.parse('2026-12-18T10:00:00Z');
const testDatabase = process.env.BB_LOCAL_POSTGRES;

before(async () => {
  if (testDatabase) {
    const parsed = new URL(testDatabase);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.equal(parsed.pathname, '/bb_tests');
    const administrator = new pg.Pool({ connectionString: testDatabase, max: 1 });
    await administrator.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='bb_app') THEN CREATE ROLE bb_app NOLOGIN; END IF;
    END $$`);
    const pool = new pg.Pool({ connectionString: testDatabase, max: 8, options: '-c role=bb_app' });
    engine = { exec: sql => administrator.query(sql) };
    close = () => Promise.all([administrator.end(), pool.end()]);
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
  if (testDatabase) {
    await engine.exec(await readFile(new URL('./permissions.sql', import.meta.url), 'utf8'));
    await engine.exec('GRANT SELECT, INSERT ON bb_sandbox_mail TO bb_app');
    await assert.rejects(db.query('UPDATE bb_agreements SET pdf=pdf'), { code: '42501' });
  }
});

beforeEach(async () => {
  await engine.exec('TRUNCATE bb_payment_exceptions, bb_confirmation_queue, bb_acceptances, bb_agreements, bb_enrolments, bb_rate_limits, bb_sandbox_mail');
  now = start;
  requests = [];
  payments = new Map();
  events = 0;
  mail = [];
  deliver = async (message, key) => {
    mail.push({ message, key });
    return 'email_' + mail.length;
  };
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
          created: Math.floor(now / 1000), expires_at: params.expires_at, livemode: false, status: 'open', payment_status: 'unpaid',
          currency: 'gbp', amount_total: (params.metadata.cohort === rolling.id ? rolling.routes : routes)[route].today, client_reference_id: params.client_reference_id,
          customer_details: { email: params.customer_email },
        };
        issued.set(idempotencyKey, id);
        sessionData.set(id, session);
        return session;
      },
      async retrieve(id) { return sessionData.get(id); },
      async *list() { yield* sessionData.values(); },
      async expire(id) {
        const row = sessionData.get(id);
        row.status = 'expired';
        return row;
      },
    } },
    prices: { async retrieve(price) {
      const route = Object.keys(settings.prices).find(key => settings.prices[key] === price);
      const amount = price === 'price_rollingfull' ? 159600 : price === 'price_rollingdeposit' ? 9900 : routes[route].today;
      return { active: true, livemode: false, currency: 'gbp', type: 'one_time', unit_amount: amount };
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
    db, stripe, settings, now: () => now, sendMail: (...args) => deliver(...args),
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

async function fillIntroAllocation() {
  const { rows } = await db.query(`SELECT count(*) AS count FROM bb_enrolments WHERE cohort=$1
    AND state='paid' AND route IN ('intro-full','intro-deposit')`, [cohort]);
  for (let i = Number(rows[0].count); i < 20; i++) {
    await db.query(`INSERT INTO bb_enrolments (id,token_hash,email,cohort,source,invite_expires_at,route,state)
      VALUES ($1,$2,$3,$4,'private',$5,'intro-full','paid')`, [randomUUID(), 'seed-' + i, 'prior-' + i + '@example.test',
      cohort, new Date(closeAt)]);
  }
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
    customer: session.customer, currency: 'gbp', livemode: false, latest_charge: { amount_refunded: 0, created: Math.floor(now / 1000) },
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
  const results = await Promise.all(['intro-full', 'intro-deposit'].map((route, n) => issued(route, 'buyer' + n + '@example.test')));
  for (const row of results) await service.record(pay(row.session));
  await fillIntroAllocation();
  results.push(...await Promise.all(['standard-full', 'standard-first'].map((route, n) => issued(route, 'standard' + n + '@example.test'))));
  assert.equal(new Set(results.map(row => row.id)).size, 4);
  for (const row of results) {
    const request = requests.find(params => params.client_reference_id === row.id);
    assert.equal(request.mode, 'payment');
    assert.deepEqual(request.allowed_payment_method_types, ['card']);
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
  assert.deepEqual(await service.availability(), { intro: false, standard: false, temporary: true });
  const standard = await invite('standard-full', 'standard@example.test');
  await assert.rejects(service.begin(standard.token, input), { status: 409 });
  const active = await service.status(invitations[result.findIndex(r => r.status === 'fulfilled')].id);
  const expired = await stripe.checkout.sessions.expire(active.session_id);
  await service.record(eventFor(expired, 'checkout.session.expired'));
  assert.equal((await service.status(active.id)).state, 'expired');
  await service.begin(invitations[result.findIndex(r => r.status === 'rejected')].token, input);
  assert.equal(requests.length, 21);
  for (const [index, outcome] of result.entries()) {
    if (outcome.status !== 'fulfilled' || invitations[index].id === active.id) continue;
    const paidRow = await service.status(invitations[index].id);
    await service.record(pay(await stripe.checkout.sessions.retrieve(paidRow.session_id)));
  }
  const replacement = await service.status(invitations[result.findIndex(r => r.status === 'rejected')].id);
  await service.record(pay(await stripe.checkout.sessions.retrieve(replacement.session_id)));
  assert.deepEqual(await service.availability(), { intro: false, standard: true, temporary: false });
  await service.begin(standard.token, input);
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

test('Option C permits normal payment and resumption after close, rejects new issuance, and releases only at expiry', async () => {
  now = closeAt - 1000;
  const row = await issued('intro-full', 'row@example.test');
  const late = await issued('intro-deposit', 'late@example.test');
  const candidate = await invite('intro-full', 'pending@example.test');
  assert.equal(row.session.expires_at * 1000, closeAt - 1000 + 60 * 60 * 1000);
  now = closeAt;
  await assert.rejects(service.begin(candidate.token, input), { status: 410 });
  await assert.rejects(service.invite('new@example.test', 'intro-full'), { status: 410 });
  await service.sweep();
  assert.equal((await service.status(row.id)).state, 'open');
  assert.match(await service.begin(late.token, {}), /checkout.stripe.com/);
  now += 20 * 60 * 1000;
  await service.record(pay(late.session));
  assert.equal((await service.status(late.id)).state, 'paid');
  now = row.session.expires_at * 1000;
  await service.sweep();
  assert.equal((await service.status(row.id)).state, 'expired');
});

test('does not retry unbound Stripe issuance after close and rejects a post-cutoff Stripe creation race', async () => {
  now = closeAt - 1000;
  const row = await invite();
  const create = stripe.checkout.sessions.create;
  stripe.checkout.sessions.create = async () => { throw new Error('unknown Stripe outcome'); };
  await assert.rejects(service.begin(row.token, input), /unknown Stripe outcome/);
  now = closeAt;
  await assert.rejects(service.begin(row.token, {}), { status: 410 });
  assert.equal(requests.length, 0);
  now = closeAt - 1000;
  const other = await invite('intro-full', 'other@example.test');
  stripe.checkout.sessions.create = async (...args) => {
    now = closeAt;
    return create(...args);
  };
  await assert.rejects(service.begin(other.token, input), { status: 410 });
  const bound = await service.status(other.id);
  const session = await stripe.checkout.sessions.retrieve(bound.session_id);
  assert.equal(session.status, 'expired');
});

test('creates one unsent balance draft against the verified original Customer and none for paid-in-full', async () => {
  for (const [route, amount] of [['intro-deposit', 89800], ['standard-first', 99800]]) {
    if (route === 'standard-first') await fillIntroAllocation();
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
  const full = await issued('standard-full', 'full@example.test');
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
  assert.equal(review.headers.get('referrer-policy'), 'same-origin');
  assert.match(review.headers.get('content-security-policy'), /form-action 'self' https:\/\/checkout\.stripe\.com/);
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

test('upfront-only mode hides and blocks new instalments while retaining issued checkouts', async () => {
  const prior = await issued('intro-deposit', 'prior-instalment@example.test');
  const pending = await invite('intro-deposit', 'pending-instalment@example.test');
  const upfrontSettings = { ...settings, allowInstalments: false };
  const upfront = checkoutService({ db, stripe, settings: upfrontSettings, now: () => now,
    fetchAgreement: async () => new Response(agreementBytes), sendMail: (...args) => deliver(...args) });
  const portal = handler({ service: upfront, stripe, settings: upfrontSettings, now: () => now });
  const page = await portal(new Request(settings.origin + base + '/'));
  const body = await page.text();
  assert.match(body, /intro-full/);
  assert.doesNotMatch(body, /intro-deposit/);
  await assert.rejects(upfront.requestLink('disabled@example.test', 'intro-deposit', '192.0.2.10'), { status: 409 });
  await assert.rejects(upfront.invite('disabled@example.test', 'intro-deposit'), { status: 409 });
  await assert.rejects(upfront.begin(pending.token, input), { status: 409 });
  assert.equal(await upfront.begin(prior.token, {}), prior.session.url);
  await upfront.record(pay(prior.session));
  assert.equal((await upfront.status(prior.id)).state, 'paid');
  const active = await upfront.invite('upfront@example.test', 'intro-full');
  await upfront.begin(new URL(active.url).hash.slice(1), input);
  assert.equal(requests.length, 2);
  assert.match(requests[1].custom_text.submit.message, /Starts 12 January 2027.*Six-week intensive.*12 months.*£997\.00/);
});

test('verifies payment and confirms by email without an onboarding URL', async () => {
  const fallback = { ...settings, onboarding: null };
  const manual = checkoutService({ db, stripe, settings: fallback, now: () => now,
    fetchAgreement: async () => new Response(agreementBytes), sendMail: (message, key) => deliver(message, key) });
  const portal = handler({ service: manual, stripe, settings: fallback, now: () => now });
  const invitation = await manual.invite('manual-handoff@example.test', 'intro-deposit');
  const token = new URL(invitation.url).hash.slice(1);
  await manual.begin(token, input);
  const record = await manual.status(invitation.id);
  const returned = new Request(fallback.origin + base + '/return?session_id=' + record.session_id,
    { headers: { Cookie: '__Host-bb-invitation=' + token } });
  assert.equal((await portal(returned)).status, 202);
  await manual.record(pay(await stripe.checkout.sessions.retrieve(record.session_id)));
  await manual.sendConfirmation(record.id);
  const confirmed = await portal(returned);
  assert.equal(confirmed.status, 200);
  assert.match(await confirmed.text(), /Payment confirmed.*joining details separately/s);
  assert.match(mail.at(-1).message.text, /joining details separately/);
  assert.equal(Buffer.from(mail.at(-1).message.attachments[0].content, 'base64').toString(), agreementBytes);
});

test('public email verification leads through the same acceptance gate without reserving on request', async () => {
  const portal = handler({ service, stripe, settings, now: () => now });
  const publicPost = data => portal(new Request(settings.origin + base + '/', {
    method: 'POST', headers: { Origin: settings.origin }, body: new URLSearchParams(data),
  }), { ip: '192.0.2.10' });
  const page = await portal(new Request(settings.origin + base + '/'));
  assert.match(await page.text(), /Email my enrolment link/);
  for (const [index, route] of ['intro-full', 'intro-deposit', 'standard-full', 'standard-first'].entries()) {
    if (index === 2) await fillIntroAllocation();
    const email = 'public' + index + '@example.test';
    const sent = await publicPost({ action: 'request-link', email, route, referral: 'affiliate-01' });
    assert.equal(sent.status, 200);
    assert.equal(requests.length, index);
    assert.equal(mail[index].message.to, email);
    assert.doesNotMatch(await sent.text(), /#[a-f0-9]{64}/);
    const token = mail[index].message.text.match(/#([a-f0-9]{64})/)[1];
    await assert.rejects(service.begin(token, { ...input, agreed: false }), { status: 400 });
    const review = await publicPost({ action: 'review', token });
    assert.match(await review.text(), new RegExp(routes[route].label));
    const checkout = await publicPost({ action: 'accept', token, name: input.name, agreed: 'yes', version: input.version, sha: input.sha });
    assert.equal(checkout.status, 303);
    assert.equal(requests.length, index + 1);
    const record = await service.invitation(token);
    assert.equal(record.source, 'public');
    assert.equal(record.referral_code, 'affiliate-01');
    await service.record(pay(await stripe.checkout.sessions.retrieve(record.session_id)));
  }
});

test('public link requests are capped and do not reveal an existing active email', async () => {
  const address = '192.0.2.11';
  for (let i = 0; i < 9; i++) {
    assert.deepEqual(await service.requestLink('rate' + i + '@example.test', 'intro-full', address), { requested: true });
  }
  assert.equal(mail.length, 6);
  assert.deepEqual(await service.requestLink('rate1@example.test', 'intro-full', '192.0.2.12'), { requested: true });
  assert.equal(mail.length, 6);
  now += 31 * 60 * 1000;
  const deadToken = mail[0].message.text.match(/#([a-f0-9]{64})/)[1];
  await assert.rejects(service.invitation(deadToken), { status: 404 });
  await service.requestLink('rate1@example.test', 'intro-full', '192.0.2.12');
  assert.equal(mail.length, 7);
  assert.equal(requests.length, 0);
});

test('sends one durable agreement confirmation after verified payment and retries safely', async () => {
  const row = await issued();
  assert.deepEqual(await service.sendConfirmation(row.id), { submitted: false });
  const event = pay(row.session);
  await service.record(event);
  await service.record(event);
  deliver = async () => { throw new Error('fixture transport timeout'); };
  await assert.rejects(service.sendConfirmation(row.id), /timeout/);
  assert.deepEqual(await service.sendConfirmation(row.id), { submitted: false });
  now += 6 * 60 * 1000;
  deliver = async (message, key) => { mail.push({ message, key }); return 'resend_fixture'; };
  await Promise.all([service.sendConfirmation(row.id), service.sendConfirmation(row.id)]);
  assert.equal(mail.length, 1);
  const { key, message } = mail[0];
  assert.equal(key, 'bb-contract-' + row.id);
  assert.equal(Buffer.from(message.attachments[0].content, 'base64').toString(), agreementBytes);
  assert.match(message.text, /£997\.00/);
  assert.match(message.text, /£449\.00 due on 30 January 2027/);
  assert.match(message.text, /£449\.00 due on 28 February 2027/);
  assert.match(message.text, /Payment confirmed: 18 December 2026.*UK date/);
  assert.match(message.text, /To cancel, email info@mindandmethodacademy.com/);
  assert.match(message.text, /section 8 and Appendix A/);
  assert.equal((await service.status(row.id)).confirmation_provider_id, 'resend_fixture');
});

test('subsequent cohort settings do not change an existing acceptance, balance or confirmation', async () => {
  const row = await issued();
  await service.record(pay(row.session));
  const future = { ...january, id: 'business-builder-2027-02', label: 'Future test cohort', routes: structuredClone(routes) };
  future.routes['intro-deposit'].later = 40000;
  const changed = checkoutService({ db, stripe, settings: { ...settings, programme: future }, now: () => now,
    sendMail: (...args) => deliver(...args) });
  assert.equal((await changed.draftInvoice(row.id)).amount, 89800);
  await changed.sendConfirmation(row.id);
  assert.match(mail[0].message.text, /January 2027/);
  assert.equal((await changed.status(row.id)).offer.total, 99700);
  const repeated = await changed.invite('participant@example.test', 'intro-full');
  assert.notEqual(repeated.id, row.id);
});

test('recovers a lost Stripe create response and releases a proven unused reservation after expiry', async () => {
  const neverCreated = await invite('intro-full', 'unreached@example.test');
  const lost = await invite('intro-deposit', 'lost@example.test');
  const create = stripe.checkout.sessions.create;
  stripe.checkout.sessions.create = async () => { throw new Error('not sent'); };
  await assert.rejects(service.begin(neverCreated.token, input), /not sent/);
  stripe.checkout.sessions.create = async (...args) => {
    await create(...args);
    throw new Error('reply lost');
  };
  await assert.rejects(service.begin(lost.token, input), /reply lost/);
  await assert.rejects(service.resolveUnbound(neverCreated.id), { status: 409 });
  now += 66 * 60 * 1000;
  assert.deepEqual(await service.resolveUnbound(neverCreated.id), { released: true });
  const storedSession = await stripe.checkout.sessions.retrieve('cs_test_S1');
  assert.deepEqual(await service.resolveUnbound(lost.id), { released: false, sessionId: storedSession.id, status: 'open' });
  await stripe.checkout.sessions.expire(storedSession.id);
  assert.deepEqual(await service.resolveUnbound(lost.id), { released: true });
});

test('rollback pauses new issuance but existing Session payment, contract mail and reconciliation still work', async () => {
  const row = await issued('intro-full');
  const other = await invite('intro-deposit', 'paused@example.test');
  const paused = checkoutService({ db, stripe, settings: { ...settings, paused: true }, now: () => now,
    sendMail: (...args) => deliver(...args) });
  await assert.rejects(paused.invite('fresh@example.test', 'intro-full'), { status: 503 });
  await assert.rejects(paused.begin(other.token, input), { status: 503 });
  assert.match(await paused.begin(row.token, input), /checkout.stripe.com/);
  await paused.record(pay(row.session));
  await paused.sweep();
  assert.equal((await paused.status(row.id)).enrolled, true);
  assert.equal(mail.length, 1);
});

test('a declined payment stays pending and reuses Checkout when the customer retries', async () => {
  const row = await issued();
  await service.record(eventFor({ ...row.session, payment_status: 'unpaid' }, 'payment_intent.payment_failed'));
  assert.equal((await service.status(row.id)).state, 'open');
  assert.match(await service.begin(row.token, input), /cs_test_S1$/);
  const successful = pay(row.session);
  now = row.session.expires_at * 1000 + 2000; // signed delivery may occur after expiry
  await service.record({ ...successful, created: now / 1000 });
  const result = await service.status(row.id);
  assert.equal(result.state, 'paid');
  assert.equal(result.paymentsComplete, false);
  assert.equal(requests.length, 1);
});

test('surfaces cross-address same-name candidates for operator review', async () => {
  const first = await issued('intro-full', 'first@example.test');
  const second = await issued('intro-deposit', 'second@example.test');
  await service.record(pay(first.session));
  const [candidate] = await service.duplicateCandidates();
  assert.deepEqual(new Set(candidate.enrolment_ids), new Set([first.id, second.id]));
  assert.equal((await service.status(second.id)).state, 'open');
});

test('hosted sandbox capture is private, synthetic, and provides its own fixture PDF and onboarding URL', async () => {
  const sandbox = { ...settings, captureMail: true, sandboxAccess: 'test-browser-password-32-characters', agreementSha: digest(sandboxPdf) };
  const simulated = checkoutService({ db, stripe, settings: sandbox, now: () => now,
    fetchAgreement: async () => new Response(sandboxPdf), sendMail: captureMailer(db) });
  const qa = handler({ service: simulated, stripe, settings: sandbox, now: () => now });
  const auth = 'Basic ' + Buffer.from('qa:' + sandbox.sandboxAccess).toString('base64');
  const pdfUrl = settings.origin + base + '/sandbox/fixture.pdf';
  assert.equal((await qa(new Request(pdfUrl))).status, 401);
  const pdf = await qa(new Request(pdfUrl, { headers: { Authorization: auth } }));
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(digest(Buffer.from(await pdf.arrayBuffer())), sandbox.agreementSha);
  await assert.rejects(simulated.requestLink('real@example.org', 'intro-full', '192.0.2.20'), { status: 400 });
  await simulated.requestLink('capture@example.test', 'intro-full', '192.0.2.20');
  const result = await qa(new Request(settings.origin + base + '/operator', {
    method: 'POST', headers: { Authorization: 'Bearer ' + settings.operatorToken },
    body: JSON.stringify({ action: 'sandbox-mail', email: 'capture@example.test' }),
  }));
  assert.match((await result.json())[0].message.text, /#[a-f0-9]{64}/);
  assert.equal((await qa(new Request(settings.origin + base + '/sandbox/onboarding', { headers: { Authorization: auth } }))).status, 200);
  assert.equal((await handler({ service, stripe, settings, now: () => now })(new Request(pdfUrl))).status, 404);
});

const rollingAgreementBytes = await readFile(new URL('../../business-builder/terms/business-builder-participant-agreement-v1.2.pdf', import.meta.url));
const rollingSettings = { ...settings, programme: rolling,
  agreementUrl: 'https://mma.test/business-builder/terms/business-builder-participant-agreement-v1.2.pdf',
  agreementVersion: '1.2', agreementSha: digest(rollingAgreementBytes), prices: { 'standard-full': 'price_rollingfull', 'standard-first': 'price_rollingdeposit' } };
const rollingInput = { ...input, version: rollingSettings.agreementVersion, sha: rollingSettings.agreementSha };
function rollingService() {
  return checkoutService({ db, stripe, settings: rollingSettings, now: () => now,
    fetchAgreement: async () => new Response(rollingAgreementBytes), sendMail: (...args) => deliver(...args) });
}

test('rolling dates use UK calendar month ends across years, leap years and British Summer Time', () => {
  for (const [date, expected] of [
    ['2026-12-24T12:00:00Z', ['2027-01-31', '2027-02-28', '2027-03-31']],
    ['2027-01-12T12:00:00Z', ['2027-02-28', '2027-03-31', '2027-04-30']],
    ['2028-01-31T12:00:00Z', ['2028-02-29', '2028-03-31', '2028-04-30']],
    ['2027-06-30T23:30:00Z', ['2027-08-31', '2027-09-30', '2027-10-31']],
  ]) assert.deepEqual(monthEndSchedule(Date.parse(date)), expected);
  assert.deepEqual(offerAt(rolling, 'standard-full', Date.parse('2027-01-12')).dueDates, []);
  assert.equal(enrolmentMonth(Date.parse('2027-06-30T23:30:00Z')), '2027-07');
});

test('rolling landing, reviewed agreement, Stripe amount, accepted offer, confirmation and draft invoice agree', async () => {
  now = Date.parse('2026-12-24T12:00:00Z');
  const changed = rollingService();
  const portal = handler({ service: changed, stripe, settings: rollingSettings, now: () => now });
  const post = data => portal(new Request(settings.origin + base + '/', { method: 'POST',
    headers: { Origin: settings.origin }, body: new URLSearchParams(data) }), { ip: '192.0.2.1' });
  const html = await (await portal(new Request(settings.origin + base + '/'))).text();
  assert.match(html, /£1,596\.00/);
  assert.match(html, /£99\.00/);
  for (const date of ['31 January 2027','28 February 2027','31 March 2027']) assert.match(html, new RegExp(date));
  assert.doesNotMatch(html, /£997|£449|Enrolment closes|Introductory/);
  for (const [route, initial] of [['standard-first', 9900], ['standard-full', 159600]]) {
    const invited = await changed.invite(route + '@example.test', route);
    const token = new URL(invited.url).hash.slice(1);
    const review = await post({ action: 'review', token });
    const reviewText = await review.text();
    assert.match(reviewText, /Total programme fee <strong>£1,596\.00/);
    assert.match(reviewText, /six weekly 60-minute one-to-one/);
    assert.match(reviewText, /Your start date is agreed individually/);
    assert.match(reviewText, /version 1\.2/);
    assert.doesNotMatch(reviewText, /12 months of access|90-minute|January cohort|12 January 2027/);
    const payment = await post({ action: 'accept', token, name: rollingInput.name, agreed: 'yes', version: rollingInput.version,
      sha: rollingInput.sha, enrolmentMonth: '2026-12' });
    assert.equal(payment.status, 303);
    const record = await changed.status(invited.id);
    assert.equal(record.offer.total, 159600);
    assert.equal(record.agreement_version, '1.2');
    assert.equal(record.agreement_sha256, rollingSettings.agreementSha);
    assert.match(requests.at(-1).custom_text.submit.message, /60-minute one-to-one/);
    assert.doesNotMatch(requests.at(-1).custom_text.submit.message, /12 months of access|90-minute/);
    assert.equal(record.offer.today, initial);
    const session = await stripe.checkout.sessions.retrieve(record.session_id);
    assert.equal(session.amount_total, initial);
    await changed.record(pay(session));
    await changed.sendConfirmation(invited.id);
    assert.match(mail.at(-1).message.text, /Total programme fee: £1,596\.00/);
    assert.match(mail.at(-1).message.text, /60-minute one-to-one/);
    assert.match(mail.at(-1).message.text, /version 1\.2/);
    assert.deepEqual(Buffer.from(mail.at(-1).message.attachments[0].content,'base64'), rollingAgreementBytes);
    if (route === 'standard-first') {
      assert.deepEqual(record.offer.dueDates, ['2027-01-31','2027-02-28','2027-03-31']);
      assert.match(mail.at(-1).message.text, /£499\.00 due on 31 March 2027/);
      const draft = await changed.draftInvoice(invited.id);
      assert.equal(draft.amount, 149700);
      assert.deepEqual(draft.dueDates, record.offer.dueDates);
      assert.equal((await changed.draftInvoice(invited.id)).amount, 149700);
    } else {
      await assert.rejects(changed.draftInvoice(invited.id), {status: 409});
    }
  }
});

test('new January enrolments receive February to April dates and stale monthly reviews cannot silently change dates', async () => {
  now = Date.parse('2027-01-12T12:00:00Z');
  const changed = rollingService();
  const invite = await changed.invite('jan@example.test', 'standard-first');
  const token = new URL(invite.url).hash.slice(1);
  await assert.rejects(changed.begin(token, { ...rollingInput, enrolmentMonth: '2026-12' }), { status: 409 });
  await changed.begin(token, { ...rollingInput, enrolmentMonth: '2027-01' });
  assert.deepEqual((await changed.status(invite.id)).offer.dueDates, ['2027-02-28','2027-03-31','2027-04-30']);
  now = Date.parse('2027-01-31T23:05:00Z');
  const boundary = await changed.invite('boundary@example.test', 'standard-first');
  const boundaryToken = new URL(boundary.url).hash.slice(1);
  await assert.rejects(changed.begin(boundaryToken, { ...rollingInput, enrolmentMonth: '2027-01' }), {status:409});
  assert.equal((await changed.status(boundary.id)).state, 'invited');
});

test('old accepted enrolments keep their original amount and invoice after enabling rolling pricing', async () => {
  const old = await issued('intro-deposit', 'historical@example.test');
  // Let the old checkout complete while the new offer is configured.
  const changed = rollingService();
  await changed.record(pay(old.session));
  assert.equal((await changed.status(old.id)).offer.total, 99700);
  assert.equal((await changed.draftInvoice(old.id)).amount, 89800);
  assert.deepEqual((await changed.draftInvoice(old.id)).dueDates, ['2027-01-30','2027-02-28']);
  await changed.sendConfirmation(old.id);
  assert.match(mail.at(-1).message.text, /£449\.00 due on 30 January 2027/);
});

test('rolling public enrolment is available after the former deadline and start date, with the new individual agreement', async () => {
  now = Date.parse('2027-04-15T12:00:00Z');
  const changed = rollingService();
  const portal = handler({ service: changed, stripe, settings: rollingSettings, now: () => now });
  const form = await portal(new Request(settings.origin + base + '/'));
  assert.equal(form.status, 200);
  const html = await form.text();
  assert.match(html, /31 May 2027/);
  assert.match(html, /30 June 2027/);
  assert.match(html, /31 July 2027/);
  assert.doesNotMatch(html, /January 2027|Enrolment closes|Introductory/);
  await changed.requestLink('new-april@example.test', 'standard-first', '192.0.2.1');
  const token = mail.at(-1).message.text.match(/#([a-f0-9]{64})/)[1];
  await assert.rejects(changed.begin(token, { ...input, enrolmentMonth: '2027-04' }), {status:400});
  const url = await changed.begin(token, { ...rollingInput, enrolmentMonth: '2027-04' });
  assert.match(url, /checkout.stripe.com/);
  assert.deepEqual(requests.at(-1).line_items, [{ price: 'price_rollingdeposit', quantity: 1 }]);
});
