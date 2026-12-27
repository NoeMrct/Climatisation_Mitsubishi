import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Brand } from '../src/domain/profile';
import { attempt } from '../src/lib/attempt';
import type { KeyValueStore } from '../src/store/storage';
import type { Coordinates } from './weather';

export interface HttpsConfig {
  port: number;
  cert: string;
  key: string;
}

export type BrandChoice = Brand | 'auto';

export interface Config {
  marque: BrandChoice;
  clim: string;
  port: number;
  meteo: Coordinates;
  https: HttpsConfig | null;
  contact: string;
  motDePasse: string | null;
}

export interface Tls {
  cert: Buffer;
  key: Buffer;
}

export const DEFAULT_HTTPS: HttpsConfig = { port: 8443, cert: 'certs/clim.pem', key: 'certs/clim-key.pem' };

export const DEFAULT_CONFIG: Config = {
  marque: 'auto',
  clim: '192.168.1.50',
  port: 8787,
  meteo: { latitude: 48.8566, longitude: 2.3522 },
  https: null,
  contact: 'https://github.com/NoeMrct/Climatisation_Mitsubishi',
  motDePasse: null,
};

const BRANDS: readonly BrandChoice[] = ['mitsubishi', 'daikin', 'auto'];

const readJson = <T>(file: string): T | null => attempt(() => JSON.parse(readFileSync(file, 'utf8')) as T) ?? null;

export function loadConfig(file: string): Config {
  if (!existsSync(file)) {
    writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
    return DEFAULT_CONFIG;
  }
  const saved = readJson<Partial<Config>>(file);
  return {
    ...DEFAULT_CONFIG,
    ...saved,
    marque: BRANDS.find((brand) => brand === saved?.marque) ?? DEFAULT_CONFIG.marque,
    meteo: { ...DEFAULT_CONFIG.meteo, ...saved?.meteo },
    https: saved?.https ? { ...DEFAULT_HTTPS, ...saved.https } : null,
    motDePasse: typeof saved?.motDePasse === 'string' && saved.motDePasse !== '' ? saved.motDePasse : null,
  };
}

export function saveClim(file: string, marque: Brand, address: string): void {
  const saved = readJson<Record<string, unknown>>(file) ?? {};
  writeFileSync(file, `${JSON.stringify({ ...saved, marque, clim: address }, null, 2)}\n`);
}

export function saveClimAddress(file: string, address: string): void {
  const saved = readJson<Record<string, unknown>>(file) ?? {};
  writeFileSync(file, `${JSON.stringify({ ...saved, clim: address }, null, 2)}\n`);
}

export function loadTls(https: HttpsConfig, root: string): Tls | null {
  const read = (file: string): Buffer => readFileSync(resolve(root, file));
  return attempt(() => ({ cert: read(https.cert), key: read(https.key) })) ?? null;
}

export function fileStore(file: string): KeyValueStore {
  const data = readJson<Record<string, string>>(file) ?? {};
  return {
    get: (key) => data[key] ?? null,
    set: (key, value) => {
      data[key] = value;
      attempt(() => writeFileSync(file, JSON.stringify(data)));
    },
  };
}
