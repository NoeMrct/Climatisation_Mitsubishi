import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandRejected, DAIKIN_PROFILE, type DaikinTarget } from '../../src/device/daikin';
import { FAKE_MAC, startFakeDaikin, type FakeDaikin, type FakeProtocol } from '../test/fakeDaikin';
import { ClassicLink, DsiotLink, NoLocalApi, call, connectLink, probeDaikin } from './adapter';

let fake: FakeDaikin | null = null;

afterEach(async () => {
  await fake?.close();
  fake = null;
});

async function start(protocol: FakeProtocol): Promise<FakeDaikin> {
  fake = await startFakeDaikin(protocol, { power: true, compressor: 24 });
  return fake;
}

const target = (changes: Partial<DaikinTarget> = {}): DaikinTarget => ({
  power: true,
  mode: 'heat',
  temp: 23,
  fan: 4,
  vaneV: 'swing',
  vaneH: 2,
  ...changes,
});

async function closedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `127.0.0.1:${port}`;
}

describe('reconnaissance du module Wi-Fi', () => {
  it('reconnaît un module classique et lit son adresse MAC et sa version', async () => {
    const unit = await start('classic');
    const link = await connectLink(unit.address);
    expect(link).toBeInstanceOf(ClassicLink);
    expect(link).toMatchObject({ protocol: 'classic', mac: FAKE_MAC, firmware: '1.14.88', name: 'Salon' });
  });

  it('reconnaît un module à micrologiciel récent (dsiot)', async () => {
    const unit = await start('dsiot');
    const link = await connectLink(unit.address);
    expect(link).toBeInstanceOf(DsiotLink);
    expect(link.protocol).toBe('dsiot');
  });

  it('signale un module qui répond sans offrir d’accès local, avec sa version', async () => {
    const unit = await start('mute');
    const error: unknown = await connectLink(unit.address).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(NoLocalApi);
    expect((error as Error).message).toBe('micrologiciel 2.6.0');
  });

  it('distingue une adresse où rien ne répond', async () => {
    const address = await closedAddress();
    const error: unknown = await connectLink(address).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NoLocalApi);
  });

  it('reconnaît une Daikin parmi les machines du réseau', async () => {
    for (const protocol of ['classic', 'dsiot', 'mute'] as const) {
      const unit = await startFakeDaikin(protocol);
      await expect(probeDaikin(unit.address)).resolves.toBeUndefined();
      await unit.close();
    }
    await expect(probeDaikin(await closedAddress(), 500)).rejects.toThrow();
  });

  it('abandonne une requête sans réponse', async () => {
    const unit = await start('classic');
    unit.silent = true;
    await expect(call(unit.address, '/common/basic_info', { timeoutMs: 200 })).rejects.toThrow();
  });
});

describe('liaison classique', () => {
  it('relève l’état, les capteurs et les capacités de l’unité', async () => {
    const unit = await start('classic');
    const { unit: status, profile } = await new ClassicLink(unit.address).read();
    expect(status.reading).toMatchObject({
      power: true,
      mode: 'heat',
      temp: 21,
      fan: 'auto',
      roomTemp: 19,
      outdoorTemp: 7,
    });
    expect(status.operating).toBe(true);
    expect(profile.airflow).toMatchObject({ swingV: true, swingH: false });
  });

  it('envoie un ordre complet et lève une erreur quand l’unité le refuse', async () => {
    const unit = await start('classic');
    const link = new ClassicLink(unit.address);
    await link.write(target(), DAIKIN_PROFILE);
    expect(unit.commands.at(-1)).toEqual({ pow: '1', mode: '4', stemp: '23', shum: '0', f_rate: '6', f_dir: '1' });
    expect(unit.state).toMatchObject({ power: true, mode: 'heat', swingV: true });
    expect(unit.state.setpoints.heat).toBe(23);

    await expect(link.write(target({ vaneH: 'swing' }), DAIKIN_PROFILE)).rejects.toBeInstanceOf(CommandRejected);
    unit.reject = true;
    await expect(link.write(target(), DAIKIN_PROFILE)).rejects.toThrow('PARAM NG');
  });
});

describe('liaison dsiot', () => {
  it('relève l’état et retient l’adresse MAC et la version du module', async () => {
    const unit = await start('dsiot');
    const link = new DsiotLink(unit.address);
    const { unit: status, profile } = await link.read();
    expect(status.reading).toMatchObject({ power: true, mode: 'heat', temp: 21, roomTemp: 19, outdoorTemp: 7 });
    expect(profile).toMatchObject({ fanSpeeds: 5, airflow: { swingV: true, swingH: false } });
    expect(link).toMatchObject({ mac: FAKE_MAC, firmware: '3.12.3' });
  });

  it('écrit seulement les réglages demandés et lit l’accusé de réception', async () => {
    const unit = await start('dsiot');
    const link = new DsiotLink(unit.address);
    await link.write(target({ temp: 24 }), DAIKIN_PROFILE, ['temp']);
    expect(unit.state.setpoints.heat).toBe(24);
    expect(unit.writes).toHaveLength(1);
    await link.write(target(), DAIKIN_PROFILE, []);
    expect(unit.writes).toHaveLength(1);
    unit.reject = true;
    await expect(link.write(target(), DAIKIN_PROFILE, ['fan'])).rejects.toThrow('code 4000');
  });
});
