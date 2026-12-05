import { MODEL, SETPOINT_RANGE } from './capabilities';
import type { Mode, SetpointMode } from './types';

export type Brand = 'mitsubishi' | 'daikin';

export type AutoAim = 'auto' | 'comfort' | 'floor';

export interface AirflowFeatures {
  rows: boolean;
  cols: boolean;
  autoV: AutoAim | null;
  swingV: boolean;
  swingH: boolean;
  split: boolean;
}

export type SetpointRanges = Record<SetpointMode, { min: number; max: number }>;

export interface DeviceProfile {
  brand: Brand;
  model: string;
  modes: readonly Mode[];
  fanSpeeds: number;
  quiet: boolean;
  setpointRange: SetpointRanges;
  airflow: AirflowFeatures;
}

export const ALL_MODES: readonly Mode[] = ['auto', 'cool', 'dry', 'heat', 'fan'];

export const FULL_AIRFLOW: AirflowFeatures = {
  rows: true,
  cols: true,
  autoV: 'auto',
  swingV: true,
  swingH: true,
  split: true,
};

export const MITSUBISHI_PROFILE: DeviceProfile = {
  brand: 'mitsubishi',
  model: MODEL,
  modes: ALL_MODES,
  fanSpeeds: 4,
  quiet: true,
  setpointRange: SETPOINT_RANGE,
  airflow: FULL_AIRFLOW,
};

export const MAX_FAN_SPEEDS = 5;
