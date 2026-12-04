# Modules du simulateur réseau : le format

Ce document fixe le format d'un module du laboratoire, `content/reseau/labo/NN-<id>.yml`.
L'interface (`theme/sim/ui.js`) lit ce format, le moteur (`theme/sim/engine.js`, API dans
`ENGINE.md`) décide de tout ce qui touche au réseau, et `tools/check_labo.mjs` contrôle chaque
exercice avant publication. Le programme des quinze modules est dans
`.cache/sysbank/reseau-labo-programme.md`.

Règle pédagogique, tenue par `check_labo` : quand l'apprenant se trompe, l'interface désigne
**où** (champ, octet, bit, nœud, interface, lien, règle, couche, étape du trajet) et **quel
type** d'erreur, puis trois indices gradués révélés un par un. Elle ne montre jamais la
réponse et n'a pas de bouton « solution ».

## 1. Le module

```yaml
id: binaire-ipv4            # minuscules, chiffres, tirets ; le fichier est NN-<id>.yml
numero: 1                   # rang affiché sur la carte des modules
titre: "Le binaire et l'adresse IPv4"
resume: "Une phrase : ce que le module apprend."
exercices: [...]            # liste ordonnée, au moins un
```

`build.py` n'exige que `id`, `titre` et `exercices`. Le reste est contrôlé par
`make check-labo`.

## 2. Ce que tout exercice contient

| Champ | Obligatoire | Sens |
|---|---|---|
| `id` | oui | unique dans le module, minuscules et tirets |
| `titre` | oui | titre court |
| `type` | oui | `calcul`, `vlsm`, `ordre`, `topologie`, `cloud` ou `panne` (sections 3 à 8) |
| `concept` | non | le rappel de cours affiché avant la consigne, en paragraphes (texte YAML `>-` ou `\|`) |
| `consigne` | oui | ce que l'apprenant doit faire, en une ou deux phrases |
| `indices` | selon le type | trois indices gradués : une liste de trois phrases, ou un dictionnaire `CODE: [trois phrases]` ; la clé `'*'` sert pour tout code sans entrée |
| `oracle` | non | `true` si l'exercice est rejoué dans de vrais namespaces par `tools/oracle_netns.py` |
| `types_erreur` | non | les types du catalogue du programme que l'exercice exerce (`calcul-bits`, `route-manquante-retour`…), pour la relecture |
| `solution` | oui | la réponse de référence ; **jamais publiée** (section 9) |
| `erreurs_typiques` | conseillé | les fautes que l'exercice doit savoir désigner, chacune avec le code de diagnostic attendu (section 10) |

Les indices suivent la règle du moteur (ENGINE.md §9) : le premier oriente (quelle couche,
quel outil), le deuxième situe (quel mécanisme), le troisième pose la question qui mène à la
correction. **Aucun indice ne contient une valeur de la solution** : ni adresse, ni masque,
ni port, ni nombre, ni l'ordre attendu. Seul un emplacement peut porter un numéro (« l'octet
4 », « r2 », « règle 2 »). Quand le module ne donne pas d'indices pour un code, l'interface
montre ceux du moteur (`diagnostic.indices`).

Pour choisir les indices, l'interface cherche dans l'ordre : `indices` du champ (sous-type
puis code puis `'*'`), `indices` de l'exercice (même ordre), puis le moteur.

## 3. `calcul` : calculs d'adresses, conversions, classements, prédictions

L'apprenant remplit des champs. Chaque champ est vérifié séparément et le champ faux est
désigné, avec l'octet ou les bits fautifs quand c'est un calcul binaire.

```yaml
- id: reseau-diffusion
  titre: "Réseau et diffusion"
  type: calcul
  concept: >-
    Le masque sépare la partie réseau (bits à 1) de la partie hôte (bits à 0)…
  consigne: "Pour 10.1.0.77/26, donne l'adresse de réseau, la diffusion, la première et la dernière adresse utilisables."
  visuel:                                   # grilles de bits affichées (facultatif)
    - {adresse: "10.1.0.77", prefixe: 26, libelle: "10.1.0.77/26"}
  champs:
    - {id: reseau, libelle: "Adresse de réseau", question: reseau, entree: {adresse: "10.1.0.77/26"}}
    - {id: diffusion, libelle: "Diffusion", question: broadcast, entree: {adresse: "10.1.0.77/26"}}
  indices:
    CALC_RESEAU: ["…", "…", "…"]
  solution: {reseau: "10.1.0.64", diffusion: "10.1.0.127"}
  erreurs_typiques:
    - {nom: "adresse recopiée", reponse: {reseau: "10.1.0.77"}, code: CALC_RESEAU, champ: reseau}
```

