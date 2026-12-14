import { runtime } from '../business-builder/runtime.mjs';

export default async () => {
  await runtime()?.service.sweep();
};
export const config = { schedule: '* * * * *' };
