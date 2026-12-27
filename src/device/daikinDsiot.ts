import { hasSetpoint } from '../domain/capabilities';
import { ALL_MODES, type DeviceProfile } from '../domain/profile';
import type { FanSpeed, Mode, SetpointMode } from '../domain/types';
import { DAIKIN_PROFILE, wantedFan, type DaikinField, type DaikinTarget, type DaikinUnit } from './daikin';

export interface DsiotNode {
  pn: string;
  pv?: unknown;
  pch?: DsiotNode[];
}

export interface DsiotRequest {
  op: 2 | 3;
  to: string;
  pc?: DsiotNode;
}

export interface DsiotPayload {
  requests: DsiotRequest[];
}

export interface DsiotStatus {
  unit: DaikinUnit;
  profile: DeviceProfile;
  mac: string | null;
  firmware: string | null;
}

export const DSIOT_PATH = '/dsiot/multireq';
export const INDOOR = '/dsiot/edge/adr_0100.dgc_status';
export const OUTDOOR = '/dsiot/edge/adr_0200.dgc_status';
export const ADAPTER = '/dsiot/edge.adp_i';
export const ACKNOWLEDGED = 2004;

export const STATUS_REQUEST: DsiotPayload = {
  requests: [
    { op: 2, to: `${INDOOR}?filter=pv,pt,md` },
    { op: 2, to: `${OUTDOOR}?filter=pv,pt,md` },
    { op: 2, to: ADAPTER },
  ],
};

const CODE_BY_MODE: Record<Mode, string> = { auto: '0300', cool: '0200', heat: '0100', fan: '0000', dry: '0500' };
const CODE_BY_FAN: Record<string, string> = {
  auto: '0A00',
  quiet: '0B00',
  1: '0300',
  2: '0400',
  3: '0500',
  4: '0600',
  5: '0700',
};
const SETPOINT_PN: Record<SetpointMode, string> = { cool: 'p_02', heat: 'p_03', auto: 'p_1D' };
const FAN_PN: Partial<Record<Mode, string>> = { auto: 'p_26', cool: 'p_09', heat: 'p_0A', fan: 'p_28' };
const SWING_PN: Record<Mode, { v: string; h: string }> = {
  auto: { v: 'p_20', h: 'p_21' },
  cool: { v: 'p_05', h: 'p_06' },
  heat: { v: 'p_07', h: 'p_08' },
  fan: { v: 'p_24', h: 'p_25' },
  dry: { v: 'p_22', h: 'p_23' },
};
const SWING_ON = '0F0000';
const SWING_OFF = '000000';
const POWER = ['e_1002', 'e_A002', 'p_01'];
const SETTINGS = ['e_1002', 'e_3001'];
const ROOM = ['e_1002', 'e_A00B', 'p_01'];
const OUTSIDE = ['e_1003', 'e_A00D', 'p_01'];
const COMPRESSOR = ['e_1003', 'e_2006', 'p_01'];

const isNode = (value: unknown): value is DsiotNode =>
  typeof value === 'object' && value !== null && typeof (value as DsiotNode).pn === 'string';

function responsesOf(body: unknown): unknown[] {
  const responses = typeof body === 'object' && body !== null ? (body as { responses?: unknown }).responses : null;
  return Array.isArray(responses) ? responses : [];
}

function rootOf(body: unknown, to: string): DsiotNode | null {
  for (const response of responsesOf(body)) {
    const { fr, pc } = response as { fr?: unknown; pc?: unknown };
    if (fr === to && isNode(pc)) return pc;
  }
  return null;
}

function valueAt(root: DsiotNode | null, path: readonly string[]): string | null {
  let node: DsiotNode | null = root;
  for (const pn of path) {
    const children: unknown[] = Array.isArray(node?.pch) ? node.pch : [];
    node = children.find((candidate): candidate is DsiotNode => isNode(candidate) && candidate.pn === pn) ?? null;
    if (!node) return null;
  }
  return typeof node?.pv === 'string' ? node.pv.toUpperCase() : null;
}

const byte = (raw: string | null, at = 0): number | null => {
  const value = raw === null ? Number.NaN : Number.parseInt(raw.slice(at * 2, at * 2 + 2), 16);
  return Number.isNaN(value) ? null : value;
};

function littleEndianHalf(raw: string | null): number | null {
  const low = byte(raw, 0);
  if (low === null) return null;
  const word = low | ((byte(raw, 1) ?? 0) << 8);
  return (word >= 0x8000 ? word - 0x10000 : word) / 2;
}

const halfDegrees = (raw: string | null): number | null => {
  const value = byte(raw);
  return value === null ? null : value / 2;
};

const swingOn = (raw: string | null): boolean | null => (raw === null ? null : raw.includes('F'));

const modeOf = (raw: string | null): Mode | null => ALL_MODES.find((mode) => CODE_BY_MODE[mode] === raw) ?? null;