Un champ : `id`, `libelle`, `question`, `entree`, et facultativement `saisie`, `choix`,
`aide` (texte d'exemple dans la case vide), `depart` (valeur initiale), `code`, `indices`,
`cle` (clé de la solution si elle diffère de `id`).

| `question` | Vérité | `entree` | Réponse attendue |
|---|---|---|---|
| `reseau`, `broadcast`, `premiere`, `derniere`, `masque`, `wildcard`, `nb_hotes` | `NetSim.goals.calc` | `adresse` en CIDR | adresse pointée, ou nombre |
| `prefixe` | idem | `masque` | nombre, `/` facultatif |
| `binaire` | idem | `adresse`, avec ou sans préfixe | 32 bits, points facultatifs |
| `categorie` | idem (`NetSim.ip.classify`, ou `classify6` pour une adresse IPv6) | `adresse` | une catégorie du moteur (IPv4 : `privee`, `publique`, `bouclage`, `lien-local`, `partagee-cgnat`, `documentation`, `multicast`, `non-specifiee`, `diffusion-limitee`, `reservee` ; IPv6 : `lien-local`, `unique-locale`, `globale`, `multicast`, `bouclage`, `non-specifiee`, `documentation`, `ipv4-mappee`, `nat64`, `reservee`) |
| `appartenance` | idem | `reseau` (CIDR), `adresse` | `oui` ou `non` |
| `chevauchement` | idem | `a`, `b` (CIDR, IPv4 ou IPv6) | `oui` ou `non` |
| `ipv6` | idem | `adresse` | forme RFC 5952 |
| `octet-binaire` | `NetSim.ip.toBinary` | `valeur` (0 à 255) | 8 bits |
| `octet-decimal` | `NetSim.ip.fromBinary` | `bits` (8 caractères) | nombre de 0 à 255 |
| `route-get` | `net.routeGet` sur la `topologie` de l'exercice | `noeud`, `destination`, `attribut` (`dev`, `via` ou `src`), `options` | la valeur de l'attribut, ou `erreur` |
| `ttl-recu` | `net.ping` sur la `topologie` | `de`, `vers`, `options` | le TTL de la réponse, ou `aucune` |
| `trace-champ` | trace d'une opération sur la `topologie` | `operation` (section 6.3), `lien`, `de`, `sens`, `couche` (`Ethernet`, `IPv4`, `TCP`…), `champ` (`src`, `dst`, `ttl`…), `profondeur`, `occurrence` | la valeur du champ dans le paquet émis sur ce lien |
| `libre` (défaut) | empreinte de la solution | — | texte comparé sans casse ni espaces autour ; un nombre groupé à la française (« 16 777 216 ») perd ses espaces |

Les questions qui lisent la `topologie` (`route-get`, `ttl-recu`, `trace-champ`) sont évaluées
chacune sur un réseau neuf : deux questions sur la même opération voient le même port source
éphémère et les mêmes caches.

`saisie` choisit le contrôle : `texte` (défaut), `adresse` (texte et grille de 32 bits liée,
utile pour un masque), `bits8` et `bits32` (grille de bits cliquable), `nombre`, `choix` (liste
`choix: [{valeur, libelle}]` ; pour `categorie`, la liste des catégories du moteur est fournie
d'office), `ouinon`.

`visuel` affiche des grilles de bits en lecture seule. Il se place sur l'exercice (au-dessus
des champs) ou sur un champ (au-dessus de sa saisie). C'est une liste de figures :

| Figure | Ce qu'elle montre |
|---|---|
| `{adresse, prefixe, libelle}` | l'adresse sur 32 bits, partie réseau et partie hôte colorées, coupure tracée ; dessous, la ligne du masque `/prefixe` (ses bits seulement, valeur décimale masquée) pour voir le ET logique. `masque: false` retire cette ligne. |
| `{bits: "10101100", libelle}` | des bits bruts (8 ou 32), valeur décimale remplacée par « ? » |
| `{octet: 202, libelle}` | les 8 bits d'un octet, valeur décimale remplacée par « ? » |
| `{paire: ["10.1.0.10/26", "10.1.0.70/26"]}` | deux adresses l'une sous l'autre ; au troisième indice, la zone réseau comparée est encadrée (jamais les bits qui diffèrent : ce serait le verdict) |

`decimal: true` sur `{bits}` ou `{octet}` réaffiche la valeur décimale, seulement quand elle
n'est pas la réponse. Ne mets jamais dans `visuel` la valeur que l'apprenant doit trouver :
`make check-labo` calcule tout ce que chaque figure affiche (bits, octets, décimales, masque) et
refuse le module si l'une de ces valeurs est une réponse attendue.

Les questions `route-get`, `ttl-recu`, `trace-champ` et `libre` n'ont pas d'indices dans le
moteur : le champ ou l'exercice doit fournir les siens. Une question `libre` sert quand la
vérité n'est pas calculable (type d'enregistrement DNS, code HTTP, couche d'un outil) ; elle
peut porter un `code` du catalogue du moteur (`DNS_NODATA`, `HTTP_STATUT`…) pour nommer le type
d'erreur.

Sous-types reconnus par l'interface, utilisables comme clés d'`indices` :
`adresse-reseau-ou-diffusion` (l'apprenant a donné l'adresse de réseau comme première adresse,
ou la diffusion comme dernière), `masque-incoherent` (masque non contigu ou mauvais nombre de
bits), `calcul-bits`.

## 4. `vlsm` : découper un bloc

```yaml
- id: vlsm-22
  type: vlsm
  consigne: "Découpe 10.1.0.0/22 pour servir les besoins, du plus grand au plus petit."
  base: "10.1.0.0/22"
  besoins: [{nom: siege, hotes: 200}, {nom: agence, hotes: 100}, {nom: lien1, hotes: 2}]
  champs:
    - {id: siege, libelle: "Siège (200 hôtes)"}
    - {id: agence, libelle: "Agence (100 hôtes)"}
    - {id: lien1, libelle: "Lien 1 (2 hôtes)"}
  solution: {siege: "10.1.0.0/24", agence: "10.1.1.0/25", lien1: "10.1.1.128/30"}
```

Un champ par besoin, son `id` égal au `nom` du besoin. Le moteur (`NetSim.ip.checkVlsm`)
rend les codes `VLSM_*` ; l'interface dessine le bloc comme une règle graduée où chaque
sous-réseau proposé prend sa place, recouvrements en rouge.

## 5. `ordre` : couches, encapsulation, poignées de main, séquences

```yaml
- id: empiler
  type: ordre
  consigne: "Range les en-têtes de l'extérieur (en haut) vers l'intérieur."
  elements:                         # affichés dans cet ordre au départ : mélange-les
    - {id: tcp, libelle: "TCP", detail: "ports 49152 → 80"}
    - {id: eth, libelle: "Ethernet", detail: "MAC source et destination"}
    - {id: http, libelle: "HTTP", detail: "GET /"}
    - {id: ip, libelle: "IPv4", detail: "10.1.0.10 → 10.2.0.10"}
  rendu: pile                       # pile (boîtes imbriquées) ou liste (défaut)
  code: ORDRE_FAUX                  # facultatif
  indices: ["…", "…", "…"]          # obligatoires
  solution: [eth, ip, tcp, http]
  preuve_moteur:                    # facultatif : check_labo compare la solution au moteur
    topologie: {...}
    operation: {op: tcp, de: a1, vers: b1, port: 80}
    protos: {eth: Ethernet, ip: IPv4, tcp: TCP}
```

L'apprenant réordonne par glisser-déposer ou au clavier (flèches haut et bas sur l'élément
saisi). Chaque position est vérifiée par empreinte ; les éléments mal placés sont désignés,
jamais leur bonne place. `preuve_moteur` fait vérifier par `check_labo` que l'ordre de la
solution est celui des couches du premier paquet émis par l'opération (les éléments sans
correspondance dans `protos` sont ignorés).

