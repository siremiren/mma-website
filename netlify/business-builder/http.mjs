import { randomBytes, timingSafeEqual } from 'node:crypto';
import { base, day, deadline, declaration, enrolmentMonth, offerAt, pounds, startDescription, windowEnd } from './config.mjs';
import { sandboxPdf } from './sandbox.mjs';
import { UserError } from './checkout.mjs';
import { enrolmentStyle } from './enrolment-style.mjs';

const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff',
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const json = (value, status = 200) => Response.json(value, { status, headers });
const unavailable = () => json({ error: 'Enrolment is unavailable.' }, 404);
const field = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const cookieName = '__Host-bb-invitation';

const cohortLabel = programme => programme.label.replace(/^Business Builder\s+[—–-]\s+/i, '');
const stripeNote = `<p class="secure"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>Payments are processed securely by Stripe.</p>`;

function page(title, content, { status = 200, nonce = randomBytes(16).toString('base64'), stage = 1, cohort = '' } = {}) {
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'none'`;
  const progress = ['Payment option', 'Agreement', 'Payment'].map((step, index) =>
    `<li${stage === index + 1 ? ' aria-current="step"' : ''}><span class="step-marker" aria-hidden="true">${index + 1}</span>${step}</li>`).join('');
  return new Response(`<!doctype html><html lang="en-GB"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} | Mind and Method Academy</title>
  <style nonce="${nonce}">${enrolmentStyle}</style>
  <a class="skip-link" href="#enrolment">Skip to enrolment</a>
  <header class="masthead"><div class="shell brand" aria-label="Mind and Method Academy">
    <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg></span>
    <span>Mind <b>&amp;</b> Method</span>
  </div></header>
  <main class="shell" id="enrolment" tabindex="-1">
    <div class="heading">${cohort ? `<p class="eyebrow">${escape(cohort)}</p>` : ''}<h1>${escape(title)}</h1></div>
    <ol class="steps" aria-label="Enrolment progress">${progress}</ol>
    <div class="panel">${content}</div>
  </main>
  <footer class="footer"><div class="shell"><p>Mind and Method Academy Ltd · Company no. 16932969</p>
    <div class="footer-links"><a href="/privacy/">Privacy</a><a href="/contact/">Contact</a></div>
  </div></footer></html>`, {
    status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Referrer-Policy': 'same-origin' },
  });
}

function paymentCard(route, offer, checked) {
  const schedule = offer.dueDates.map(due => `<span>${pounds(offer.later)} on ${escape(day(due))}</span>`).join('');
  return `<label class="payment-card">
    <span class="payment-label">${escape(offer.label)}</span>
    <input type="radio" name="route" value="${escape(route)}" required${checked ? ' checked' : ''}>
    <span class="payment-amount"><strong class="amount">${pounds(offer.today)}</strong> <span>today</span></span>
    <span class="payment-terms">${schedule || '<span>No further instalments</span>'}
      <span class="payment-total">Total programme fee ${pounds(offer.total)}</span>
    </span>
  </label>`;
}

async function landing(service, now, token, paused, referral) {
  const programme = service.programme;
  const opens = Date.parse(programme.opensAt);
  const closes = windowEnd(programme);
  const open = !paused && now() >= opens && now() < closes;
  let resume = '';
  if (token) {
    try {
      const row = await service.invitation(token);
      if (['creating', 'open'].includes(row.state)) {
        resume = `<form class="form" action="${base}/" method="post">${field('action', 'review')}${field('token', token)}
          <button class="secondary" type="submit">Resume my checkout</button></form>`;
      }
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
    }
  }
  const nonce = randomBytes(16).toString('base64');
  const available = open ? await service.availability() : { intro: false, standard: false };
  const options = Object.entries(programme.routes).filter(([route, offer]) =>
    service.routeEnabled(route) && (offer.intro ? available.intro : available.standard));
  const publicForm = options.length ? `<p class="intro">We’ll email you a link to review the agreement and continue to Stripe.</p>
    <form class="form" action="${base}/" method="post">${field('action', 'request-link')}${field('referral', referral)}
      <fieldset><legend>Choose a payment option</legend><div class="options">${options.map(([route, offer], index) =>
        paymentCard(route, offerAt(programme, route, now()), index === 0)).join('')}</div></fieldset>
      <label class="field"><span>Email address</span><input name="email" type="email" autocomplete="email" required maxlength="254"></label>
      <div><button type="submit">Email my enrolment link</button>${stripeNote}</div>
    </form>` : '';
  const notice = available.temporary ? '<p>The remaining introductory places are temporarily reserved. Check again shortly.</p>' : '';
  const invitationForm = `<details id="private" class="recovery"><summary>Already have an enrolment link?</summary>
    <form class="form" action="${base}/" method="post">${field('action', 'review')}
      <label class="field"><span>Invitation code</span><input name="token" id="invite-code" required pattern="[a-f0-9]{64}" autocomplete="off"></label>
      <button class="secondary" type="submit">Review agreement or resume checkout</button>
    </form></details><script nonce="${nonce}">
    const token = location.hash.slice(1);
    if (/^[a-f0-9]{64}$/.test(token)) {
      document.querySelector('#private').open = true;
      document.querySelector('#invite-code').value = token;
      history.replaceState(null, '', location.pathname);
    }
    </script>`;
  const description = paused ? '<p>New enrolments are temporarily paused. Existing Stripe checkouts remain payable until they expire.</p>' : now() >= closes ?
    '<p>New enrolments have closed. If you already have a Stripe checkout, you can pay until that checkout expires.</p>' :
    (now() < opens ? `<p>Enrolment opens ${escape(deadline(opens))}.</p>` :
      (programme.rolling ? '<p>Issued Stripe checkouts remain payable for up to 60 minutes.</p>' : `<p class="deadline"><strong>Enrolment closes ${escape(deadline(closes))}.</strong> Issued Stripe checkouts remain payable for up to 60 minutes.</p>`));
  return page('Business Builder enrolment', (options.length ? notice + resume + publicForm + description : description + notice + resume) + invitationForm,
    { status: now() >= closes && !resume ? 410 : 200, nonce, cohort: cohortLabel(programme) });
}

function agreementForm(settings, service, row, token, now) {
  const programme = service.programme;
  if (['creating', 'open'].includes(row.state)) {
    return page('Resume your checkout', `<p>Your agreement has been recorded.</p><form class="form" action="${base}/" method="post">
      ${field('action', 'accept')}${field('token', token)}<button type="submit">Continue to Stripe</button>${stripeNote}</form>`,
      { stage: 3, cohort: cohortLabel(programme) });
  }
  if (row.state !== 'invited' || row.cohort !== programme.id || !service.routeEnabled(row.route) || now() >= windowEnd(programme)) {
    return page('Invitation unavailable', '<p>Contact Mind and Method Academy about this enrolment.</p>',
      { status: 409, stage: 2, cohort: cohortLabel(programme) });
  }
  const reviewTime = now();
  const offer = offerAt(programme, row.route, reviewTime);
  const schedule = offer.dueDates.map(due => `<li>${pounds(offer.later)} on ${escape(day(due))}</li>`).join('');
  return page('Review your agreement', `<section class="review-summary"><h2>${escape(offer.label)}</h2>
    <p>${escape(startDescription(programme))} Six-week intensive, six months of education and support, and 12 months of access to learning materials.</p>
    <p>Total programme fee <strong>${pounds(offer.total)}</strong>.</p>
    <ul><li>${pounds(offer.today)} today</li>${schedule}</ul></section>
    <p class="hint">Enrolment email: <strong>${escape(row.email)}</strong></p>
    <p><a class="legal-link" href="${escape(settings.agreementUrl)}" target="_blank" rel="noopener">Read and save the Participant Agreement, version ${escape(settings.agreementVersion)} (PDF)</a></p>
    <form class="form" action="${base}/" method="post">${field('action', 'accept')}${field('token', token)}
      ${field('version', settings.agreementVersion)}${field('sha', settings.agreementSha)}${programme.rolling && offer.later ? field('enrolmentMonth', enrolmentMonth(reviewTime)) : ''}
      <label class="field"><span>Full legal name</span><input name="name" autocomplete="name" required minlength="2" maxlength="150"></label>
      <label class="checkbox-field"><input type="checkbox" name="agreed" value="yes" required> ${escape(declaration)}</label>
      <div><button type="submit">Continue to Stripe to pay ${pounds(offer.today)}</button>${stripeNote}</div>
    </form>`, { stage: 2, cohort: cohortLabel(programme) });
}

function validBearer(request, token) {
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function redirect(location, token) {
  const allHeaders = { ...headers, Location: location };
  if (token) allHeaders['Set-Cookie'] = `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=7200`;
  return new Response(null, { status: 303, headers: allHeaders });
}

export function handler({ service, stripe, settings, now = Date.now }) {
  return async (request, context = {}) => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '');
    const operator = path === base + '/operator';
    const cohort = cohortLabel(service.programme);
    let stage = path === base + '/return' ? 3 : 1;
    const tokenFromCookie = () => request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-bb-invitation=([a-f0-9]{64})(?:;|$)/)?.[1];
    try {
      if (settings.sandboxAccess && !operator && path !== base + '/stripe') {
        const supplied = Buffer.from(request.headers.get('authorization') ?? '');
        const expected = Buffer.from('Basic ' + Buffer.from('qa:' + settings.sandboxAccess).toString('base64'));
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
          return new Response('Private payment sandbox', { status: 401, headers: {
            ...headers, 'WWW-Authenticate': 'Basic realm="Business Builder sandbox"',
          } });
        }
      }
      if (!settings.live && settings.sandboxAccess && request.method === 'GET') {
        if (path === base + '/sandbox/fixture.pdf') return new Response(sandboxPdf, {
          headers: { ...headers, 'Content-Type': 'application/pdf' },
        });
        if (path === base + '/sandbox/onboarding') return page('Synthetic onboarding destination',
          '<p>Isolated test destination. No training access or payment obligation is created here.</p>');
      }
      if (path === base + '/stripe' && request.method === 'POST') {
        let event;
        try {
          event = stripe.webhooks.constructEvent(await request.text(), request.headers.get('stripe-signature'), settings.webhook);
        } catch {
          return json({ error: 'Invalid Stripe signature.' }, 400);
        }
        await service.record(event);
        return json({ received: true });
      }
      if (operator && request.method === 'POST') {
        if (!validBearer(request, settings.operatorToken)) return unavailable();
        const input = await request.json();
        if (input.action === 'invite') return json(await service.invite(input.email, input.route, input.referral), 201);
        if (input.action === 'status') return json(await service.status(input.id));
        if (input.action === 'resolve-unbound') return json(await service.resolveUnbound(input.id));
        if (input.action === 'sandbox-mail') return json(await service.sandboxMail(input.email));
        if (input.action === 'duplicate-candidates') return json(await service.duplicateCandidates());
        if (input.action === 'payment-exceptions') return json(await service.exceptions());
        if (input.action === 'submit-confirmation') return json(await service.sendConfirmation(input.id));
        if (input.action === 'draft-invoice') return json(await service.draftInvoice(input.id));
        if (input.action === 'release-refunded-place') return json(await service.releaseRefund(input.id));
        return json({ error: 'Unknown operation.' }, 400);
      }
      if (path === base + '/return' && request.method === 'GET') {
        const sessionId = url.searchParams.get('session_id');
        const token = tokenFromCookie();
        const row = await service.invitation(token);
        if (!/^cs_(test|live)_[a-zA-Z0-9]+$/.test(sessionId ?? '') ||
            sessionId !== row.session_id) return unavailable();
        if (row.state === 'paid') {
          const onboarding = await service.onboardingFor(row.id);
          if (!onboarding) return page('Payment confirmed', '<p>Check your email for your enrolment confirmation and Participant Agreement. Mind and Method Academy will email your joining details separately.</p>', { stage, cohort });
          const destination = new URL(onboarding);
          destination.searchParams.set('session_id', sessionId);
          return redirect(destination.href);
        }
        if (['open', 'creating'].includes(row.state)) {
          return page('We are verifying your payment', `<p>Reload this page to check again. If it still shows this message, contact Mind and Method Academy.</p>
            <p><a class="legal-link" href="${base}/return?session_id=${escape(sessionId)}">Check payment status</a></p>`, { status: 202, stage, cohort });
        }
        return page('Payment needs review', '<p>Contact Mind and Method Academy for help with your enrolment.</p>', { status: 409, stage, cohort });
      }
      if (path === base && request.method === 'GET') return await landing(service, now, tokenFromCookie(), settings.paused,
        /^[a-zA-Z0-9_-]{1,32}$/.test(url.searchParams.get('ref') ?? '') ? url.searchParams.get('ref') : '');
      if (path === base && request.method === 'POST') {
        if (request.headers.get('origin') !== settings.origin) return unavailable();
        if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ||
            Number(request.headers.get('content-length')) > 4096) return unavailable();
        const body = await request.text();
        if (Buffer.byteLength(body) > 4096) return unavailable();
        const form = new URLSearchParams(body);
        const token = form.get('token');
        if (form.get('action') === 'request-link') {
          await service.requestLink(form.get('email'), form.get('route'), context.ip, form.get('referral'));
          return page('Check your email', '<p>If an enrolment link can be issued for that email address, you’ll receive it shortly. Check your spam folder. If you already have a link, use it.</p>', { stage, cohort });
        }
        stage = 2;
        if (form.get('action') === 'review') return agreementForm(settings, service, await service.invitation(token), token, now);
        if (form.get('action') !== 'accept') return unavailable();
        const checkout = await service.begin(token, {
          name: form.get('name'), agreed: form.get('agreed') === 'yes', version: form.get('version'), sha: form.get('sha'), enrolmentMonth: form.get('enrolmentMonth'),
        });
        return redirect(checkout, token);
      }
      return unavailable();
    } catch (error) {
      if (error instanceof UserError) {
        return operator ? json({ error: error.message }, error.status) : page('Business Builder enrolment', `<p>${escape(error.message)}</p>`, { status: error.status, stage, cohort });
      }
      if (error instanceof SyntaxError && operator) return json({ error: 'Invalid JSON.' }, 400);
      console.error('Business Builder endpoint failed', error.type ?? error.code ?? error.name);
      if ((path === base || path === base + '/return') && request.headers.get('accept')?.includes('text/html')) {
        return page('Enrolment temporarily unavailable', '<p>Please try again shortly.</p>', { status: 503, stage, cohort });
      }
      return json({ error: 'Enrolment is temporarily unavailable.' }, 503);
    }
  };
}
