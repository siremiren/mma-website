import { windowEnd } from '../business-builder/config.mjs';
import { runtime } from '../business-builder/runtime.mjs';

const retryWindow = 4 * 24 * 60 * 60 * 1000;

export default async () => {
  const app = runtime();
  if (!app) return;
  const now = Date.now();
  const { opensAt } = app.service.programme;
  // Give idle managed databases a chance to suspend. Stripe webhooks handle normal expiry immediately.
  if (now >= Date.parse(opensAt) && now < windowEnd(app.service.programme) + retryWindow) {
    await app.service.sweep();
  }
};
export const config = { schedule: '*/15 * * * *' };
