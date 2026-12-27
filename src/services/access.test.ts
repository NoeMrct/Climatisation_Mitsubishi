import { afterEach, describe, expect, it, vi } from 'vitest';
import { login, loginMessage } from './access';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('connexion à l’appli', () => {
  it('explique chaque refus en clair', () => {
    expect(loginMessage(401)).toBe('Mot de passe incorrect.');
    expect(loginMessage(429, 900_000)).toBe('Trop d’essais : réessaie dans 15 min.');
    expect(loginMessage(429, 1000)).toBe('Trop d’essais : réessaie dans 1 min.');
    expect(loginMessage(null)).toBe('Serveur injoignable : vérifie ta connexion.');
    expect(loginMessage(500)).toBe('Connexion impossible pour l’instant.');
  });

  it('envoie le mot de passe et lit la réponse du serveur', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    expect(await login('secret')).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/connexion',
      expect.objectContaining({ method: 'POST', body: '{"motDePasse":"secret"}' }),
    );

    fetchMock.mockResolvedValueOnce(new Response('{"retryAfterMs":120000}', { status: 429 }));
    expect(await login('secret')).toEqual({ ok: false, message: 'Trop d’essais : réessaie dans 2 min.' });
    fetchMock.mockRejectedValueOnce(new Error('hors ligne'));
    expect(await login('secret')).toEqual({ ok: false, message: 'Serveur injoignable : vérifie ta connexion.' });
  });
});
