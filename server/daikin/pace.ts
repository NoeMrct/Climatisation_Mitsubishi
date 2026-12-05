import type { Quota } from './client';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const PACE = {
  dayLimit: 200,
  reserve: 40,
  minMs: 5 * MINUTE_MS,
  maxMs: 60 * MINUTE_MS,
  defaultMs: 10 * MINUTE_MS,
} as const;

const clamp = (value: number): number => Math.max(PACE.minMs, Math.min(PACE.maxMs, value));

export const msUntilNextMinute = (now: number): number => MINUTE_MS - (now % MINUTE_MS);

export function nextPollDelay(quota: Quota): number {
  if (quota.dayRemaining === null) return PACE.defaultMs;
  const steady = DAY_MS / Math.max(1, (quota.dayLimit ?? PACE.dayLimit) - PACE.reserve);
  const comfortable = PACE.reserve / 2;
  if (quota.dayRemaining >= comfortable) return clamp(steady);
  if (quota.dayRemaining <= 0) return PACE.maxMs;
  return clamp((steady * comfortable) / quota.dayRemaining);
}

export const canConfirm = (quota: Quota): boolean =>
  quota.dayRemaining === null || quota.dayRemaining > PACE.reserve / 2;
