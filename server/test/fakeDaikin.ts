import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FanSpeed, Mode, SetpointMode } from '../../src/domain/types';

export type FakeProtocol = 'classic' | 'dsiot' | 'mute';

export interface FakeState {
  power: boolean;
  mode: Mode;
  setpoints: Record<SetpointMode, number>;
  fans: Record<Mode, FanSpeed>;
  swingV: boolean;
  swingH: boolean;
  roomTemp: number;
  outdoorTemp: number | null;
  compressor: number;
}

export interface FakeDaikin {
  readonly address: string;
  readonly state: FakeState;
  readonly commands: Record<string, string>[];
  readonly writes: unknown[];
  polls: number;
  silent: boolean;
  reject: boolean;
  horizontalSwing: boolean;
  close(): Promise<void>;
}

export const FAKE_MAC = 'A0B1C2D3E4F5';

const INITIAL: FakeState = {
  power: false,
  mode: 'heat',
  setpoints: { heat: 21, cool: 24, auto: 22 },
  fans: { auto: 'auto', cool: 'auto', heat: 'auto', fan: 3, dry: 'auto' },
  swingV: false,
  swingH: false,
  roomTemp: 19,
  outdoorTemp: 7,
  compressor: 0,
};

const RANGES: Record<SetpointMode, [number, number]> = { heat: [10, 30], cool: [18, 32], auto: [18, 30] };

const CLASSIC_MODES: Record<string, Mode> = {
  0: 'auto',
  1: 'auto',
  7: 'auto',
  2: 'dry',
  3: 'cool',
  4: 'heat',
  6: 'fan',
};
const CLASSIC_CODES: Record<Mode, string> = { auto: '1', dry: '2', cool: '3', heat: '4', fan: '6' };
const CLASSIC_FANS: Record<string, FanSpeed> = { A: 'auto', B: 'quiet', 3: 1, 4: 2, 5: 3, 6: 4, 7: 5 };

const DSIOT_MODES: Record<Mode, string> = { auto: '0300', cool: '0200', heat: '0100', fan: '0000', dry: '0500' };
const DSIOT_FANS: Record<string, FanSpeed> = {
  '0A00': 'auto',
  '0B00': 'quiet',
  '0300': 1,
  '0400': 2,
  '0500': 3,
  '0600': 4,
  '0700': 5,
};
const DSIOT_SETPOINTS: Record<string, SetpointMode> = { p_02: 'cool', p_03: 'heat', p_1D: 'auto' };
const DSIOT_FAN_PN: Record<string, Mode> = { p_26: 'auto', p_09: 'cool', p_0A: 'heat', p_28: 'fan' };
const DSIOT_SWING_PN: Record<Mode, [string, string]> = {
  auto: ['p_20', 'p_21'],
  cool: ['p_05', 'p_06'],
  heat: ['p_07', 'p_08'],
  fan: ['p_24', 'p_25'],
  dry: ['p_22', 'p_23'],
};
const INDOOR = '/dsiot/edge/adr_0100.dgc_status';
const OUTDOOR = '/dsiot/edge/adr_0200.dgc_status';
const ADAPTER = '/dsiot/edge.adp_i';

const classicFan = (fan: FanSpeed): string => (fan === 'auto' ? 'A' : fan === 'quiet' ? 'B' : String(fan + 2));
const hex = (value: number, bytes = 1): string => {
  const raw = (value + (value < 0 ? 0x100 ** bytes : 0)) & (0x100 ** bytes - 1);
  const pairs = Array.from({ length: bytes }, (_, index) =>
    ((raw >> (8 * index)) & 0xff).toString(16).padStart(2, '0'),
  );
  return pairs.join('').toUpperCase();
};
const dsiotFan = (fan: FanSpeed): string =>
  Object.entries(DSIOT_FANS).find(([, value]) => value === fan)?.[0] ?? '0A00';

