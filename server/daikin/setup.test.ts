import { describe, expect, it } from 'vitest';
import { memoryStore } from '../../src/store/storage';
import { describeEvent, setupDaikin } from './setup';

describe('mise en route de la liaison Daikin', () => {
  it('assemble l’autorisation et la liaison, sans accès tant que rien n’est autorisé', () => {
    const { auth, device } = setupDaikin(
      { client: 'id', secret: 'secret', retour: 'http://192.168.1.20:8787/api/daikin/retour', unite: null },
      memoryStore(),
      () => {},
    );
    expect(auth.connected).toBe(false);
    expect(device).toMatchObject({ kind: 'onecta', profile: { brand: 'daikin' } });
    expect(new URL(auth.authorizeUrl()).hostname).toBe('idp.onecta.daikineurope.com');
  });

  it('explique chaque évènement dans la console du serveur', () => {
    expect(describeEvent({ type: 'linked', unit: 'Salon' }, 8787, null)).toBe('Clim Daikin reliée : « Salon ».');
    expect(describeEvent({ type: 'unauthorized' }, 8787, null)).toBe(
      'Accès Daikin à autoriser : ouvre http://localhost:8787/api/daikin/connexion sur ce PC.',
    );
    expect(describeEvent({ type: 'missing', units: ['Salon', 'Chambre'] }, 8787, 'Cuisine')).toBe(
      'Unité « Cuisine » introuvable. Unités du compte : Salon, Chambre (clé « daikin.unite »).',
    );
    expect(describeEvent({ type: 'missing', units: [] }, 8787, null)).toContain('Aucune climatisation');
    expect(describeEvent({ type: 'limited', retryAfterMs: 90_000 }, 8787, null)).toBe(
      'Quota d’appels Daikin atteint : nouvel essai dans 2 min.',
    );
  });
});
