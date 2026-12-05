import type { KeyValueStore } from '../../src/store/storage';
import type { DaikinConfig } from '../config';
import { DaikinAuth } from './auth';
import { OnectaClient } from './client';
import { DaikinClim, type DaikinEvent } from './DaikinClim';
import { CONNECT_PATH } from './routes';

export interface DaikinLink {
  auth: DaikinAuth;
  device: DaikinClim;
}

export function setupDaikin(
  config: DaikinConfig,
  store: KeyValueStore,
  onEvent: (event: DaikinEvent) => void,
): DaikinLink {
  const auth = new DaikinAuth(config, { store });
  const device = new DaikinClim(new OnectaClient(auth), { store, unit: config.unite, onEvent });
  return { auth, device };
}

export function describeEvent(event: DaikinEvent, port: number, wanted: string | null): string {
  switch (event.type) {
    case 'linked':
      return `Clim Daikin reliée : « ${event.unit} ».`;
    case 'missing':
      return event.units.length === 0
        ? 'Aucune climatisation sur ce compte Daikin : vérifie qu’elle apparaît dans l’appli Onecta.'
        : `Unité « ${wanted ?? ''} » introuvable. Unités du compte : ${event.units.join(', ')} (clé « daikin.unite »).`;
    case 'unauthorized':
      return `Accès Daikin à autoriser : ouvre http://localhost:${port}${CONNECT_PATH} sur ce PC.`;
    case 'limited':
      return `Quota d’appels Daikin atteint : nouvel essai dans ${Math.max(1, Math.ceil(event.retryAfterMs / 60_000))} min.`;
  }
}
