import { hasSetpoint } from '../domain/capabilities';
import type { DeviceProfile } from '../domain/profile';
import type { FanSpeed, Mode, SetpointMode } from '../domain/types';
import { DAIKIN_PROFILE, decimal, wantedFan, type DaikinTarget, type DaikinUnit } from './daikin';

export type Fields = Record<string, string>;

export const CLASSIC_PATHS = {
  basic: '/common/basic_info',
  control: '/aircon/get_control_info',
  sensors: '/aircon/get_sensor_info',
  model: '/aircon/get_model_info',
  set: '/aircon/set_control_info',
} as const;

const MODE_BY_CODE: Record<string, Mode> = {
  0: 'auto',
  1: 'auto',
  7: 'auto',
  2: 'dry',
  3: 'cool',
  4: 'heat',
  6: 'fan',
};
const CODE_BY_MODE: Record<Mode, string> = { auto: '1', dry: '2', cool: '3', heat: '4', fan: '6' };
const AUTO_CODES = ['0', '1', '7'];
const FAN_BY_CODE: Record<string, FanSpeed> = { A: 'auto', B: 'quiet', 3: 1, 4: 2, 5: 3, 6: 4, 7: 5 };
const SETPOINT_KEYS: Record<SetpointMode, readonly string[]> = {
  auto: ['dt1', 'dt7', 'dt0'],
  cool: ['dt3'],
  heat: ['dt4'],
};
const VERTICAL = 1;
const HORIZONTAL = 2;
const IDLE_FREQUENCY = 999;
const HEAT_MIN = { low: 10, high: 18 };

export function parseFields(body: string): Fields {
  const fields: Fields = {};
  let key: string | null = null;
  for (const part of body.trim().split(',')) {
    const match = /^(\w+)=(.*)$/s.exec(part);
    if (match) {
      key = match[1];
      fields[key] = match[2];
    } else if (key !== null) {
      fields[key] += `,${part}`;
    }
  }
  return fields;
}

export function decodeName(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const fanCode = (fan: FanSpeed): string => (fan === 'auto' ? 'A' : fan === 'quiet' ? 'B' : String(fan + 2));

const swingBits = (control: Fields): number => Number(control.f_dir ?? 0) || 0;

export function readClassic(control: Fields, sensors: Fields): DaikinUnit {
  const mode = MODE_BY_CODE[control.mode] ?? null;
  const bits = swingBits(control);
  const frequency = decimal(sensors.cmpfreq);
  const setpoints: DaikinUnit['setpoints'] = {};
  for (const [target, keys] of Object.entries(SETPOINT_KEYS) as [SetpointMode, readonly string[]][]) {
    const value = keys.map((key) => decimal(control[key])).find((found) => found !== null);
    if (typeof value === 'number') setpoints[target] = value;
  }
  return {
    reading: {
      power: control.pow === '1',
      mode,
      temp: mode && hasSetpoint(mode) ? decimal(control.stemp) : null,
      fan: mode === 'dry' ? null : (FAN_BY_CODE[control.f_rate] ?? null),
      vaneV: bits & VERTICAL ? 'swing' : null,
      vaneH: bits & HORIZONTAL ? 'swing' : null,
      roomTemp: decimal(sensors.htemp),
      outdoorTemp: decimal(sensors.otemp),
    },
    setpoints,
    operating: frequency === null ? null : frequency > 0 && frequency !== IDLE_FREQUENCY,
  };
}

export function classicProfile(control: Fields, model: Fields): DeviceProfile {
  const fan = 'f_rate' in control && model.en_frate !== '0';
  const swing = 'f_dir' in control && model.en_fdir !== '0';
  const axes = model.s_fdir === undefined ? VERTICAL | HORIZONTAL : Number(model.s_fdir) || 0;
  const limit = decimal(model.hmlmt_l);
  const heatMin = limit !== null && limit >= HEAT_MIN.low && limit <= HEAT_MIN.high ? Math.ceil(limit) : HEAT_MIN.low;
  return {
    ...DAIKIN_PROFILE,
    fanSpeeds: fan ? 5 : 0,
    quiet: fan,
    setpointRange: { ...DAIKIN_PROFILE.setpointRange, heat: { ...DAIKIN_PROFILE.setpointRange.heat, min: heatMin } },
    airflow: {
      ...DAIKIN_PROFILE.airflow,
      swingV: swing && (axes & VERTICAL) !== 0,
      swingH: swing && (axes & HORIZONTAL) !== 0,
    },
  };
}

function swingParam(control: Fields, target: DaikinTarget, profile: DeviceProfile): string {
  const bits = swingBits(control);
  const vertical = profile.airflow.swingV ? target.vaneV === 'swing' : (bits & VERTICAL) !== 0;
  const horizontal = profile.airflow.swingH ? target.vaneH === 'swing' : (bits & HORIZONTAL) !== 0;
  return String((vertical ? VERTICAL : 0) | (horizontal ? HORIZONTAL : 0));
}

export function classicParams(control: Fields, target: DaikinTarget, profile: DeviceProfile): Fields {
  const keepAuto = target.mode === 'auto' && AUTO_CODES.includes(control.mode);
  const code = keepAuto ? control.mode : CODE_BY_MODE[target.mode];
  const setpoint = hasSetpoint(target.mode) && target.temp !== null ? String(target.temp) : null;
  const params: Fields = {
    pow: target.power ? '1' : '0',
    mode: code,
    stemp: setpoint ?? control[`dt${code}`] ?? (target.mode === 'dry' ? 'M' : '--'),
    shum: control[`dh${code}`] ?? control.shum ?? '0',
  };
  if ('f_rate' in control) {
    const fan = wantedFan(target, profile);
    params.f_rate =
      fan !== null ? fanCode(fan) : target.mode === 'dry' ? (control[`dfr${code}`] ?? 'A') : control.f_rate;
  }
  if ('f_dir' in control) params.f_dir = swingParam(control, target, profile);
  return params;
}
