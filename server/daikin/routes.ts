import type { ServerResponse } from 'node:http';
import type { RequestHandler } from '../api';
import { AuthorizationError } from './auth';

export const CONNECT_PATH = '/api/daikin/connexion';
export const RETURN_PATH = '/api/daikin/retour';

export interface AuthorizationFlow {
  authorizeUrl(): string;
  connect(code: string, state: string): Promise<void>;
}

const RETRY = `Recommence depuis <a href="${CONNECT_PATH}">${CONNECT_PATH}</a>.`;

function page(response: ServerResponse, status: number, title: string, text: string): void {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(
    '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      `<title>${title}</title><style>body{font-family:system-ui,sans-serif;background:#0a0b0d;color:#f2f4f7;` +
      'display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:28rem;padding:2rem}' +
      'a{color:#4ca3ff}</style></head>' +
      `<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`,
  );
}

async function finish(flow: AuthorizationFlow, query: URLSearchParams, response: ServerResponse): Promise<void> {
  const code = query.get('code');
  const state = query.get('state');
  if (query.has('error') || !code || !state) {
    return page(response, 400, 'Accès non accordé', `Daikin n’a pas transmis d’autorisation. ${RETRY}`);
  }
  try {
    await flow.connect(code, state);
    page(
      response,
      200,
      'Clim Daikin reliée',
      'C’est fait : tu peux fermer cette page et <a href="/">ouvrir l’appli</a>.',
    );
  } catch (error) {
    if (error instanceof AuthorizationError) {
      page(response, 400, 'Autorisation refusée', `Le lien a expiré ou Daikin l’a refusé. ${RETRY}`);
    } else {
      page(response, 502, 'Daikin injoignable', `Le serveur n’a pas pu joindre Daikin. ${RETRY}`);
    }
  }
}

export function withDaikinRoutes(base: RequestHandler, flow: AuthorizationFlow): RequestHandler {
  return (request, response) => {
    const url = new URL(request.url ?? '/', 'http://clim.invalid');
    if (request.method === 'GET' && url.pathname === CONNECT_PATH) {
      response.writeHead(302, { Location: flow.authorizeUrl(), 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    if (request.method === 'GET' && url.pathname === RETURN_PATH) {
      void finish(flow, url.searchParams, response);
      return;
    }
    base(request, response);
  };
}
