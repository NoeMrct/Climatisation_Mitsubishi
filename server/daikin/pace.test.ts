import { describe, expect, it } from 'vitest';
import type { Quota } from './client';
import { PACE, canConfirm, msUntilNextMinute, nextPollDelay } from './pace';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const quota = (dayRemaining: number | null, dayLimit: number | null = 200): Quota => ({
  dayLimit,
  dayRemaining,
  minuteRemaining: 10,
});

describe('rythme des relevés selon le quota glissant de Daikin', () => {
  it('relève toutes les 10 minutes tant que le quota est inconnu', () => {
    expect(nextPollDelay(quota(null))).toBe(PACE.defaultMs);
  });

  it('garde un rythme régulier qui laisse une réserve d’appels pour les ordres', () => {
    const steady = DAY / (200 - PACE.reserve);
    expect(steady).toBe(9 * MINUTE);
    expect(nextPollDelay(quota(200))).toBe(steady);
    expect(nextPollDelay(quota(PACE.reserve / 2))).toBe(steady);
    expect(nextPollDelay(quota(150, null))).toBe(steady);
  });

  it('ralentit quand les ordres ont entamé la réserve, sans jamais tout épuiser', () => {
    expect(nextPollDelay(quota(10))).toBe(18 * MINUTE);
    expect(nextPollDelay(quota(5))).toBe(36 * MINUTE);
    expect(nextPollDelay(quota(1))).toBe(PACE.maxMs);
    expect(nextPollDelay(quota(0))).toBe(PACE.maxMs);
  });

  it('ne relève pas plus souvent que toutes les 5 minutes, même avec un gros quota', () => {
    expect(nextPollDelay(quota(5000, 5000))).toBe(PACE.minMs);
  });

  it('ne confirme un ordre par un relevé que s’il reste de la marge', () => {
    expect(canConfirm(quota(null))).toBe(true);
    expect(canConfirm(quota(PACE.reserve / 2 + 1))).toBe(true);
    expect(canConfirm(quota(PACE.reserve / 2))).toBe(false);
  });

  it('attend la minute suivante quand le quota par minute est épuisé', () => {
    expect(msUntilNextMinute(Date.UTC(2026, 11, 5, 12, 0, 15))).toBe(45_000);
  });
});
