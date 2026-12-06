import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../../src/store/storage';
import { startFakeDaikin, type FakeDaikin, type FakeProtocol, type FakeState } from '../test/fakeDaikin';
import { DaikinClim, type DaikinClimOptions, type DaikinEvent } from './DaikinClim';

const FAST: DaikinClimOptions = { pollMs: 0, settleMs: 0, flushMs: 5, retryMs: 5 };
const HEATING: Partial<FakeState> = { power: true, mode: 'heat', compressor: 30 };

let fake: FakeDaikin | null = null;

afterEach(async () => {
  await fake?.close();
  fake = null;
});

async function start(protocol: FakeProtocol, state: Partial<FakeState> = HEATING): Promise<FakeDaikin> {
  fake = await startFakeDaikin(protocol, state);
  return fake;
}

function connect(unit: FakeDaikin, options: DaikinClimOptions = {}): { clim: DaikinClim; events: DaikinEvent[] } {
  const events: DaikinEvent[] = [];
  const clim = new DaikinClim(unit.address, { ...FAST, onEvent: (event) => events.push(event), ...options });
  return { clim, events };
}

function ticking(clim: DaikinClim): () => void {
  const timer = setInterval(() => clim.tick(), 2);
  return () => clearInterval(timer);
}

async function online(clim: DaikinClim): Promise<void> {
  await vi.waitFor(() => expect(clim.getState().online).toBe(true));
}

describe.each(['classic', 'dsiot'] as const)('clim Daikin en local (%s)', (protocol) => {
  it('relève les réglages, la consigne et les températures de l’unité', async () => {
    const unit = await start(protocol, { ...HEATING, roomTemp: 18, outdoorTemp: 4 });
    const { clim, events } = connect(unit);
    expect(clim.getState()).toMatchObject({ online: false, activity: 'off' });
    const stop = ticking(clim);
    await online(clim);
    stop();
    const state = clim.getState();
    expect(state.settings).toMatchObject({ power: true, mode: 'heat', fan: 'auto' });
    expect(state.settings.setpoints).toMatchObject({ heat: 21, cool: 24, auto: 22 });
    expect(state).toMatchObject({ roomTemp: 18, outdoorTemp: 4, activity: 'heating', output: 1 });
    expect(events[0]).toMatchObject({ type: 'linked', address: unit.address, protocol });
    expect(clim.profile).toMatchObject({ brand: 'daikin', fanSpeeds: 5, airflow: { swingV: true, swingH: false } });
  });

  it('transmet les ordres de l’appli à l’unité', async () => {
    const unit = await start(protocol);
    const { clim } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    void clim.send({ type: 'mode', mode: 'cool' });
    void clim.send({ type: 'setpoint', value: 25 });
    void clim.send({ type: 'fan', fan: 2 });
    void clim.send({ type: 'vanes', v: 'swing' });
    await vi.waitFor(() =>
      expect(unit.state).toMatchObject({ power: true, mode: 'cool', swingV: true, setpoints: { cool: 25 } }),
    );
    expect(unit.state.fans.cool).toBe(2);
    void clim.send({ type: 'power', on: false });
    await vi.waitFor(() => expect(unit.state.power).toBe(false));
    stop();
    expect(clim.getState().settings).toMatchObject({ power: false, mode: 'cool', fan: 2, vaneV: 'swing' });
  });

  it('reprend un réglage fait à la télécommande', async () => {
    const unit = await start(protocol);
    const { clim } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    unit.state.setpoints.heat = 23;
    unit.state.swingV = true;
    await vi.waitFor(() => expect(clim.getState().settings).toMatchObject({ vaneV: 'swing', setpoints: { heat: 23 } }));
    unit.state.power = false;
    await vi.waitFor(() => expect(clim.getState().settings.power).toBe(false));
    stop();
    expect(unit.state.power).toBe(false);
  });

  it('reprend l’état réel quand l’unité refuse un ordre', async () => {
    const unit = await start(protocol);
    const { clim, events } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    unit.reject = true;
    void clim.send({ type: 'setpoint', value: 26 });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'rejected')).toBe(true));
    await vi.waitFor(() => expect(clim.getState().settings.setpoints.heat).toBe(21));
    stop();
    expect(unit.state.setpoints.heat).toBe(21);
  });
});

