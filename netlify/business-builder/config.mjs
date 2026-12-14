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
  const onboarding = env.BB_ONBOARDING_URL ? new URL(env.BB_ONBOARDING_URL) : null;
  if ([origin, agreement, ...(onboarding ? [onboarding] : [])].some(url => url.protocol !== 'https:' || url.username || url.password) ||
      agreement.origin !== origin.origin || !agreement.pathname.endsWith('.pdf') || agreement.search || agreement.hash ||
      (live && (origin.hostname !== 'mindandmethodacademy.com' || (onboarding && onboarding.hostname !== 'learn.mindandmethodacademy.com')))) {
    throw new Error('Invalid site, versioned agreement, or onboarding URL');
  }
  const allowInstalments = !live || env.BB_ALLOW_INSTALMENTS === 'true';
  const enabledRoutes = Object.keys(routes).filter(route => allowInstalments || !routes[route].later);
  const prices = Object.fromEntries(enabledRoutes.map(route =>
    [route, env['BB_PRICE_' + route.replace('-', '_').toUpperCase()]]));
  if (!Object.values(prices).every(price => /^price_[a-zA-Z0-9]+$/.test(price ?? '')) ||
      new Set(Object.values(prices)).size !== enabledRoutes.length || !/^whsec_/.test(env.BB_WEBHOOK_SECRET ?? '') ||
      !/^[a-f0-9]{64}$/.test(env.BB_AGREEMENT_SHA256 ?? '') ||
      !/^[\w.-]{1,50}$/.test(env.BB_AGREEMENT_VERSION ?? '') || (env.BB_OPERATOR_TOKEN?.length ?? 0) < 32 ||
      !(env.BB_DATABASE_URL ?? '').startsWith('postgres')) {
    throw new Error('Incomplete Business Builder configuration');
  }
  const database = new URL(env.BB_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      (live && database.searchParams.get('sslmode') !== 'verify-full')) {
    throw new Error('Configure a verified TLS connection for production PostgreSQL');
  }
  const programme = cohortConfiguration(env.BB_COHORT_CONFIG);
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const captureMail = env.BB_MAIL_MODE === 'sandbox-capture';
  const sandboxAccess = live ? null : env.BB_SANDBOX_ACCESS_TOKEN;
  const testSink = live ? null : env.BB_TEST_EMAIL_SINK;
  const simulator = ['delivered@resend.dev', 'bounced@resend.dev'].includes(testSink);
  if ((captureMail || (!live && !simulator)) && (sandboxAccess?.length ?? 0) < 32) {
    throw new Error('Sandbox capture and inbox tests require private browser access');
  }
  if (live && captureMail) throw new Error('Production requires a real transactional email provider');
  if (!captureMail && (!/^re_/.test(env.BB_RESEND_KEY ?? '') || !email.test(env.BB_EMAIL_FROM ?? '') ||
      (!live && !email.test(testSink ?? '')) ||
      (live && (!env.BB_EMAIL_FROM.endsWith('@mindandmethodacademy.com') || env.BB_TEST_EMAIL_SINK)))) {
    throw new Error('Configure a transactional sender and a provider test mailbox for sandbox');
  }
  return {
    programme, captureMail, sandboxAccess, paused: env.BB_PAUSE_ISSUANCE === 'true', resendKey: env.BB_RESEND_KEY, emailFrom: env.BB_EMAIL_FROM,
    testSink,
    live, origin: origin.origin, agreementUrl: agreement.href, agreementVersion: env.BB_AGREEMENT_VERSION,
    allowInstalments,
    agreementSha: env.BB_AGREEMENT_SHA256, onboarding: onboarding?.href ?? null, prices,
    dbUrl: env.BB_DATABASE_URL, stripeKey: env.BB_STRIPE_KEY,
    webhook: env.BB_WEBHOOK_SECRET, operatorToken: env.BB_OPERATOR_TOKEN,
  };
}

export const january = {
  id: cohort, label: 'Business Builder — January 2027', startsOn: '2027-01-12',
  opensAt: '2026-12-14T00:00:00Z', closesAt: '2026-12-28T23:59:00Z',
  introLimit, routes,
};
export const deadline = date => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', dateStyle: 'long', timeStyle: 'short', hourCycle: 'h23',
}).format(new Date(date)) + ' UK time';
export const day = date => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', dateStyle: 'long',
}).format(new Date(date + 'T12:00:00Z'));

function cohortConfiguration(value) {
  const programme = value ? JSON.parse(value) : january;
  const { id, label, startsOn, opensAt, closesAt, introLimit: limit } = programme;
  const date = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
    const parsed = new Date(value);
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
  };
  const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
  if (!/^[a-z0-9-]{1,60}$/.test(id ?? '') || typeof label !== 'string' || !label.trim() || label.length > 100 ||
      !date(startsOn) || !timestamp(opensAt) || !timestamp(closesAt) ||
      Date.parse(opensAt) >= Date.parse(closesAt) || Date.parse(closesAt) >= Date.parse(startsOn) ||
      !Number.isSafeInteger(limit) || limit < 0 || !programme.routes ||
      Object.keys(programme.routes).length !== Object.keys(routes).length) throw new Error('Invalid Business Builder cohort');
  const expected = Object.keys(routes);
  for (const route of expected) {
    const offer = programme.routes[route];
    if (!offer || typeof offer.label !== 'string' || !offer.label.trim() || offer.label.length > 80 ||
        !Number.isSafeInteger(offer.today) || offer.today < 30 || !Number.isSafeInteger(offer.later) || offer.later < 0 ||
        !Number.isSafeInteger(offer.total) || offer.total > 99999999 ||
        !Array.isArray(offer.dueDates) || offer.intro !== routes[route].intro || Boolean(offer.later) !== Boolean(routes[route].later) ||
        offer.dueDates.length !== (offer.later ? 2 : 0) ||
        offer.total !== offer.today + offer.later * offer.dueDates.length ||
        offer.dueDates.some((due, i) => !date(due) || due <= startsOn || (i > 0 && due <= offer.dueDates[i - 1]))) {
      throw new Error('Invalid Business Builder payment schedule');
    }
  }
  if (programme.routes['intro-full'].total !== programme.routes['intro-deposit'].total ||
      programme.routes['standard-full'].total !== programme.routes['standard-first'].total ||
      programme.routes['intro-full'].total >= programme.routes['standard-full'].total) {
    throw new Error('The fee must match across the two routes for each price tier');
  }
  return programme;
}
