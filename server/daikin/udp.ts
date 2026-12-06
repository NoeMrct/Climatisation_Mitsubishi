import dgram from 'node:dgram';
import os from 'node:os';
import { decodeName, parseFields } from '../../src/device/daikinClassic';
import { findUnit, subnetCandidates } from '../discovery';
import { probeDaikin } from './adapter';

export const DISCOVERY_PORT = 30050;
export const REPLY_PORT = 30000;
export const DISCOVERY_MESSAGE = 'DAIKIN_UDP/common/basic_info';

const LISTEN_MS = 1500;

export interface FoundDaikin {
  address: string;
  mac: string | null;
  name: string | null;
  firmware: string | null;
  protocol: string | null;
}

export interface DiscoverOptions {
  targets?: readonly string[];
  port?: number;
  replyPort?: number;
  listenMs?: number;
}

function broadcastOf(address: string, netmask: string): string {
  const parts = address.split('.').map(Number);
  const mask = netmask.split('.').map(Number);
  return parts.map((part, index) => (part & mask[index]) | (~mask[index] & 255)).join('.');
}

export function broadcastTargets(
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string[] {
  const targets = new Set(['255.255.255.255']);
  for (const info of Object.values(interfaces).flat()) {
    if (!info || info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
    targets.add(broadcastOf(info.address, info.netmask));
  }
  return [...targets];
}

export function readAnnouncement(message: string, address: string): FoundDaikin | null {
  const fields = parseFields(message);
  if (fields.ret !== 'OK') return null;
  return {
    address,
    mac: fields.mac?.toUpperCase() ?? null,
    name: decodeName(fields.name),
    firmware: fields.ver ? fields.ver.replaceAll('_', '.') : null,
    protocol: fields.protocol ?? null,
  };
}

function bind(socket: dgram.Socket, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error): void => reject(error);
    socket.once('error', failed);
    socket.bind(port, () => {
      socket.off('error', failed);
      resolve();
    });
  });
}

async function openSocket(replyPort: number): Promise<dgram.Socket> {
  const preferred = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  try {
    await bind(preferred, replyPort);
    return preferred;
  } catch {
    preferred.close();
    const fallback = dgram.createSocket('udp4');
    await bind(fallback, 0);
    return fallback;
  }
}

export async function discoverDaikins(options: DiscoverOptions = {}): Promise<FoundDaikin[]> {
  const socket = await openSocket(options.replyPort ?? REPLY_PORT);
  const found = new Map<string, FoundDaikin>();
  socket.on('error', () => {});
  socket.on('message', (message, remote) => {
    const unit = readAnnouncement(message.toString('utf8'), remote.address);
    if (unit) found.set(unit.address, unit);
  });
  socket.setBroadcast(true);
  for (const target of options.targets ?? broadcastTargets()) {
    socket.send(DISCOVERY_MESSAGE, options.port ?? DISCOVERY_PORT, target, () => {});
  }
  await new Promise((resolve) => setTimeout(resolve, options.listenMs ?? LISTEN_MS));
  socket.close();
  return [...found.values()];
}

export interface FindOptions {
  discover?: () => Promise<FoundDaikin[]>;
  scan?: () => Promise<string | null>;
}

export async function findDaikin(mac: string | null, options: FindOptions = {}): Promise<string | null> {
  const discover = options.discover ?? (() => discoverDaikins());
  const scan = options.scan ?? (() => findUnit(subnetCandidates(), probeDaikin));
  const found = await discover().catch((): FoundDaikin[] => []);
  const match = mac ? found.find((unit) => unit.mac === mac) : found[0];
  if (match) return match.address;
  if (mac && found.length > 0) return null;
  return scan().catch(() => null);
}