## 6. `topologie` : configurer un réseau et envoyer des paquets

### 6.1 L'exercice

```yaml
- id: le-retour
  titre: "Le retour"
  type: topologie
  oracle: true
  consigne: "a1 ne joint pas b1. Corrige la table de r2 pour que la réponse revienne."
  topologie:                         # schéma de ENGINE.md §3, avec x, y pour le dessin
    nodes:
      - {id: a1, x: 60, y: 120, interfaces: [{name: eth0, addresses: ["10.1.0.10/24"]}], routes: ["default via 10.1.0.1"]}
      - {id: r1, type: router, x: 220, y: 120,
         interfaces: [{name: eth0, addresses: ["10.1.0.1/24"]}, {name: eth1, addresses: ["10.0.12.1/30"]}],
         routes: ["10.2.0.0/24 via 10.0.12.2"]}
      - {id: r2, type: router, x: 380, y: 120,
         interfaces: [{name: eth0, addresses: ["10.0.12.2/30"]}, {name: eth1, addresses: ["10.2.0.1/24"]}]}
      - {id: b1, type: server, icone: web, x: 540, y: 120,
         interfaces: [{name: eth0, addresses: ["10.2.0.10/24"]}], routes: ["default via 10.2.0.1"],
         services: [{type: http, port: 80}]}
    links:
      - {a: "a1:eth0", b: "r1:eth0"}
      - {a: "r1:eth1", b: "r2:eth0"}
      - {a: "r2:eth1", b: "b1:eth0"}
  modifiable:
    - {noeud: r2, champs: [routes]}
  objectifs:
    - {id: ping, libelle: "a1 joint b1 (ping)", type: ping, de: a1, vers: b1}
    - {id: web, libelle: "a1 ouvre une connexion TCP vers b1:80", type: tcp, de: a1, vers: b1, port: 80}
  envois:                            # boutons « Envoyer » supplémentaires (facultatif)
    - {libelle: "traceroute a1 → b1", op: traceroute, de: a1, vers: b1}
  solution:
    modifications: {r2: {routes: ["default via 10.0.12.1"]}}
  erreurs_typiques:
    - {nom: "passerelle hors du lien", modifications: {r2: {routes: ["default via 10.1.0.1"]}},
       code: PASSERELLE_HORS_SOUS_RESEAU, noeud: r2}
```

