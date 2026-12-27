# Climatisation Mitsubishi

[![CI](https://github.com/NoeMrct/Climatisation_Mitsubishi/actions/workflows/ci.yml/badge.svg)](https://github.com/NoeMrct/Climatisation_Mitsubishi/actions/workflows/ci.yml)

Appli web installable (PWA) et serveur Node pour piloter une climatisation Mitsubishi Electric **MSZ-FT** depuis le
téléphone et le PC, à la maison comme dehors : pas de compte cloud, pas de matériel à ajouter.

- **Avec le serveur**, l'appli pilote la vraie unité par son interface Wi-Fi intégrée et partage le même état entre
  tous les appareils. Il tourne sur un PC de la maison ou sur un [VPS](#héberger-sur-un-vps).
- **Sans serveur**, elle tourne seule dans le navigateur avec une clim simulée : pratique pour développer et tester.
- **Dehors** : un [mot de passe](#mot-de-passe) protège l'appli, joignable en 4G par un VPS ou par Tailscale.
- **Daikin** : la même appli pilote aussi une Daikin par son module Wi-Fi, en local elle aussi, et se règle sur ce que
  l'unité sait faire. Voir [Clim Daikin](#clim-daikin).

| Pour…                                    | Aller à                                          |
| ---------------------------------------- | ------------------------------------------------ |
| Essayer l'appli sans clim                | [Démarrage rapide](#démarrage-rapide-simulateur) |
| Piloter la clim depuis la maison         | [Piloter la vraie clim](#piloter-la-vraie-clim)  |
| La piloter de partout, sans PC allumé    | [Héberger sur un VPS](#héberger-sur-un-vps)      |
| La piloter de partout, avec un PC allumé | [Tailscale](#accès-depuis-lextérieur-tailscale)  |

## Aperçu

<p align="center">
  <img src="docs/screenshots/accueil-chauffage.png" width="250" alt="Accueil en mode chauffage" />
  <img src="docs/screenshots/accueil-rafraichissement.png" width="250" alt="Accueil en mode rafraîchissement" />
  <img src="docs/screenshots/flux-air.png" width="250" alt="Réglage du flux d'air" />
</p>
<p align="center"><em>Accueil en chauffage et en rafraîchissement, réglage du flux d'air.</em></p>

<p align="center">
  <img src="docs/screenshots/programmation.png" width="250" alt="Programmation hebdomadaire" />
  <img src="docs/screenshots/regulation.png" width="250" alt="Régulation automatique" />
  <img src="docs/screenshots/prevision.png" width="250" alt="Prévision du prochain démarrage" />
</p>
<p align="center"><em>Programmation hebdomadaire, régulation automatique, prévision du prochain démarrage.</em></p>

<p align="center">
  <img src="docs/screenshots/tableau-de-bord.png" width="820" alt="Tableau de bord sur grand écran" />
</p>
<p align="center"><em>Tableau de bord sur grand écran. Captures prises avec la clim simulée.</em></p>

## Fonctionnalités

- **Accueil** : l'unité et son jet d'air. Glisser le doigt oriente le flux (5 × 5 positions de volets), toucher
  l'unité l'allume ou l'éteint. Consigne, températures, raccourcis.
- **Jet d'air animé** : la vitesse, la densité et l'éclat des filets d'air suivent la puissance, du mode Silencieux
  à Powerful.
- **Flux d'air** : hauteur automatique, oscillation, balayage, soufflage large, vitesse de ventilation.
- **Modes** : Auto, Froid, Déshumidification, Chaud, Ventilation.
- **Options** : Powerful, Econo Cool, i-save et mode nuit, pilotées par l'appli (voir plus bas).
- **Programmation** : minuterie et programme hebdomadaire (4 créneaux par jour), avec copie d'un jour sur toute la
  semaine.
- **Régulation automatique** : thermostat à hystérésis avec prévision du prochain déclenchement.
- **Notifications push** : avant un démarrage, au lancement et à l'arrêt, reçues par le système même appli fermée.
  Rien ne s'affiche dans l'appli elle-même.
- **Tableau de bord** : au-delà de 980 px de large, tout tient sur un seul écran.
- **Accès à distance** : écran de connexion, session gardée un an sur chaque appareil, essais limités.

## Prérequis

- Node.js 22 ou plus récent.
- Pour la vraie clim : une unité dont l'interface Wi-Fi d'origine est connectée au réseau local (appairage WPS).
- Pour une Daikin : un module Wi-Fi qui accepte le pilotage local, relié au même réseau (voir
  [Modules compatibles](#modules-compatibles)).

## Démarrage rapide (simulateur)

```bash
npm install
npm run dev        # http://localhost:5173
npm run dev:lan    # même chose, joignable depuis un téléphone sur le même Wi-Fi
```

L'écran **Simulateur** règle la température extérieure, celle de la pièce et la vitesse du temps (×1, ×10, ×60)
pour voir une soirée de régulation en une minute. L'état est enregistré dans le navigateur (`localStorage`).
Les notifications partent du serveur : avec la clim simulée, aucune n'est envoyée.

## Piloter la vraie clim

```bash
npm run demarrer   # construit l'appli et le serveur, puis lance le serveur
npm run serveur    # relance le serveur sans reconstruire
```

Au premier lancement, le serveur crée `clim.config.json` à la racine (modèle : `clim.config.example.json`) :

| Clé          | Rôle                                                                              |
| ------------ | --------------------------------------------------------------------------------- |
| `marque`     | `auto` (par défaut) : le serveur trouve la clim ; ou `mitsubishi`, `daikin`       |
| `clim`       | Adresse IP de l'unité sur le réseau local                                         |
| `port`       | Port du serveur (8787 par défaut)                                                 |
| `meteo`      | Latitude et longitude utilisées pour la température dehors                        |
| `https`      | Port, certificat et clé d'un accès HTTPS en plus (`null` : éteint), voir plus bas |
| `contact`    | Adresse `https:` ou `mailto:` transmise aux services de push avec chaque envoi    |
| `motDePasse` | Empreinte du mot de passe de l'appli (`null` : accès libre), voir plus bas        |

Avec `"marque": "auto"`, le serveur cherche la clim au démarrage : d'abord à l'adresse `clim`, puis par la diffusion
des modules Daikin, enfin en balayant le réseau. Il note ensuite sa marque et son adresse dans `clim.config.json`, et
s'y tient aux lancements suivants. Tant que rien n'est trouvé, l'appli affiche « Recherche de la clim » et le serveur
réessaie chaque minute. Une installation existante, sans clé `marque`, est reconnue de la même façon au premier
lancement.

Pour un diagnostic, `node outils/trouver-clim.mjs` (Mitsubishi) et `node outils/trouver-daikin.mjs` cherchent l'unité
et affichent son adresse. Un bail DHCP fixe évite qu'elle change.

Le serveur tourne sur une machine qui reste allumée, chez soi ou sur un [VPS](#héberger-sur-un-vps). Il :

- relit l'état de l'unité toutes les 10 secondes et lui envoie les ordres (`server/LocalClim.ts`) ;
- fait tourner la régulation, le programme et la prévision en continu ;
- envoie les notifications push aux appareils abonnés, ce qui lui demande un accès à Internet ;
- sert l'appli sur `http://localhost:8787` et sur `http://<ip-de-la-machine>:8787` pour le reste du réseau ;
- prend la température extérieure sur [Open-Meteo](https://open-meteo.com/), l'unité n'en fournissant pas.

Ses réglages sont conservés dans `clim.state.json`. Les deux fichiers sont propres à chaque installation et
ignorés par git.

### Installer l'appli

- **PC (Chrome ou Edge)** : ouvrir l'adresse du serveur, puis l'icône d'installation dans la barre d'adresse.
- **iPhone** : ouvrir l'adresse dans Safari, puis Partager → « Sur l'écran d'accueil ».
- Le mode hors ligne et les notifications push demandent HTTPS ou `localhost`.

### Notifications push

Le serveur prévient chaque appareil abonné avant un démarrage prévu, au lancement automatique et à l'arrêt. Le
message part chiffré vers le service de push du navigateur (Apple, Google ou Mozilla), qui le remet à l'appareil
même appli fermée : pas de compte à créer, et rien ne s'affiche dans l'appli.

Chaque appareil s'abonne depuis **Régulation → Notifications → Notifications push**. Une notification de
bienvenue confirme que la chaîne fonctionne. Sur le même écran, « Recevoir sur » coupe d'un coup tous les
téléphones ou tous les PC.

- **PC** : rien à préparer, `http://localhost:8787` suffit.
- **Téléphone** : il faut l'appli installée et servie en HTTPS, avec un certificat que le téléphone accepte.
  iOS 16.4 au minimum. Derrière un VPS ou Tailscale, le certificat est déjà reconnu : rien à préparer.
- Toucher une prévision ouvre l'écran **Prévision** (courbe, « Démarrer maintenant », « Reporter d'1 h »,
  « Pas ce soir »). Avec Chrome ou Edge, sur PC et Android, les deux premiers choix sont aussi des boutons de la
  notification.
- Une prévision déjà annoncée n'est pas répétée avant deux fois le délai choisi, sauf si un cycle a tourné
  entre-temps.

Sans VPS ni Tailscale, [mkcert](https://github.com/FiloSottile/mkcert) crée un certificat reconnu sur le réseau local.
Sur le PC du serveur, à la racine du projet, avec l'adresse IP de ce PC :

```bash
mkcert -install
mkdir certs
mkcert -cert-file certs/clim.pem -key-file certs/clim-key.pem 192.168.1.20 localhost
```

Puis dans `clim.config.json` :

```json
"https": { "port": 8443, "cert": "certs/clim.pem", "key": "certs/clim-key.pem" }
```

Sur l'iPhone :

1. Envoyer au téléphone le fichier `rootCA.pem` du dossier donné par `mkcert -CAROOT`, puis installer le profil.
2. Réglages → Général → Informations → Réglages de confiance des certificats : activer ce certificat.
3. Ouvrir `https://192.168.1.20:8443` dans Safari, puis Partager → « Sur l'écran d'accueil ».
4. Lancer l'appli depuis son icône et activer les notifications push.

Le dossier `certs/` est ignoré par git. Un bail DHCP fixe pour le PC évite de refaire le certificat.

## Clim Daikin

La même appli pilote une Daikin par son module Wi-Fi, directement sur le réseau local : ni compte Daikin, ni cloud, ni
port à ouvrir sur la box. Le serveur reconnaît tout seul le protocole du module.

### Modules compatibles

| Module Wi-Fi                                                  | Pilotage local                                         |
| ------------------------------------------------------------- | ------------------------------------------------------ |
| BRP069A4x et BRP069B4x (dont la BRP069B45 des Comfora FTXP-M) | Oui, protocole classique, même passés à l'appli Onecta |
| BRP069C4x et C8x, micrologiciel 2.8.0 ou plus récent          | Oui, protocole dsiot                                   |
| BRP069C4x et C8x plus anciens                                 | Non : mettre le module à jour dans l'appli Onecta      |
| Module Faikin (ESP32, branché sur le connecteur de l'unité)   | Oui, protocole classique                               |
| Wi-Fi intégré à certains modèles récents                      | Non                                                    |

### Mise en route

1. Relier la clim au Wi-Fi avec l'appli Daikin, si ce n'est pas déjà fait, puis brancher le PC du serveur sur le même
   réseau.
2. Lancer `npm run demarrer`. Le serveur trouve la clim tout seul et la console confirme, par exemple :
   `Clim Daikin trouvée à 192.168.1.37, retenue dans clim.config.json.` puis
   `Clim Daikin reliée à 192.168.1.37 (protocole classique, module 1.14.88).`
3. Si rien n'est trouvé, `node outils/trouver-daikin.mjs` dit si le module accepte le pilotage local.

Si l'adresse de la clim change, le serveur la retrouve (diffusion UDP sur le port 30050, puis balayage du réseau) et met
`clim.config.json` à jour. Un bail DHCP fixe reste préférable.

### Fonctionnement

- Les ordres partent 0,3 seconde après le dernier geste, regroupés en une seule requête.
- L'état est relevé toutes les 10 secondes : un réglage fait à la télécommande ou dans Onecta apparaît dans l'appli.
- Un ordre refusé par l'unité est signalé dans la console, et l'appli reprend les réglages de l'unité.
- L'appli se règle sur ce que le module annonce : vitesses de ventilation, mode silencieux, oscillation verticale et
  horizontale, consigne minimale en chauffage.
- Powerful, Econo Cool, i-save et le mode nuit sont reproduits par l'appli, comme sur la Mitsubishi.
- La température extérieure vient de l'unité, à défaut de la météo. Compresseur à l'arrêt, l'appli affiche
  « Consigne atteinte ».
- L'appli Onecta continue de fonctionner à côté.

## Accès depuis l'extérieur (Tailscale)

Pour piloter la clim en 4G sans rien ouvrir sur la box, [Tailscale](https://tailscale.com) relie ses propres appareils
par un réseau privé, gratuit pour un usage personnel. Valable pour les deux marques. Le PC du serveur doit rester allumé ;
sinon, voir [Héberger sur un VPS](#héberger-sur-un-vps).

1. Installer Tailscale sur le PC du serveur et sur le téléphone, connectés au même compte.
2. Sur le PC : `tailscale serve --bg 8787`. Si Tailscale demande d'activer HTTPS, suivre le lien affiché.
   `tailscale serve status` donne l'adresse, du type `https://pc-salon.tailnet-1234.ts.net`.
3. Ouvrir cette adresse sur le téléphone, installer l'appli, puis activer les notifications push.

- Seuls les appareils du compte Tailscale joignent cette adresse : rien n'est exposé à Internet.
- Le certificat est reconnu partout : sur iPhone, ni mkcert ni profil à installer.
- La même adresse sert à la maison et dehors, tant que Tailscale reste actif sur le téléphone (VPN à la demande).
- Ne jamais rediriger le port 8787 depuis la box, même avec un mot de passe : il circulerait en clair, sans HTTPS.

## Mot de passe

Dès que l'appli est joignable depuis Internet, elle doit être protégée :

```bash
npm run mot-de-passe   # demande le mot de passe deux fois et range son empreinte dans clim.config.json
```

Au redémarrage, l'appli affiche un écran de connexion. Une connexion vaut un an sur l'appareil (cookie `HttpOnly`,
`Secure` derrière HTTPS). Cinq erreurs en un quart d'heure bloquent l'adresse le temps restant. Changer de mot de passe
déconnecte tous les appareils. Sans clé `motDePasse`, rien ne change pour un usage à la maison.

## Héberger sur un VPS

Le serveur peut tourner sur un VPS, à condition que celui-ci joigne la clim. Avec une Freebox, son serveur VPN
WireGuard fait le pont : le VPS s'y connecte comme un appareil de la maison, sans aucune machine allumée chez soi.

1. Dans l'appli Free : activer le serveur VPN WireGuard, ajouter un appareil pour le VPS et récupérer son fichier
   `.conf`. Réserver aussi l'adresse IP de la clim, qui ne doit plus changer.
2. Sur le VPS, installer WireGuard et ce fichier en ne gardant dans `AllowedIPs` que l'adresse de la clim (`/32`),
   sans ligne `DNS`, puis ajouter le partage de connexion pour les conteneurs et l'ajustement de la taille des
   paquets, sans lequel les réponses de la clim se perdent dans le tunnel :

   ```ini
   PostUp = iptables -t nat -A POSTROUTING -o %i -j MASQUERADE
   PostUp = iptables -t mangle -A FORWARD -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
   PostDown = iptables -t nat -D POSTROUTING -o %i -j MASQUERADE
   PostDown = iptables -t mangle -D FORWARD -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
   ```

3. Cloner le dépôt sur le VPS, créer `donnees/clim.config.json` avec la marque, l'adresse de la clim et le mot de
   passe, puis `docker compose up -d --build`. Le dossier `donnees` garde configuration et réglages.
4. Mettre devant le serveur, qui n'écoute que sur `127.0.0.1:8787` et le réseau Docker, un proxy HTTPS (Nginx Proxy
   Manager, Caddy…) qui transmet `X-Forwarded-For` et `X-Forwarded-Proto`. Avec `CLIM_PROXY=1`, déjà dans
   `compose.yaml`, l'adresse du client est lue dans `X-Forwarded-For` quand la requête vient d'une adresse privée :
   les erreurs de mot de passe sont comptées par client, pas pour le proxy. Le flux `/api/events` demande lui-même
   à nginx de ne pas le garder en tampon et envoie un battement toutes les 25 secondes pour rester ouvert.
5. Donner une adresse au proxy, avec un certificat Let's Encrypt. Sans nom de domaine, [sslip.io](https://sslip.io)
   en fournit une à partir de l'adresse IP du VPS : `https://clim.203-0-113-10.sslip.io` mène à `203.0.113.10`.
6. Ouvrir cette adresse sur chaque appareil, se connecter, installer l'appli et activer les notifications push.

Pour mettre à jour : `git pull`, puis `docker compose up -d --build`. Le dossier `donnees` n'est pas touché.

Le même tunnel peut servir à d'autres applis de la maison : ajouter l'adresse de l'appareil à `AllowedIPs`, séparée par
une virgule, puis donner à chaque appli son adresse dans le proxy. Changer l'adresse d'une appli déjà installée demande
de la réinstaller et de réactiver ses notifications.

La recherche automatique de la clim ne traverse pas le tunnel : l'adresse notée dans `clim.config.json` est essayée en
premier, d'où l'adresse réservée. Ne faire tourner qu'un serveur à la fois pour une même clim.

## Scripts

| Commande               | Rôle                                                  |
| ---------------------- | ----------------------------------------------------- |
| `npm run dev`          | Appli en développement, avec la clim simulée          |
| `npm run build`        | Vérifie les types puis construit l'appli dans `dist/` |
| `npm run build:server` | Construit le serveur dans `dist-server/`              |
| `npm run demarrer`     | Construit tout, puis lance le serveur                 |
| `npm run preview`      | Sert la version construite de l'appli                 |
| `npm test`             | Tests unitaires (Vitest)                              |
| `npm run lint`         | Analyse statique (oxlint)                             |
| `npm run typecheck`    | TypeScript seul                                       |
| `npm run format`       | Met en forme avec Prettier                            |
| `npm run check`        | Mise en forme, lint, types et tests, comme en CI      |
| `npm run mot-de-passe` | Crée ou change le mot de passe de l'appli             |

## Architecture

```
src/
  domain/      Règles pures, sans React ni navigateur
    types.ts          Modes, ventilation, volets, ordres envoyés à la clim
    capabilities.ts   Ce que sait faire l'unité (plages de consigne, durées)
    profile.ts        Profil de chaque marque : modes, vitesses, plages, volets
    clim.ts           Effet de chaque ordre sur les réglages
    airflow.ts        Géométrie de la scène : glisser, caler, incliner le jet
    regulation.ts     Thermostat à hystérésis
    forecast.ts       Modèle thermique et prévision
    schedule.ts       Minuterie et programme hebdomadaire
    notify.ts         Textes et préférences des notifications
    push.ts           Message push échangé entre le serveur et l'appareil
  device/      Liaison avec la clim
    ClimDevice.ts     Interface que toute liaison respecte
    SimulatedClim.ts  Clim simulée
    mitsubishi.ts     Lecture et écriture des trames de l'unité
    daikin.ts         Daikin : réglages à envoyer, écarts avec l'unité, réglages faits ailleurs
    daikinClassic.ts  Daikin : protocole classique (/aircon/…)
    daikinDsiot.ts    Daikin : protocole dsiot (micrologiciel 2.8.0 et plus récent)
    clock.ts          Horloge réelle ou accélérée
  store/       État de l'appli
    controller.ts        AppController : programme, régulation, prévision, annonce des notifications
    RemoteController.ts  Même interface, branchée sur le serveur
    api.ts               Contrat commun et liste des actions exposées au réseau
    storage.ts           Enregistrement des réglages
    view.ts              Libellés et couleurs dérivés de l'état
  ui/          Composants (scène, panneaux, graphique de prévision) et table des routes
  screens/     Un fichier par écran
  services/    Abonnement push de l'appareil, détection de l'appareil
  worker/      Service worker : cache hors ligne, affichage des notifications push et de leurs actions
  lib/         Utilitaires sans dépendance
  styles/      Jetons de couleur et styles
server/
  main.ts       Assemblage : configuration, liaison, contrôleur, serveur HTTP
  api.ts        API JSON, flux d'événements (SSE) et fichiers de l'appli
  LocalClim.ts  Liaison locale avec l'unité
  smart.ts      Échange chiffré avec l'interface Wi-Fi
  detect.ts     Recherche de la clim et de sa marque sur le réseau
  AutoClim.ts   Clim en attente de détection, puis relais vers sa liaison
  push.ts       Abonnés aux notifications et envoi à chacun
  webPush.ts    Protocole Web Push : chiffrement du message et identification VAPID
  config.ts     Configuration, certificat HTTPS et état enregistrés sur disque
  auth.ts       Mot de passe : empreinte scrypt, session signée, limite d'essais, adresse du client derrière un proxy
  weather.ts    Température extérieure
  daikin/       Liaison locale avec une Daikin
    adapter.ts      Requêtes au module et reconnaissance de son protocole
    DaikinClim.ts   Relevés, ordres groupés, réglages faits ailleurs
    udp.ts          Recherche des unités sur le réseau
    messages.ts     Messages de la console
outils/        Recherche de l'unité sur le réseau, Mitsubishi ou Daikin, et choix du mot de passe
Dockerfile     Image du serveur (Node 22 Alpine)
compose.yaml   Déploiement sur un VPS, réglages dans donnees/
```

L'interface lit un instantané de l'état (`useApp()`) et appelle les actions du contrôleur (`useController()`).
`AppController` et `RemoteController` respectent le même contrat (`AppApi`) : l'interface ne sait pas si elle parle
au simulateur ou au serveur.

### API du serveur

| Route                           | Rôle                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/snapshot`             | Instantané de l'état                                                                   |
| `GET /api/events`               | Flux d'événements (SSE), un instantané à chaque changement                             |
| `POST /api/action`              | `{ "name": "...", "args": [...] }`, limité aux actions listées dans `src/store/api.ts` |
| `GET /api/push/key`             | Clé publique VAPID du serveur                                                          |
| `POST /api/push/subscription`   | Abonne un appareil : `{ "endpoint": "...", "keys": {...}, "device": "phone" }`         |
| `DELETE /api/push/subscription` | Désabonne un appareil : `{ "endpoint": "..." }`                                        |

## Régulation et prévision

- Chauffage : relance sous le seuil bas, arrêt au seuil haut. Rafraîchissement : l'inverse.
- L'unité reçoit le seuil d'arrêt comme consigne et module elle-même sa puissance.
- Une marche dure au moins 5 minutes, le compresseur se repose 3 minutes, le mode opposé attend 1 heure.
- Un arrêt à la main met la régulation en pause pendant 1 heure.
- Unité éteinte, l'appli relève la température chaque minute, en déduit la perte de la pièce (loi de
  refroidissement de Newton) et estime l'heure du prochain déclenchement.

## Options

L'interface Wi-Fi ne transmet pas les options de la télécommande. L'appli les reproduit donc elle-même, avec les
seuls réglages que l'unité accepte : consigne, ventilation et volets (`src/domain/options.ts`).

| Option     | Effet                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------- |
| Powerful   | Consigne poussée à la limite du mode et ventilation au maximum, jusqu'à la température voulue |
| Econo Cool | 2° de moins en chauffage, 2° de plus en froid, ventilation silencieuse                        |
| Mode nuit  | 1° de moins en chauffage, 1° de plus en froid, ventilation silencieuse                        |
| i-save     | Rappel d'un réglage favori (consigne, ventilation, volets), puis retour au réglage précédent  |

- La consigne affichée reste celle choisie : seul le réglage envoyé à l'unité change.
- Powerful s'arrête de lui-même quand la pièce atteint la consigne, au plus tard après une heure.
- Econo Cool et le mode nuit se cumulent, et décalent d'autant les seuils de la régulation automatique.
- Régler la ventilation à la main, ou changer un réglage à la télécommande, désactive ces options.
- Le serveur doit rester allumé pendant un Powerful : c'est lui qui rétablit le réglage normal. S'il s'arrête
  entre-temps, il le rétablit à son redémarrage.

## Protocole

L'interface Wi-Fi d'origine répond sur `http://<ip>/smart` à des requêtes XML chiffrées en AES-128-CBC. Le
protocole est repris du projet libre [pymitsubishi](https://github.com/pymitsubishi/pymitsubishi) ; les trames
produites par `src/device/mitsubishi.ts` sont vérifiées contre les siennes dans les tests.

Une Daikin répond selon son module : par des requêtes `GET` sur `http://<ip>/aircon/…`, avec des réponses
`clé=valeur` (protocole classique des BRP069 et de Faikin), ou en JSON sur `POST http://<ip>/dsiot/multireq` (modules
à micrologiciel 2.8.0 ou plus récent). Les deux protocoles sont décrits par le projet libre
[pydaikin](https://github.com/fredrike/pydaikin), qu'utilise Home Assistant. `src/device/daikinClassic.ts` et
`src/device/daikinDsiot.ts` les écrivent à nouveau ; les tests les vérifient face à un faux module Wi-Fi.

Les notifications suivent le standard Web Push, écrit avec le seul module `crypto` de Node : message chiffré en
`aes128gcm` (RFC 8291) et serveur identifié par un jeton VAPID (RFC 8292). Les tests relisent l'exemple de la
RFC 8291. La paire de clés VAPID est créée au premier lancement et conservée, avec les abonnés, dans
`clim.state.json`.

## Qualité

- Tests unitaires avec Vitest : règles métier, codec des trames, chiffrement, liaisons locales face à une fausse
  unité Mitsubishi et à un faux module Daikin, API HTTP, contrôleurs, notifications push face à un faux service de
  push.
- oxlint, TypeScript strict et Prettier.
- Intégration continue GitHub Actions : mise en forme, lint, types, tests et construction à chaque envoi.

## Limites

- Sans mot de passe, toute personne sur le réseau local peut piloter la clim. Ne pas exposer le serveur à Internet sans
  mot de passe ni HTTPS.
- Un seul mot de passe pour tous : il n'y a pas de compte par personne.
- Sur un VPS, la clim ne répond plus si la box, le tunnel WireGuard ou le VPS est coupé. La télécommande reste utilisable.
- Un réglage fait à la télécommande apparaît dans l'appli au relevé suivant.
- La régulation est désactivée au premier lancement du serveur.
- Le lien de l'interface Wi-Fi vers le cloud du constructeur reste actif.
- Une notification passe par le service de push du navigateur : son contenu est chiffré de bout en bout, mais le
  serveur et l'appareil doivent tous deux avoir accès à Internet.
- Serveur à la maison sans Tailscale : hors du réseau local, les boutons d'une notification ne le joignent pas, et une
  notification le signale. Avec un VPS, ou Tailscale actif sur le téléphone, ils fonctionnent partout.
- Daikin : consigne au degré près ; une consigne au demi-degré réglée ailleurs s'affiche arrondie.
- Daikin : seule l'oscillation se règle depuis l'appli, les volets ne prennent pas de position fixe.

## Avertissement

Projet personnel, sans lien avec Mitsubishi Electric ni Daikin. Les protocoles locaux ne sont pas documentés par les
constructeurs : à utiliser en connaissance de cause.
