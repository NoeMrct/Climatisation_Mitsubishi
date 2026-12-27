import dgram from 'node:dgram';
import os from 'node:os';

const DISCOVERY = 'DAIKIN_UDP/common/basic_info';
const INDOOR = '/dsiot/edge/adr_0100.dgc_status';
const STATUS = JSON.stringify({
  requests: [
    { op: 2, to: `${INDOOR}?filter=pv,pt,md` },
    { op: 2, to: '/dsiot/edge.adp_i' },
  ],
});

function fields(text) {
  const parsed = {};
  let key = null;
  for (const part of text.trim().split(',')) {
    const match = /^(\w+)=(.*)$/s.exec(part);
    if (match) {
      key = match[1];
      parsed[key] = match[2];
    } else if (key) {
      parsed[key] += `,${part}`;
    }
  }
  return parsed;
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function networks() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((info) => info?.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.'));
}

function broadcasts() {
  const targets = new Set(['255.255.255.255']);
  for (const { address, netmask } of networks()) {
    const mask = netmask.split('.').map(Number);
    targets.add(
      address
        .split('.')
        .map((part, index) => (Number(part) & mask[index]) | (~mask[index] & 255))
        .join('.'),
    );
  }
  return [...targets];
}

function bind(socket, port) {
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(port, () => {
      socket.off('error', reject);
      resolve(socket);
    });
  });
}

async function announce(listenMs = 2000) {
  const socket = await bind(dgram.createSocket({ type: 'udp4', reuseAddr: true }), 30000).catch(() =>
    bind(dgram.createSocket('udp4'), 0),
  );
  const found = new Map();
  socket.on('error', () => {});
  socket.on('message', (message, remote) => {
    const info = fields(message.toString('utf8'));
    if (info.ret === 'OK') found.set(remote.address, info);
  });
  socket.setBroadcast(true);
  for (const target of broadcasts()) socket.send(DISCOVERY, 30050, target, () => {});
  await new Promise((resolve) => setTimeout(resolve, listenMs));
  socket.close();
  return found;
}

async function request(address, path, init = {}) {
  try {
    const response = await fetch(`http://${address}${path}`, {
      ...init,
      signal: AbortSignal.timeout(init.timeout ?? 4000),
    });
    return { status: response.status, text: await response.text() };
  } catch {
    return null;
  }
}

const postStatus = (address, timeout) =>
  request(address, '/dsiot/multireq', {
    method: 'POST',
    body: STATUS,
    timeout,
    headers: { 'Content-Type': 'application/json' },
  });

function answersDsiot(reply) {
  if (reply?.status !== 200) return false;
  try {
    return JSON.parse(reply.text).responses?.some((entry) => entry.fr === INDOOR && entry.pc) ?? false;
  } catch {
    return false;
  }
}

async function protocolOf(address) {
  if (answersDsiot(await postStatus(address))) return 'dsiot';
  const control = await request(address, '/aircon/get_control_info');
  if (control?.status === 200 && fields(control.text).ret === 'OK') return 'classique';
  return null;
}

async function scan() {
  const found = new Map();
  const candidates = [];
  for (const { address } of networks()) {
    const base = address.split('.').slice(0, 3).join('.');
    for (let host = 1; host < 255; host += 1) if (`${base}.${host}` !== address) candidates.push(`${base}.${host}`);
  }
  console.log(`Pas de réponse à la diffusion : balayage de ${candidates.length} adresses…`);
  for (let index = 0; index < candidates.length; index += 64) {
    await Promise.all(
      candidates.slice(index, index + 64).map(async (address) => {
        const basic = await request(address, '/common/basic_info', { timeout: 1500 });
        if (basic?.status === 200 && fields(basic.text).ret === 'OK') found.set(address, fields(basic.text));
        else if (answersDsiot(await postStatus(address, 1500))) found.set(address, {});
      }),
    );
  }
  return found;
}

async function main() {
  const target = process.argv[2];
  const basic = target ? await request(target, '/common/basic_info') : null;
  const described = basic?.status === 200 && fields(basic.text).ret === 'OK' ? fields(basic.text) : {};
  const found = target ? new Map([[target, described]]) : await announce();
  const units = !target && found.size === 0 ? await scan() : found;
  if (units.size === 0) {
    console.log('RESULTAT : aucune Daikin trouvée. Le PC et la clim doivent être sur le même réseau Wi-Fi.');
    return;
  }
  for (const [address, info] of units) {
    const name = info.name ? ` « ${decode(info.name)} »` : '';
    const version = info.ver ? `, module ${info.ver.replaceAll('_', '.')}` : '';
    const protocol = await protocolOf(address);
    if (protocol) {
      console.log(`RESULTAT : Daikin${name} à ${address}${version} : pilotage local possible (protocole ${protocol}).`);
      console.log(`Dans clim.config.json : "marque": "daikin", "clim": "${address}"`);
    } else {
      console.log(`RESULTAT : Daikin${name} à ${address}${version} : son module Wi-Fi n'offre pas d'accès local.`);
      console.log("Le mettre à jour dans l'appli Onecta (2.8.0 ou plus récent), ou installer un module Faikin.");
    }
  }
}

await main();
