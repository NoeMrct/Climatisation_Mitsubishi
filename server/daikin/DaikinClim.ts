import type { ClimDevice } from '../../src/device/ClimDevice';
import {
  CommandRejected,
  DAIKIN_PROFILE,
  adoptChanges,
  changesFor,
  expectedReading,
  firstSettings,
  targetOf,
  widenProfile,
  type DaikinProtocol,
  type DaikinUnit,
} from '../../src/device/daikin';
import { DEFAULT_SETTINGS, applyCommand, settleOptions } from '../../src/domain/clim';
import type { DeviceProfile } from '../../src/domain/profile';
import type { Activity, ClimCommand, ClimSettings, ClimState } from '../../src/domain/types';
import { attempt } from '../../src/lib/attempt';
import type { KeyValueStore } from '../../src/store/storage';
import { NoLocalApi, connectLink, type LinkStatus, type DaikinLink } from './adapter';

const POLL_MS = 10_000;
const SETTLE_MS = 4000;
const FLUSH_MS = 300;
const RETRY_MS = 5000;
const MAX_RETRY_MS = 60_000;
const UNSUPPORTED_RETRY_MS = 10 * 60_000;
const MAX_FAILURES = 3;
const REDISCOVER_EVERY_MS = 5 * 60_000;
const STORE_KEY = 'clim.daikin.local.v1';

export type DaikinEvent =
  | { type: 'linked'; address: string; protocol: DaikinProtocol; firmware: string | null }
  | { type: 'unsupported'; address: string; detail: string }
  | { type: 'unreachable'; address: string }
  | { type: 'moved'; address: string }
  | { type: 'rejected'; reason: string };

export interface DaikinClimOptions {
  store?: KeyValueStore;
  pollMs?: number;
  settleMs?: number;
  flushMs?: number;
  retryMs?: number;
  connect?: (address: string) => Promise<DaikinLink>;
  rediscover?: (mac: string | null) => Promise<string | null>;
  rediscoverEveryMs?: number;
  onEvent?: (event: DaikinEvent) => void;
}

interface Saved {
  settings: ClimSettings;
  unit: DaikinUnit | null;
  profile: DeviceProfile;
  mac: string | null;
}

export class DaikinClim implements ClimDevice {
  readonly kind = 'daikin' as const;
  readonly label = 'En ligne';

  private address: string;
  private readonly store: KeyValueStore | null;
  private readonly pollMs: number;
  private readonly settleMs: number;
  private readonly flushMs: number;
  private readonly retryMs: number;
  private readonly connector: (address: string) => Promise<DaikinLink>;
  private readonly rediscover: ((mac: string | null) => Promise<string | null>) | null;
  private readonly rediscoverEveryMs: number;
  private readonly onEvent: (event: DaikinEvent) => void;
  private link: DaikinLink | null = null;
  private settings: ClimSettings;
  private unit: DaikinUnit | null;
  private profileCache: DeviceProfile;
  private seen: DeviceProfile | null = null;
  private mac: string | null;
  private roomTemp = 20;
  private weatherOutdoor: number | null = null;
  private online = false;
  private busy = false;
  private pending = false;
  private resync = false;
  private failures = 0;
  private retryAt = 0;
  private lastPollAt = Number.NEGATIVE_INFINITY;
  private holdUntil = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private searching = false;
  private lastSearchAt = Number.NEGATIVE_INFINITY;
  private lastEvent = '';
  private state: ClimState;
  private readonly listeners = new Set<(state: ClimState) => void>();

