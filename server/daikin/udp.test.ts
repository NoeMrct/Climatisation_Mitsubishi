import dgram from 'node:dgram';
import type { AddressInfo } from 'node:net';
import type os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DISCOVERY_MESSAGE,
  broadcastTargets,
  discoverDaikins,
  findDaikin,
  readAnnouncement,
  type FoundDaikin,
} from './udp';

const ANNOUNCEMENT = 'ret=OK,type=aircon,reg=eu,ver=1_14_88,name=%53%61%6c%6f%6e,mac=a0b1c2d3e4f5,port=30050';

let responder: dgram.Socket | null = null;

afterEach(() => {
  responder?.close();
  responder = null;
});

async function startResponder(answer: string): Promise<{ port: number; heard: string[] }> {
  const socket = dgram.createSocket('udp4');
  responder = socket;
  const heard: string[] = [];
  socket.on('message', (message, remote) => {
    heard.push(message.toString());
    if (message.toString() === DISCOVERY_MESSAGE) socket.send(answer, remote.port, remote.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return { port: (socket.address() as AddressInfo).port, heard };
}

const unit = (address: string, mac: string | null): FoundDaikin => ({
  address,
  mac,
  name: null,
  firmware: null,
  protocol: null,
});

describe('recherche des Daikin sur le réseau', () => {
  it('lit l’annonce d’une unité', () => {
    expect(readAnnouncement(ANNOUNCEMENT, '192.168.1.37')).toEqual({
      address: '192.168.1.37',
      mac: 'A0B1C2D3E4F5',
      name: 'Salon',
      firmware: '1.14.88',
      protocol: null,
    });
    expect(readAnnouncement('ret=OK,type=GPF,protocol=DGC,ver=2_6_1', '10.0.0.4')).toMatchObject({
      protocol: 'DGC',
      mac: null,
    });
    expect(readAnnouncement('ret=NG', '10.0.0.4')).toBeNull();
  });

  it('diffuse sur chaque réseau local', () => {
    const interfaces = {
      wifi: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false }],
      box: [{ family: 'IPv4', address: '10.1.2.3', netmask: '255.255.0.0', internal: false }],
      lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
      v6: [{ family: 'IPv6', address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', internal: false }],
    } as unknown as ReturnType<typeof os.networkInterfaces>;
    expect(broadcastTargets(interfaces)).toEqual(['255.255.255.255', '192.168.1.255', '10.1.255.255']);
  });

  it('interroge les unités et rassemble leurs réponses', async () => {
    const { port, heard } = await startResponder(ANNOUNCEMENT);
    const found = await discoverDaikins({ targets: ['127.0.0.1'], port, replyPort: 0, listenMs: 300 });
    expect(heard).toEqual([DISCOVERY_MESSAGE]);
    expect(found).toEqual([readAnnouncement(ANNOUNCEMENT, '127.0.0.1')]);
  });

  it('retrouve l’unité connue par son adresse MAC', async () => {
    const discover = () =>
      Promise.resolve([unit('192.168.1.40', 'FFFFFFFFFFFF'), unit('192.168.1.41', 'A0B1C2D3E4F5')]);
    const scan = vi.fn(() => Promise.resolve('192.168.1.99'));
    expect(await findDaikin('A0B1C2D3E4F5', { discover, scan })).toBe('192.168.1.41');
    expect(await findDaikin('000000000000', { discover, scan })).toBeNull();
    expect(await findDaikin(null, { discover, scan })).toBe('192.168.1.40');
    expect(scan).not.toHaveBeenCalled();
  });

  it('balaie le réseau quand aucune unité ne répond à la diffusion', async () => {
    const discover = () => Promise.reject(new Error('diffusion bloquée'));
    expect(await findDaikin('A0B1C2D3E4F5', { discover, scan: () => Promise.resolve('192.168.1.99') })).toBe(
      '192.168.1.99',
    );
    expect(await findDaikin(null, { discover, scan: () => Promise.reject(new Error('rien')) })).toBeNull();
  });
});
