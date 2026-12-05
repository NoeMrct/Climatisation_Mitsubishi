import type { ClimDevice } from '../../src/device/ClimDevice';
import {
  DAIKIN_PROFILE,
  adoptChanges,
  applyPatch,
  findUnit,
  initialSettings,
  listUnits,
  patchesFor,
  profileOf,
  readUnit,
  targetOf,
  type OnectaUnit,
} from '../../src/device/onecta';
import { DEFAULT_SETTINGS, applyCommand, settleOptions } from '../../src/domain/clim';
import type { DeviceProfile } from '../../src/domain/profile';
import type { Activity, ClimCommand, ClimSettings, ClimState } from '../../src/domain/types';
import { attempt } from '../../src/lib/attempt';
import type { KeyValueStore } from '../../src/store/storage';
import { AuthorizationError } from './auth';
import { RateLimitError, type OnectaApi, type Quota } from './client';
import { canConfirm, msUntilNextMinute, nextPollDelay } from './pace';

const FLUSH_MS = 2000;
const HOLD_MS = 60_000;
const RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;
const MAX_FAILURES = 3;
const STORE_KEY = 'clim.daikin.v1';

export type DaikinEvent =
  | { type: 'linked'; unit: string }
  | { type: 'missing'; units: string[] }
  | { type: 'unauthorized' }
  | { type: 'limited'; retryAfterMs: number };

export interface DaikinClimOptions {
  store?: KeyValueStore;
  unit?: string | null;
  flushMs?: number;
  holdMs?: number;
  retryMs?: number;
  pace?: (quota: Quota) => number;
  onEvent?: (event: DaikinEvent) => void;
}

interface Saved {
  settings: ClimSettings;
  unit: OnectaUnit | null;
}

export class DaikinClim implements ClimDevice {
  readonly kind = 'onecta' as const;
  readonly label = 'En ligne';

  private readonly api: OnectaApi;
  private readonly store: KeyValueStore | null;
  private readonly wanted: string | null;
  private readonly flushMs: number;
  private readonly holdMs: number;
  private readonly retryMs: number;
  private readonly pace: (quota: Quota) => number;
  private readonly onEvent: (event: DaikinEvent) => void;
  private settings: ClimSettings;
  private unit: OnectaUnit | null;
  private profileCache: DeviceProfile;
  private roomTemp = 20;
  private weatherOutdoor: number | null = null;
  private online = false;
  private authorized: boolean | null = null;
  private busy = false;
  private pending = false;
  private failures = 0;
  private nextPollAt = 0;
  private holdUntil = 0;
  private blockedUntil = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEvent = '';
  private state: ClimState;
  private readonly listeners = new Set<(state: ClimState) => void>();

  constructor(api: OnectaApi, options: DaikinClimOptions = {}) {
    this.api = api;
    this.store = options.store ?? null;
    this.wanted = options.unit ?? null;
    this.flushMs = options.flushMs ?? FLUSH_MS;
    this.holdMs = options.holdMs ?? HOLD_MS;
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.pace = options.pace ?? nextPollDelay;
    this.onEvent = options.onEvent ?? (() => {});
    const saved = this.load();
    this.settings = saved?.settings ?? { ...DEFAULT_SETTINGS, power: false };
    this.unit = saved?.unit ?? null;
    this.profileCache = this.unit ? profileOf(this.unit) : DAIKIN_PROFILE;
    if (this.unit) this.readSensors(this.unit);
    this.state = this.buildState();
  }

  get profile(): DeviceProfile {
    return this.profileCache;
  }

  getState(): ClimState {
    return this.state;
  }

