import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../../src/store/storage';
import { daikinDevice } from '../../src/test/onecta';
import { startFakeOnecta, VALID_CODE, type FakeOnecta } from '../test/fakeOnecta';
import { AuthorizationError, DaikinAuth } from './auth';
import { OnectaClient, OnectaError, RateLimitError, retryAfterMs } from './client';
import { DaikinClim } from './DaikinClim';

let cloud: FakeOnecta;
let auth: DaikinAuth;

beforeEach(async () => {
  cloud = await startFakeOnecta([daikinDevice()]);
  auth = new DaikinAuth(
    { client: 'client-id', secret: 'client-secret', retour: 'http://192.168.1.20:8787/api/daikin/retour' },
    { store: memoryStore(), idp: cloud.idp },
  );
  const state = new URL(auth.authorizeUrl()).searchParams.get('state') ?? '';
  await auth.connect(VALID_CODE, state);
});

afterEach(async () => {
  await cloud.close();
});

const makeClient = (): OnectaClient => new OnectaClient(auth, cloud.origin);

describe('client de l’API Onecta', () => {
  it('lit les appareils du compte et retient le quota restant', async () => {
    const client = makeClient();
    expect(client.quota.dayRemaining).toBeNull();
    const devices = (await client.devices()) as { id: string }[];
    expect(devices.map((device) => device.id)).toEqual(['gw-salon']);
    expect(client.quota).toEqual({ dayLimit: 200, dayRemaining: 199, minuteRemaining: 19 });
  });

  it('envoie un réglage par PATCH sur la caractéristique visée', async () => {
    const client = makeClient();
    const path = '/operationModes/heating/setpoints/roomTemperature';
    await client.patch('gw-salon', 'climateControl', { characteristic: 'temperatureControl', path, value: 22 });
    await client.patch('gw-salon', 'climateControl', { characteristic: 'onOffMode', value: 'on' });
    expect(cloud.patches).toEqual([
      {
        gatewayId: 'gw-salon',
        pointId: 'climateControl',
        patch: { characteristic: 'temperatureControl', path, value: 22 },
      },
      { gatewayId: 'gw-salon', pointId: 'climateControl', patch: { characteristic: 'onOffMode', value: 'on' } },
    ]);
  });

  it('renouvelle le jeton refusé puis réessaie une fois', async () => {
    cloud.validToken = 'jeton-révoqué';
    await expect(makeClient().devices()).resolves.toHaveLength(1);
    expect(cloud.tokenForms.at(-1)).toMatchObject({ grant_type: 'refresh_token' });
  });

  it('oublie l’autorisation quand Daikin refuse encore après renouvellement', async () => {
    cloud.apiStatus = 401;
    await expect(makeClient().devices()).rejects.toBeInstanceOf(AuthorizationError);
    expect(auth.connected).toBe(false);
  });

  it('signale le quota dépassé avec le délai demandé par Daikin', async () => {
    cloud.apiStatus = 429;
    cloud.retryAfter = '120';
    const error = await makeClient()
      .devices()
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterMs).toBe(120_000);
  });

  it('remonte les autres erreurs du cloud avec leur code', async () => {
    cloud.apiStatus = 503;
    const error = await makeClient()
      .devices()
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OnectaError);
    expect((error as OnectaError).status).toBe(503);
  });

  it('lit le délai d’attente en secondes ou en date', () => {
    const now = Date.UTC(2026, 11, 5, 12, 0, 0);
    expect(retryAfterMs(new Headers({ 'Retry-After': '30' }), now)).toBe(30_000);
    expect(retryAfterMs(new Headers({ 'Retry-After': 'Sat, 05 Dec 2026 12:02:00 GMT' }), now)).toBe(120_000);
    expect(retryAfterMs(new Headers(), now)).toBe(60_000);
  });
});

describe('chaîne complète : autorisation, client et liaison', () => {
  it('relève la clim puis lui envoie un ordre à travers le cloud', async () => {
    const clim = new DaikinClim(makeClient(), { flushMs: 5, holdMs: 0, pace: () => 60_000 });
    clim.tick();
    await vi.waitFor(() => expect(clim.getState().online).toBe(true));
    expect(clim.getState()).toMatchObject({ roomTemp: 19.5, outdoorTemp: 6, settings: { power: false, mode: 'heat' } });

    await clim.send({ type: 'power', on: true });
    await vi.waitFor(() => expect(cloud.patches).toHaveLength(1));
    expect(cloud.patches[0].patch).toEqual({ characteristic: 'onOffMode', value: 'on' });
  });
});
