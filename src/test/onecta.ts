import type { Json, JsonObject } from '../device/onecta';

interface Fixed {
  value: number;
  min: number;
  max: number;
}

interface Setting {
  values: string[];
  value: string;
  fixed?: Fixed;
}

interface ModeSpec {
  setpoint?: { value: number; min: number; max: number; step?: number };
  fan: Setting;
  vertical?: Setting;
  horizontal?: Setting;
}

export interface UnitSpec {
  id: string;
  name: string;
  model: string | null;
  online: boolean;
  power: 'on' | 'off';
  operation: string;
  operations: string[];
  modes: Record<string, ModeSpec>;
  room: number | null;
  outdoor: number | null;
  powerful: 'on' | 'off' | null;
}

export const FAN: Setting = { values: ['auto', 'quiet', 'fixed'], value: 'auto', fixed: { value: 3, min: 1, max: 5 } };
export const VERTICAL: Setting = { values: ['stop', 'swing', 'windNice'], value: 'stop' };
export const HORIZONTAL: Setting = { values: ['stop', 'swing'], value: 'stop' };

export const UNIT: UnitSpec = {
  id: 'gw-salon',
  name: 'Salon',
  model: 'FTXM35R2V1B',
  online: true,
  power: 'off',
  operation: 'heating',
  operations: ['fanOnly', 'heating', 'cooling', 'auto', 'dry'],
  modes: {
    heating: { setpoint: { value: 21, min: 10, max: 31 }, fan: FAN, vertical: VERTICAL, horizontal: HORIZONTAL },
    cooling: { setpoint: { value: 25, min: 18, max: 33 }, fan: FAN, vertical: VERTICAL, horizontal: HORIZONTAL },
    auto: { setpoint: { value: 23, min: 18, max: 30 }, fan: FAN, vertical: VERTICAL, horizontal: HORIZONTAL },
    dry: { fan: { values: ['auto'], value: 'auto' }, vertical: VERTICAL, horizontal: HORIZONTAL },
    fanOnly: { fan: FAN, vertical: VERTICAL, horizontal: HORIZONTAL },
  },
  room: 19.5,
  outdoor: 6,
  powerful: 'off',
};

const choice = (value: string, values: string[]): JsonObject => ({ settable: true, value, values });

function setting(spec: Setting): JsonObject {
  const node: JsonObject = { currentMode: choice(spec.value, spec.values) };
  if (spec.fixed) {
    const { value, min, max } = spec.fixed;
    node.modes = { fixed: { settable: true, value, minValue: min, maxValue: max, stepValue: 1 } };
  }
  return node;
}

function fanControl(modes: Record<string, ModeSpec>): JsonObject {
  const operationModes: JsonObject = {};
  for (const [name, mode] of Object.entries(modes)) {
    const direction: JsonObject = {};
    if (mode.vertical) direction.vertical = setting(mode.vertical);
    if (mode.horizontal) direction.horizontal = setting(mode.horizontal);
    operationModes[name] = { fanSpeed: setting(mode.fan), fanDirection: direction };
  }
  return { ref: '#fanControl', settable: true, value: { operationModes } };
}

function temperatureControl(modes: Record<string, ModeSpec>): JsonObject {
  const operationModes: JsonObject = {};
  for (const [name, mode] of Object.entries(modes)) {
    if (!mode.setpoint) continue;
    const { value, min, max, step = 0.5 } = mode.setpoint;
    operationModes[name] = {
      setpoints: {
        roomTemperature: { settable: true, value, unit: '°C', minValue: min, maxValue: max, stepValue: step },
      },
    };
  }
  return { ref: '#temperatureControl', settable: true, value: { operationModes } };
}

function sensoryData(room: number | null, outdoor: number | null): JsonObject {
  const value: JsonObject = {};
  if (room !== null) value.roomTemperature = { settable: false, unit: '°C', value: room };
  if (outdoor !== null) value.outdoorTemperature = { settable: false, unit: '°C', value: outdoor };
  return { ref: '#sensoryData', settable: false, value };
}

export function daikinDevice(overrides: Partial<UnitSpec> = {}): JsonObject {
  const spec = { ...UNIT, ...overrides };
  const climate: JsonObject = {
    embeddedId: 'climateControl',
    managementPointType: 'climateControl',
    name: { settable: false, value: spec.name },
    onOffMode: choice(spec.power, ['on', 'off']),
    operationMode: choice(spec.operation, spec.operations),
    temperatureControl: temperatureControl(spec.modes),
    fanControl: fanControl(spec.modes),
    sensoryData: sensoryData(spec.room, spec.outdoor),
    schedule: { settable: true, value: { big: 'liste ignorée' } },
  };
  if (spec.powerful !== null) {
    climate.powerfulMode = choice(spec.powerful, ['on', 'off']);
    climate.isPowerfulModeActive = { settable: false, value: spec.powerful === 'on' };
  }
  const indoor: JsonObject = { embeddedId: 'indoorUnit', managementPointType: 'indoorUnit' };
  if (spec.model !== null) indoor.modelInfo = { settable: false, value: spec.model };
  return {
    id: spec.id,
    deviceModel: 'dx4',
    isCloudConnectionUp: { settable: false, value: spec.online },
    managementPoints: [
      { embeddedId: 'gateway', managementPointType: 'gateway', modelInfo: { settable: false, value: 'BRP069C4x' } },
      climate,
      indoor,
    ],
  };
}

export function heatPumpDevice(): JsonObject {
  return {
    id: 'gw-altherma',
    deviceModel: 'Altherma',
    isCloudConnectionUp: { settable: false, value: true },
    managementPoints: [
      {
        embeddedId: 'climateControlMainZone',
        managementPointType: 'climateControl',
        name: { settable: false, value: 'Chauffage central' },
        onOffMode: choice('on', ['on', 'off']),
      },
    ],
  };
}

export const withMode = (mode: string, patch: Partial<ModeSpec>): Record<string, ModeSpec> => ({
  ...UNIT.modes,
  [mode]: { ...UNIT.modes[mode], ...patch },
});

export const everyMode = (patch: Partial<ModeSpec>): Record<string, ModeSpec> =>
  Object.fromEntries(Object.entries(UNIT.modes).map(([name, mode]) => [name, { ...mode, ...patch }]));

export const devices = (...list: JsonObject[]): Json => list;
