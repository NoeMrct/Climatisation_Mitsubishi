import { describe, expect, it, vi } from 'vitest';
import { DAIKIN_PROFILE } from '../src/device/daikin';
import { DEFAULT_SETTINGS, applyCommand } from '../src/domain/clim';
import type { ClimCommand, ClimState } from '../src/domain/types';
import { AutoClim, type FoundClim } from './AutoClim';
import type { Detected } from './detect';

class FakeClim implements FoundClim {
  readonly kind = 'daikin' as const;
  readonly label = 'En ligne';
  readonly profile = DAIKIN_PROFILE;
  readonly ticks: number[] = [];
  outdoor: number | null = null;
  private state: ClimState = {
    settings: DEFAULT_SETTINGS,
    roomTemp: 19,
    outdoorTemp: null,
    activity: 'heating',
    autoPhase: null,
    output: 1,
    online: true,
  };
  private readonly listeners = new Set<(state: ClimState) => void>();

  getState(): ClimState {
    return this.state;
  }

  subscribe(listener: (state: ClimState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(command: ClimCommand): Promise<void> {
    this.state = { ...this.state, settings: applyCommand(this.state.settings, command, Date.now()) };
    for (const listener of this.listeners) listener(this.state);
    return Promise.resolve();
  }

  setOutdoorTemp(value: number | null): void {
    this.outdoor = value;
  }

  tick(now: number): void {
    this.ticks.push(now);
  }
}

const FOUND: Detected = { marque: 'daikin', address: '192.168.1.37' };

describe('recherche automatique de la clim', () => {
  it('attend, hors ligne, tant que la clim n’est pas trouvée', async () => {
    const onMissing = vi.fn();
    const detect = vi.fn(() => Promise.resolve(null));
    const clim = new AutoClim({ detect, create: () => new FakeClim(), onMissing, retryMs: 0 });
    expect(clim).toMatchObject({ kind: 'auto', label: 'Recherche de la clim', profile: undefined });
    expect(clim.getState()).toMatchObject({ online: false, activity: 'off', settings: { power: false } });

    await clim.send({ type: 'power', on: true });
    expect(clim.getState().settings.power).toBe(false);
    clim.tick(0);
    clim.tick(0);
    await vi.waitFor(() => expect(onMissing).toHaveBeenCalledWith(1));
    expect(detect).toHaveBeenCalledTimes(1);
    clim.tick(0);
    await vi.waitFor(() => expect(onMissing).toHaveBeenCalledWith(2));
  });

  it('attend avant de chercher à nouveau', async () => {
    const detect = vi.fn(() => Promise.resolve(null));
    const onMissing = vi.fn();
    const clim = new AutoClim({ detect, create: () => new FakeClim(), onMissing });
    clim.tick(0);
    await vi.waitFor(() => expect(onMissing).toHaveBeenCalledTimes(1));
    clim.tick(0);
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it('passe la main à la liaison de la clim trouvée', async () => {
    const inner = new FakeClim();
    const create = vi.fn(() => inner);
    const onFound = vi.fn();
    const clim = new AutoClim({ detect: () => Promise.resolve(FOUND), create, onFound });
    const states: ClimState[] = [];
    clim.subscribe((state) => states.push(state));
    clim.setOutdoorTemp(4.5);
    expect(clim.getState().outdoorTemp).toBe(4.5);

    clim.tick(0);
    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(FOUND));
    expect(create).toHaveBeenCalledWith(FOUND);
    expect(clim).toMatchObject({ kind: 'daikin', label: 'En ligne', profile: DAIKIN_PROFILE });
    expect(clim.getState()).toBe(inner.getState());
    expect(inner.outdoor).toBe(4.5);
    expect(states.at(-1)?.online).toBe(true);

    await clim.send({ type: 'power', on: false });
    expect(states.at(-1)?.settings.power).toBe(false);
    clim.setOutdoorTemp(2);
    clim.tick(1234);
    expect([inner.outdoor, inner.ticks]).toEqual([2, [1234]]);
  });

  it('reprend la recherche après une erreur', async () => {
    const detect = vi.fn().mockRejectedValueOnce(new Error('réseau')).mockResolvedValue(FOUND);
    const onFound = vi.fn();
    const clim = new AutoClim({ detect, create: () => new FakeClim(), onFound, retryMs: 0 });
    clim.tick(0);
    await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      clim.tick(0);
      expect(onFound).toHaveBeenCalled();
    });
  });
});
