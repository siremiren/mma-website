import { handler } from '../business-builder/http.mjs';
import { runtime } from '../business-builder/runtime.mjs';

export default async request => {
  const services = runtime();
  if (!services) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return handler(services)(request);
};

export const config = { path: [
  '/business-builder/enrolment', '/business-builder/enrolment/',
  '/business-builder/enrolment/return', '/business-builder/enrolment/stripe', '/business-builder/enrolment/operator',
] };
