import type { ClimDevice, DeviceKind } from '../src/device/ClimDevice';
import { DEFAULT_SETTINGS } from '../src/domain/clim';
import type { DeviceProfile } from '../src/domain/profile';
import type { ClimCommand, ClimState } from '../src/domain/types';
import type { Detected } from './detect';

const RETRY_MS = 60_000;

export interface FoundClim extends ClimDevice {
  setOutdoorTemp(value: number | null): void;
}

export interface AutoClimOptions {
  detect: () => Promise<Detected | null>;
  create: (found: Detected) => FoundClim;
  onFound?: (found: Detected) => void;
  onMissing?: (attempts: number) => void;
  retryMs?: number;
}

export class AutoClim implements ClimDevice {
  private readonly options: AutoClimOptions;
  private readonly retryMs: number;
  private inner: FoundClim | null = null;
  private searching = false;
  private attempts = 0;
  private nextSearchAt = 0;
  private outdoor: number | null = null;
  private waiting: ClimState = {
    settings: { ...DEFAULT_SETTINGS, power: false },
    roomTemp: 20,
    outdoorTemp: null,
    activity: 'off',
    autoPhase: null,
    output: 0,
    online: false,
  };
  private readonly listeners = new Set<(state: ClimState) => void>();

  constructor(options: AutoClimOptions) {
    this.options = options;
    this.retryMs = options.retryMs ?? RETRY_MS;
  }

  get kind(): DeviceKind {
    return this.inner?.kind ?? 'auto';
  }

  get label(): string {
    return this.inner?.label ?? 'Recherche de la clim';
  }

  get profile(): DeviceProfile | undefined {
    return this.inner?.profile;
  }

  getState(): ClimState {
    return this.inner?.getState() ?? this.waiting;
  }

  subscribe(listener: (state: ClimState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(command: ClimCommand): Promise<void> {
    return this.inner ? this.inner.send(command) : Promise.resolve();
  }

  setOutdoorTemp(value: number | null): void {
    this.outdoor = value;
    if (this.inner) {
      this.inner.setOutdoorTemp(value);
      return;
    }
    this.waiting = { ...this.waiting, outdoorTemp: value };
    this.emit(this.waiting);
  }

  tick(now: number): void {
    if (this.inner) {
      this.inner.tick?.(now);
      return;
    }
    if (this.searching || Date.now() < this.nextSearchAt) return;
    this.searching = true;
    void this.options
      .detect()
      .catch(() => null)
      .then((found) => {
        this.searching = false;
        if (found) {
          this.adopt(found);
          return;
        }
        this.attempts += 1;
        this.nextSearchAt = Date.now() + this.retryMs;
        this.options.onMissing?.(this.attempts);
      });
  }

  private adopt(found: Detected): void {
    const inner = this.options.create(found);
    this.inner = inner;
    inner.subscribe((state) => this.emit(state));
    if (this.outdoor !== null) inner.setOutdoorTemp(this.outdoor);
    this.options.onFound?.(found);
    this.emit(inner.getState());
  }

  private emit(state: ClimState): void {
    for (const listener of this.listeners) listener(state);
  }
}
