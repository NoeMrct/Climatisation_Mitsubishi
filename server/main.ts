import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import os from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../src/device/clock';
import { DEFAULT_THERMAL } from '../src/domain/forecast';
import { DEFAULT_NOTIFICATION_PREFS } from '../src/domain/notify';
import { DEFAULT_REGULATION, IDLE_RUNTIME } from '../src/domain/regulation';
import { defaultSchedule } from '../src/domain/schedule';
import { attempt, attemptAsync } from '../src/lib/attempt';
import { AppController } from '../src/store/controller';
import { loadState, type PersistedState } from '../src/store/storage';
import { createRequestHandler } from './api';
import { Gate, accessSecret, isLoopback, isPasswordHash, isPrivateAddress } from './auth';
import type { Brand } from '../src/domain/profile';
import { AutoClim } from './AutoClim';
import { DEFAULT_CONFIG, fileStore, loadConfig, loadTls, saveClim, saveClimAddress, type HttpsConfig } from './config';
import { DaikinClim } from './daikin/DaikinClim';
import { describeEvent } from './daikin/messages';
import { findDaikin } from './daikin/udp';
import { detectClim } from './detect';
import { findUnit, subnetCandidates } from './discovery';
import { LocalClim } from './LocalClim';
import { PushHub } from './push';
import { fetchOutdoorTemp } from './weather';

const ROOT = process.cwd();
const DATA = process.env.CLIM_DONNEES || ROOT;
const WEATHER_EVERY_MS = 10 * 60_000;

const firstState = (): PersistedState => ({
  regulation: { ...DEFAULT_REGULATION, enabled: false },
  runtime: IDLE_RUNTIME,
  notifications: DEFAULT_NOTIFICATION_PREFS,
  schedule: defaultSchedule(),
  thermal: DEFAULT_THERMAL,
  simulator: null,
});

const lanAddresses = (scheme: 'http' | 'https', port: number): string =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((info) => info?.family === 'IPv4' && !info.internal)
    .map((info) => `${scheme}://${info?.address}:${port}`)
    .join(' ou ');

const configFile = join(DATA, 'clim.config.json');
const config = loadConfig(configFile);
const store = fileStore(join(DATA, 'clim.state.json'));

if (config.motDePasse !== null && !isPasswordHash(config.motDePasse)) {
  console.error('Clé « motDePasse » illisible dans clim.config.json : lance « npm run mot-de-passe » pour la créer.');
  process.exit(1);
}
const trustProxy = process.env.CLIM_PROXY === '1' ? isPrivateAddress : isLoopback;
const gate = config.motDePasse ? new Gate({ hash: config.motDePasse, secret: accessSecret(store), trustProxy }) : null;
const BRAND_NAMES: Record<Brand, string> = { mitsubishi: 'Mitsubishi', daikin: 'Daikin' };

const connect = (marque: Brand, address: string): DaikinClim | LocalClim =>
  marque === 'daikin'
    ? new DaikinClim(address, {
        store,
        rediscover: (mac) => findDaikin(mac),
        onEvent: (event) => {
          if (event.type === 'moved') attempt(() => saveClimAddress(configFile, event.address));
          console.log(describeEvent(event));
        },
      })
    : new LocalClim(address, {
        store,
        rediscover: () => findUnit(subnetCandidates()),
        onAddressChange: (found) => {
          attempt(() => saveClimAddress(configFile, found));
          console.log(`Clim retrouvée à une nouvelle adresse : ${found}.`);
        },
      });

const device =
  config.marque === 'auto'
    ? new AutoClim({
        detect: () => detectClim({ hint: config.clim === DEFAULT_CONFIG.clim ? null : config.clim }),
        create: ({ marque, address }) => connect(marque, address),
        onFound: ({ marque, address }) => {
          attempt(() => saveClim(configFile, marque, address));
          console.log(`Clim ${BRAND_NAMES[marque]} trouvée à ${address}, retenue dans clim.config.json.`);
        },
        onMissing: (attempts) => {
          if (attempts === 1)
            console.log('Aucune clim trouvée sur le réseau pour l’instant : nouvelle recherche chaque minute.');
        },
      })
    : connect(config.marque, config.clim);
const push = new PushHub({
  store,
  contact: config.contact,
  onFailure: (host, status) => {
    console.warn(`Notification push non remise par ${host} (${status ?? 'service injoignable'}).`);
  },
});
const controller = new AppController({
  device,
  clock: systemClock,
  store,
  simulator: null,
  saved: loadState(store) ?? firstState(),
  announce: (notification) => void push.announce(notification),
});
controller.start();

const refreshWeather = async (): Promise<void> => {
  const temperature = await attemptAsync(() => fetchOutdoorTemp(config.meteo));
  if (typeof temperature === 'number') device.setOutdoorTemp(temperature);
};
void refreshWeather();
setInterval(() => void refreshWeather(), WEATHER_EVERY_MS);

const handler = createRequestHandler({ controller, staticDir: join(ROOT, 'dist'), push, gate });

createServer(handler).listen(config.port, () => {
  if (config.marque === 'auto') console.log('Clim : serveur prêt, recherche de la clim sur le réseau local.');
  else
    console.log(`Clim : serveur prêt, clim ${config.marque === 'daikin' ? 'Daikin ' : ''}attendue à ${config.clim}.`);
  if (gate) console.log('Accès protégé par mot de passe.');
  console.log(`Sur ce PC : http://localhost:${config.port}`);
  console.log(`Sur le téléphone (même Wi-Fi) : ${lanAddresses('http', config.port)}`);
});

function listenSecurely(https: HttpsConfig): void {
  const tls = loadTls(https, ROOT);
  const server = tls && attempt(() => createSecureServer(tls, handler));
  if (!server) {
    console.warn('HTTPS désactivé : certificat ou clé illisible (clé « https » de clim.config.json).');
    return;
  }
  server.listen(https.port, () => {
    console.log(`En HTTPS, pour les notifications du téléphone : ${lanAddresses('https', https.port)}`);
  });
}

if (config.https) listenSecurely(config.https);
