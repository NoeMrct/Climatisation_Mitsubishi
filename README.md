# Climatisation Mitsubishi

Appli web installable (PWA) et serveur Node pour piloter une climatisation Mitsubishi Electric **MSZ-FT** depuis le
téléphone et le PC, en local : pas de compte cloud, pas de matériel à ajouter.

- **Avec le serveur**, l'appli pilote la vraie unité par son interface Wi-Fi intégrée et partage le même état entre
  tous les appareils du réseau.
- **Sans serveur**, elle tourne seule dans le navigateur avec une clim simulée : pratique pour développer et tester.
- **Daikin** : la même appli pilote aussi une Daikin récente, par le cloud officiel Daikin Onecta, et se règle sur ce
  que l'unité sait faire. Voir [Clim Daikin](#clim-daikin-cloud-onecta).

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

## Prérequis

- Node.js 22 ou plus récent.
- Pour la vraie clim : une unité dont l'interface Wi-Fi d'origine est connectée au réseau local (appairage WPS).
- Pour une Daikin : une unité visible dans l'appli Onecta et un compte développeur Daikin, gratuit.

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

| Clé       | Rôle                                                                              |
| --------- | --------------------------------------------------------------------------------- |
| `marque`  | `mitsubishi` (par défaut) ou `daikin`                                             |
| `clim`    | Adresse IP de l'unité sur le réseau local (Mitsubishi)                            |
| `port`    | Port du serveur (8787 par défaut)                                                 |
| `meteo`   | Latitude et longitude utilisées pour la température dehors                        |
| `https`   | Port, certificat et clé d'un accès HTTPS en plus (`null` : éteint), voir plus bas |
| `contact` | Adresse `https:` ou `mailto:` transmise aux services de push avec chaque envoi    |
| `daikin`  | Identifiants de l'API Daikin, voir [Clim Daikin](#clim-daikin-cloud-onecta)       |

`node outils/trouver-clim.mjs` cherche l'unité sur le réseau et affiche son adresse. Un bail DHCP fixe évite
qu'elle change.

Le serveur tourne sur une machine qui reste allumée. Il :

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
  iOS 16.4 au minimum.
- Toucher une prévision ouvre l'écran **Prévision** (courbe, « Démarrer maintenant », « Reporter d'1 h »,
  « Pas ce soir »). Avec Chrome ou Edge, sur PC et Android, les deux premiers choix sont aussi des boutons de la
  notification.
- Une prévision déjà annoncée n'est pas répétée avant deux fois le délai choisi, sauf si un cycle a tourné
  entre-temps.

