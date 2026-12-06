export type LoginResult = { ok: true } | { ok: false; message: string };

const MINUTE_MS = 60_000;

export function loginMessage(status: number | null, retryAfterMs: number | null = null): string {
  if (status === null) return 'Serveur injoignable : vérifie ta connexion.';
  if (status === 401) return 'Mot de passe incorrect.';
  if (status === 429) {
    const minutes = Math.max(1, Math.ceil((retryAfterMs ?? MINUTE_MS) / MINUTE_MS));
    return `Trop d’essais : réessaie dans ${minutes} min.`;
  }
  return 'Connexion impossible pour l’instant.';
}

async function retryAfterOf(response: Response): Promise<number | null> {
  const body = (await response.json().catch(() => null)) as { retryAfterMs?: unknown } | null;
  return typeof body?.retryAfterMs === 'number' ? body.retryAfterMs : null;
}

export async function login(password: string): Promise<LoginResult> {
  const response = await fetch('/api/connexion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ motDePasse: password }),
  }).catch(() => null);
  if (response?.ok) return { ok: true };
  const retryAfter = response?.status === 429 ? await retryAfterOf(response) : null;
  return { ok: false, message: loginMessage(response?.status ?? null, retryAfter) };
}
