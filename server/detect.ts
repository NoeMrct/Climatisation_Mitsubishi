import type { Brand } from '../src/domain/profile';
import { probeDaikin } from './daikin/adapter';
import { discoverDaikins, type FoundDaikin } from './daikin/udp';
import { subnetCandidates } from './discovery';
import { exchange } from './smart';

export interface Detected {
  marque: Brand;
  address: string;
}

export type BrandProbe = (address: string) => Promise<Brand>;

export interface DetectOptions {
  hint?: string | null;
  probe?: BrandProbe;
  discover?: () => Promise<FoundDaikin[]>;
  scan?: () => Promise<Detected | null>;
}

const PROBE_TIMEOUT_MS = 2500;
const HINT_TIMEOUT_MS = 8000;
const BATCH = 64;

export function probeBrand(address: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<Brand> {
  return Promise.any([
    exchange(address, '<CSV></CSV>', timeoutMs).then((): Brand => 'mitsubishi'),
    probeDaikin(address, timeoutMs).then((): Brand => 'daikin'),
  ]);
}

export async function scanBrands(
  candidates: readonly string[],
  probe: BrandProbe = probeBrand,
  batch = BATCH,
): Promise<Detected | null> {
  for (let index = 0; index < candidates.length; index += batch) {
    const slice = candidates.slice(index, index + batch);
    const answers = await Promise.allSettled(slice.map((address) => probe(address)));
    const found = answers.findIndex((answer) => answer.status === 'fulfilled');
    const answer = answers[found];
    if (answer?.status === 'fulfilled') return { marque: answer.value, address: slice[found] };
  }
  return null;
}

export async function detectClim(options: DetectOptions = {}): Promise<Detected | null> {
  const { hint = null } = options;
  const probe = options.probe ?? ((address: string) => probeBrand(address, HINT_TIMEOUT_MS));
  const discover = options.discover ?? (() => discoverDaikins());
  const scan = options.scan ?? (() => scanBrands(subnetCandidates()));
  const [known, daikins] = await Promise.all([
    hint
      ? probe(hint).then(
          (marque): Detected => ({ marque, address: hint }),
          () => null,
        )
      : Promise.resolve(null),
    discover().catch((): FoundDaikin[] => []),
  ]);
  if (known) return known;
  if (daikins.length > 0) return { marque: 'daikin', address: daikins[0].address };
  return scan().catch(() => null);
}