Cet exemple est contrôlé par `check_labo` (il figure dans `tools/check_labo.mjs` comme
exemple de référence) : l'état de départ échoue avec `PAS_DE_ROUTE_RETOUR` sur `r2`, sens
retour ; la solution réussit ; l'erreur typique désigne la route refusée de `r2` (le noyau
refuse une passerelle hors du lien, et le moteur remonte cette route refusée au lieu du
symptôme plus loin sur le trajet, ENGINE.md §10.2).

### 6.2 Dessin

Chaque nœud a `x` et `y` (le dessin s'adapte à la boîte englobante ; prévoir environ 160
d'écart entre deux nœuds voisins). L'icône vient de `type` (`host`, `server`, `router`,
`firewall`, `switch`) ou du champ d'affichage `icone`, que le moteur ignore : `hote`,
`serveur`, `routeur`, `commutateur`, `pare-feu`, `dns`, `web`, `repartiteur`, `nat`,
`internet`, `vpn`, `vpc`. `label` remplace l'identifiant à l'écran. Chaque bout de lien porte
le nom de l'interface et ses adresses.

### 6.3 Ce que l'apprenant modifie

`modifiable` liste, nœud par nœud, les chemins modifiables dans ce nœud. Seuls ces champs
apparaissent dans le panneau d'édition ; le reste du nœud est montré en lecture seule.

| Chemin | Éditeur |
|---|---|
| `routes` | liste de routes au format `ip route` |
| `interfaces.eth0.addresses` | liste d'adresses CIDR |
| `ipForward` | case à cocher |
| `firewall` | règles iptables, une par ligne, **réordonnables** (glisser ou flèches) |
| `services.0.bind`, `services.0.port` | texte ou nombre |
| `dns.nameservers`, `dns.search` | liste |
| `services.0.zones.0` | zone DNS au format BIND (texte multiligne) |
| `interfaces.wg0.peers.0.allowedIPs`, `interfaces.wg0.peers.0.endpoint` | liste, texte |
| `interfaces.wg0.peers.0.publicKey` | texte |

Dans un chemin, un segment appliqué à une liste désigne l'élément dont `name` ou `id` vaut ce
segment, sinon un indice numérique. Une clé qui contient des points s'écrit entre crochets :
`services.0.tls.sni[www.exemple.fr]`. Une saisie d'une ligne perd ses espaces de tête et de
fin avant d'être donnée au moteur, comme un argument séparé par le shell. Un champ peut s'écrire en entier :
`{chemin: firewall, libelle: "Règles de gw", type: regles}` ; `type` vaut `liste`, `regles`,
`table` (liste d'objets, colonnes `colonnes: [proto, ports, source]`), `texte`, `zone`,
`nombre` ou `booleen`, et se devine d'après la valeur de départ. Un champ absent de la
topologie de départ (une table de routage vide) doit avoir un `type`, sauf `routes`,
`firewall`, `ipForward` et les listes d'adresses, reconnus d'office.

Le lint du moteur (`NetSim.lint`) tourne à chaque frappe : une erreur localisée sur un champ
modifiable souligne ce champ, ou la ligne précise d'une liste (`routes[1]`, `règle 2`).

### 6.4 Objectifs et envois

`objectifs` reprend les types de `NetSim.goals.check` (ENGINE.md §10.2) — `ping`, `tcp`,
`udp`, `source`, `chemin`, `route` (avec `via: null` pour exiger une route directe),
`route_compte` (nombre de routes statiques), `regle` (forme des règles de pare-feu, par
motif), `dns`, `http`, `lint` (avec `codes` pour refuser aussi un avertissement) — avec en plus `id` et `libelle`
(la phrase affichée à côté de la coche verte ou de la croix rouge). « Tester » les vérifie
tous, dans l'ordre, sur le même réseau, puis anime le trajet du premier objectif en échec
(ou du dernier si tout passe). Chaque objectif peut être rejoué seul.

`envois` ajoute des boutons qui lancent une opération et l'animent sans rien vérifier :
`{libelle, op, …}` avec `op` parmi `ping`, `traceroute`, `tcp`, `udp` (champs `de`, `vers`,
`port`, `options`), `http` (`de`, `url`), `dig` (`de`, `nom`, `rtype`, `options`), `resolve`,
`send` (`de`, `paquet`).

## 7. `cloud` : VPC, groupes de sécurité, ACL, passerelles

```yaml
- id: sous-reseau-public
  type: cloud
  consigne: "L'instance web a une adresse publique mais reste injoignable : corrige la table du sous-réseau."
  modele: {vpcs: [...], igws: [...], subnets: [...], routeTables: [...], nacls: [...],
           securityGroups: [...], instances: [...], natGateways: [...]}    # ENGINE.md §11
  modifiable:
    - {objet: rt-pub, champs: [{chemin: routes, type: table, colonnes: [destination, target]}]}
  objectifs:
    - {id: https, libelle: "Internet joint web en HTTPS", type: cloud, flux: {from: internet, to: web, proto: tcp, port: 443}, attendu: true}
  solution:
    modifications: {rt-pub: {routes: [{destination: "10.0.0.0/16", target: local}, {destination: "0.0.0.0/0", target: igw-1}]}}
```

`objet` désigne une ressource du modèle par son `id`, dans n'importe quelle collection. Le
dessin place le VPC en cadre, les sous-réseaux dedans, les instances et passerelles dans leur
sous-réseau, Internet au-dessus ; l'animation suit les `etapes` de `NetSim.cloud.evaluate`.

## 8. `panne` : scénario de production à diagnostiquer

Même forme que `topologie`, avec en plus :

```yaml
  outils: [ping, traceroute, route, tcp, dig, getent, curl, routes, conntrack, compteurs, arp]
  diagnostic:
    noeuds: [a1, r1, r2, b1]          # parmi quels nœuds choisir
    causes:
      - {id: route-retour, libelle: "Une route retour manque"}
      - {id: pare-feu, libelle: "Une règle de pare-feu jette le trafic"}
  solution:
    diagnostic: {noeud: r2, cause: route-retour}
    modifications: {r2: {routes: ["default via 10.0.12.1"]}}
```

L'apprenant lance des outils (chaque usage est compté et affiché comme dans un terminal, par
`NetSim.render`), pose un diagnostic (nœud et cause), puis corrige. Tant que le diagnostic
n'est pas juste, « Tester » coche les objectifs mais ne colore pas le point de panne : ce
serait donner la réponse. Un diagnostic faux reçoit un indice sur l'endroit où regarder. Les
`indices` de l'exercice sont obligatoires.

## 9. La solution ne quitte jamais le dépôt

Le calcul des empreintes vit dans `theme/sim/core.js`, commun à tous les simulateurs (section
12) ; `ui.js` le reprend tel quel sous `core.canon`, `core.empreinte`, `core.feuilles`,
`core.empreintes` et `core.publier`.

`build.py` (`public_labo`) retire `solution`, `erreurs_typiques` et `preuve_moteur` de chaque exercice avant
d'écrire la page, et les remplace par `empreintes` : pour chaque feuille de la solution hors
du sous-arbre `modifications`, l'empreinte FNV-1a de `module/exercice/clé=valeur` (valeur en
minuscules, sans espaces autour). L'interface compare l'empreinte de la réponse de
l'apprenant, sans connaître la réponse. Les modifications de topologie ne sont jamais
comparées à une solution : le moteur vérifie les objectifs. `check_labo` contrôle que la page
construite ne contient ni `solution` ni `erreurs_typiques`.