Pour le HTTPS, [mkcert](https://github.com/FiloSottile/mkcert) crée un certificat reconnu sur le réseau local.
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

## Clim Daikin (cloud Onecta)

Une Daikin récente, pilotée par l'appli **Onecta**, n'offre pas d'accès local : le serveur passe par l'API cloud
officielle de Daikin. Elle est gratuite, demande un compte développeur et accepte 200 appels par 24 heures glissantes.

### Mise en route

1. Vérifier que la clim apparaît dans l'appli Onecta.
2. Sur [developer.cloud.daikineurope.com](https://developer.cloud.daikineurope.com), se connecter avec le **même compte
   que l'appli Onecta**, puis créer une application. Comme adresse de redirection (_Redirect URI_), donner
   `http://<ip-du-pc>:8787/api/daikin/retour`, avec l'adresse du PC du serveur (un bail DHCP fixe évite qu'elle change).
   Noter le _Client ID_ et le _Client Secret_.
3. Dans `clim.config.json` :

   ```json
   "marque": "daikin",
   "daikin": {
     "client": "Client ID",
     "secret": "Client Secret",
     "retour": "http://192.168.1.20:8787/api/daikin/retour",
     "unite": null
   }
   ```

   `unite` ne sert que s'il y a plusieurs unités sur le compte : nom affiché dans Onecta, ou identifiant.

4. Lancer `npm run demarrer`, puis ouvrir `http://localhost:8787/api/daikin/connexion` sur le PC du serveur. Se
   connecter chez Daikin et accepter : une page « Clim Daikin reliée » confirme la liaison. C'est à faire une seule
   fois, le serveur renouvelle ensuite ses jetons tout seul.

La console du serveur indique l'unité reliée, une autorisation à refaire ou un quota atteint. Avec un accès
[Tailscale](#accès-depuis-lextérieur-tailscale), l'adresse de redirection peut aussi être
`https://<pc>.<tailnet>.ts.net/api/daikin/retour`, pour autoriser depuis n'importe où.

### Fonctionnement

- Les ordres partent environ 2 secondes après le dernier geste, regroupés : seuls les réglages qui changent sont
  envoyés, à raison d'un appel par réglage.
- L'état est relevé toutes les 9 minutes environ, pour garder 40 appels par jour aux ordres. Le rythme ralentit quand
  les ordres entament cette réserve. Un relevé de confirmation suit chaque ordre, une minute plus tard.
- Un réglage fait à la télécommande ou dans Onecta apparaît dans l'appli au relevé suivant.
- L'appli se règle sur ce que l'unité annonce : modes, 3 à 5 vitesses, mode silencieux, plages de consigne et volets.
  Selon le modèle, le flux se règle par oscillation, par flux confort ou par positions fixes (glisser en hauteur).
- Powerful utilise celui de l'unité quand elle le propose. Econo Cool, i-save et le mode nuit sont reproduits par
  l'appli, comme sur la Mitsubishi.
- La température extérieure vient de l'unité, à défaut de la météo.
- Une unité dont le module Wi-Fi a perdu le cloud passe hors ligne ; les ordres attendent son retour.

## Accès depuis l'extérieur (Tailscale)

Pour piloter la clim en 4G sans rien ouvrir sur la box, [Tailscale](https://tailscale.com) relie ses propres appareils
par un réseau privé, gratuit pour un usage personnel. Valable pour les deux marques.

1. Installer Tailscale sur le PC du serveur et sur le téléphone, connectés au même compte.
2. Sur le PC : `tailscale serve --bg 8787`. Si Tailscale demande d'activer HTTPS, suivre le lien affiché.
   `tailscale serve status` donne l'adresse, du type `https://pc-salon.tailnet-1234.ts.net`.
3. Ouvrir cette adresse sur le téléphone, installer l'appli, puis activer les notifications push.

- Seuls les appareils du compte Tailscale joignent cette adresse : rien n'est exposé à Internet.
- Le certificat est reconnu partout : sur iPhone, ni mkcert ni profil à installer.
- La même adresse sert à la maison et dehors, tant que Tailscale reste actif sur le téléphone (VPN à la demande).
- Ne jamais rediriger le port 8787 depuis la box : le serveur n'a pas d'authentification.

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
    onecta.ts         Daikin : lecture de l'état Onecta, ordres à envoyer, réglages faits ailleurs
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
  push.ts       Abonnés aux notifications et envoi à chacun
  webPush.ts    Protocole Web Push : chiffrement du message et identification VAPID
  config.ts     Configuration, certificat HTTPS et état enregistrés sur disque
  weather.ts    Température extérieure
  daikin/       Liaison Daikin par le cloud Onecta
    auth.ts         Autorisation OAuth et jetons
    client.ts       API Onecta, quota et erreurs
    pace.ts         Rythme des relevés selon le quota
    DaikinClim.ts   Relevés, ordres groupés, réglages faits ailleurs
    routes.ts       Pages d'autorisation
    setup.ts        Assemblage et messages de la console
outils/        Recherche de l'unité sur le réseau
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
| `GET /api/daikin/connexion`     | Daikin : ouvre la page d'autorisation de Daikin                                        |
| `GET /api/daikin/retour`        | Daikin : adresse de redirection, termine l'autorisation                                |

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

Les notifications suivent le standard Web Push, écrit avec le seul module `crypto` de Node : message chiffré en
`aes128gcm` (RFC 8291) et serveur identifié par un jeton VAPID (RFC 8292). Les tests relisent l'exemple de la
RFC 8291. La paire de clés VAPID est créée au premier lancement et conservée, avec les abonnés, dans
`clim.state.json`.

## Qualité

- Tests unitaires avec Vitest : règles métier, codec des trames, chiffrement, liaison locale face à une fausse
  unité, API HTTP, contrôleurs, notifications push face à un faux service de push.
- oxlint, TypeScript strict et Prettier.
- Intégration continue GitHub Actions : mise en forme, lint, types, tests et construction à chaque envoi.

## Limites

- Le serveur n'a pas d'authentification : toute personne sur le réseau local peut piloter la clim. Ne pas
  l'exposer à Internet sans tunnel HTTPS ni contrôle d'accès.
- Un réglage fait à la télécommande apparaît dans l'appli au relevé suivant.
- La régulation est désactivée au premier lancement du serveur.
- Le lien de l'interface Wi-Fi vers le cloud du constructeur reste actif.
- Une notification passe par le service de push du navigateur : son contenu est chiffré de bout en bout, mais le
  PC du serveur et l'appareil doivent tous deux avoir accès à Internet.
- Hors du réseau local, les boutons d'une notification ne joignent pas le serveur : une notification le signale.
  Avec Tailscale actif sur le téléphone, ils fonctionnent partout.
- Daikin : l'appli voit un réglage fait ailleurs avec jusqu'à une dizaine de minutes de retard, et la régulation suit
  la température au même rythme.
- Daikin : les 200 appels par jour valent pour le compte Daikin, partagés avec toute autre intégration branchée dessus.
- Daikin : consigne au degré près ; une consigne au demi-degré réglée ailleurs s'affiche arrondie.
- Daikin : les jetons d'accès (`clim.state.json`) et le secret (`clim.config.json`) restent sur le PC, hors de git.

## Avertissement

Projet personnel, sans lien avec Mitsubishi Electric ni Daikin. Le protocole local Mitsubishi n'est pas documenté par
le constructeur : à utiliser en connaissance de cause. L'API Onecta est celle que Daikin publie pour les développeurs.
