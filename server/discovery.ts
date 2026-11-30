import os from 'node:os';
import { exchange } from './smart';

export type Probe = (address: string) => Promise<unknown>;

const PROBE_TIMEOUT_MS = 2500;
const BATCH = 64;

const probeUnit: Probe = (address) => exchange(address, '<CSV></CSV>', PROBE_TIMEOUT_MS);

export function subnetCandidates(
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string[] {
  const own = new Set<string>();
  const bases = new Set<string>();
  for (const info of Object.values(interfaces).flat()) {
    if (!info || info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
    if (info.netmask !== '255.255.255.0') continue;
    own.add(info.address);
    bases.add(info.address.split('.').slice(0, 3).join('.'));
  }
  const candidates: string[] = [];
  for (const base of bases) {
    for (let host = 1; host < 255; host += 1) {
      const address = `${base}.${host}`;
      if (!own.has(address)) candidates.push(address);
    }
  }
  return candidates;
}

export async function findUnit(
  candidates: readonly string[],
  probe: Probe = probeUnit,
  batch = BATCH,
): Promise<string | null> {
  for (let index = 0; index < candidates.length; index += batch) {
    const slice = candidates.slice(index, index + batch);
    const answers = await Promise.allSettled(slice.map((address) => probe(address)));
    const found = answers.findIndex((answer) => answer.status === 'fulfilled');
    if (found !== -1) return slice[found];
  }
  return null;
}
