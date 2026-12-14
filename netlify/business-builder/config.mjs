const dueDates = ['2027-01-30', '2027-02-28'];

export const routes = {
  'intro-full': { label: 'Introductory full payment', today: 99700, total: 99700, later: 0, intro: true },
  'intro-deposit': { label: 'Introductory deposit', today: 9900, total: 99700, later: 44900, intro: true },
  'standard-full': { label: 'Standard full payment', today: 149700, total: 149700, later: 0, intro: false },
  'standard-first': { label: 'Standard first instalment', today: 49900, total: 149700, later: 49900, intro: false },
};
for (const route of Object.values(routes)) {
  route.dueDates = route.later ? dueDates : [];
}
export const cohort = 'business-builder-2027-01';
export const closeAt = Date.parse('2026-12-28T23:59:00Z');
export const introLimit = 20;
export const declaration = 'I accept the Business Builder Participant Agreement shown above and agree to the payment schedule for my selected option.';
export const base = '/business-builder/enrolment';
export const pounds = amount => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(amount / 100);

export function config(env) {
  const live = env.BB_MODE === 'live';
  const mode = live ? 'live' : 'test';
  if (env.BB_MODE !== mode) return null;
  if (!(new RegExp('^(sk|rk)_' + mode + '_')).test(env.BB_STRIPE_KEY ?? '')) {
    throw new Error('Stripe key and enrolment mode do not match');
  }
  const origin = new URL(env.BB_SITE_ORIGIN);
  const agreement = new URL(env.BB_AGREEMENT_URL);
  const onboarding = new URL(env.BB_ONBOARDING_URL);
  if ([origin, agreement, onboarding].some(url => url.protocol !== 'https:' || url.username || url.password) ||
      agreement.origin !== origin.origin || !agreement.pathname.endsWith('.pdf') || agreement.search || agreement.hash ||
      (live && (origin.hostname !== 'mindandmethodacademy.com' || onboarding.hostname !== 'learn.mindandmethodacademy.com'))) {
    throw new Error('Invalid site, versioned agreement, or onboarding URL');
  }
  const prices = Object.fromEntries(Object.keys(routes).map(route =>
    [route, env['BB_PRICE_' + route.replace('-', '_').toUpperCase()]]));
  if (!Object.values(prices).every(price => /^price_[a-zA-Z0-9]+$/.test(price ?? '')) ||
      new Set(Object.values(prices)).size !== 4 || !/^whsec_/.test(env.BB_WEBHOOK_SECRET ?? '') ||
      !/^[a-f0-9]{64}$/.test(env.BB_AGREEMENT_SHA256 ?? '') ||
      !/^[\w.-]{1,50}$/.test(env.BB_AGREEMENT_VERSION ?? '') || (env.BB_OPERATOR_TOKEN?.length ?? 0) < 32 ||
      !(env.BB_DATABASE_URL ?? '').startsWith('postgres')) {
    throw new Error('Incomplete Business Builder configuration');
  }
  return {
    live, origin: origin.origin, agreementUrl: agreement.href, agreementVersion: env.BB_AGREEMENT_VERSION,
    agreementSha: env.BB_AGREEMENT_SHA256, onboarding: onboarding.href, prices,
    dbUrl: env.BB_DATABASE_URL, stripeKey: env.BB_STRIPE_KEY,
    webhook: env.BB_WEBHOOK_SECRET, operatorToken: env.BB_OPERATOR_TOKEN,
  };
}
