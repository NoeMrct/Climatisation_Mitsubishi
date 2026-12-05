import { SETPOINT_RANGE, currentSetpoint, hasSetpoint } from '../domain/capabilities';
import { applyCommand, isPowerful } from '../domain/clim';
import { effectiveFan, effectiveSetpoint } from '../domain/options';
import {
  ALL_MODES,
  MAX_FAN_SPEEDS,
  type AirflowFeatures,
  type AutoAim,
  type DeviceProfile,
  type SetpointRanges,
} from '../domain/profile';
import type { ClimSettings, FanSpeed, Mode, SetpointMode, VaneH, VaneStep, VaneV } from '../domain/types';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export interface Patch {
  characteristic: string;
  path?: string;
  value: string | number;
}

export interface OnectaUnit {
  gatewayId: string;
  pointId: string;
  name: string;
  model: string | null;
  online: boolean;
  point: JsonObject;
}

export interface ModeReading {
  temp: number | null;
  fan: FanSpeed | null;
  vaneV: VaneV | null;
  vaneH: VaneH | null;
}

export interface DaikinReading extends ModeReading {
  power: boolean;
  mode: Mode | null;
  powerful: boolean | null;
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
  powerful: boolean;
}

interface Range {
  min: number;
  max: number;
  step: number;
}

type Axis = 'vertical' | 'horizontal';
type AxisWish = 'swing' | 'special' | VaneStep;

const KEPT = [
  'onOffMode',
  'operationMode',
  'temperatureControl',
  'fanControl',
  'sensoryData',
  'powerfulMode',
  'isPowerfulModeActive',
  'name',
] as const;

const ONECTA_MODE: Record<Mode, string> = {
  auto: 'auto',
  cool: 'cooling',
  heat: 'heating',
  dry: 'dry',
  fan: 'fanOnly',
};
const SPECIAL_V: Record<string, AutoAim> = { windNice: 'comfort', floorHeatingAirflow: 'floor' };
const CENTER: VaneStep = 2;

export const DAIKIN_PROFILE: DeviceProfile = {
  brand: 'daikin',
  model: 'Daikin',
  modes: ALL_MODES,
  fanSpeeds: 5,
  quiet: true,
  setpointRange: { heat: { min: 10, max: 30 }, cool: { min: 18, max: 31 }, auto: { min: 18, max: 30 } },
  airflow: { rows: false, cols: false, autoV: 'comfort', swingV: true, swingH: true, split: false },
};

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const child = (node: unknown, key: string): unknown => (isObject(node) ? node[key] : undefined);

const valueOf = (node: unknown): unknown => child(node, 'value');

function textOf(node: unknown): string | null {
  const value = valueOf(node);
  return typeof value === 'string' ? value : null;
}