function classicControl(state: FakeState): string {
  const code = CLASSIC_CODES[state.mode];
  const stemp = state.mode === 'dry' ? 'M' : state.mode === 'fan' ? '--' : state.setpoints[state.mode].toFixed(1);
  const dir = (state.swingV ? 1 : 0) | (state.swingH ? 2 : 0);
  return [
    'ret=OK',
    `pow=${state.power ? 1 : 0}`,
    `mode=${code}`,
    'adv=',
    `stemp=${stemp}`,
    `shum=${state.mode === 'dry' ? 50 : 0}`,
    `dt1=${state.setpoints.auto.toFixed(1)}`,
    'dt2=M',
    `dt3=${state.setpoints.cool.toFixed(1)}`,
    `dt4=${state.setpoints.heat.toFixed(1)}`,
    `dt5=${state.setpoints.heat.toFixed(1)}`,
    `dt7=${state.setpoints.auto.toFixed(1)}`,
    'dh1=AUTO',
    'dh2=50',
    'dh3=0',
    'dh4=0',
    'dh5=0',
    'dh7=AUTO',
    `f_rate=${classicFan(state.fans[state.mode])}`,
    `f_dir=${dir}`,
    `dfr1=${classicFan(state.fans.auto)}`,
    'dfr2=A',
    `dfr3=${classicFan(state.fans.cool)}`,
    `dfr4=${classicFan(state.fans.heat)}`,
    `dfr6=${classicFan(state.fans.fan)}`,
    `dfr7=${classicFan(state.fans.auto)}`,
  ].join(',');
}

function applyClassic(fake: FakeDaikin, query: URLSearchParams): string {
  const params = Object.fromEntries(query);
  fake.commands.push(params);
  const mode = CLASSIC_MODES[params.mode ?? ''];
  const fan = CLASSIC_FANS[params.f_rate ?? ''];
  const dir = Number(params.f_dir);
  const required = ['pow', 'mode', 'stemp', 'shum', 'f_rate', 'f_dir'].every((key) => key in params);
  if (fake.reject || !required || !mode || !fan || !(dir >= 0 && dir <= 3)) return 'ret=PARAM NG';
  if (!fake.horizontalSwing && dir & 2) return 'ret=PARAM NG';
  const { state } = fake;
  if (mode === 'heat' || mode === 'cool' || mode === 'auto') {
    const value = Number(params.stemp);
    const [min, max] = RANGES[mode];
    if (!(value >= min && value <= max)) return 'ret=PARAM NG';
    state.setpoints[mode] = value;
  }
  state.power = params.pow === '1';
  state.mode = mode;
  if (mode !== 'dry') state.fans[mode] = fan;
  state.swingV = (dir & 1) !== 0;
  state.swingH = (dir & 2) !== 0;
  return 'ret=OK';
}

function dsiotStatus(fake: FakeDaikin): unknown {
  const { state } = fake;
  const leaf = (pn: string, pv: unknown) => ({ pn, pv });
  const settings = [leaf('p_01', DSIOT_MODES[state.mode])];
  for (const [pn, mode] of Object.entries(DSIOT_SETPOINTS))
    settings.push(leaf(pn, hex(state.setpoints[mode] * 2).toLowerCase()));
  for (const [pn, mode] of Object.entries(DSIOT_FAN_PN)) settings.push(leaf(pn, dsiotFan(state.fans[mode])));
  for (const [mode, [vertical, horizontal]] of Object.entries(DSIOT_SWING_PN) as [Mode, [string, string]][]) {
    const active = mode === state.mode;
    settings.push(leaf(vertical, active && state.swingV ? '0F000000' : '00000000'));
    if (fake.horizontalSwing) settings.push(leaf(horizontal, active && state.swingH ? '0F0000' : '000000'));
  }
  const indoor = [
    { pn: 'e_A002', pch: [leaf('p_01', state.power ? '01' : '00')] },
    { pn: 'e_3001', pch: settings },
    { pn: 'e_A00B', pch: [leaf('p_01', hex(Math.round(state.roomTemp))), leaf('p_02', '3c')] },
  ];
  const outdoor = [
    ...(state.outdoorTemp === null ? [] : [{ pn: 'e_A00D', pch: [leaf('p_01', hex(state.outdoorTemp * 2, 2))] }]),
    { pn: 'e_2006', pch: [leaf('p_01', state.compressor > 0 ? '01' : '00')] },
  ];
  return {
    responses: [
      { fr: INDOOR, pc: { pn: 'dgc_status', pch: [{ pn: 'e_1002', pch: indoor }] }, rsc: 2000 },
      { fr: OUTDOOR, pc: { pn: 'dgc_status', pch: [{ pn: 'e_1003', pch: outdoor }] }, rsc: 2000 },
      {
        fr: ADAPTER,
        pc: { pn: 'adp_i', pch: [leaf('mac', FAKE_MAC.toLowerCase()), leaf('ver', '3_12_3')] },
        rsc: 2000,
      },
    ],
  };
}

interface Node {
  pn: string;
  pv?: string;
  pch?: Node[];
}