## 10. Erreurs typiques

Chaque erreur typique se superpose à la solution (seul ce qu'elle change devient faux) et
indique ce que l'interface doit dire :

| Type d'exercice | Champs de l'erreur typique |
|---|---|
| `calcul`, `vlsm` | `reponse: {champ: valeur}`, `code`, `champ` (attendu), `sous_type` (facultatif) |
| `ordre` | `reponse: [ordre complet]`, `code` (défaut `ORDRE_FAUX`), `positions` (indices faux attendus, facultatif) |
| `topologie`, `cloud`, `panne` | `modifications: {cible: {chemin: valeur}}`, `code`, `noeud` (facultatif), `objectif` (facultatif) |

## 11. Contrôle : `make check-labo`

`node tools/check_labo.mjs` (cible `make check-labo`) charge chaque module et, pour chaque
exercice, vérifie : la forme ; que l'état de départ échoue avec un diagnostic localisé (champ,
nœud ou position) ; que la solution réussit, évaluée exactement comme dans le navigateur, à
partir des données publiées (empreintes) ; qu'aucun indice (du module, ou du moteur pour les
erreurs typiques) ne contient une valeur de la solution ; que chaque erreur typique produit
le code attendu à l'endroit attendu ; qu'aucune figure `visuel` n'affiche une réponse ; que
`preuve_moteur` confirme l'ordre ; et que `docs/reseau/labo.html` et `dist/sysbank.html`,
s'ils existent, ne contiennent aucune clé secrète (`solution`, `erreurs_typiques`,
`preuve_moteur`). Le programme liste tous les défauts, puis sort avec le code 1
s'il en a trouvé au moins un.

