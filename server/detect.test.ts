import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { detectClim, probeBrand, scanBrands } from './detect';
import { startFakeDaikin } from './test/fakeDaikin';
import { startFakeUnit } from './test/fakeUnit';

const daikin = (address: string) => ({ address, mac: null, name: null, firmware: null, protocol: null });

async function closedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `127.0.0.1:${port}`;
}

describe('détection de la clim sur le réseau', () => {
  it('reconnaît la marque d’une unité à son protocole', async () => {
    const mitsubishi = await startFakeUnit();
    const classic = await startFakeDaikin('classic');
    const dsiot = await startFakeDaikin('dsiot');
    try {
      expect(await probeBrand(mitsubishi.address)).toBe('mitsubishi');
      expect(await probeBrand(classic.address)).toBe('daikin');
      expect(await probeBrand(dsiot.address)).toBe('daikin');
      await expect(probeBrand(await closedAddress(), 300)).rejects.toThrow();
    } finally {
      await Promise.all([mitsubishi.close(), classic.close(), dsiot.close()]);
    }
  });

  it('balaie les adresses par lots et garde la première clim qui répond', async () => {
    const probe = vi.fn((address: string) =>
      address === '10.0.0.7' ? Promise.resolve('daikin' as const) : Promise.reject(new Error('rien')),
    );
    const candidates = Array.from({ length: 9 }, (_, index) => `10.0.0.${index + 1}`);
    expect(await scanBrands(candidates, probe, 4)).toEqual({ marque: 'daikin', address: '10.0.0.7' });
    expect(probe).toHaveBeenCalledTimes(8);
    expect(await scanBrands(['10.0.0.1'], probe)).toBeNull();
  });

  it('essaie d’abord l’adresse notée, puis la diffusion Daikin, puis le balayage', async () => {
    const scan = vi.fn(() => Promise.resolve({ marque: 'mitsubishi' as const, address: '10.0.0.9' }));
    const discover = () => Promise.resolve([daikin('10.0.0.4')]);
    const known = (address: string) =>
      address === '10.0.0.2' ? Promise.resolve('mitsubishi' as const) : Promise.reject(new Error());

    expect(await detectClim({ hint: '10.0.0.2', probe: known, discover, scan })).toEqual({
      marque: 'mitsubishi',
      address: '10.0.0.2',
    });
    expect(await detectClim({ hint: '10.0.0.3', probe: known, discover, scan })).toEqual({
      marque: 'daikin',
      address: '10.0.0.4',
    });
    expect(scan).not.toHaveBeenCalled();
    expect(await detectClim({ discover: () => Promise.reject(new Error('bloqué')), scan })).toEqual({
      marque: 'mitsubishi',
      address: '10.0.0.9',
    });
    expect(await detectClim({ discover: () => Promise.resolve([]), scan: () => Promise.resolve(null) })).toBeNull();
  });
});
