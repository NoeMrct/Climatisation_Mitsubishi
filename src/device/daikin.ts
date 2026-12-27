import { clampSetpoint, hasSetpoint } from '../domain/capabilities';
import { applyCommand, isPowerful } from '../domain/clim';
import { effectiveFan, effectiveSetpoint } from '../domain/options';
import { ALL_MODES, MAX_FAN_SPEEDS, type DeviceProfile } from '../domain/profile';
import type { ClimSettings, FanSpeed, Mode, SetpointMode, VaneH, VaneStep, VaneV } from '../domain/types';

export type DaikinProtocol = 'classic' | 'dsiot';

export type DaikinField = 'power' | 'mode' | 'temp' | 'fan' | 'vaneV' | 'vaneH';

export interface DaikinReading {
  power: boolean;
  mode: Mode | null;
  temp: number | null;
  fan: FanSpeed | null;
  vaneV: 'swing' | null;
  vaneH: 'swing' | null;
  roomTemp: number | null;
  outdoorTemp: number | null;
}

export interface DaikinTarget {
  power: boolean;
  mode: Mode;
  temp: number | null;
  fan: FanSpeed;
  vaneV: VaneV;
  vaneH: VaneH;
}

export interface DaikinUnit {
  reading: DaikinReading;
  setpoints: Partial<Record<SetpointMode, number>>;
  operating: boolean | null;
}

export class CommandRejected extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`ordre refusé par l’unité (${reason})`);
    this.name = 'CommandRejected';
    this.reason = reason;
  }
}

export const DAIKIN_PROFILE: DeviceProfile = {
  brand: 'daikin',
  model: 'Daikin',
  modes: ALL_MODES,
  fanSpeeds: 5,
  quiet: true,
  setpointRange: { heat: { min: 10, max: 30 }, cool: { min: 18, max: 31 }, auto: { min: 18, max: 30 } },
  airflow: { rows: false, cols: false, autoV: false, swingV: true, swingH: true, split: false },
};

const FIELDS: readonly DaikinField[] = ['power', 'mode', 'temp', 'fan', 'vaneV', 'vaneH'];
const SETPOINT_MODES: readonly SetpointMode[] = ['heat', 'cool', 'auto'];

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export function decimal(text: string | undefined): number | null {
  if (text === undefined || text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function targetOf(settings: ClimSettings, now: number, profile: DeviceProfile): DaikinTarget {
  const { mode } = settings;
  const powerful = isPowerful(settings, now);
  const strongest = profile.fanSpeeds > 0 ? (clamp(profile.fanSpeeds, 1, MAX_FAN_SPEEDS) as FanSpeed) : 'auto';
  const setpoint = effectiveSetpoint(settings, now);
  let temp: number | null = null;
  if (hasSetpoint(mode) && setpoint !== null) {
    const { min, max } = profile.setpointRange[mode];
    temp = clamp(Math.round(setpoint), min, max);
  }
  return {
    power: settings.power,
    mode,
    temp,
    fan: powerful ? strongest : effectiveFan(settings, now),
    vaneV: settings.vaneV,
    vaneH: settings.vaneH,
  };
}

export function wantedFan(target: DaikinTarget, profile: DeviceProfile): FanSpeed | null {
  if (profile.fanSpeeds === 0 || target.mode === 'dry') return null;
  if (target.fan === 'quiet') return profile.quiet ? 'quiet' : 'auto';
  if (target.fan === 'auto') return 'auto';
  return Math.min(target.fan, profile.fanSpeeds) as FanSpeed;
}

export function expectedReading(before: DaikinReading, target: DaikinTarget, profile: DeviceProfile): DaikinReading {
  const sameMode = before.mode === target.mode;
  const keep = <T>(value: T): T | null => (sameMode ? value : null);
  const { swingV, swingH } = profile.airflow;
  const sameDegree = sameMode && before.temp !== null && Math.round(before.temp) === target.temp;
  return {
    ...before,
    power: target.power,
    mode: target.mode,
    temp: hasSetpoint(target.mode) && !sameDegree ? target.temp : keep(before.temp),
    fan: wantedFan(target, profile) ?? keep(before.fan),
    vaneV: swingV ? (target.vaneV === 'swing' ? 'swing' : null) : keep(before.vaneV),
    vaneH: swingH ? (target.vaneH === 'swing' ? 'swing' : null) : keep(before.vaneH),
  };
}

export function changesFor(before: DaikinReading, target: DaikinTarget, profile: DeviceProfile): DaikinField[] {
  const expected = expectedReading(before, target, profile);
  return FIELDS.filter((field) => expected[field] !== before[field]);
}

function adoptAxis<T extends VaneV | VaneH>(
  previous: T | null | undefined,
  unit: T | null,
  current: T,
  fallback: VaneStep,
): T | VaneStep | undefined {
  if (previous === unit) return undefined;
  if (unit !== null) return unit;
  return typeof current === 'number' ? undefined : fallback;
}

export function adoptChanges(
  settings: ClimSettings,
  before: DaikinReading | null,
  after: DaikinReading,
  now: number,
): ClimSettings {
  let next = settings;
  if (!before || before.power !== after.power) next = applyCommand(next, { type: 'power', on: after.power }, now);
  if (after.mode !== null && (!before || before.mode !== after.mode)) {
    next = applyCommand(next, { type: 'mode', mode: after.mode }, now);
  }

  const known = before !== null && before.mode === after.mode ? before : null;
  const tempChanged = after.temp !== null && known?.temp !== after.temp;
  const fanChanged = after.fan !== null && known?.fan !== after.fan;
  if (tempChanged || fanChanged) {
    next = { ...next, powerfulUntil: null, econoCool: false, nightMode: false };
    if (tempChanged && after.temp !== null) next = applyCommand(next, { type: 'setpoint', value: after.temp }, now);
    if (fanChanged && after.fan !== null) next = applyCommand(next, { type: 'fan', fan: after.fan }, now);
  }

  const v = adoptAxis<VaneV>(known ? known.vaneV : undefined, after.vaneV, next.vaneV, next.lastRow);
  const h = adoptAxis<VaneH>(known ? known.vaneH : undefined, after.vaneH, next.vaneH, next.lastCol);
  if (v !== undefined || h !== undefined) next = applyCommand(next, { type: 'vanes', v, h }, now);
  return next;
}

export function firstSettings(base: ClimSettings, unit: DaikinUnit, now: number): ClimSettings {
  const setpoints = { ...base.setpoints };
  for (const mode of SETPOINT_MODES) {
    const value = unit.setpoints[mode];
    if (value !== undefined) setpoints[mode] = clampSetpoint(mode, value);
  }
  const fresh: ClimSettings = {
    ...base,
    setpoints,
    powerfulUntil: null,
    econoCool: false,
    isave: false,
    isaveBackup: null,
    nightMode: false,
  };
  return adoptChanges(fresh, null, unit.reading, now);
}

export function widenProfile(known: DeviceProfile, seen: DeviceProfile): DeviceProfile {
  return {
    ...seen,
    fanSpeeds: Math.max(known.fanSpeeds, seen.fanSpeeds),
    quiet: known.quiet || seen.quiet,
    airflow: {
      ...seen.airflow,
      swingV: known.airflow.swingV || seen.airflow.swingV,
      swingH: known.airflow.swingH || seen.airflow.swingH,
    },
  };
}