```sh
node tools/check_labo.mjs --dossier brouillon/ --verbeux
```

- `--dossier brouillon/` : lit les modules de ce dossier au lieu de `content/reseau/labo/`,
  pour essayer un module avant de le poser à sa place ;
- `--domaine reseau` : le domaine dont on lit `content/<domaine>/labo/` (`reseau` par défaut) ;
- `--moteur m` : le simulateur à utiliser ; par défaut `labo_moteur` du `domaine.yml`, sinon
  le moteur qui porte le nom du domaine (`reseau`, `linux`), sinon `reseau` ;
- `--site chemin` : le dossier qui contient le `docs/` et le `dist/` construits à contrôler
  (la racine du dépôt par défaut) ;
- `--verbeux` : affiche, pour chaque erreur typique, le diagnostic obtenu (code, nœud, champ).

## 12. Autres moteurs (Linux…)

Le site peut porter plusieurs simulateurs : un par domaine, choisi par `labo_moteur` dans
`content/<domaine>/domaine.yml` (`reseau` ou `linux` ; liste dans `LABO_MOTEURS` de
`build.py`). Le simulateur réseau reste dans `theme/sim/` ; un autre moteur a son dossier,
`theme/sim/<moteur>/`, avec les mêmes trois fichiers `engine.js`, `ui.js` et `sim.css`. Ce
qui suit est le contrat entre `build.py`, `tools/check_labo.mjs` et un tel moteur. Le format
des exercices Linux lui-même est dans `theme/sim/linux/MODULES.md`, l'API du moteur dans
`theme/sim/linux/ENGINE.md`.

### 12.1 Ce que fait `build.py`

- Seule la page `labo` d'un domaine charge un simulateur, et seulement celui de son
  `labo_moteur`. Les autres pages (chapitres, chaînes, questions) n'en chargent aucun : aucune
  ne s'en sert. Un domaine sans module de labo n'a pas de page `labo`.
