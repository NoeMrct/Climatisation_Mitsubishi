import type { Patch } from '../../src/device/onecta';
import { AuthorizationError } from './auth';

export const ONECTA_API = 'https://api.onecta.daikineurope.com';

const TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_MS = 60_000;

export interface Quota {
  dayLimit: number | null;
  dayRemaining: number | null;
  minuteRemaining: number | null;
}

export interface TokenSource {
  readonly connected: boolean;
  accessToken(): Promise<string>;
  expire(): void;
  forget(): void;
}

export interface OnectaApi {
  readonly connected: boolean;
  readonly quota: Quota;
  devices(): Promise<unknown>;
  patch(gatewayId: string, pointId: string, patch: Patch): Promise<void>;
}

export class RateLimitError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super('quota d’appels Daikin atteint');
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class OnectaError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'OnectaError';
    this.status = status;
  }
}

function headerNumber(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function retryAfterMs(headers: Headers, now = Date.now()): number {
  const seconds = headerNumber(headers, 'Retry-After');
  if (seconds !== null) return Math.max(0, seconds * 1000);
  const date = Date.parse(headers.get('Retry-After') ?? '');
  return Number.isFinite(date) ? Math.max(0, date - now) : DEFAULT_RETRY_MS;
}

export class OnectaClient implements OnectaApi {
  quota: Quota = { dayLimit: null, dayRemaining: null, minuteRemaining: null };

  private readonly auth: TokenSource;
  private readonly api: string;

  constructor(auth: TokenSource, api = ONECTA_API) {
    this.auth = auth;
    this.api = api.replace(/\/+$/, '');
  }

  get connected(): boolean {
    return this.auth.connected;
  }

  devices(): Promise<unknown> {
    return this.call('GET', '/v1/gateway-devices');
  }

  async patch(gatewayId: string, pointId: string, patch: Patch): Promise<void> {
    const path =
      `/v1/gateway-devices/${encodeURIComponent(gatewayId)}/management-points/${encodeURIComponent(pointId)}` +
      `/characteristics/${encodeURIComponent(patch.characteristic)}`;
    const body = patch.path ? { value: patch.value, path: patch.path } : { value: patch.value };
    await this.call('PATCH', path, body);
  }

  private readQuota(headers: Headers): void {
    const read = (name: string, previous: number | null): number | null => headerNumber(headers, name) ?? previous;
    this.quota = {
      dayLimit: read('X-RateLimit-Limit-day', this.quota.dayLimit),
      dayRemaining: read('X-RateLimit-Remaining-day', this.quota.dayRemaining),
      minuteRemaining: read('X-RateLimit-Remaining-minute', this.quota.minuteRemaining),
    };
  }

  private async call(method: 'GET' | 'PATCH', path: string, body?: unknown, retry = true): Promise<unknown> {
    const token = await this.auth.accessToken();
    const response = await fetch(`${this.api}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    this.readQuota(response.headers);

    if (response.status === 401 || response.status === 403) {
      if (retry) {
        this.auth.expire();
        return this.call(method, path, body, false);
      }
      this.auth.forget();
      throw new AuthorizationError(`Daikin refuse l’accès (${response.status})`);
    }
    if (response.status === 429) throw new RateLimitError(retryAfterMs(response.headers));

    const text = await response.text();
    if (!response.ok)
      throw new OnectaError(response.status, `Daikin répond ${response.status} : ${text.slice(0, 200)}`);
    if (text.trim() === '') return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new OnectaError(response.status, 'réponse Daikin illisible');
    }
  }
}
