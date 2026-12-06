import type { DaikinProtocol } from '../../src/device/daikin';
import type { DaikinEvent } from './DaikinClim';

const PROTOCOLS: Record<DaikinProtocol, string> = {
  classic: 'protocole classique',
  dsiot: 'protocole dsiot',
};

export function describeEvent(event: DaikinEvent): string {
  switch (event.type) {
    case 'linked': {
      const module = event.firmware ? `, module ${event.firmware}` : '';
      return `Clim Daikin reliée à ${event.address} (${PROTOCOLS[event.protocol]}${module}).`;
    }
    case 'unsupported':
      return (
        `La clim à ${event.address} répond, mais son module Wi-Fi n’offre pas d’accès local (${event.detail}). ` +
        'Mettre le module à jour dans l’appli Onecta (2.8.0 ou plus récent) ou installer un module Faikin.'
      );
    case 'unreachable':
      return `Clim Daikin injoignable à ${event.address} : recherche sur le réseau local.`;
    case 'moved':
      return `Clim Daikin retrouvée à une nouvelle adresse : ${event.address}.`;
    case 'rejected':
      return `Ordre refusé par la clim (${event.reason}) : l’appli reprend les réglages de l’unité.`;
  }
}