- Fichiers copiés dans `docs/assets/` : `sim/core.js` (noyau commun), puis `sim/engine.js`,
  `sim/ui.js`, `sim/sim.css` pour le réseau et `sim/linux/engine.js`, `sim/linux/ui.js`,
  `sim/linux/sim.css` pour Linux, seulement pour les moteurs qu'un domaine actif utilise.
  Ordre de chargement dans la page : `core.js`, `engine.js`, `ui.js`, en scripts classiques
  (en `type="module"` si `engine.js` ou `ui.js` commence une ligne par `import` ou `export`).
- Tant que `engine.js` ou `ui.js` du moteur manque, la page `labo` n'en charge aucun et
  affiche « Le moteur du simulateur n'est pas encore installé » avec la liste des modules.
- Titre de la page et libellé de la sous-navigation : `labo_libelle` du domaine (défaut
  « Simulateur réseau » ou « Simulateur Linux ») ; chapeau : `labo_chapeau` (défaut propre au
  moteur).
- La page unique `dist/sysbank.html` embarque `core.js` une fois, puis chaque moteur utilisé
  une fois (son `sim.css`, son `engine.js`, son `ui.js`), dans l'ordre de `LABO_MOTEURS`.

### 12.2 Ce que la page donne à l'interface

| Moteur | Données (JSON publié, sans solution) | Conteneur | Route dans l'adresse |
|---|---|---|---|
| `reseau` | `<script id="labo-data">` | `<div id="labo-root">` | `#/m/<module>/<exercice>` |
| autre (`linux`) | `<script id="labo-linux-data">` | `<div id="labo-linux-root">` | `#/linux/<module>/<exercice>` |

Le script de données et le conteneur portent aussi `data-labo-moteur="<moteur>"`, et le
conteneur `data-labo-route` (`/m/`, `/linux/`). Dans la page unique, `theme/app.js` lit cet
attribut : une adresse `#/linux/…` garde affichée la section du labo Linux, `#/m/…` celle du
labo réseau.

### 12.3 Ce que l'interface d'un autre moteur doit respecter

Les deux simulateurs cohabitent dans `dist/sysbank.html`, dans le même document. Pour qu'ils
ne se gênent pas :

- **Aucune déclaration au niveau global.** `engine.js` et `ui.js` s'enveloppent dans une
  fonction (forme UMD, comme `theme/sim/engine.js`) : un `const` ou un `function` de premier
  niveau entrerait en collision avec ceux de l'autre simulateur dans la page unique.
- **Globals réservés.** Réseau : `NetSim`, `SysbankLabo` ; commun : `SysbankCore`. Linux :
  `LinuxSim` pour le moteur, `SysbankLaboLinux` pour l'interface.
- **Éléments.** L'interface Linux ne lit que `#labo-linux-data` et ne dessine que dans
  `#labo-linux-root` ; elle ne touche jamais `#labo-root` ni `#labo-data`. Les identifiants
  qu'elle crée dans la page commencent par `lx-` (le réseau utilise `lb-`).
- **Routes.** L'interface Linux n'écoute que les adresses `#/linux/…` : à un `hashchange` vers
  une autre adresse, elle ne fait rien (en particulier, pas de `history.replaceState`).
  L'interface réseau, elle, redessine sa carte quand l'adresse n'est pas une des siennes ;
  c'est sans effet visible dans la page unique, où sa section est alors cachée.
- **Styles.** Les règles de `theme/sim/linux/sim.css` portent sur des classes préfixées
  `lx-` (ou sont limitées à `#labo-linux-root`), animations `@keyframes lx-…` comprises. Le
  réseau utilise `lb-`.
- **Stockage.** Progression sous la clé `localStorage` `sysbank:labo-linux:v1` (le réseau :
  `sysbank:labo:v1`).

### 12.4 Le noyau commun `theme/sim/core.js`

`build.py` calcule les empreintes une seule fois, pour tous les domaines (`labo_canon`,
`labo_empreinte`, `labo_feuilles`, `public_labo`). Toute interface qui vérifie une réponse
par empreinte doit donc faire exactement le même calcul. Plutôt que de recopier ce calcul
dans chaque `ui.js` (deux copies finissent par diverger), il est extrait dans
`theme/sim/core.js`, qui expose `SysbankCore` dans un navigateur et `module.exports` sous
Node : `CLES_SECRETES`, `canon`, `empreinte`, `feuilles`, `empreintes`, `publier`.

