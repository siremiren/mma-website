import { randomBytes, timingSafeEqual } from 'node:crypto';
import { base, day, deadline, declaration, pounds } from './config.mjs';
import { sandboxPdf } from './sandbox.mjs';
import { UserError } from './checkout.mjs';

const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff',
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const json = (value, status = 200) => Response.json(value, { status, headers });
const unavailable = () => json({ error: 'Enrolment is unavailable.' }, 404);
const field = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const cookieName = '__Host-bb-invitation';

function page(title, content, status = 200, nonce = randomBytes(16).toString('base64')) {
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'none'`;
  return new Response(`<!doctype html><html lang="en-GB"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} | Mind and Method Academy</title>
  <style nonce="${nonce}">body{margin:2rem auto;padding:0 1rem;max-width:38rem;font:1.05rem/1.6 system-ui;color:#16242e}input:not([type=checkbox]),button{font:inherit;padding:.45rem}button{cursor:pointer}form{margin:1.5rem 0}label{display:block;margin:.7rem 0}a{color:#164d76}input:not([type=checkbox]){box-sizing:border-box;width:100%}</style>
  <main><p>Mind and Method Academy</p><h1>${escape(title)}</h1>${content}</main></html>`, {
    status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Referrer-Policy': 'same-origin' },
  });
}

async function landing(service, now, token, paused, referral) {
  const programme = service.programme;
  const opens = Date.parse(programme.opensAt);
  const closes = Date.parse(programme.closesAt);
  const open = !paused && now() >= opens && now() < closes;
  let resume = '';
  if (token) {
    try {
      const row = await service.invitation(token);
      if (['creating', 'open'].includes(row.state)) {
        resume = `<form action="${base}/" method="post">${field('action', 'review')}${field('token', token)}
          <button type="submit">Resume my checkout</button></form>`;
      }
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
    }
  }
  const nonce = randomBytes(16).toString('base64');
  const available = open ? await service.availability() : { intro: false, standard: false };
  const options = Object.entries(programme.routes).filter(([, offer]) => offer.intro ? available.intro : available.standard);
  const publicForm = options.length ? `<p>Choose your payment option. We’ll email you a link to review the agreement and continue to Stripe.</p>
    <form action="${base}/" method="post">${field('action', 'request-link')}${field('referral', referral)}
      <label>Payment option <select name="route" required>${options.map(([route, offer]) =>
        `<option value="${escape(route)}">${escape(offer.label)} — ${pounds(offer.today)} today, ${pounds(offer.total)} total</option>`).join('')}</select></label>
      <label>Email address <input name="email" type="email" autocomplete="email" required maxlength="254"></label>
      <button type="submit">Email my enrolment link</button>
    </form>` : '';
  const notice = available.temporary ? '<p>The remaining introductory places are temporarily reserved. Check again shortly.</p>' : '';
  const invitationForm = `<details id="private"><summary>Already have an enrolment link?</summary>
    <form action="${base}/" method="post">${field('action', 'review')}
      <label>Invitation code <input name="token" id="invite-code" required pattern="[a-f0-9]{64}" autocomplete="off"></label>
      <button type="submit">Review agreement or resume checkout</button>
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
      `<p>New enrolments close ${escape(deadline(closes))}. Issued Stripe checkouts remain payable for up to 60 minutes.</p>`);
  return page(programme.label, description + notice + resume + publicForm + invitationForm,
    now() >= closes && !resume ? 410 : 200, nonce);
}

function agreementForm(settings, programme, row, token, now) {
  if (['creating', 'open'].includes(row.state)) {
    return page('Resume your checkout', `<p>Your agreement has been recorded.</p><form action="${base}/" method="post">
      ${field('action', 'accept')}${field('token', token)}<button type="submit">Continue to Stripe</button></form>`);
  }
  if (row.state !== 'invited' || row.cohort !== programme.id || now() >= Date.parse(programme.closesAt)) {
    return page('Invitation unavailable', '<p>Contact Mind and Method Academy about this enrolment.</p>', 409);
  }
  const offer = programme.routes[row.route];
  const schedule = offer.dueDates.map(due => `<li>${pounds(offer.later)} on ${escape(day(due))}</li>`).join('');
  return page('Review your agreement', `<p>${escape(programme.label)}. ${escape(offer.label)}.</p>
    <p>Total programme fee <strong>${pounds(offer.total)}</strong>.</p>
    <ul><li>${pounds(offer.today)} today</li>${schedule}</ul>
    <p>Enrolment email: <strong>${escape(row.email)}</strong></p>
    <p><a href="${escape(settings.agreementUrl)}" target="_blank" rel="noopener">Read and save the Participant Agreement, version ${escape(settings.agreementVersion)} (PDF)</a></p>
    <form action="${base}/" method="post">${field('action', 'accept')}${field('token', token)}
      ${field('version', settings.agreementVersion)}${field('sha', settings.agreementSha)}
      <label>Full legal name <input name="name" autocomplete="name" required minlength="2" maxlength="150"></label>
      <label><input type="checkbox" name="agreed" value="yes" required> ${escape(declaration)}</label>
      <button type="submit">Continue to Stripe to pay ${pounds(offer.today)}</button>
    </form>`);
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
          if (!onboarding) return page('Payment confirmed', '<p>Check your email for your enrolment confirmation and Participant Agreement. Mind and Method Academy will email your joining details separately.</p>');
          const destination = new URL(onboarding);
          destination.searchParams.set('session_id', sessionId);
          return redirect(destination.href);
        }
        if (['open', 'creating'].includes(row.state)) {
          return page('We are verifying your payment', `<p>Reload this page to check again. If it still shows this message, contact Mind and Method Academy.</p>
            <p><a href="${base}/return?session_id=${escape(sessionId)}">Check payment status</a></p>`, 202);
        }
        return page('Payment needs review', '<p>Contact Mind and Method Academy for help with your enrolment.</p>', 409);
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
          return page('Check your email', '<p>If an enrolment link can be issued for that email address, you’ll receive it shortly. Check your spam folder. If you already have a link, use it.</p>');
        }
        if (form.get('action') === 'review') return agreementForm(settings, service.programme, await service.invitation(token), token, now);
        if (form.get('action') !== 'accept') return unavailable();
        const checkout = await service.begin(token, {
          name: form.get('name'), agreed: form.get('agreed') === 'yes', version: form.get('version'), sha: form.get('sha'),
        });
        return redirect(checkout, token);
      }
      return unavailable();
    } catch (error) {
      if (error instanceof UserError) {
        return operator ? json({ error: error.message }, error.status) : page('Business Builder enrolment', `<p>${escape(error.message)}</p>`, error.status);
      }
      if (error instanceof SyntaxError && operator) return json({ error: 'Invalid JSON.' }, 400);
      console.error('Business Builder endpoint failed', error.type ?? error.code ?? error.name);
      return json({ error: 'Enrolment is temporarily unavailable.' }, 503);
    }
  };
}
