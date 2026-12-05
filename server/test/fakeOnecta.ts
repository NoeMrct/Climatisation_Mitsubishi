import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { applyPatch, type JsonObject, type Patch } from '../../src/device/onecta';

export interface PatchRequest {
  gatewayId: string;
  pointId: string;
  patch: Patch;
}

export interface FakeOnecta {
  readonly origin: string;
  readonly idp: string;
  readonly tokenForms: Record<string, string>[];
  readonly patches: PatchRequest[];
  devices: JsonObject[];
  validToken: string;
  refreshToken: string;
  tokenStatus: number;
  apiStatus: number | null;
  retryAfter: string | null;
  dayRemaining: number;
  polls: number;
  close(): Promise<void>;
}

export const VALID_CODE = 'code-valide';

export function editDevice(devices: JsonObject[], gatewayId: string, pointId: string, patch: Patch): JsonObject[] {
  return devices.map((device) => {
    if (device.id !== gatewayId || !Array.isArray(device.managementPoints)) return device;
    const points = device.managementPoints.map((point) =>
      typeof point === 'object' && point !== null && !Array.isArray(point) && point.embeddedId === pointId
        ? applyPatch(point, patch)
        : point,
    );
    return { ...device, managementPoints: points };
  });
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

export async function startFakeOnecta(devices: JsonObject[] = []): Promise<FakeOnecta> {
  let issued = 0;

  const issue = (response: ServerResponse): void => {
    issued += 1;
    cloud.validToken = `jeton-${issued}`;
    cloud.refreshToken = `rafraichi-${issued}`;
    json(response, 200, {
      access_token: cloud.validToken,
      refresh_token: cloud.refreshToken,
      expires_in: 3600,
      token_type: 'Bearer',
    });
  };

  const token = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const form = Object.fromEntries(new URLSearchParams(await readBody(request)));
    cloud.tokenForms.push(form);
    if (cloud.tokenStatus !== 200) return json(response, cloud.tokenStatus, { error: 'invalid_grant' });
    const valid =
      (form.grant_type === 'authorization_code' && form.code === VALID_CODE) ||
      (form.grant_type === 'refresh_token' && form.refresh_token === cloud.refreshToken);
    if (!valid) return json(response, 400, { error: 'invalid_grant' });
    issue(response);
  };

  const api = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
    const quota = {
      'X-RateLimit-Limit-day': '200',
      'X-RateLimit-Remaining-day': String(cloud.dayRemaining),
      'X-RateLimit-Limit-minute': '20',
      'X-RateLimit-Remaining-minute': '19',
    };
    if (request.headers.authorization !== `Bearer ${cloud.validToken}`) return json(response, 401, {}, quota);
    if (cloud.apiStatus !== null) {
      const retry: Record<string, string> = cloud.retryAfter === null ? {} : { 'Retry-After': cloud.retryAfter };
      return json(response, cloud.apiStatus, { message: 'refusé' }, { ...quota, ...retry });
    }
    cloud.dayRemaining -= 1;
    quota['X-RateLimit-Remaining-day'] = String(cloud.dayRemaining);

    if (request.method === 'GET' && path === '/v1/gateway-devices') {
      cloud.polls += 1;
      return json(response, 200, cloud.devices, quota);
    }
    const match = /^\/v1\/gateway-devices\/([^/]+)\/management-points\/([^/]+)\/characteristics\/([^/]+)$/.exec(path);
    if (request.method === 'PATCH' && match) {
      const body = JSON.parse(await readBody(request)) as { value: string | number; path?: string };
      const [gatewayId, pointId, characteristic] = match.slice(1).map(decodeURIComponent);
      const patch: Patch = body.path
        ? { characteristic, path: body.path, value: body.value }
        : { characteristic, value: body.value };
      cloud.patches.push({ gatewayId, pointId, patch });
      cloud.devices = editDevice(cloud.devices, gatewayId, pointId, patch);
      response.writeHead(204, quota);
      response.end();
      return;
    }
    json(response, 404, { message: 'introuvable' }, quota);
  };

  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    const handle =
      path === '/v1/oidc/token' && request.method === 'POST' ? token(request, response) : api(request, response, path);
    handle.catch(() => json(response, 500, { message: 'erreur' }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const cloud: FakeOnecta = {
    origin,
    idp: `${origin}/v1/oidc`,
    tokenForms: [],
    patches: [],
    devices,
    validToken: '',
    refreshToken: '',
    tokenStatus: 200,
    apiStatus: null,
    retryAfter: null,
    dayRemaining: 200,
    polls: 0,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return cloud;
}
