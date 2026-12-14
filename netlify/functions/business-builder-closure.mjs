import { runtime } from '../business-builder/runtime.mjs';

const retryWindow = 4 * 24 * 60 * 60 * 1000;

export default async () => {
  const app = runtime();
  if (!app) return;
  const now = Date.now();
  const { opensAt, closesAt } = app.service.programme;
  // Give idle managed databases a chance to suspend. Stripe webhooks handle normal expiry immediately.
  if (now >= Date.parse(opensAt) && now < Date.parse(closesAt) + retryWindow) {
    await app.service.sweep();
  }
};
export const config = { schedule: '*/15 * * * *' };
