import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from './auth';
import { CONNECT_PATH, RETURN_PATH, withDaikinRoutes, type AuthorizationFlow } from './routes';

const DAIKIN_LOGIN = 'https://idp.exemple/authorize?state=abc';

let server: Server;
let origin: string;
let connect: ReturnType<typeof vi.fn<AuthorizationFlow['connect']>>;

beforeEach(async () => {
  connect = vi.fn<AuthorizationFlow['connect']>(() => Promise.resolve());
  const flow: AuthorizationFlow = { authorizeUrl: () => DAIKIN_LOGIN, connect };
  server = createServer(
    withDaikinRoutes((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('appli');
    }, flow),
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
});

const get = (path: string): Promise<Response> => fetch(`${origin}${path}`, { redirect: 'manual' });

describe('routes d’autorisation Daikin', () => {
  it('envoie vers la page de connexion Daikin', async () => {
    const response = await get(CONNECT_PATH);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(DAIKIN_LOGIN);
  });

  it('termine l’autorisation au retour de Daikin', async () => {
    const response = await get(`${RETURN_PATH}?code=c0de&state=abc`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Clim Daikin reliée');
    expect(connect).toHaveBeenCalledWith('c0de', 'abc');
  });

  it('explique un accès refusé sur le site Daikin ou un retour incomplet', async () => {
    for (const query of ['?error=access_denied&state=abc', '?state=abc', '?code=c0de']) {
      const response = await get(`${RETURN_PATH}${query}`);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(CONNECT_PATH);
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('distingue un lien expiré d’un Daikin injoignable', async () => {
    connect.mockRejectedValueOnce(new AuthorizationError('expiré'));
    expect((await get(`${RETURN_PATH}?code=c0de&state=abc`)).status).toBe(400);
    connect.mockRejectedValueOnce(new Error('réseau'));
    expect((await get(`${RETURN_PATH}?code=c0de&state=abc`)).status).toBe(502);
  });

  it('ne recopie jamais l’adresse reçue dans la page', async () => {
    connect.mockRejectedValueOnce(new AuthorizationError('expiré'));
    const response = await get(`${RETURN_PATH}?code=%3Cscript%3E&state=%3Cb%3E`);
    const body = await response.text();
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('<b>');
  });

  it('laisse passer tout le reste vers l’appli', async () => {
    expect(await (await get('/')).text()).toBe('appli');
    expect(await (await fetch(`${origin}${CONNECT_PATH}`, { method: 'POST' })).text()).toBe('appli');
  });
});
