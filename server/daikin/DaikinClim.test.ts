import { describe, expect, it, vi } from 'vitest';
import type { JsonObject, Patch } from '../../src/device/onecta';
import { memoryStore, type KeyValueStore } from '../../src/store/storage';
import { daikinDevice, type UnitSpec } from '../../src/test/onecta';
import { editDevice } from '../test/fakeOnecta';
import { AuthorizationError } from './auth';
import { RateLimitError, type OnectaApi, type Quota } from './client';
import { DaikinClim, type DaikinClimOptions, type DaikinEvent } from './DaikinClim';

const HEATING = '/operationModes/heating';
const FAST: DaikinClimOptions = { flushMs: 5, holdMs: 0, retryMs: 10, pace: () => 0 };

class FakeCloud implements OnectaApi {
  connected = true;
  quota: Quota = { dayLimit: 200, dayRemaining: 180, minuteRemaining: 19 };
  list: JsonObject[];
  sent: Patch[] = [];
  polls = 0;
  frozen = false;
  failure: Error | null = null;

  constructor(spec: Partial<UnitSpec> = {}) {
    this.list = [daikinDevice(spec)];
  }

  devices(): Promise<unknown> {
    this.polls += 1;
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve(structuredClone(this.list));
  }

  patch(_gatewayId: string, _pointId: string, patch: Patch): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    this.sent.push(patch);
    if (!this.frozen) this.edit(patch);
    return Promise.resolve();
  }

  edit(patch: Patch): void {
    this.list = editDevice(this.list, 'gw-salon', 'climateControl', patch);
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(cloud: FakeCloud, options: DaikinClimOptions = {}): Promise<DaikinClim> {
  const clim = new DaikinClim(cloud, { ...FAST, ...options });
  clim.tick();
  await vi.waitFor(() => expect(clim.getState().online).toBe(true));
  return clim;
}

async function refresh(clim: DaikinClim, cloud: FakeCloud): Promise<void> {
  const polls = cloud.polls;
  clim.tick();
  await vi.waitFor(() => expect(cloud.polls).toBeGreaterThan(polls));
  await settle();
}

const sent = (cloud: FakeCloud, count: number): Promise<void> =>
  vi.waitFor(() => expect(cloud.sent).toHaveLength(count));

describe('liaison avec une clim Daikin par le cloud', () => {
  it('attend l’autorisation avant d’appeler Daikin', async () => {
    const cloud = new FakeCloud();
    cloud.connected = false;
    const events: DaikinEvent[] = [];
    const clim = new DaikinClim(cloud, { ...FAST, onEvent: (event) => events.push(event) });
    clim.tick();
    clim.tick();
    expect(cloud.polls).toBe(0);
    expect(events).toEqual([{ type: 'unauthorized' }]);
    expect(clim.getState().online).toBe(false);

    cloud.connected = true;
    clim.tick();
    await vi.waitFor(() => expect(clim.getState().online).toBe(true));
    expect(events.at(-1)).toEqual({ type: 'linked', unit: 'Salon' });
  });

  it('relève l’état de l’unité et ce qu’elle sait faire au premier contact', async () => {
    const cloud = new FakeCloud();
    const clim = new DaikinClim(cloud, FAST);
    expect(clim.profile).toMatchObject({ brand: 'daikin', model: 'Daikin' });
    clim.tick();
    await vi.waitFor(() => expect(clim.getState().online).toBe(true));
    expect(clim.getState()).toMatchObject({
      settings: { power: false, mode: 'heat', setpoints: { heat: 21, cool: 25, auto: 23 }, fan: 'auto' },
      roomTemp: 19.5,
      outdoorTemp: 6,
      activity: 'off',
    });
    expect(clim.profile).toMatchObject({ model: 'FTXM35R2V1B', fanSpeeds: 5 });
  });

  it('regroupe les ordres rapprochés et n’envoie que ce qui change', async () => {
    const cloud = new FakeCloud();
    const clim = await connect(cloud);
    void clim.send({ type: 'mode', mode: 'cool' });
    void clim.send({ type: 'setpoint', value: 22 });
    void clim.send({ type: 'power', on: true });
    expect(clim.getState()).toMatchObject({ activity: 'cooling', settings: { power: true, mode: 'cool' } });

    await sent(cloud, 3);
    expect(cloud.sent).toEqual([
      { characteristic: 'operationMode', value: 'cooling' },
      { characteristic: 'temperatureControl', path: '/operationModes/cooling/setpoints/roomTemperature', value: 22 },
      { characteristic: 'onOffMode', value: 'on' },
    ]);
  });

  it('n’envoie rien quand un ordre ne change rien pour l’unité', async () => {
    const cloud = new FakeCloud();
    const clim = await connect(cloud);
    await clim.send({ type: 'isave', on: true });
    await clim.send({ type: 'vanes', v: 1 });
    await pause(20);
    await refresh(clim, cloud);
    expect(cloud.sent).toHaveLength(0);
  });

  it('garde le réglage demandé le temps que le cloud le prenne en compte', async () => {
    const cloud = new FakeCloud();
    const clim = await connect(cloud, { holdMs: 300 });
    cloud.frozen = true;
    void clim.send({ type: 'power', on: true });
    await sent(cloud, 1);
    await refresh(clim, cloud);
    expect(clim.getState().settings.power).toBe(true);

    await pause(320);
    await refresh(clim, cloud);
    expect(clim.getState().settings.power).toBe(false);
  });

  it('adopte un réglage fait ailleurs sans rien renvoyer', async () => {
    const cloud = new FakeCloud({ power: 'on' });
    const clim = await connect(cloud);
    cloud.edit({ characteristic: 'temperatureControl', path: `${HEATING}/setpoints/roomTemperature`, value: 24 });
    await refresh(clim, cloud);
    expect(clim.getState().settings.setpoints.heat).toBe(24);
    await pause(20);
    clim.tick();
    expect(cloud.sent).toHaveLength(0);
  });

  it('rétablit le réglage normal à la fin d’un Powerful imité', async () => {
    const cloud = new FakeCloud({ power: 'on', powerful: null });
    const clim = await connect(cloud);
    void clim.send({ type: 'powerful', on: true });
    await sent(cloud, 3);
    expect(cloud.sent[0]).toMatchObject({ characteristic: 'temperatureControl', value: 31 });

    cloud.edit({ characteristic: 'sensoryData', path: '/roomTemperature', value: 22 });
    await refresh(clim, cloud);
    clim.tick();
    await sent(cloud, 5);
    expect(cloud.sent.slice(3)).toEqual([
      { characteristic: 'temperatureControl', path: `${HEATING}/setpoints/roomTemperature`, value: 21 },
      { characteristic: 'fanControl', path: `${HEATING}/fanSpeed/currentMode`, value: 'auto' },
    ]);
  });

  it('suspend les appels quand le quota est dépassé, puis envoie ce qui attendait', async () => {
    const cloud = new FakeCloud();
    const events: DaikinEvent[] = [];
    const clim = await connect(cloud, { onEvent: (event) => events.push(event) });
    cloud.failure = new RateLimitError(150);
    void clim.send({ type: 'power', on: true });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'limited', retryAfterMs: 150 }));

    cloud.failure = null;
    const polls = cloud.polls;
    clim.tick();
    await settle();
    expect(cloud.polls).toBe(polls);
    expect(cloud.sent).toHaveLength(0);

    await pause(170);
    clim.tick();
    await sent(cloud, 1);
    expect(cloud.sent[0]).toEqual({ characteristic: 'onOffMode', value: 'on' });
  });

  it('garde les ordres tant que le module Wi-Fi de la clim a perdu le cloud', async () => {
    const cloud = new FakeCloud();
    const clim = await connect(cloud);
    cloud.list = [daikinDevice({ online: false })];
    await refresh(clim, cloud);
    expect(clim.getState().online).toBe(false);

    void clim.send({ type: 'power', on: true });
    await pause(20);
    await refresh(clim, cloud);
    expect(cloud.sent).toHaveLength(0);
    expect(clim.getState().settings.power).toBe(true);

    cloud.list = [daikinDevice()];
    await refresh(clim, cloud);
    expect(clim.getState().online).toBe(true);
    clim.tick();
    await sent(cloud, 1);
    expect(cloud.sent[0]).toEqual({ characteristic: 'onOffMode', value: 'on' });
  });

  it('passe hors ligne après trois échecs, puis revient', async () => {
    const cloud = new FakeCloud();
    const clim = await connect(cloud);
    cloud.failure = new Error('réseau coupé');
    for (const wait of [0, 15, 25]) {
      await pause(wait);
      await refresh(clim, cloud);
    }
    expect(clim.getState().online).toBe(false);

    cloud.failure = null;
    await pause(45);
    await refresh(clim, cloud);
    expect(clim.getState().online).toBe(true);
  });

  it('signale une autorisation retirée', async () => {
    const cloud = new FakeCloud();
    const events: DaikinEvent[] = [];
    const clim = await connect(cloud, { onEvent: (event) => events.push(event) });
    cloud.failure = new AuthorizationError('jeton révoqué');
    cloud.connected = false;
    clim.tick();
    expect(events.at(-1)).toEqual({ type: 'unauthorized' });
    expect(clim.getState().online).toBe(false);
  });

  it('signale une unité introuvable avec la liste de celles du compte', async () => {
    const cloud = new FakeCloud();
    const events: DaikinEvent[] = [];
    const clim = new DaikinClim(cloud, { ...FAST, unit: 'Cuisine', onEvent: (event) => events.push(event) });
    await refresh(clim, cloud);
    expect(events).toEqual([{ type: 'missing', units: ['Salon'] }]);
    expect(clim.getState().online).toBe(false);
  });

  it('reprend ses réglages et ce que sait faire l’unité après un redémarrage', async () => {
    const store: KeyValueStore = memoryStore();
    const cloud = new FakeCloud({ power: 'on' });
    const clim = await connect(cloud, { store });
    void clim.send({ type: 'setpoint', value: 23 });
    await sent(cloud, 1);

    const restarted = new DaikinClim(cloud, { ...FAST, store });
    expect(restarted.getState().settings.setpoints.heat).toBe(23);
    expect(restarted.profile.model).toBe('FTXM35R2V1B');
    await refresh(restarted, cloud);
    expect(cloud.sent).toHaveLength(1);
  });

  it('prend la météo quand l’unité ne donne pas la température extérieure', async () => {
    const cloud = new FakeCloud({ outdoor: null });
    const clim = await connect(cloud);
    clim.setOutdoorTemp(7.5);
    expect(clim.getState().outdoorTemp).toBe(7.5);

    const measured = await connect(new FakeCloud());
    measured.setOutdoorTemp(7.5);
    expect(measured.getState().outdoorTemp).toBe(6);
  });
});
