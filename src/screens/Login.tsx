import { useState, type FormEvent } from 'react';
import { login } from '../services/access';

export function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await login(password);
    setBusy(false);
    if (result.ok) {
      onSuccess();
      return;
    }
    setError(result.message);
  };

  return (
    <main className="screen login">
      <p className="eyebrow eyebrow--muted">Clim</p>
      <h1 className="title">Connexion</h1>
      <form className="card card--pad" onSubmit={(event) => void submit(event)}>
        <label className="login__label" htmlFor="mot-de-passe">
          Mot de passe
        </label>
        <input
          id="mot-de-passe"
          className="login__input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        {error && (
          <p className="login__error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="pill pill--48" disabled={busy || password.length === 0}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
    </main>
  );
}
