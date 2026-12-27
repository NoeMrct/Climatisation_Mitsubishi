import '@fontsource-variable/manrope';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { Login } from './screens/Login';
import { onNotificationLink } from './services/push';
import { AppProvider } from './store/AppProvider';
import { createApp } from './store/controller';
import { AccessRequired, RemoteController } from './store/RemoteController';

const connection = await RemoteController.connect().catch((error: unknown) => {
  if (error instanceof AccessRequired) return 'connexion' as const;
  throw error;
});

registerSW({ immediate: true });
onNotificationLink((link) => {
  window.location.hash = link;
});

const root = document.getElementById('root');
if (!root) throw new Error('Élément #root introuvable dans index.html.');

createRoot(root).render(
  <StrictMode>
    {connection === 'connexion' ? (
      <Login onSuccess={() => window.location.reload()} />
    ) : (
      <AppProvider controller={connection ?? createApp()}>
        <App />
      </AppProvider>
    )}
  </StrictMode>,
);