  constructor(address: string, options: DaikinClimOptions = {}) {
    this.address = address;
    this.store = options.store ?? null;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.settleMs = options.settleMs ?? SETTLE_MS;
    this.flushMs = options.flushMs ?? FLUSH_MS;
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.connector = options.connect ?? connectLink;
    this.rediscover = options.rediscover ?? null;
    this.rediscoverEveryMs = options.rediscoverEveryMs ?? REDISCOVER_EVERY_MS;
    this.onEvent = options.onEvent ?? (() => {});
    const saved = this.load();
    this.settings = saved?.settings ?? { ...DEFAULT_SETTINGS, power: false };
    this.unit = saved?.unit ?? null;
    this.profileCache = saved?.profile ?? DAIKIN_PROFILE;
    this.mac = saved?.mac ?? null;
    const savedRoom = this.unit?.reading.roomTemp;
    if (typeof savedRoom === 'number') this.roomTemp = savedRoom;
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

  tick(): void {
    const now = Date.now();
    this.update(settleOptions(this.settings, this.roomTemp, now));
    if (this.busy || now < this.retryAt) return;
    if (!this.link) {
      void this.run(() => this.connect());
      return;
    }
    if (this.pending && this.flushTimer === null) {
      void this.run(() => this.flush());
      return;
    }
    if (now - this.lastPollAt >= this.pollMs) void this.run(() => this.poll());
  }

  private load(): Saved | null {
    const raw = this.store?.get(STORE_KEY);
    const saved = raw ? attempt(() => JSON.parse(raw) as Partial<Saved> | null) : null;
    if (!saved?.settings) return null;
    return {
      settings: { ...DEFAULT_SETTINGS, ...saved.settings },
      unit: saved.unit ?? null,
      profile: { ...DAIKIN_PROFILE, ...saved.profile },
      mac: saved.mac ?? null,
    };
  }

  private save(): void {
    const saved: Saved = { settings: this.settings, unit: this.unit, profile: this.profileCache, mac: this.mac };
    this.store?.set(STORE_KEY, JSON.stringify(saved));
  }

  private update(next: ClimSettings): void {
    if (next === this.settings) return;
    this.settings = next;
    this.save();
    this.emit();
    this.pending = true;
    this.holdUntil = Date.now() + this.settleMs;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!this.busy && this.link && Date.now() >= this.retryAt) void this.run(() => this.flush());
    }, this.flushMs);
  }

  private async run(task: () => Promise<void>): Promise<void> {
    this.busy = true;
    try {
      await task();
      this.failures = 0;
    } catch {
      this.fail();
    } finally {
      this.busy = false;
    }
  }

  private async connect(): Promise<void> {
    try {
      this.link = await this.connector(this.address);
    } catch (error) {
      if (!(error instanceof NoLocalApi)) throw error;
      this.retryAt = Date.now() + UNSUPPORTED_RETRY_MS;
      this.notify({ type: 'unsupported', address: this.address, detail: error.message });
      return;
    }
    this.seen = null;
    await this.poll();
    const { link } = this;
    if (link) this.notify({ type: 'linked', address: this.address, protocol: link.protocol, firmware: link.firmware });
  }

  private async poll(): Promise<void> {
    const { link } = this;
    if (!link) return;
    this.lastPollAt = Date.now();
    this.accept(await link.read(), link);
  }

  private async flush(): Promise<void> {
    const { link, unit } = this;
    if (!link || !unit) return;
    this.pending = false;
    const target = targetOf(this.settings, Date.now(), this.profileCache);
    const fields = changesFor(unit.reading, target, this.profileCache);
    if (fields.length === 0) return;
    try {
      await link.write(target, this.profileCache, fields);
    } catch (error) {
      if (error instanceof CommandRejected) {
        this.reject(error);
        return;
      }
      this.pending = true;
      throw error;
    }
    this.unit = { ...unit, reading: expectedReading(unit.reading, target, this.profileCache) };
    this.holdUntil = Date.now() + this.settleMs;
    this.save();
  }

  private reject(error: CommandRejected): void {
    this.resync = true;
    this.holdUntil = 0;
    this.lastPollAt = Number.NEGATIVE_INFINITY;
    this.notify({ type: 'rejected', reason: error.reason });
  }

  private accept(status: LinkStatus, link: DaikinLink): void {
    const now = Date.now();
    const fresh = status.unit;
    const { reading } = fresh;
    this.online = true;
    this.mac = link.mac ?? this.mac;
    this.seen = this.seen ? widenProfile(this.seen, status.profile) : status.profile;
    this.profileCache = this.seen;
    if (reading.roomTemp !== null) this.roomTemp = reading.roomTemp;
    const known = this.unit;
    const settled = !this.pending && this.flushTimer === null && now >= this.holdUntil;
    if (!known) {
      this.settings = firstSettings(this.settings, fresh, now);
      this.unit = fresh;
    } else if (this.resync) {
      this.settings = adoptChanges(this.settings, null, reading, now);
      this.unit = fresh;
      this.resync = false;
    } else if (settled) {
      this.settings = adoptChanges(this.settings, known.reading, reading, now);
      this.unit = fresh;
    } else {
      const sensors = { roomTemp: reading.roomTemp, outdoorTemp: reading.outdoorTemp };
      this.unit = { ...known, reading: { ...known.reading, ...sensors }, operating: fresh.operating };
    }
    this.pending ||= settled;
    this.save();
    this.emit();
  }

  private fail(): void {
    this.failures += 1;
    this.retryAt = Date.now() + Math.min(MAX_RETRY_MS, this.retryMs * 2 ** (this.failures - 1));
    if (this.failures < MAX_FAILURES) return;
    this.link = null;
    if (this.online) {
      this.online = false;
      this.emit();
    }
    this.notify({ type: 'unreachable', address: this.address });
    this.search();
  }

  private search(): void {
    const now = Date.now();
    if (!this.rediscover || this.searching || now - this.lastSearchAt < this.rediscoverEveryMs) return;
    this.searching = true;
    this.lastSearchAt = now;
    void this.rediscover(this.mac)
      .catch(() => null)
      .then((found) => {
        this.searching = false;
        if (!found || found === this.address) return;
        this.address = found;
        this.link = null;
        this.failures = 0;
        this.retryAt = 0;
        this.notify({ type: 'moved', address: found });
      });
  }

  private notify(event: DaikinEvent): void {
    const key = JSON.stringify(event);
    if (key === this.lastEvent) return;
    this.lastEvent = key;
    this.onEvent(event);
  }

  private activity(): Activity {
    const { settings } = this;
    if (!settings.power) return 'off';
    if (settings.mode === 'fan') return 'fan';
    if (settings.mode === 'dry') return 'drying';
    if (this.unit?.operating === false) return 'idle';
    if (settings.mode === 'heat') return 'heating';
    if (settings.mode === 'cool') return 'cooling';
    return this.roomTemp < settings.setpoints.auto ? 'heating' : 'cooling';
  }

  private buildState(): ClimState {
    const activity = this.activity();
    return {
      settings: this.settings,
      roomTemp: this.roomTemp,
      outdoorTemp: this.unit?.reading.outdoorTemp ?? this.weatherOutdoor,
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
