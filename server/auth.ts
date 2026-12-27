import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { KeyValueStore } from '../src/store/storage';

const PREFIX = 'scrypt';
const COST = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 32;
const COOKIE = 'clim_session';
const SESSION_MS = 365 * 24 * 60 * 60_000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const FAILURE_DELAY_MS = 400;
const SECRET_KEY = 'clim.access.secret';
const MAX_BODY_LENGTH = 2000;

export function hashPassword(password: string, salt: Buffer = randomBytes(16)): string {
  const hash = scryptSync(password, salt, KEY_LENGTH, COST);
  return [PREFIX, COST.N, COST.r, COST.p, salt.toString('base64'), hash.toString('base64')].join(':');
}

export function isPasswordHash(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.split(':');
  return parts.length === 6 && parts[0] === PREFIX && parts.slice(1, 4).every((part) => /^\d+$/.test(part));
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!isPasswordHash(stored)) return false;
  const [, n, r, p, salt, expected] = stored.split(':');
  const wanted = Buffer.from(expected, 'base64');
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), wanted.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return wanted.length > 0 && timingSafeEqual(actual, wanted);
}

export function accessSecret(store: KeyValueStore): string {
  const saved = store.get(SECRET_KEY);
  if (saved) return saved;
  const fresh = randomBytes(32).toString('base64url');
  store.set(SECRET_KEY, fresh);
  return fresh;
}

function cookiesOf(request: IncomingMessage): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) cookies.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return cookies;
}

export const isLoopback = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  if (isLoopback(address)) return true;
  const plain = address.replace(/^::ffff:/i, '');
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(plain);
  if (!ipv4) return /^f[cd][\da-f]{2}:/i.test(plain);
  const [first, second] = [Number(ipv4[1]), Number(ipv4[2])];
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function clientOf(request: IncomingMessage, trustProxy: (address: string) => boolean): string {
  const direct = request.socket.remoteAddress ?? 'inconnu';
  const header = request.headers['x-forwarded-for'];
  const hops = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop !== '');
  const nearest = hops[hops.length - 1];
  return nearest && trustProxy(direct) ? nearest : direct;
}

const isSecure = (request: IncomingMessage): boolean =>
  ('encrypted' in request.socket && request.socket.encrypted === true) ||
  request.headers['x-forwarded-proto'] === 'https';

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
      if (body.length > MAX_BODY_LENGTH) request.destroy();
    });
    request.on('end', () => resolve(body));
    request.on('close', () => resolve(body.length > MAX_BODY_LENGTH ? null : body));
    request.on('error', reject);
  });
}

function passwordOf(body: string | null): string | null {
  if (body === null) return null;
  try {
    const payload = JSON.parse(body) as { motDePasse?: unknown } | null;
    return typeof payload?.motDePasse === 'string' && payload.motDePasse.length > 0 ? payload.motDePasse : null;
  } catch {
    return null;
  }
}

function reply(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(value));
}

export interface GateOptions {
  hash: string;
  secret: string;
  now?: () => number;
  failureDelayMs?: number;
  trustProxy?: (address: string) => boolean;
}

export class Gate {
  private readonly hash: string;
  private readonly secret: string;
  private readonly now: () => number;
  private readonly failureDelayMs: number;
  private readonly trustProxy: (address: string) => boolean;
  private readonly failures = new Map<string, number[]>();

  constructor(options: GateOptions) {
    this.hash = options.hash;
    this.secret = options.secret;
    this.now = options.now ?? Date.now;
    this.failureDelayMs = options.failureDelayMs ?? FAILURE_DELAY_MS;
    this.trustProxy = options.trustProxy ?? isLoopback;
  }

  allows(request: IncomingMessage): boolean {
    const token = cookiesOf(request).get(COOKIE);
    if (!token) return false;
    const [version, expires, signature] = token.split('.');
    if (version !== 'v1' || !expires || !signature || Number(expires) < this.now()) return false;
    const expected = Buffer.from(this.sign(expires));
    const actual = Buffer.from(signature);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  async login(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const client = clientOf(request, this.trustProxy);
    const retryAfter = this.lockedFor(client);
    if (retryAfter > 0) {
      return reply(
        response,
        429,
        { error: 'trop d’essais', retryAfterMs: retryAfter },
        {
          'Retry-After': String(Math.ceil(retryAfter / 1000)),
        },
      );
    }
    const password = passwordOf(await readBody(request));
    if (password === null || !verifyPassword(password, this.hash)) {
      this.fail(client);
      await new Promise((resolve) => setTimeout(resolve, this.failureDelayMs));
      return reply(response, 401, { error: 'mot de passe incorrect' });
    }
    this.failures.delete(client);
    const expires = String(this.now() + SESSION_MS);
    const cookie = [
      `${COOKIE}=v1.${expires}.${this.sign(expires)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${SESSION_MS / 1000}`,
      ...(isSecure(request) ? ['Secure'] : []),
    ].join('; ');
    reply(response, 200, { ok: true }, { 'Set-Cookie': cookie });
  }

  private sign(expires: string): string {
    return createHmac('sha256', this.secret).update(`v1.${expires}.${this.hash}`).digest('base64url');
  }

  private recent(client: string): number[] {
    const since = this.now() - FAILURE_WINDOW_MS;
    const kept = (this.failures.get(client) ?? []).filter((at) => at > since);
    if (kept.length > 0) this.failures.set(client, kept);
    else this.failures.delete(client);
    return kept;
  }

  private lockedFor(client: string): number {
    const recent = this.recent(client);
    if (recent.length < MAX_FAILURES) return 0;
    return recent[recent.length - MAX_FAILURES] + FAILURE_WINDOW_MS - this.now();
  }

  private fail(client: string): void {
    this.failures.set(client, [...this.recent(client), this.now()]);
  }
}