function numberOf(node: unknown): number | null {
  const value = valueOf(node);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function choicesOf(node: unknown): string[] {
  const values = child(node, 'values');
  return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
}

function rangeOf(node: unknown): Range | null {
  const min = child(node, 'minValue');
  const max = child(node, 'maxValue');
  const step = child(node, 'stepValue');
  if (typeof min !== 'number' || typeof max !== 'number' || min > max) return null;
  return { min, max, step: typeof step === 'number' && step > 0 ? step : 1 };
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

function nodeAt(point: JsonObject, characteristic: string, path?: string): unknown {
  const top = point[characteristic];
  if (!path) return top;
  return path
    .split('/')
    .filter(Boolean)
    .reduce<unknown>((node, key) => child(node, key), valueOf(top));
}

const setpointPath = (mode: SetpointMode): string => `/operationModes/${ONECTA_MODE[mode]}/setpoints/roomTemperature`;
const fanPath = (mode: Mode, tail: string): string => `/operationModes/${ONECTA_MODE[mode]}/fanSpeed/${tail}`;
const axisPath = (mode: Mode, axis: Axis, tail: string): string =>
  `/operationModes/${ONECTA_MODE[mode]}/fanDirection/${axis}/${tail}`;

const appMode = (operation: string | null): Mode | null =>
  ALL_MODES.find((mode) => ONECTA_MODE[mode] === operation) ?? null;

const toSpeed = (value: number): FanSpeed => clamp(Math.round(value), 1, MAX_FAN_SPEEDS) as FanSpeed;

function stepOf(position: number, range: Range): VaneStep {
  if (range.max === range.min) return CENTER;
  return clamp(Math.round(((position - range.min) * 4) / (range.max - range.min)), 0, 4) as VaneStep;
}

const positionOf = (step: VaneStep, range: Range): number =>
  clamp(Math.round(range.min + (step * (range.max - range.min)) / 4), range.min, range.max);

function keepRelevant(point: JsonObject): JsonObject {
  const kept: JsonObject = {};
  for (const key of KEPT) if (key in point) kept[key] = structuredClone(point[key]);
  return kept;
}

function climatePoints(device: unknown): JsonObject[] {
  const points = child(device, 'managementPoints');
  if (!Array.isArray(points)) return [];
  return points.filter(
    (point): point is JsonObject => isObject(point) && point.managementPointType === 'climateControl',
  );
}

export function listUnits(devices: unknown): string[] {
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((device) =>
    climatePoints(device).map((point) => textOf(point.name) ?? String(child(device, 'id'))),
  );
}

export function findUnit(devices: unknown, wanted: string | null = null): OnectaUnit | null {
  if (!Array.isArray(devices)) return null;
  const units: OnectaUnit[] = [];
  for (const device of devices) {
    const gatewayId = child(device, 'id');
    const points = child(device, 'managementPoints');
    if (typeof gatewayId !== 'string' || !Array.isArray(points)) continue;
    const indoor = points.find((point) => child(point, 'managementPointType') === 'indoorUnit');
    for (const point of climatePoints(device)) {
      const pointId = point.embeddedId;
      if (typeof pointId !== 'string') continue;
      const name = textOf(point.name) ?? '';
      if (wanted !== null && wanted !== name && wanted !== gatewayId) continue;
      units.push({
        gatewayId,
        pointId,
        name,
        model: textOf(child(indoor, 'modelInfo')),
        online: valueOf(child(device, 'isCloudConnectionUp')) !== false,
        point: keepRelevant(point),
      });
    }
  }
  return units.find((unit) => 'fanControl' in unit.point) ?? units[0] ?? null;
}

export function applyPatch(point: JsonObject, patch: Patch): JsonObject {
  const next = structuredClone(point);
  const leaf = nodeAt(next, patch.characteristic, patch.path);
  if (isObject(leaf)) leaf.value = patch.value;
  return next;
}

function readVertical(point: JsonObject, mode: Mode): VaneV | null {
  const current = textOf(nodeAt(point, 'fanControl', axisPath(mode, 'vertical', 'currentMode')));
  if (current === 'swing') return 'swing';
  if (current !== null && current in SPECIAL_V) return 'auto';
  return current === 'fixed' ? fixedStep(point, mode, 'vertical') : null;
}

function readHorizontal(point: JsonObject, mode: Mode): VaneH | null {
  const current = textOf(nodeAt(point, 'fanControl', axisPath(mode, 'horizontal', 'currentMode')));
  if (current === 'swing') return 'swing';
  return current === 'fixed' ? fixedStep(point, mode, 'horizontal') : null;
}

function fixedStep(point: JsonObject, mode: Mode, axis: Axis): VaneStep | null {
  const fixed = nodeAt(point, 'fanControl', axisPath(mode, axis, 'modes/fixed'));
  const position = numberOf(fixed);
  const range = rangeOf(fixed);
  return position !== null && range ? stepOf(position, range) : null;
}

function readFan(point: JsonObject, mode: Mode): FanSpeed | null {
  const current = textOf(nodeAt(point, 'fanControl', fanPath(mode, 'currentMode')));
  if (current === 'auto' || current === 'quiet') return current;
  const fixed = numberOf(nodeAt(point, 'fanControl', fanPath(mode, 'modes/fixed')));
  return current === 'fixed' && fixed !== null ? toSpeed(fixed) : null;
}

function readMode(point: JsonObject, mode: Mode): ModeReading {
  return {
    temp: hasSetpoint(mode) ? numberOf(nodeAt(point, 'temperatureControl', setpointPath(mode))) : null,
    fan: readFan(point, mode),
    vaneV: readVertical(point, mode),
    vaneH: readHorizontal(point, mode),
  };
}

const hasNativePowerful = (point: JsonObject): boolean => child(point.powerfulMode, 'settable') === true;

function readPowerful(point: JsonObject): boolean | null {
  if (!hasNativePowerful(point)) return null;
  return textOf(point.powerfulMode) === 'on';
}

export function readUnit(point: JsonObject): DaikinReading {
  const mode = appMode(textOf(point.operationMode));
  const sensors = valueOf(point.sensoryData);
  const empty: ModeReading = { temp: null, fan: null, vaneV: null, vaneH: null };
  return {
    power: textOf(point.onOffMode) === 'on',
    mode,
    ...(mode ? readMode(point, mode) : empty),
    powerful: readPowerful(point),
    roomTemp: numberOf(child(sensors, 'roomTemperature')),
    outdoorTemp: numberOf(child(sensors, 'outdoorTemperature')),
  };
}

function offeredModes(point: JsonObject): readonly Mode[] {
  const offered = choicesOf(point.operationMode);
  if (offered.length === 0) return ALL_MODES;
  return ALL_MODES.filter((mode) => offered.includes(ONECTA_MODE[mode]));
}

function setpointRanges(point: JsonObject): SetpointRanges {
  const ranges: SetpointRanges = { ...DAIKIN_PROFILE.setpointRange };
  for (const mode of ['heat', 'cool', 'auto'] as const) {
    const range = rangeOf(nodeAt(point, 'temperatureControl', setpointPath(mode)));
    const app = SETPOINT_RANGE[mode];
    const min = range ? Math.max(app.min, Math.ceil(range.min)) : null;
    const max = range ? Math.min(app.max, Math.floor(range.max)) : null;
    if (min !== null && max !== null && min <= max) ranges[mode] = { min, max };
  }
  return ranges;
}

function airflowOf(point: JsonObject, modes: readonly Mode[]): AirflowFeatures {
  const choices = (axis: Axis): string[] =>
    modes.flatMap((mode) => choicesOf(nodeAt(point, 'fanControl', axisPath(mode, axis, 'currentMode'))));
  const positions = (axis: Axis): boolean =>
    modes.some(
      (mode) =>
        choicesOf(nodeAt(point, 'fanControl', axisPath(mode, axis, 'currentMode'))).includes('fixed') &&
        rangeOf(nodeAt(point, 'fanControl', axisPath(mode, axis, 'modes/fixed'))) !== null,
    );
  const vertical = choices('vertical');
  const special = Object.keys(SPECIAL_V).find((value) => vertical.includes(value));
  return {
    rows: positions('vertical'),
    cols: positions('horizontal'),
    autoV: special ? SPECIAL_V[special] : null,
    swingV: vertical.includes('swing'),
    swingH: choices('horizontal').includes('swing'),
    split: false,
  };
}

function fanSpeedsOf(point: JsonObject, modes: readonly Mode[]): { speeds: number; quiet: boolean } {
  let speeds = 0;
  let quiet = false;
  for (const mode of modes) {
    const choices = choicesOf(nodeAt(point, 'fanControl', fanPath(mode, 'currentMode')));
    quiet ||= choices.includes('quiet');
    const range = rangeOf(nodeAt(point, 'fanControl', fanPath(mode, 'modes/fixed')));
    if (choices.includes('fixed') && range) speeds = Math.max(speeds, Math.floor(range.max));
  }
  return { speeds: clamp(speeds, 0, MAX_FAN_SPEEDS), quiet };
}

export function profileOf(unit: OnectaUnit): DeviceProfile {
  const modes = offeredModes(unit.point);
  const { speeds, quiet } = fanSpeedsOf(unit.point, modes);
  return {
    brand: 'daikin',
    model: unit.model ?? DAIKIN_PROFILE.model,
    modes,
    fanSpeeds: speeds,
    quiet,
    setpointRange: setpointRanges(unit.point),
    airflow: airflowOf(unit.point, modes),
  };
}

export function targetOf(settings: ClimSettings, now: number, point: JsonObject, speeds: number): DaikinTarget {
  const native = hasNativePowerful(point);
  const powerful = isPowerful(settings, now);
  let temp = effectiveSetpoint(settings, now);
  let fan = effectiveFan(settings, now);
  if (powerful && native) {
    temp = currentSetpoint(settings);
    fan = settings.fan;
  } else if (powerful) {
    fan = speeds > 0 ? toSpeed(speeds) : 'auto';
  }
  return {
    power: settings.power,
    mode: settings.mode,
    temp,
    fan,
    vaneV: settings.vaneV,
    vaneH: settings.vaneH,
    powerful: powerful && native,
  };
}

function snapTemp(value: number, range: Range): number {
  const steps = Math.round((value - range.min) / range.step);
  return clamp(Number((range.min + steps * range.step).toFixed(2)), range.min, range.max);
}

function fanWish(fan: FanSpeed, choices: string[], range: Range | null): { mode: string; speed?: number } {
  const fixed = choices.includes('fixed') && range !== null;
  if (fan === 'quiet' && choices.includes('quiet')) return { mode: 'quiet' };
  if (fan === 'quiet' && fixed) return { mode: 'fixed', speed: range.min };
  if (typeof fan === 'number' && fixed) return { mode: 'fixed', speed: clamp(fan, range.min, range.max) };
  return { mode: 'auto' };
}

function axisWish(wish: AxisWish, choices: string[], range: Range | null): { mode: string; position?: number } | null {
  if (wish === 'swing' && choices.includes('swing')) return { mode: 'swing' };
  if (wish === 'special') {
    const special = Object.keys(SPECIAL_V).find((value) => choices.includes(value));
    if (special) return { mode: special };
  }
  if (typeof wish === 'number' && choices.includes('fixed') && range) {
    return { mode: 'fixed', position: positionOf(wish, range) };
  }
  return choices.includes('stop') ? { mode: 'stop' } : null;
}

const verticalWish = (vane: VaneV): AxisWish => (vane === 'auto' ? 'special' : vane);
const horizontalWish = (vane: VaneH): AxisWish => (vane === 'split' ? CENTER : vane);

export function patchesFor(point: JsonObject, target: DaikinTarget): Patch[] {
  const patches: Patch[] = [];
  const propose = (characteristic: string, value: string | number, path?: string): void => {
    const leaf = nodeAt(point, characteristic, path);
    if (!isObject(leaf) || leaf.settable !== true || leaf.value === value) return;
    const allowed = choicesOf(leaf);
    if (typeof value === 'string' && allowed.length > 0 && !allowed.includes(value)) return;
    patches.push(path ? { characteristic, path, value } : { characteristic, value });
  };
  const { mode } = target;

  propose('operationMode', ONECTA_MODE[mode]);

  if (hasSetpoint(mode) && target.temp !== null) {
    const path = setpointPath(mode);
    const leaf = nodeAt(point, 'temperatureControl', path);
    const range = rangeOf(leaf);
    const current = numberOf(leaf);
    const wanted = range ? snapTemp(target.temp, range) : null;
    const sameDegree = current !== null && Math.round(current) === Math.round(target.temp);
    if (wanted !== null && !sameDegree) propose('temperatureControl', wanted, path);
  }

  const fanChoices = choicesOf(nodeAt(point, 'fanControl', fanPath(mode, 'currentMode')));
  const fan = fanWish(target.fan, fanChoices, rangeOf(nodeAt(point, 'fanControl', fanPath(mode, 'modes/fixed'))));
  propose('fanControl', fan.mode, fanPath(mode, 'currentMode'));
  if (fan.speed !== undefined) propose('fanControl', fan.speed, fanPath(mode, 'modes/fixed'));

  const axes: [Axis, AxisWish][] = [
    ['vertical', verticalWish(target.vaneV)],
    ['horizontal', horizontalWish(target.vaneH)],
  ];
  for (const [axis, wish] of axes) {
    const choices = choicesOf(nodeAt(point, 'fanControl', axisPath(mode, axis, 'currentMode')));
    const wanted = axisWish(wish, choices, rangeOf(nodeAt(point, 'fanControl', axisPath(mode, axis, 'modes/fixed'))));
    if (!wanted) continue;
    propose('fanControl', wanted.mode, axisPath(mode, axis, 'currentMode'));
    if (wanted.position !== undefined) propose('fanControl', wanted.position, axisPath(mode, axis, 'modes/fixed'));
  }

  propose('onOffMode', target.power ? 'on' : 'off');
  if (target.power) propose('powerfulMode', target.powerful ? 'on' : 'off');
  return patches;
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

export function initialSettings(base: ClimSettings, point: JsonObject): ClimSettings {
  const setpoints = { ...base.setpoints };
  for (const mode of ['heat', 'cool', 'auto'] as const) {
    const value = numberOf(nodeAt(point, 'temperatureControl', setpointPath(mode)));
    if (value !== null) setpoints[mode] = Math.round(value);
  }
  return {
    ...base,
    setpoints,
    powerfulUntil: null,
    econoCool: false,
    isave: false,
    isaveBackup: null,
    nightMode: false,
  };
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

  const v = adoptAxis(known ? known.vaneV : undefined, after.vaneV, next.vaneV, next.lastRow);
  const h = adoptAxis(known ? known.vaneH : undefined, after.vaneH, next.vaneH, next.lastCol);
  if (v !== undefined || h !== undefined) next = applyCommand(next, { type: 'vanes', v, h }, now);

  const powerfulChanged = after.powerful !== null && before?.powerful !== after.powerful;
  if (powerfulChanged && after.powerful !== isPowerful(next, now)) {
    next = applyCommand(next, { type: 'powerful', on: after.powerful === true }, now);
  }
  return next;
}
