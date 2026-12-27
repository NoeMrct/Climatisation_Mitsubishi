import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryStore } from '../src/store/storage';
import { makeController } from '../src/test/fixtures';
import { createRequestHandler } from './api';
import { Gate, accessSecret, hashPassword, isPasswordHash, isPrivateAddress, verifyPassword } from './auth';
import { PushHub } from './push';

const PASSWORD = 'clim-du-salon-42';
const HASH = hashPassword(PASSWORD);

let server: Server | null = null;
let origin = '';
let clock = 1_000_000;

afterEach(async () => {
  const closing = server;
  server = null;
  if (!closing) return;
  closing.closeAllConnections();
  await new Promise((resolve) => closing.close(resolve));
});

async function serve(gate: Gate | null): Promise<ReturnType<typeof makeController>> {
  const app = makeController();
  const push = new PushHub({
    store: memoryStore(),
    contact: 'https://exemple.fr/clim',
    send: () => Promise.resolve(201),
  });
  server = createServer(createRequestHandler({ controller: app.controller, staticDir: '/inexistant', push, gate }));
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return app;
}

const gateFor = (hash = HASH): Gate =>
  new Gate({ hash, secret: 'secret-de-test', now: () => clock, failureDelayMs: 0 });

const connect = (password: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${origin}/api/connexion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ motDePasse: password }),
  });

const sessionOf = (response: Response): string => response.headers.get('set-cookie')?.split(';')[0] ?? '';

describe('mot de passe', () => {
  it('garde une empreinte scrypt salée et la vérifie', () => {
    expect(isPasswordHash(HASH)).toBe(true);
    expect(HASH).toMatch(/^scrypt:16384:8:1:/);
    expect(hashPassword(PASSWORD)).not.toBe(HASH);
    expect(verifyPassword(PASSWORD, HASH)).toBe(true);
    expect(verifyPassword('clim-du-salon-43', HASH)).toBe(false);
    expect(verifyPassword(PASSWORD, 'motdepasseenclair')).toBe(false);
    expect([isPasswordHash('motdepasseenclair'), isPasswordHash(null), isPasswordHash('scrypt:a:b:c:d:e')]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('reconnaît les adresses privées où peut se trouver un proxy', () => {
    const privees = ['172.18.0.5', '10.0.0.2', '192.168.1.20', '::ffff:192.168.1.20', '127.0.0.1', '::1', 'fd00::5'];
    const publiques = ['203.0.113.9', '172.32.0.1', '192.169.0.1', '8.8.8.8', '2001:db8::1', 'inconnu', ''];
    expect(privees.map((address) => isPrivateAddress(address))).toEqual(privees.map(() => true));
    expect(publiques.map((address) => isPrivateAddress(address))).toEqual(publiques.map(() => false));
  });

  it('crée une seule fois le secret qui signe les sessions', () => {
    const store = memoryStore();
    const secret = accessSecret(store);
    expect(secret.length).toBeGreaterThan(30);
    expect(accessSecret(store)).toBe(secret);
  });
});

describe('accès protégé', () => {
  it('laisse tout ouvert sans mot de passe configuré', async () => {
    await serve(null);
    expect((await fetch(`${origin}/api/snapshot`)).status).toBe(200);
    expect((await connect(PASSWORD)).status).toBe(404);
  });

  it('refuse l’API sans session et l’ouvre après connexion', async () => {
    const app = await serve(gateFor());
    expect((await fetch(`${origin}/api/snapshot`)).status).toBe(401);
    expect((await fetch(`${origin}/api/push/key`)).status).toBe(401);

    const response = await connect(PASSWORD);
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^clim_session=v1\.\d+\.[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=31536000$/);

    const headers = { Cookie: sessionOf(response), 'Content-Type': 'application/json' };
    expect((await fetch(`${origin}/api/snapshot`, { headers })).status).toBe(200);
    const action = await fetch(`${origin}/api/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'command', args: [{ type: 'power', on: false }] }),
    });
    expect(action.status).toBe(200);
    expect(app.controller.getSnapshot().clim.settings.power).toBe(false);
  });

  it('marque le cookie Secure derrière un proxy HTTPS', async () => {
    await serve(gateFor());
    const response = await connect(PASSWORD, { 'X-Forwarded-Proto': 'https' });
    expect(response.headers.get('set-cookie')).toMatch(/; Secure$/);
  });

  it('refuse une session falsifiée, expirée ou d’un ancien mot de passe', async () => {
    await serve(gateFor());
    const session = sessionOf(await connect(PASSWORD));
    const [name, value] = session.split('=');
    const [version, expires, signature] = value.split('.');
    const status = async (cookie: string): Promise<number> =>
      (await fetch(`${origin}/api/snapshot`, { headers: { Cookie: cookie } })).status;

    expect(await status(`${name}=${version}.${Number(expires) + 1000}.${signature}`)).toBe(401);
    expect(await status(`${name}=${version}.${expires}.${signature.slice(1)}x`)).toBe(401);
    clock += 366 * 24 * 60 * 60_000;
    expect(await status(session)).toBe(401);
    clock = 1_000_000;
    expect(await status(session)).toBe(200);

    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    server = null;
    await serve(gateFor(hashPassword('nouveau-mot-de-passe')));
    expect(await status(session)).toBe(401);
  });

  it('bloque une adresse après cinq erreurs pendant un quart d’heure', async () => {
    await serve(gateFor());
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await connect('mauvais')).status).toBe(401);
    const blocked = await connect(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect(await blocked.json()).toMatchObject({ retryAfterMs: 900_000 });

    expect((await connect(PASSWORD, { 'X-Forwarded-For': '203.0.113.9' })).status).toBe(200);
    clock += 15 * 60_000 + 1;
    expect((await connect(PASSWORD)).status).toBe(200);
  });

  it('compte les erreurs du client vu par le proxy, même s’il invente une adresse', async () => {
    await serve(gateFor());
    const via = (chain: string): Record<string, string> => ({ 'X-Forwarded-For': chain });
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect((await connect('mauvais', via(`198.51.100.${attempt}, 203.0.113.50`))).status).toBe(401);
    expect((await connect(PASSWORD, via('198.51.100.99, 203.0.113.50'))).status).toBe(429);
    expect((await connect(PASSWORD, via('203.0.113.51'))).status).toBe(200);
  });

  it('ignore X-Forwarded-For quand la requête ne vient pas d’un proxy de confiance', async () => {
    await serve(
      new Gate({ hash: HASH, secret: 'secret-de-test', now: () => clock, failureDelayMs: 0, trustProxy: () => false }),
    );
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect((await connect('mauvais', { 'X-Forwarded-For': `203.0.113.${attempt}` })).status).toBe(401);
    expect((await connect(PASSWORD, { 'X-Forwarded-For': '203.0.113.99' })).status).toBe(429);
  });

  it('refuse une demande de connexion mal formée', async () => {
    await serve(gateFor());
    const response = await fetch(`${origin}/api/connexion`, { method: 'POST', body: 'pas du json' });
    expect(response.status).toBe(401);
  });
});