describe('clim Daikin en local', () => {
  it('n’écrit rien tant que l’appli et l’unité sont d’accord', async () => {
    const unit = await start('classic');
    const { clim } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    const polls = unit.polls;
    await vi.waitFor(() => expect(unit.polls).toBeGreaterThan(polls + 3));
    stop();
    expect(unit.commands).toEqual([]);
  });

  it('reproduit Powerful dans les limites de l’unité', async () => {
    const unit = await start('classic');
    const { clim } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    void clim.send({ type: 'powerful', on: true });
    await vi.waitFor(() => expect(unit.state.setpoints.heat).toBe(30));
    stop();
    expect(unit.state.fans.heat).toBe(5);
    expect(clim.getState().settings.setpoints.heat).toBe(21);
  });

  it('montre l’unité au repos quand le compresseur ne tourne pas', async () => {
    const unit = await start('classic', { ...HEATING, compressor: 0, outdoorTemp: null });
    const { clim } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    stop();
    clim.setOutdoorTemp(3.5);
    expect(clim.getState()).toMatchObject({ activity: 'idle', output: 0, outdoorTemp: 3.5 });
  });

  it('garde les ordres en attente et les envoie au retour de l’unité', async () => {
    const unit = await start('classic');
    const { clim, events } = connect(unit);
    const stop = ticking(clim);
    await online(clim);
    unit.silent = true;
    await vi.waitFor(() => expect(clim.getState().online).toBe(false));
    expect(events.at(-1)).toEqual({ type: 'unreachable', address: unit.address });
    void clim.send({ type: 'setpoint', value: 24 });
    unit.silent = false;
    await vi.waitFor(() => expect(unit.state.setpoints.heat).toBe(24), { timeout: 3000 });
    stop();
    expect(clim.getState()).toMatchObject({ online: true, settings: { setpoints: { heat: 24 } } });
  });

  it('retrouve l’unité à sa nouvelle adresse', async () => {
    const before = await startFakeDaikin('classic', HEATING);
    const after = await start('classic', HEATING);
    const rediscover = vi.fn(() => Promise.resolve(after.address));
    const { clim, events } = connect(before, { rediscover, rediscoverEveryMs: 0 });
    const stop = ticking(clim);
    await online(clim);
    await before.close();
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'moved', address: after.address }), { timeout: 3000 });
    expect(rediscover).toHaveBeenCalledWith('A0B1C2D3E4F5');
    void clim.send({ type: 'setpoint', value: 25 });
    await vi.waitFor(() => expect(after.state.setpoints.heat).toBe(25), { timeout: 3000 });
    stop();
    expect(clim.getState().online).toBe(true);
  });

  it('explique qu’un module sans accès local ne peut pas être piloté', async () => {
    const unit = await start('mute');
    const { clim, events } = connect(unit);
    const stop = ticking(clim);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    stop();
    expect(events[0]).toEqual({ type: 'unsupported', address: unit.address, detail: 'micrologiciel 2.6.0' });
    expect(clim.getState().online).toBe(false);
  });

  it('retrouve ses réglages et le profil de l’unité après un redémarrage', async () => {
    const unit = await start('classic');
    const store = memoryStore();
    const first = connect(unit, { store }).clim;
    const stop = ticking(first);
    await online(first);
    void first.send({ type: 'mode', mode: 'cool' });
    await vi.waitFor(() => expect(unit.state.mode).toBe('cool'));
    stop();

    const restarted = new DaikinClim(unit.address, { ...FAST, store });
    expect(restarted.getState()).toMatchObject({ online: false, settings: { power: true, mode: 'cool' } });
    expect(restarted.profile.airflow.swingH).toBe(false);
  });
});