const fanOf = (raw: string | null): FanSpeed | null => {
  const found = Object.entries(CODE_BY_FAN).find(([, code]) => code === raw)?.[0];
  if (found === undefined) return null;
  return found === 'auto' || found === 'quiet' ? found : (Number(found) as FanSpeed);
};

export const temperatureHex = (temp: number): string =>
  Math.round(temp * 2)
    .toString(16)
    .padStart(2, '0');

export function readDsiot(body: unknown): DsiotStatus {
  const indoor = rootOf(body, INDOOR);
  const outdoor = rootOf(body, OUTDOOR);
  const adapter = rootOf(body, ADAPTER);
  const power = valueAt(indoor, POWER);
  const mode = modeOf(valueAt(indoor, [...SETTINGS, 'p_01']));
  if (power === null) throw new Error('état dsiot incomplet');
  const setting = (pn: string | undefined): string | null => (pn ? valueAt(indoor, [...SETTINGS, pn]) : null);
  const setpoints: DaikinUnit['setpoints'] = {};
  for (const [target, pn] of Object.entries(SETPOINT_PN) as [SetpointMode, string][]) {
    const value = halfDegrees(setting(pn));
    if (value !== null) setpoints[target] = value;
  }
  const running = valueAt(outdoor, COMPRESSOR);
  const swing = mode ? SWING_PN[mode] : null;
  const unit: DaikinUnit = {
    reading: {
      power: power !== '00',
      mode,
      temp: mode && hasSetpoint(mode) ? (setpoints[mode] ?? null) : null,
      fan: mode ? fanOf(setting(FAN_PN[mode])) : null,
      vaneV: swingOn(setting(swing?.v)) ? 'swing' : null,
      vaneH: swingOn(setting(swing?.h)) ? 'swing' : null,
      roomTemp: byte(valueAt(indoor, ROOM)),
      outdoorTemp: littleEndianHalf(valueAt(outdoor, OUTSIDE)),
    },
    setpoints,
    operating: running === null ? null : running === '01',
  };
  const seen = (pick: (mode: Mode) => string | undefined): boolean =>
    ALL_MODES.some((each) => setting(pick(each)) !== null);
  const fan = seen((each) => FAN_PN[each]);
  const profile: DeviceProfile = {
    ...DAIKIN_PROFILE,
    fanSpeeds: fan ? 5 : 0,
    quiet: fan,
    airflow: {
      ...DAIKIN_PROFILE.airflow,
      swingV: seen((each) => SWING_PN[each].v),
      swingH: seen((each) => SWING_PN[each].h),
    },
  };
  const mac = valueAt(adapter, ['mac']);
  const firmware = valueAt(adapter, ['ver']);
  return { unit, profile, mac, firmware: firmware ? firmware.replaceAll('_', '.') : null };
}

export function dsiotWrite(
  fields: readonly DaikinField[],
  target: DaikinTarget,
  profile: DeviceProfile,
): DsiotPayload | null {
  const has = (field: DaikinField): boolean => fields.includes(field) || (field !== 'power' && fields.includes('mode'));
  const { mode } = target;
  const settings: DsiotNode[] = [];
  if (fields.includes('mode')) settings.push({ pn: 'p_01', pv: CODE_BY_MODE[mode] });
  if (has('temp') && hasSetpoint(mode) && target.temp !== null) {
    settings.push({ pn: SETPOINT_PN[mode], pv: temperatureHex(target.temp) });
  }
  const fan = wantedFan(target, profile);
  const fanPn = FAN_PN[mode];
  if (has('fan') && fan !== null && fanPn) settings.push({ pn: fanPn, pv: CODE_BY_FAN[String(fan)] });
  if (has('vaneV') && profile.airflow.swingV) {
    settings.push({ pn: SWING_PN[mode].v, pv: target.vaneV === 'swing' ? SWING_ON : SWING_OFF });
  }
  if (has('vaneH') && profile.airflow.swingH) {
    settings.push({ pn: SWING_PN[mode].h, pv: target.vaneH === 'swing' ? SWING_ON : SWING_OFF });
  }
  const indoor: DsiotNode[] = [];
  if (fields.includes('power')) indoor.push({ pn: 'e_A002', pch: [{ pn: 'p_01', pv: target.power ? '01' : '00' }] });
  if (settings.length > 0) indoor.push({ pn: 'e_3001', pch: settings });
  if (indoor.length === 0) return null;
  return { requests: [{ op: 3, to: INDOOR, pc: { pn: 'dgc_status', pch: [{ pn: 'e_1002', pch: indoor }] } }] };
}

export function responseCode(body: unknown): number | null {
  for (const response of responsesOf(body)) {
    const { fr, rsc } = response as { fr?: unknown; rsc?: unknown };
    if (fr === INDOOR && typeof rsc === 'number') return rsc;
  }
  return null;
}

export const acknowledged = (body: unknown): boolean => responseCode(body) === ACKNOWLEDGED;

export const answersStatus = (body: unknown): boolean => rootOf(body, INDOOR) !== null;
