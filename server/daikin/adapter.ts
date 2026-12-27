import { request } from 'node:http';
import {
  CLASSIC_PATHS,
  classicParams,
  classicProfile,
  decodeName,
  parseFields,
  readClassic,
  type Fields,
} from '../../src/device/daikinClassic';
import {
  DSIOT_PATH,
  STATUS_REQUEST,
  acknowledged,
  answersStatus,
  dsiotWrite,
  readDsiot,
  responseCode,
  type DsiotPayload,
} from '../../src/device/daikinDsiot';
import {
  CommandRejected,
  type DaikinField,
  type DaikinProtocol,
  type DaikinTarget,
  type DaikinUnit,
} from '../../src/device/daikin';
import type { DeviceProfile } from '../../src/domain/profile';
import { attempt, attemptAsync } from '../../src/lib/attempt';

const TIMEOUT_MS = 5000;

export interface Reply {
  status: number;
  body: string;
}

export interface CallOptions {
  method?: 'GET' | 'POST';
  body?: string;
  timeoutMs?: number;
}

export interface LinkStatus {
  unit: DaikinUnit;
  profile: DeviceProfile;
}

export interface DaikinLink {
  readonly protocol: DaikinProtocol;
  readonly mac: string | null;
  readonly firmware: string | null;
  read(): Promise<LinkStatus>;
  write(target: DaikinTarget, profile: DeviceProfile, fields: readonly DaikinField[]): Promise<void>;
}

export class NoLocalApi extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoLocalApi';
  }
}

export function call(address: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const [host, port = '80'] = address.split(':');
  const { body } = options;
  const headers =
    body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host, port: Number(port), path, method: options.method ?? 'GET', headers, agent: false },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('end', () =>
          resolve({ status: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
        incoming.on('error', reject);
      },
    );
    outgoing.setTimeout(options.timeoutMs ?? TIMEOUT_MS, () => outgoing.destroy(new Error('délai dépassé')));
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

const formatVersion = (version: string | undefined): string | null => (version ? version.replaceAll('_', '.') : null);

async function readFields(address: string, path: string, query?: Fields, timeoutMs?: number): Promise<Fields> {
  const search = query ? `?${new URLSearchParams(query).toString()}` : '';
  const reply = await call(address, `${path}${search}`, { timeoutMs });
  if (reply.status !== 200) throw new Error(`réponse HTTP ${reply.status} sur ${path}`);
  return parseFields(reply.body);
}

async function okFields(address: string, path: string): Promise<Fields> {
  const fields = await readFields(address, path);
  if (fields.ret !== 'OK') throw new Error(`réponse « ${fields.ret ?? 'vide'} » sur ${path}`);
  return fields;
}

async function post(address: string, payload: DsiotPayload, timeoutMs?: number): Promise<unknown> {
  const reply = await call(address, DSIOT_PATH, { method: 'POST', body: JSON.stringify(payload), timeoutMs });
  if (reply.status !== 200) throw new Error(`réponse HTTP ${reply.status} sur ${DSIOT_PATH}`);
  return JSON.parse(reply.body) as unknown;
}

export class ClassicLink implements DaikinLink {
  readonly protocol = 'classic' as const;
  readonly address: string;
  mac: string | null = null;
  firmware: string | null = null;
  name: string | null = null;
  private model: Fields | null = null;

  constructor(address: string) {
    this.address = address;
  }

  async describe(): Promise<void> {
    const basic = await okFields(this.address, CLASSIC_PATHS.basic).catch(() => null);
    if (!basic) return;
    this.mac = basic.mac?.toUpperCase() ?? null;
    this.firmware = formatVersion(basic.ver);
    this.name = decodeName(basic.name);
  }

  async read(): Promise<LinkStatus> {
    const control = await okFields(this.address, CLASSIC_PATHS.control);
    const sensors = await okFields(this.address, CLASSIC_PATHS.sensors).catch((): Fields => ({}));
    this.model ??= await okFields(this.address, CLASSIC_PATHS.model).catch(() => null);
    return { unit: readClassic(control, sensors), profile: classicProfile(control, this.model ?? {}) };
  }

  async write(target: DaikinTarget, profile: DeviceProfile): Promise<void> {
    const control = await okFields(this.address, CLASSIC_PATHS.control);
    const answer = await readFields(this.address, CLASSIC_PATHS.set, classicParams(control, target, profile));
    if (answer.ret !== 'OK') throw new CommandRejected(answer.ret ?? 'réponse vide');
  }
}

export class DsiotLink implements DaikinLink {
  readonly protocol = 'dsiot' as const;
  readonly address: string;
  mac: string | null = null;
  firmware: string | null = null;

  constructor(address: string) {
    this.address = address;
  }

  async read(): Promise<LinkStatus> {
    const status = readDsiot(await post(this.address, STATUS_REQUEST));
    this.mac = status.mac ?? this.mac;
    this.firmware = status.firmware ?? this.firmware;
    return { unit: status.unit, profile: status.profile };
  }

  async write(target: DaikinTarget, profile: DeviceProfile, fields: readonly DaikinField[]): Promise<void> {
    const payload = dsiotWrite(fields, target, profile);
    if (!payload) return;
    const answer = await post(this.address, payload);
    if (!acknowledged(answer)) throw new CommandRejected(`code ${responseCode(answer) ?? 'absent'}`);
  }
}

export async function connectLink(address: string): Promise<DaikinLink> {
  const status = await attemptAsync(() =>
    call(address, DSIOT_PATH, { method: 'POST', body: JSON.stringify(STATUS_REQUEST) }),
  );
  if (status?.status === 200 && answersStatus(attempt(() => JSON.parse(status.body) as unknown))) {
    return new DsiotLink(address);
  }
  const control = await attemptAsync(() => call(address, CLASSIC_PATHS.control));
  const fields = control?.status === 200 ? parseFields(control.body) : null;
  if (fields?.ret === 'OK' && 'pow' in fields && 'mode' in fields) {
    const link = new ClassicLink(address);
    await link.describe();
    return link;
  }
  if (!status && !control) throw new Error(`aucune réponse de ${address}`);
  const basic = await attemptAsync(() => call(address, CLASSIC_PATHS.basic));
  const info = basic?.status === 200 ? parseFields(basic.body) : null;
  const version = info?.ret === 'OK' ? formatVersion(info.ver) : null;
  throw new NoLocalApi(version ? `micrologiciel ${version}` : 'aucune API locale');
}

export async function probeDaikin(address: string, timeoutMs = 2500): Promise<void> {
  const basic = await readFields(address, CLASSIC_PATHS.basic, undefined, timeoutMs).catch(() => null);
  if (basic?.ret === 'OK') return;
  const status = await post(address, STATUS_REQUEST, timeoutMs).catch(() => null);
  if (answersStatus(status)) return;
  throw new Error(`${address} n’est pas une Daikin`);
}
