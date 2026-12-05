import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryStore, type KeyValueStore } from '../../src/store/storage';
import { startFakeOnecta, VALID_CODE, type FakeOnecta } from '../test/fakeOnecta';
import { AuthorizationError, DaikinAuth, type DaikinCredentials } from './auth';

const CREDENTIALS: DaikinCredentials = {
  client: 'client-id',
  secret: 'client-secret',
  retour: 'http://192.168.1.20:8787/api/daikin/retour',
};

let cloud: FakeOnecta;
let store: KeyValueStore;
let now: number;

beforeEach(async () => {
  cloud = await startFakeOnecta();
  store = memoryStore();
  now = 1_000_000;
});

afterEach(async () => {
  await cloud.close();
});

const makeAuth = (): DaikinAuth => new DaikinAuth(CREDENTIALS, { store, idp: cloud.idp, now: () => now });

const stateOf = (url: string): string => new URL(url).searchParams.get('state') ?? '';

async function connected(): Promise<DaikinAuth> {
  const auth = makeAuth();
  await auth.connect(VALID_CODE, stateOf(auth.authorizeUrl()));
  return auth;
}

describe('autorisation Daikin (OAuth Onecta)', () => {
  it('construit le lien vers la page de connexion Daikin', () => {
    const url = new URL(makeAuth().authorizeUrl());
    expect(`${url.origin}${url.pathname}`).toBe(`${cloud.idp}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: CREDENTIALS.retour,
      scope: 'openid onecta:basic.integration offline_access',
    });
    expect(url.searchParams.get('state')).toMatch(/^[\w-]{20,}$/);
  });

  it('échange le code contre des jetons et les garde pour le prochain démarrage', async () => {
    const auth = await connected();
    expect(cloud.tokenForms[0]).toEqual({
      grant_type: 'authorization_code',
      code: VALID_CODE,
      redirect_uri: CREDENTIALS.retour,
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
    expect(auth.connected).toBe(true);
    expect(await auth.accessToken()).toBe('jeton-1');
    expect(makeAuth().connected).toBe(true);
  });

  it('refuse un retour dont le lien est inconnu ou expiré', async () => {
    const auth = makeAuth();
    await expect(auth.connect(VALID_CODE, 'inconnu')).rejects.toBeInstanceOf(AuthorizationError);
    const state = stateOf(auth.authorizeUrl());
    now += 11 * 60_000;
    await expect(auth.connect(VALID_CODE, state)).rejects.toBeInstanceOf(AuthorizationError);
    expect(cloud.tokenForms).toHaveLength(0);
  });

  it('refuse un code que Daikin ne reconnaît pas', async () => {
    const auth = makeAuth();
    await expect(auth.connect('mauvais-code', stateOf(auth.authorizeUrl()))).rejects.toBeInstanceOf(AuthorizationError);
    expect(auth.connected).toBe(false);
  });

  it('renouvelle le jeton avant son expiration, une seule fois pour des appels simultanés', async () => {
    const auth = await connected();
    now += 3600_000 - 30_000;
    expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual(['jeton-2', 'jeton-2']);
    expect(cloud.tokenForms).toHaveLength(2);
    expect(cloud.tokenForms[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rafraichi-1' });
  });

  it('renouvelle tout de suite un jeton que Daikin a refusé', async () => {
    const auth = await connected();
    auth.expire();
    expect(await auth.accessToken()).toBe('jeton-2');
  });

  it('oublie les jetons quand Daikin refuse le renouvellement', async () => {
    const auth = await connected();
    cloud.tokenStatus = 400;
    auth.expire();
    await expect(auth.accessToken()).rejects.toBeInstanceOf(AuthorizationError);
    expect(auth.connected).toBe(false);
    expect(makeAuth().connected).toBe(false);
  });

  it('garde les jetons quand Daikin est momentanément injoignable', async () => {
    const auth = await connected();
    cloud.tokenStatus = 503;
    auth.expire();
    const error = await auth.accessToken().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AuthorizationError);
    expect(auth.connected).toBe(true);
  });

  it('refuse de fournir un jeton tant que l’accès n’est pas autorisé', async () => {
    await expect(makeAuth().accessToken()).rejects.toBeInstanceOf(AuthorizationError);
  });
});
