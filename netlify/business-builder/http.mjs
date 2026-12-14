import { randomBytes, timingSafeEqual } from 'node:crypto';
import { base, closeAt, declaration, pounds, routes } from './config.mjs';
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
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
  return new Response(`<!doctype html><html lang="en-GB"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} | Mind and Method Academy</title>
  <style nonce="${nonce}">body{margin:2rem auto;padding:0 1rem;max-width:38rem;font:1.05rem/1.6 system-ui;color:#16242e}input:not([type=checkbox]),button{font:inherit;padding:.45rem}button{cursor:pointer}form{margin:1.5rem 0}label{display:block;margin:.7rem 0}a{color:#164d76}input:not([type=checkbox]){box-sizing:border-box;width:100%}</style>
  <main><p>Mind and Method Academy</p><h1>${escape(title)}</h1>${content}</main></html>`, {
    status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp },
  });
}

function landing(now) {
  if (now() >= closeAt) return page('Enrolment has closed', '<p>Business Builder January 2027 enrolment has closed.</p>', 410);
  const nonce = randomBytes(16).toString('base64');
  return page('Business Builder enrolment', `<p>Open your invitation to review your payment option and participant agreement.</p>
    <form action="${base}/" method="post">${field('action', 'review')}
      <label>Invitation code <input name="token" id="invite-code" required pattern="[a-f0-9]{64}" autocomplete="off"></label>
      <button type="submit">Review agreement</button>
    </form><script nonce="${nonce}">
    const token = location.hash.slice(1);
    if (/^[a-f0-9]{64}$/.test(token)) {
      document.querySelector('#invite-code').value = token;
      history.replaceState(null, '', location.pathname);
    }
    </script>`, 200, nonce);
}

function agreementForm(settings, row, token) {
  const offer = routes[row.route];
  if (['creating', 'open'].includes(row.state)) {
    return page('Resume your checkout', `<p>Your agreement has been recorded.</p><form action="${base}/" method="post">
      ${field('action', 'accept')}${field('token', token)}<button type="submit">Continue to Stripe</button></form>`);
  }
  if (row.state !== 'invited') return page('Invitation unavailable', '<p>Contact Mind and Method Academy about this enrolment.</p>', 409);
  const schedule = offer.later ? `<li>${pounds(offer.later)} on 30 January 2027</li><li>${pounds(offer.later)} on 28 February 2027</li>` : '';
  return page('Review your agreement', `<p>Business Builder — January 2027. ${escape(offer.label)}.</p>
    <p>Total programme fee <strong>${pounds(offer.total)}</strong>.</p>
    <ul><li>${pounds(offer.today)} today</li>${schedule}</ul>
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
  return async request => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '');
    const operator = path === base + '/operator';
    try {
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
        if (input.action === 'invite') return json(await service.invite(input.email, input.route), 201);
        if (input.action === 'status') return json(await service.status(input.id));
        if (input.action === 'draft-invoice') return json(await service.draftInvoice(input.id));
        if (input.action === 'release-refunded-place') return json(await service.releaseRefund(input.id));
        return json({ error: 'Unknown operation.' }, 400);
      }
      if (path === base + '/return' && request.method === 'GET') {
        const sessionId = url.searchParams.get('session_id');
        const token = request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-bb-invitation=([a-f0-9]{64})(?:;|$)/)?.[1];
        const row = await service.invitation(token);
        if (!/^cs_(test|live)_[a-zA-Z0-9]+$/.test(sessionId ?? '') ||
            sessionId !== row.session_id) return unavailable();
        if (row.state === 'paid') {
          const destination = new URL(settings.onboarding);
          destination.searchParams.set('session_id', sessionId);
          return redirect(destination.href);
        }
        if (['open', 'creating'].includes(row.state)) {
          return page('We are verifying your payment', `<p>Reload this page to check again. If it still shows this message, contact Mind and Method Academy.</p>
            <p><a href="${base}/return?session_id=${escape(sessionId)}">Check payment status</a></p>`, 202);
        }
        return page('Payment needs review', '<p>Contact Mind and Method Academy for help with your enrolment.</p>', 409);
      }
      if (path === base && request.method === 'GET') return landing(now);
      if (path === base && request.method === 'POST') {
        if (request.headers.get('origin') !== settings.origin) return unavailable();
        if (now() >= closeAt) return page('Enrolment has closed', '<p>Business Builder January 2027 enrolment has closed.</p>', 410);
        const form = await request.formData();
        const token = form.get('token');
        if (form.get('action') === 'review') return agreementForm(settings, await service.invitation(token), token);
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