- `theme/sim/ui.js` (réseau) le reçoit au chargement (`window.SysbankCore`, ou
  `require('./core.js')` sous Node) et le réexpose sous `core.*` : son comportement est
  inchangé (vérifié : mêmes sorties qu'avant l'extraction, 224 tests verts, `check-labo`
  sans défaut).
- `theme/sim/linux/ui.js` fait de même (`window.SysbankCore`, ou `require('../core.js')`)
  et exporte sous Node `{ core, LinuxSim }`, où `core.canon` et `core.empreinte` sont ceux de
  `core.js`. `check_labo --domaine linux` le vérifie.
- Qui modifie `core.js` modifie aussi les fonctions miroirs de `build.py`, et inversement ;
  `check_labo` compare les deux pour chaque exercice (parité des empreintes).

### 12.5 Le contrat du moteur Linux, tel que `check_labo` s'en sert

`theme/sim/linux/engine.js` expose `LinuxSim` (navigateur) ou `module.exports` (Node), avec
au moins :

- `LinuxSim.exercise.evaluate(exercice, reponse, contexte)` : évalue un exercice entier,
  comme `NetSim.exercise.evaluate`. `exercice` est l'exercice **publié** (sans `solution`,
  avec `empreintes`) ; `reponse` est ce que l'apprenant a produit, dans la forme que
  `theme/sim/linux/MODULES.md` fixe pour chaque type, `null` pour l'état de départ ;
  `contexte = { moduleId, core }`, où `core` est `SysbankCore`, pour comparer une réponse
  libre à son empreinte. Résultat : `{ ok, objectifs: [{ id, ok, constat, diagnostic }],
  lint, diagnostic? }`. Le diagnostic principal est `diagnostic`, sinon celui du premier
  objectif en échec. Un diagnostic a la forme `{ code, ou, constat, indices }` : `code`, le
  type d'erreur ; `ou`, l'endroit, un dictionnaire non vide (`{ chemin, composant }`,
  `{ bit }`, `{ pid, fd }`, `{ unite, directive }`, `{ cgroup }`, `{ etape }`…) ; `indices`,
  trois phrases graduées, sans la valeur attendue.
- `LinuxSim.lint(etat)` : incohérences d'un état repérées sans rien exécuter, liste de
  diagnostics avec `gravite` (`erreur` ou `avertissement`), comme `NetSim.lint`.
- facultatif : `LinuxSim.exercise.verifierModule(module)` : défauts de forme propres aux types
  d'exercices Linux (liste de textes) ; `check_labo` les ajoute aux siens.

Une erreur typique Linux s'écrit `{ nom, reponse, code, ou?, objectif? }` : `reponse` a la
forme d'une réponse d'apprenant, `ou` est un sous-ensemble attendu du `ou` du diagnostic.

### 12.6 Ce que contrôle `check_labo --domaine linux`

Sans `theme/sim/linux/engine.js`, ou si `LinuxSim.exercise.evaluate` ou `LinuxSim.lint`
manque, le programme le dit et sort avec le code 2. Sinon, pour chaque module de
`content/linux/labo/` : forme minimale (id, titre, type, consigne, indices par trois,
`code` et `reponse` de chaque erreur typique), plus `LinuxSim.exercise.verifierModule` et
`core.verifierModule` de l'interface s'ils existent ; nom du fichier ; aucune clé secrète
publiée ; parité des empreintes ; l'état de départ (`reponse: null`) échoue avec un
diagnostic qui a un `code` et un `ou` ; la solution réussit, sans erreur de lint ; chaque
erreur typique donne son `code`, son `ou` et son `objectif` ; aucun indice (du module, du
départ, des erreurs typiques) ne contient une valeur de la solution : ses feuilles, et dans
`solution.modifications` les nombres de deux chiffres ou plus et les modes (`750`, `u+x`,
`rwxr-x---`). Un chemin ou un nom d'unité n'est pas compté comme secret : c'est souvent
l'endroit désigné. Enfin, `docs/linux/labo.html` et `dist/sysbank.html` ne contiennent aucune
clé secrète. Si `theme/sim/linux/ui.js` manque, c'est un défaut (code de sortie 1), mais les
modules sont tout de même contrôlés avec le moteur.

Ce contrôle est une première version, écrite avant le moteur. L'auteur du moteur Linux
l'étend dans `controleLinux()` de `tools/check_labo.mjs` (figures, ordre, preuves), sans
toucher à la partie réseau.
