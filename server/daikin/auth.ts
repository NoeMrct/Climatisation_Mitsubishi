import { randomBytes } from 'node:crypto';
import { attempt } from '../../src/lib/attempt';
import type { KeyValueStore } from '../../src/store/storage';

export const ONECTA_IDP = 'https://idp.onecta.daikineurope.com/v1/oidc';

const SCOPE = 'openid onecta:basic.integration offline_access';
const STORE_KEY = 'clim.daikin.tokens.v1';
const EARLY_REFRESH_MS = 60_000;
const STATE_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;

export interface DaikinCredentials {
  client: string;
  secret: string;
  retour: string;
}

export interface DaikinAuthOptions {
  store: KeyValueStore;
  idp?: string;
  now?: () => number;
}

interface Tokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

export class AuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

function readTokens(raw: string | null): Tokens | null {
  const saved = raw ? attempt(() => JSON.parse(raw) as Partial<Tokens> | null) : null;
  if (typeof saved?.access !== 'string' || typeof saved.refresh !== 'string') return null;
  return { access: saved.access, refresh: saved.refresh, expiresAt: Number(saved.expiresAt) || 0 };
}

export class DaikinAuth {
  private readonly credentials: DaikinCredentials;
  private readonly store: KeyValueStore;
  private readonly idp: string;
  private readonly now: () => number;
  private readonly states = new Map<string, number>();
  private tokens: Tokens | null;
  private refreshing: Promise<Tokens> | null = null;

  constructor(credentials: DaikinCredentials, options: DaikinAuthOptions) {
    this.credentials = credentials;
    this.store = options.store;
    this.idp = (options.idp ?? ONECTA_IDP).replace(/\/+$/, '');
    this.now = options.now ?? Date.now;
    this.tokens = readTokens(this.store.get(STORE_KEY));
  }

  get connected(): boolean {
    return this.tokens !== null;
  }

  authorizeUrl(): string {
    const now = this.now();
    for (const [state, expiresAt] of this.states) if (expiresAt <= now) this.states.delete(state);
    const state = randomBytes(16).toString('base64url');
    this.states.set(state, now + STATE_TTL_MS);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.credentials.client,
      redirect_uri: this.credentials.retour,
      scope: SCOPE,
      state,
    });
    return `${this.idp}/authorize?${query.toString()}`;
  }

  async connect(code: string, state: string): Promise<void> {
    const expiresAt = this.states.get(state);
    this.states.delete(state);
    if (expiresAt === undefined || expiresAt <= this.now()) {
      throw new AuthorizationError('lien d’autorisation expiré ou inconnu');
    }
    this.save(await this.request({ grant_type: 'authorization_code', code, redirect_uri: this.credentials.retour }));
  }

  async accessToken(): Promise<string> {
    if (!this.tokens) throw new AuthorizationError('accès Daikin pas encore autorisé');
    if (this.tokens.expiresAt - EARLY_REFRESH_MS > this.now()) return this.tokens.access;
    return (await this.refresh(this.tokens)).access;
  }

  expire(): void {
    if (this.tokens) this.tokens = { ...this.tokens, expiresAt: 0 };
  }

  forget(): void {
    this.tokens = null;
    this.store.set(STORE_KEY, 'null');
  }

  private refresh(current: Tokens): Promise<Tokens> {
    this.refreshing ??= this.request({ grant_type: 'refresh_token', refresh_token: current.refresh })
      .then((tokens) => {
        this.save(tokens);
        return tokens;
      })
      .catch((error: unknown) => {
        if (error instanceof AuthorizationError) this.forget();
        throw error;
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  private save(tokens: Tokens): void {
    this.tokens = tokens;
    this.store.set(STORE_KEY, JSON.stringify(tokens));
  }

  private async request(form: Record<string, string>): Promise<Tokens> {
    const body = new URLSearchParams({
      ...form,
      client_id: this.credentials.client,
      client_secret: this.credentials.secret,
    });
    const response = await fetch(`${this.idp}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status === 400 || response.status === 401) {
      throw new AuthorizationError(`Daikin refuse l’accès (${String(data?.error ?? response.status)})`);
    }
    const access = data?.access_token;
    const refresh = data?.refresh_token ?? this.tokens?.refresh;
    const lifetime = Number(data?.expires_in);
    if (!response.ok || typeof access !== 'string' || typeof refresh !== 'string') {
      throw new Error(`réponse de jetons Daikin inattendue (${response.status})`);
    }
    return { access, refresh, expiresAt: this.now() + (lifetime > 0 ? lifetime : 3600) * 1000 };
  }
}
