import { describe, expect, it } from 'vitest';
import { findUnit, subnetCandidates } from './discovery';

const lan = (address: string, netmask = '255.255.255.0') => ({
  address,
  netmask,
  family: 'IPv4' as const,
  mac: '00:00:00:00:00:00',
  internal: false,
  cidr: null,
});

const refused = (): Promise<never> => Promise.reject(new Error('refusé'));

describe('recherche de la clim sur le réseau local', () => {
  it('liste les adresses du sous-réseau du PC, sans la sienne', () => {
    const candidates = subnetCandidates({ Ethernet: [lan('192.168.1.122')] });
    expect(candidates).toHaveLength(253);
    expect(candidates).toContain('192.168.1.20');
    expect(candidates).not.toContain('192.168.1.122');
  });

  it('ignore les interfaces internes, auto-configurées ou trop larges', () => {
    expect(
      subnetCandidates({
        lo: [{ ...lan('127.0.0.1', '255.0.0.0'), internal: true }],
        apipa: [lan('169.254.3.4')],
        wsl: [lan('172.21.128.1', '255.255.240.0')],
      }),
    ).toEqual([]);
  });

  it('retient la première adresse qui répond comme une clim', async () => {
    const probed: string[] = [];
    const found = await findUnit(
      ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4'],
      (address) => {
        probed.push(address);
        return address === '10.0.0.3' ? Promise.resolve('<LSV></LSV>') : refused();
      },
      2,
    );
    expect(found).toBe('10.0.0.3');
    expect(probed).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4']);
  });

  it('ne trouve rien quand aucune adresse ne répond', async () => {
    expect(await findUnit(['10.0.0.1'], refused)).toBeNull();
  });
});