function applyDsiot(fake: FakeDaikin, request: { to?: string; pc?: Node }): number {
  fake.writes.push(request.pc);
  if (fake.reject || request.to !== INDOOR) return 4000;
  const indoor = request.pc?.pch?.find((node) => node.pn === 'e_1002')?.pch ?? [];
  const { state } = fake;
  const power = indoor.find((node) => node.pn === 'e_A002')?.pch?.find((node) => node.pn === 'p_01')?.pv;
  const settings = indoor.find((node) => node.pn === 'e_3001')?.pch ?? [];
  const modeCode = settings.find((node) => node.pn === 'p_01')?.pv;
  const mode =
    modeCode === undefined
      ? state.mode
      : (Object.entries(DSIOT_MODES).find(([, code]) => code === modeCode)?.[0] as Mode);
  if (!mode) return 4000;
  for (const { pn, pv = '' } of settings) {
    if (pn in DSIOT_SETPOINTS) {
      const target = DSIOT_SETPOINTS[pn];
      const value = Number.parseInt(pv, 16) / 2;
      const [min, max] = RANGES[target];
      if (!(value >= min && value <= max)) return 4000;
      state.setpoints[target] = value;
    } else if (pn in DSIOT_FAN_PN) {
      const fan = DSIOT_FANS[pv.toUpperCase()];
      if (fan === undefined) return 4000;
      state.fans[DSIOT_FAN_PN[pn]] = fan;
    } else if (pn === DSIOT_SWING_PN[mode][0]) {
      state.swingV = pv.toUpperCase().includes('F');
    } else if (pn === DSIOT_SWING_PN[mode][1]) {
      if (!fake.horizontalSwing) return 4000;
      state.swingH = pv.toUpperCase().includes('F');
    }
  }
  if (power !== undefined) state.power = power === '01';
  state.mode = mode;
  return 2004;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function reply(response: ServerResponse, status: number, body: string, type = 'text/plain'): void {
  response.writeHead(status, { 'Content-Type': type });
  response.end(body);
}

async function handle(fake: FakeDaikin, protocol: FakeProtocol, request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? '/', 'http://fake');
  const { state } = fake;
  if (protocol === 'dsiot' && url.pathname === '/dsiot/multireq') {
    if (request.method !== 'POST') return reply(response, 405, 'GET Method Not Allowed');
    const payload = JSON.parse(await readBody(request)) as { requests: { op: number; to?: string; pc?: Node }[] };
    const write = payload.requests.find((entry) => entry.op === 3);
    if (write)
      return reply(response, 200, JSON.stringify({ responses: [{ fr: INDOOR, rsc: applyDsiot(fake, write) }] }));
    fake.polls += 1;
    return reply(response, 200, JSON.stringify(dsiotStatus(fake)), 'application/json');
  }
  if (protocol !== 'dsiot' && url.pathname === '/common/basic_info') {
    const version = protocol === 'mute' ? '2_6_0' : '1_14_88';
    return reply(
      response,
      200,
      `ret=OK,type=aircon,reg=eu,ver=${version},name=%53%61%6c%6f%6e,mac=${FAKE_MAC},port=30050`,
    );
  }
  if (protocol !== 'classic') return reply(response, 404, 'Not Found');
  switch (url.pathname) {
    case '/aircon/get_control_info':
      fake.polls += 1;
      return reply(response, 200, classicControl(state));
    case '/aircon/get_sensor_info': {
      const outdoor = state.outdoorTemp === null ? '-' : state.outdoorTemp.toFixed(1);
      return reply(
        response,
        200,
        `ret=OK,htemp=${state.roomTemp.toFixed(1)},hhum=-,otemp=${outdoor},err=0,cmpfreq=${state.compressor}`,
      );
    }
    case '/aircon/get_model_info':
      return reply(
        response,
        200,
        `ret=OK,model=0000,type=N,en_frate=1,en_fdir=1,s_fdir=${fake.horizontalSwing ? 3 : 1},hmlmt_l=10.0`,
      );
    case '/aircon/set_control_info':
      return reply(response, 200, applyClassic(fake, url.searchParams));
    default:
      return reply(response, 404, 'Not Found');
  }
}

export async function startFakeDaikin(protocol: FakeProtocol, overrides: Partial<FakeState> = {}): Promise<FakeDaikin> {
  const server = createServer((request, response) => {
    if (fake.silent) {
      request.socket.destroy();
      return;
    }
    void handle(fake, protocol, request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const fake: FakeDaikin = {
    address: `127.0.0.1:${port}`,
    state: structuredClone({ ...INITIAL, ...overrides }),
    commands: [],
    writes: [],
    polls: 0,
    silent: false,
    reject: false,
    horizontalSwing: false,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return fake;
}
