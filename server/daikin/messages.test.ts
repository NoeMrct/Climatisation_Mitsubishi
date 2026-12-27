import { describe, expect, it } from 'vitest';
import { describeEvent } from './messages';

describe('messages de la console pour la Daikin', () => {
  it('décrit la liaison et le protocole du module', () => {
    expect(describeEvent({ type: 'linked', address: '192.168.1.37', protocol: 'classic', firmware: '1.14.88' })).toBe(
      'Clim Daikin reliée à 192.168.1.37 (protocole classique, module 1.14.88).',
    );
    expect(describeEvent({ type: 'linked', address: '192.168.1.37', protocol: 'dsiot', firmware: null })).toBe(
      'Clim Daikin reliée à 192.168.1.37 (protocole dsiot).',
    );
  });

  it('indique quoi faire quand le module n’a pas d’accès local', () => {
    const text = describeEvent({ type: 'unsupported', address: '192.168.1.37', detail: 'micrologiciel 2.6.0' });
    expect(text).toContain('micrologiciel 2.6.0');
    expect(text).toContain('2.8.0');
    expect(text).toContain('Faikin');
  });

  it('signale une unité perdue, retrouvée ou qui refuse un ordre', () => {
    expect(describeEvent({ type: 'unreachable', address: '192.168.1.37' })).toBe(
      'Clim Daikin injoignable à 192.168.1.37 : recherche sur le réseau local.',
    );
    expect(describeEvent({ type: 'moved', address: '192.168.1.52' })).toBe(
      'Clim Daikin retrouvée à une nouvelle adresse : 192.168.1.52.',
    );
    expect(describeEvent({ type: 'rejected', reason: 'PARAM NG' })).toBe(
      'Ordre refusé par la clim (PARAM NG) : l’appli reprend les réglages de l’unité.',
    );
  });
});