  subscribe(listener: (state: ClimState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(command: ClimCommand): Promise<void> {
    this.update(applyCommand(this.settings, command, Date.now()));
    return Promise.resolve();
  }

  setOutdoorTemp(value: number | null): void {
    this.weatherOutdoor = value;
    this.emit();
  }

  private refresh(): void {
    this.nextPollAt = 0;
    this.blockedUntil = 0;
    this.failures = 0;
  }

  tick(): void {
    const now = Date.now();
    this.update(settleOptions(this.settings, this.roomTemp, now));
    this.watchAuthorization();
    if (!this.api.connected || this.busy || now < this.blockedUntil) return;
    if (this.pending && this.flushTimer === null && this.flush()) return;
    if (now >= this.nextPollAt) void this.poll();
  }

  private watchAuthorization(): void {
    const authorized = this.api.connected;
    if (authorized === this.authorized) return;
    this.authorized = authorized;
    if (authorized) {
      this.refresh();
      return;
    }
    this.online = false;
    this.notify({ type: 'unauthorized' });
    this.emit();
  }

  private load(): Saved | null {
    const raw = this.store?.get(STORE_KEY);
    const saved = raw ? attempt(() => JSON.parse(raw) as Partial<Saved> | null) : null;
    if (!saved?.settings) return null;
    return { settings: { ...DEFAULT_SETTINGS, ...saved.settings }, unit: saved.unit ?? null };
  }

  private save(): void {
    const saved: Saved = { settings: this.settings, unit: this.unit };
    this.store?.set(STORE_KEY, JSON.stringify(saved));
  }

  private update(next: ClimSettings): void {
    if (next === this.settings) return;
    this.settings = next;
    this.save();
    this.emit();
    this.pending = true;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.flushMs);
  }

  private flush(): boolean {
    const { unit } = this;
    if (!unit?.online || this.busy || !this.api.connected || Date.now() < this.blockedUntil) return false;
    this.pending = false;
    const target = targetOf(this.settings, Date.now(), unit.point, this.profileCache.fanSpeeds);
    const patches = patchesFor(unit.point, target);
    if (patches.length === 0) return false;
    void this.run(async () => {
      try {
        for (const patch of patches) {
          await this.api.patch(unit.gatewayId, unit.pointId, patch);
          if (this.unit) this.unit = { ...this.unit, point: applyPatch(this.unit.point, patch) };
          this.holdUntil = Date.now() + this.holdMs;
          this.save();
        }
      } catch (error) {
        this.pending = true;
        throw error;
      }
      if (canConfirm(this.api.quota)) this.nextPollAt = Math.min(this.nextPollAt, this.holdUntil);
    });
    return true;
  }

  private poll(): Promise<void> {
    return this.run(async () => {
      const devices = await this.api.devices();
      const now = Date.now();
      this.nextPollAt = now + this.pace(this.api.quota);
      const fresh = findUnit(devices, this.wanted);
      if (!fresh) {
        this.online = false;
        this.notify({ type: 'missing', units: listUnits(devices) });
        this.emit();
        return;
      }
      this.notify({ type: 'linked', unit: fresh.name || fresh.gatewayId });
      this.accept(fresh, now);
    });
  }

  private async run(task: () => Promise<void>): Promise<void> {
    this.busy = true;
    try {
      await task();
      this.failures = 0;
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
      this.respectMinuteQuota();
    }
  }

  private respectMinuteQuota(): void {
    if (this.api.quota.minuteRemaining !== 0) return;
    const now = Date.now();
    this.blockedUntil = Math.max(this.blockedUntil, now + msUntilNextMinute(now));
  }

  private fail(error: unknown): void {
    const now = Date.now();
    if (error instanceof AuthorizationError) {
      this.watchAuthorization();
      return;
    }
    if (error instanceof RateLimitError) {
      this.blockedUntil = now + error.retryAfterMs;
      this.notify({ type: 'limited', retryAfterMs: error.retryAfterMs });
      return;
    }
    this.failures += 1;
    this.blockedUntil = now + Math.min(MAX_RETRY_MS, this.retryMs * 2 ** (this.failures - 1));
    if (this.failures >= MAX_FAILURES && this.online) {
      this.online = false;
      this.emit();
    }
  }

  private accept(fresh: OnectaUnit, now: number): void {
    const known = this.unit;
    const holding = now < this.holdUntil || this.pending;
    if (!known) {
      const base = initialSettings(this.settings, fresh.point);
      this.settings = adoptChanges(base, null, readUnit(fresh.point), now);
      this.unit = fresh;
    } else if (holding) {
      this.unit = {
        ...fresh,
        point: { ...known.point, sensoryData: fresh.point.sensoryData ?? null },
      };
    } else {
      this.settings = adoptChanges(this.settings, readUnit(known.point), readUnit(fresh.point), now);
      this.unit = fresh;
    }
    this.readSensors(fresh);
    this.online = fresh.online;
    this.profileCache = profileOf(this.unit);
    this.save();
    this.emit();
    this.pending ||= !holding;
  }

  private readSensors(unit: OnectaUnit): void {
    const reading = readUnit(unit.point);
    if (reading.roomTemp !== null) this.roomTemp = reading.roomTemp;
  }

  private notify(event: DaikinEvent): void {
    const key = JSON.stringify(event.type === 'limited' ? { type: event.type } : event);
    if (key === this.lastEvent) return;
    this.lastEvent = key;
    this.onEvent(event);
  }

  private activity(): Activity {
    const { settings } = this;
    if (!settings.power) return 'off';
    if (settings.mode === 'fan') return 'fan';
    if (settings.mode === 'dry') return 'drying';
    if (settings.mode === 'heat') return 'heating';
    if (settings.mode === 'cool') return 'cooling';
    return this.roomTemp < settings.setpoints.auto ? 'heating' : 'cooling';
  }

  private buildState(): ClimState {
    const activity = this.activity();
    const unitOutdoor = this.unit ? readUnit(this.unit.point).outdoorTemp : null;
    return {
      settings: this.settings,
      roomTemp: this.roomTemp,
      outdoorTemp: unitOutdoor ?? this.weatherOutdoor,
      activity,
      autoPhase: null,
      output: activity === 'heating' || activity === 'cooling' || activity === 'drying' ? 1 : 0,
      online: this.online,
    };
  }

  private emit(): void {
    const next = this.buildState();
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }
}
