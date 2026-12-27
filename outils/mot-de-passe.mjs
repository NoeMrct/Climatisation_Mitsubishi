import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const FILE = join(process.env.CLIM_DONNEES || '.', 'clim.config.json');
const COST = { N: 16384, r: 8, p: 1 };
const MIN_LENGTH = 8;

function hash(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join(':');
}

function ask(question) {
  return new Promise((resolve) => {
    const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    prompt._writeToOutput = (text) => {
      if (text.includes(question)) process.stdout.write(text);
    };
    prompt.question(question, (answer) => {
      prompt.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, '');
}

async function askTwice() {
  const first = await ask('Nouveau mot de passe : ');
  const second = await ask('Encore une fois : ');
  if (first !== second) {
    console.error('Les deux saisies diffèrent : rien n’a changé.');
    process.exit(1);
  }
  return first;
}

const password = process.argv.includes('--stdin') ? await readStdin() : await askTwice();
if (password.length < MIN_LENGTH) {
  console.error(`Mot de passe trop court : ${MIN_LENGTH} caractères au moins.`);
  process.exit(1);
}
const saved = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
writeFileSync(FILE, `${JSON.stringify({ ...saved, motDePasse: hash(password) }, null, 2)}\n`);
console.log(`Mot de passe enregistré dans ${FILE}. Redémarre le serveur pour l’appliquer.`);
