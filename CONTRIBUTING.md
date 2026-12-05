# Contribuer à sysbank

Ce guide décrit le format d'une question, la façon de la vérifier et le ton du site, puis
le format d'un domaine, d'une chaîne et d'un module du simulateur réseau. Le domaine MLOps a
son propre lecteur et un format de plus, l'épisode de parcours : voir « Domaine MLOps » à la
fin. Le
script `build.py` contrôle le format : il refuse de construire le site tant qu'une question
ne le respecte pas. La commande `python3 build.py --check` donne la liste des défauts ;
l'option `--check` contrôle tout sans rien écrire.

## Le lecteur

Le lecteur prépare un entretien d'embauche pour un poste mid-level ou senior. Il connaît
Linux, Docker et le shell. Il lit chaque réponse une seule fois, souvent fatigué, et doit
ensuite pouvoir la redire à voix haute et tenir trois relances. Chaque réponse vise ce
résultat et s'arrête quand il est atteint.

## Un fichier par question

Une question est un fichier Markdown dans le dossier de son chapitre,
`content/<domaine>/<chapitre>/<nom-court>.md`, par exemple
`content/kubernetes/05-services-dns/headless.md`. Le nom du fichier est libre, en minuscules avec des
tirets. Dans un chapitre, les questions sont classées par niveau croissant, puis par nom
de fichier.

````markdown
---
id: svc-headless
titre: "À quoi sert un Service headless ?"
niveau: 2
tags: [service, dns, statefulset]
verifie: cluster
---

## Ce que l'intervieweur cherche

## Réponse en 30 secondes

## Comprendre

## Vérifie-le toi-même

## Idée reçue

## Relances probables

## Ce qui distingue une réponse senior

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/service/#headless-services — Service, section « Headless Services » : un Service sans adresse de cluster, dont le DNS renvoie les adresses des Pods.
````

### L'en-tête

| Champ | Valeur |
|---|---|
| `id` | Identifiant unique dans tout le site (tous domaines confondus) et définitif, en minuscules, chiffres et tirets, préfixé par le chapitre (`svc-`, `pod-`, `sched-`). Il sert d'ancre dans les URL et de clé pour les notes du lecteur : on ne le change plus après publication. |
| `titre` | La question telle qu'un intervieweur la pose à l'oral, terminée par un point d'interrogation. |
| `niveau` | De 1 à 5 : 1 Fondamentaux, 2 Mid-level, 3 Mid-level confirmé, 4 Senior, 5 Expert. |
| `tags` | Une à quatre étiquettes en minuscules. |
| `verifie` | `cluster` si les commandes et les sorties ont été relevées sur le cluster de laboratoire ; `labo` si elles ont été relevées sur une machine de laboratoire hors Kubernetes (espaces de noms réseau, VM) ; `docs` si la réponse s'appuie seulement sur la documentation officielle. Pour le domaine Linux, `labo` veut dire : relevé dans la VM de labo `lab/linux` (`sb-linux`) ou dans un de ses clones jetables, jamais sur le PC. |

### Les sections, dans cet ordre

| Section | Obligatoire | Contenu |
|---|---|---|
| Ce que l'intervieweur cherche | oui | Deux ou trois phrases : ce que la question teste, et la réponse qui inquiète un jury. |
| Réponse en 30 secondes | oui | Ce qu'on dit à voix haute, en 130 mots au plus. Des phrases complètes, pas de liste. |
| Comprendre | oui | L'explication développée, de 250 à 600 mots hors code. |
| Vérifie-le toi-même | si `verifie: cluster` ou `labo` | Les commandes à rejouer et les sorties relevées. |
| Idée reçue | non | Une croyance fausse et répandue, citée entre guillemets, puis réfutée. |
| Relances probables | oui | Deux à quatre questions de relance, chacune en gras suivie d'une réponse de deux ou trois phrases. |
| Ce qui distingue une réponse senior | niveaux 4 et 5 | Ce qu'un senior ajoute : un arbitrage, une limite, un chiffre, un incident vécu. |
| Sources | oui | Les sources primaires, chacune marquée `#link`. |

## Comment une réponse enseigne

Ces règles viennent de ce que la recherche sait de l'apprentissage. Elles sont détaillées
et sourcées dans `content/kubernetes/pages/methode.md`.

1. **Le cas concret avant la règle.** « Comprendre » s'ouvre sur une situation précise,
   avec les vraies valeurs que le lecteur verra à l'écran sur le laboratoire, et ne
   généralise qu'ensuite.
2. **Un mécanisme, pas une définition.** Chaque fait qui ne va pas de soi porte sa cause,
   reliée par « parce que » ou « donc ». Le lecteur doit pouvoir suivre la chaîne sans la
   reconstruire lui-même.
3. **Un terme se pose avant de servir.** À son premier emploi dans la question, un terme
   technique reçoit son nom, son sigle développé, ce que c'est en mots de tous les jours et
   à quoi il sert ici. Une question se lit seule : on ne suppose pas une autre question lue.
4. **Un schéma quand la chose a une forme.** Des composants et des flux, un échange dans le
   temps, une structure : cela se dessine. Un schéma remplace le paragraphe qui énumérait,
   il ne le double pas.
5. **Prédire avant de regarder.** « Vérifie-le toi-même » invite le lecteur à prédire la
   sortie avant de lancer la commande, puis explique la sortie obtenue.
6. **Réfuter l'erreur courante.** Quand une idée fausse circule sur le sujet, la section
   « Idée reçue » la nomme et la démonte : une erreur nommée se corrige mieux qu'une erreur
   passée sous silence.
7. **Relier.** Les relances renvoient vers les questions voisines avec `[[id-de-la-question]]`.

## Le style

- Des phrases complètes de quinze à vingt-cinq mots, avec un sujet et un verbe. Une phrase
  porte une idée. Pas de style télégraphique, pas de flèches, pas de parenthèses imbriquées.
- Un paragraphe porte une notion et tient en trois à huit lignes.
- On tutoie le lecteur.
- Les termes techniques restent en anglais quand c'est le mot de la commande ou de la
  documentation : Pod, Deployment, control plane, scheduler, rollout, readiness probe.
- Le gras sert aux relances et, au plus, à un terme par section. Jamais à une phrase entière.
- Pas d'emphase creuse (« il est crucial de », « il faut bien comprendre que »), pas de
  question rhétorique, pas d'emoji.

## Vérifier avant d'écrire

Rien n'entre dans le livre sans preuve. Une affirmation est prouvée de deux façons.

**Par le cluster.** La commande a été lancée sur le laboratoire (`lab/up.sh`) et la sortie
recopiée telle quelle dans un bloc `console`. On peut raccourcir une sortie longue en
retirant des lignes ou des colonnes, jamais en inventer ni en corriger une. Les versions
du laboratoire sont dans `lab/versions.env`.

**Par la VM Linux (domaine Linux).** La commande a été lancée dans la VM de labo `lab/linux`
(`lab/linux/x.sh -- commande`), ou dans un clone jetable (`lab/linux/clone.sh`) pour tout ce
qui touche au noyau entier (sysctl global, OOM du système, modules, démarrage). La sortie se
recopie telle quelle, avec le nom d'hôte `labo` et les comptes `alice` et `bob` ; aucun nom,
chemin ou adresse du PC. Rien ne se lance sur le PC lui-même. Règles du labo partagé :
`lab/linux/README.md`.

**Par une source primaire.** La documentation officielle du projet, son dépôt, une
spécification. Un blog tiers, un forum ou une réponse d'IA n'est pas une source. Les
domaines admis sont listés dans le `domaine.yml` du domaine (`sources_admises`). Tout numéro de version, toute valeur
par défaut, tout statut de fonctionnalité (alpha, beta, stable) se vérifie dans la source
à la date d'écriture : ce sont les faits qui vieillissent le plus vite.

Ce qui n'a pu être vérifié ni d'une façon ni de l'autre ne s'écrit pas.

### Le marqueur `#link`

Les liens n'existent que dans la section « Sources », un par ligne, sous cette forme
exacte :

```text
- #link https://adresse/complete/#ancre — Titre de la page, section « X » : ce que la page établit.
```

Le tiret long sépare l'URL de sa note. La note dit quelle affirmation de la réponse la page
prouve, pas seulement de quoi elle parle. Aucune URL n'apparaît ailleurs dans la prose. Le
marqueur permet de retrouver tous les liens du livre d'une commande et de les recontrôler
un par un :

```bash
grep -rhoE '#link [^ ]+' content/ | sort -u
```

- `-r` : cherche dans tous les fichiers du dossier, récursivement.
- `-h` : n'affiche pas le nom du fichier devant chaque résultat.
- `-o` : n'affiche que la partie de la ligne qui correspond au motif.
- `-E` : active les expressions régulières étendues, nécessaires pour `[^ ]+`.
- `sort -u` : trie et retire les doublons.

Le script `tools/check_links.py` fait ce contrôle : il télécharge chaque page, vérifie le
code HTTP et la présence de l'ancre, et écrit le rapport dans `verification/liens.json`.

## Les blocs de code

| Langage du bloc | Usage | Rendu |
|---|---|---|
| `bash` | Une commande que le lecteur tape. | Bloc clair avec un bouton « copier ». |
| `console` | La sortie relevée sur le cluster. | Terminal sombre. |
| `yaml` | Un manifeste. | Bloc clair coloré. |
| `text` | Un schéma en caractères ou un extrait brut. | Bloc neutre. |
| `diagram` | Un schéma décrit en YAML. | Figure SVG. |
| `python` | Un script que le lecteur lance (domaine MLOps). | Bloc clair coloré avec un bouton « copier ». |
| `scene` | Une visualisation interactive décrite en YAML (domaine MLOps). | Figure dessinée par le moteur ML. |

Une action par bloc `bash`. Sous chaque bloc `bash` (pas sous un bloc `python`), une liste explique **chaque option** utilisée,
une ligne par option, l'option citée entre accents graves : le script refuse une option qui
n'est expliquée nulle part dans la section. Un manifeste appliqué depuis l'entrée standard
s'écrit avec un heredoc :

````markdown
```bash
kubectl apply -n demo -f - <<'EOF'
apiVersion: v1
kind: Pod
...
EOF
```

- `-n demo` : le namespace visé.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
````

Les exemples utilisent l'image `registry.k8s.io/e2e-test-images/agnhost:2.53` quand un
serveur ou un client réseau suffit, et un namespace `demo-<chapitre>` que la dernière
commande de la section peut supprimer.

## Les schémas

Un bloc `diagram` contient du YAML. Le champ `caption` est obligatoire : c'est la phrase
qui dit ce que le schéma montre. Deux types existent.

### `sequence` : un échange dans le temps

````markdown
```diagram
type: sequence
caption: Le scheduler ne contacte jamais le kubelet, il écrit sa décision dans l'API.
actors: [kubectl, kube-apiserver, kube-scheduler, kubelet]
steps:
  - kubectl -> kube-apiserver: POST Pod
  - note kube-apiserver: écrit dans etcd
  - kube-apiserver --> kubectl: 201 Created
  - == plus tard ==
  - kubelet -> kubelet: démarre le conteneur
```
````

Une étape s'écrit `A -> B: texte` (trait plein), `A --> B: texte` (pointillé, pour une
réponse) ou `A => B: texte` (trait accentué, pour l'étape dont on parle). `A -> A` trace
une boucle sur soi. `note A: texte` pose une note, `== texte ==` un séparateur. Les
messages sont numérotés automatiquement : la prose peut dire « à l'étape 4 ». Cinq acteurs
au plus, et 46 caractères au plus par libellé.

### `blocks` : des composants et des flux

````markdown
```diagram
type: blocks
caption: Le Service répartit le trafic entre les Pods prêts.
nodes:
  - {id: client, label: client, at: [1, 1], style: ext}
  - {id: svc, label: Service web, sub: "10.96.0.12:80", at: [2, 1], style: accent}
  - {id: p1, label: Pod web-1, sub: "10.244.1.5", at: [3, 1]}
  - {id: p2, label: Pod web-2, sub: "10.244.2.7", at: [3, 2]}
groups:
  - {label: "nœud worker", from: [3, 1], to: [3, 2]}
edges:
  - client -> svc: TCP 80
  - svc -> p1
  - svc -> p2
```
````

Chaque boîte a un `id`, un `label`, un `sub` facultatif et une case `at: [colonne, ligne]`
sur une grille qui commence à 1. `w: 2` l'étale sur deux colonnes. Les styles sont
`accent` (l'élément dont on parle, un seul par schéma), `store` (une base de données),
`ext` (un acteur extérieur) et `muted`. Un groupe entoure un rectangle de cases. Une flèche
s'écrit `a -> b: texte`, `a --> b` (pointillé), `a <-> b` (double sens), `a => b`
(accentuée) ou `a -- b` (sans pointe). Le script refuse une flèche qui traverserait une
boîte : rapproche alors les deux boîtes sur la grille. Quatre colonnes au plus pour que le
schéma reste lisible sur téléphone.

Un schéma réussi montre le mécanisme : le chemin d'une requête, la frontière franchie, la
flèche qui disparaît quand un composant tombe. Une boîte par mot du texte n'apprend rien.

## Les renvois

`[[id]]` dans la prose devient un lien vers la question, avec son titre. Le même renvoi mène
à un épisode du parcours (son `id`) ou à un module du Labo ML (l'`id` de
`content/mlops/labo/NN-<id>.yml`) : le lien porte le titre du module et ouvre le labo sur ce
module (`labo.html#/ml/<id>` sur le site, `#/ml/<id>` dans la page unique). Le script refuse
un renvoi vers un identifiant qui n'existe pas.

## Le glossaire

Le fichier `content/<domaine>/glossaire.yml` liste les termes que les réponses en 30 secondes
emploient sans avoir la place de les définir. Sur le site, la première occurrence d'un
terme dans une réponse courte devient un lien : la définition s'affiche au survol, et le
clic mène à la page du glossaire.

```yaml
- terme: taint
  aussi: [taints]
  definition: Une marque posée sur un nœud pour repousser les Pods qui ne la tolèrent pas.
  voir: sched-taints-tolerations
```

`aussi` donne les autres formes à reconnaître (pluriel, sigle). `definition` tient en
60 mots et ne dit rien que la question désignée par `voir` n'établisse. Un terme dont le
nom est un mot courant du français (service, secret, volume, image) ne s'ajoute pas : il
serait relié à tort dans une phrase ordinaire.

## Les entretiens blancs

Un entretien est un fichier dans `content/<domaine>/entretiens/`, avec l'en-tête `id`, `titre`,
`profil` (`mid` ou `senior`), `duree` en minutes, `poste` et `resume`. Le corps est libre.
Par convention, une réplique de l'intervieweur est une citation Markdown (ligne commençant
par `>`), et chaque question est suivie de « Une bonne réponse », « Ce qui alerte » et
« Relance ». Les liens suivent la même règle : une section « Sources » et le marqueur `#link`.

## Avant de proposer une question

```bash
python3 build.py --check
python3 build.py
python3 tools/check_links.py
```

Le premier appel contrôle le format, le deuxième construit le site dans `docs/`, le
troisième contrôle tous les liens. L'option `--check` demande le contrôle sans écriture.

## Un domaine

Le site a un onglet par domaine. `content/site.yml` donne le nom du site, son accroche,
l'adresse du dépôt et la liste ordonnée des domaines (`domaines: [kubernetes, reseau, …]`).
Chaque domaine a son dossier `content/<id>/` et un fichier `domaine.yml` :

| Champ | Valeur |
|---|---|
| `id` | Le nom du dossier : `kubernetes`, `reseau`, `linux`… Il devient le dossier des pages, `docs/<id>/`. |
| `onglet` | Le libellé court de l'onglet. |
| `etat` | `actif` (le domaine publie ce qu'il contient) ou `a-venir` (une seule page qui annonce le programme). |
| `accent`, `accent_sombre` | La couleur du domaine en `#rrggbb`, pour le thème clair et le thème sombre. Le texte blanc doit rester lisible sur `accent`. |
| `icone` | Un ou deux caractères affichés dans les cartes du portail. |
| `titre`, `description` | Le nom affiché et une phrase de présentation. |
| `pages` | L'ordre de la sous-navigation, parmi `parcours`, `questions`, `labo`, `chaines`, `entretiens`, `simulateur`, `glossaire`, `methode`, `sources`. Une page sans contenu n'apparaît pas. Le parcours, s'il a au moins un épisode, passe toujours en tête. |
| `parties` | Les chapitres, groupés : `- {titre: Fondations, chapitres: [01-xxx, 02-yyy]}`. |
| `prevu` | Pour un chapitre listé mais pas encore écrit, le titre à afficher avec la mention « en préparation ». |
| `sources_admises` | Les domaines web acceptés dans les sections Sources. |
| `programme` | Pour un domaine `a-venir` : la liste des thèmes annoncés. |
| `labo_moteur` | Le simulateur de la page `labo` : `reseau` (fichiers de `theme/sim/`), `linux` (`theme/sim/linux/`) ou `ml` (`theme/sim/ml/`). Facultatif : un domaine qui a des modules dans `labo/` sans ce champ utilise `reseau`. |
| `labo_libelle` | Le titre de la page `labo` et son libellé dans la sous-navigation. Défaut : « Simulateur réseau » pour `reseau`, « Simulateur Linux » pour `linux`, « Labo ML » pour `ml`. |
| `labo_chapeau` | Le paragraphe d'introduction de la page `labo`. Défaut : un texte propre à chaque moteur (`LABO_CHAPEAUX` dans `build.py`). |

Un domaine qui a un parcours (aujourd'hui MLOps) ajoute `episodes` (les épisodes dans l'ordre
de lecture, `id: "titre provisoire"`, affiché grisé tant que l'épisode n'est pas écrit),
`parcours_titre` et `parcours_chapeau` (le titre et le chapeau de la page `parcours`) et
`matrice_critique` (la liste des questions d'esprit critique que les épisodes citent par leur
numéro). Les autres champs (`sujet`, `accroche`, `recherche`, `commande_table`, `intro_chapitres`,
`versions_env`) habillent la page d'accueil du domaine et sont facultatifs. Les libellés
des pages suivent le plan : `simulateur` est l'**entretien simulé** (tirage de questions),
`labo` est le **simulateur du domaine** (`labo_libelle` : « Simulateur réseau », « Simulateur
Linux »).

## Une chaîne

Une chaîne est un schéma interactif : des colonnes de gauche à droite pour le temps, des
nœuds, des liens typés, et des pannes à explorer. Un fichier par chaîne,
`content/<domaine>/chaines/<id>.yml`, l'`id` égal au nom du fichier :

```yaml
id: dns-resolution
titre: "Du nom au paquet : la résolution DNS récursive"
resume: "Une phrase qui dit ce que la chaîne montre."
colonnes:
  - {id: client, titre: "Poste", sous_titre: "ce qui se passe localement"}
noeuds:
  - id: stub
    col: client
    type: acteur
    titre: "Résolveur local (stub)"
    sous: "systemd-resolved, 127.0.0.53:53"
    lignes: [{k: "lit", v: "/etc/resolv.conf"}]
    voir: "resolvectl query exemple.fr"
liens:
  - {de: stub, a: recursor, type: envoie, label: "requête A exemple.fr", etape: 2}
pannes:
  - id: resolver-injoignable
    titre: "Le récursif ne répond pas"
    casse: [lien:stub>recursor]
    symptome: "dig renvoie « connection timed out; no servers could be reached »"
    diagnostic: "dig @10.0.0.53 exemple.fr +tries=1 +time=2"
    explication: "…"
```

`build.py` refuse la chaîne si un id est mal formé ou en double, si un nœud vise une
colonne inconnue, si un lien vise un nœud inconnu, si un type n'est pas dans la liste, si
`etape` n'est pas un entier à partir de 1, ou si une panne casse un nœud (`noeud:id`) ou un
lien (`lien:de>a`) qui n'existe pas. Types de nœud : `source`, `config`, `geste`, `objet`,
`acteur`, `externe`, `paquet`. Types de lien : `envoie`, `repond`, `lit`, `cree`,
`declenche`, `encapsule`, `configure`. Un même couple de nœuds peut revenir à des étapes
différentes. Les champs facultatifs `verifie` (chaîne), `voir_options` (nœud), `recit`
(lien, le texte de la lecture pas à pas) et `diagnostic_options` (panne) sont acceptés ; un
autre champ produit un avertissement.

Chaque chaîne devient la page `docs/<domaine>/chaine-<id>.html`, et l'index
`docs/<domaine>/chaines.html` les présente toutes. Les pages chaînes restent au même niveau
que les autres pages du domaine, ce qui garde les mêmes chemins relatifs vers `../assets/`.
La page embarque les données dans `<script type="application/json" class="chain-data">`,
suivi d'un `<div class="chain-root">`, tous deux dans une `<section class="chain-view">` ;
`theme/chain.js` et `theme/chain.css`, copiés dans `docs/assets/`, font le dessin.

## Un module de simulateur (réseau, Linux)

Un module est un fichier `content/<domaine>/labo/NN-<id>.yml`, lu dans l'ordre des noms de
fichiers. `build.py` vérifie seulement qu'il s'agit d'un YAML valide avec les champs `id`,
`titre` et `exercices` (une liste non vide) ; le contenu des exercices est interprété par
le moteur. L'API du moteur, les types d'exercices, les prédicats d'objectif et les indices
sont décrits dans `theme/sim/ENGINE.md`. Rappel de la règle pédagogique : quand l'objectif
échoue, le moteur désigne **où** et **quel type** d'erreur, avec des indices gradués, jamais
la valeur attendue.

Tous les modules d'un domaine sont embarqués dans la page `docs/<domaine>/labo.html`, en
JSON dans `<script type="application/json" id="labo-data">`, avec le conteneur
`<div id="labo-root">` (pour un autre moteur que le réseau : `labo-<moteur>-data` et
`labo-<moteur>-root`, par exemple `labo-linux-root`). Seule la page `labo` charge un
simulateur, et seulement celui du domaine (`labo_moteur`) : `assets/sim/core.js` (noyau
commun des empreintes), puis `assets/sim/engine.js`, `ui.js` et `sim.css` pour le réseau,
`assets/sim/linux/engine.js`, `ui.js` et `sim.css` pour Linux, copiés depuis `theme/sim/` et
`theme/sim/linux/`. Tant que le moteur d'un domaine n'existe pas, la page affiche la liste des
modules prévus. La page unique `dist/sysbank.html` embarque chaque simulateur utilisé une
seule fois ; le contrat qui évite qu'ils se gênent est dans `theme/sim/MODULES.md`,
section « Autres moteurs ».

Réseau : les tests du moteur se lancent avec `make test-sim` (`node --test tests/sim/`), le
contrôle des modules avec `make check-labo`, et la comparaison avec de vrais espaces de noms
réseau Linux avec `make oracle` (qui demande `sudo`).

Linux : modules dans `content/linux/labo/`, format dans `theme/sim/linux/MODULES.md`, API du
moteur dans `theme/sim/linux/ENGINE.md`. Tests : `make test-linsim` (`node --test
tests/linsim/`) ; contrôle des modules : `make check-labo-linux` (`node tools/check_labo.mjs
--domaine linux`) ; comparaison avec la VM de labo : `make oracle-linux`
(`tools/oracle_linux.py`, qui écrit `verification/oracle-linux.json`).

## Domaine MLOps

### Son lecteur

Le domaine MLOps ne s'adresse pas au candidat d'entretien des autres onglets. Son lecteur est
un informaticien qui programme (boucles, conditions, fonctions, fichiers) mais n'a aucune base
en statistiques ni en science des données. Il est pragmatique, veut un résultat, et décroche
devant une page de théorie qui ne répond à aucun problème qu'il a vu. Il veut comprendre le
« pourquoi » technique derrière le « comment » logiciel. Tout ce qui a été dit plus haut sur
le style vaut ici ; deux règles s'y ajoutent. Aucune notion de statistique n'est supposée : la
moyenne, l'écart-type ou une probabilité se posent avec la même règle qu'un terme technique.
Toute formule s'écrit aussi en mots, et se montre dans une scène.

Le domaine suit un fil rouge unique, « The Bot Hunter » : un détecteur de bots sur une
plateforme, construit sur le même jeu de données du premier au dernier épisode
(`content/mlops/donnees/`, généré par `lab/mlops/botgen.py` avec une graine fixe).

### Un épisode du parcours

Le cœur du domaine est le parcours : six épisodes longs, un fichier chacun,
`content/mlops/parcours/<id>.md`, où `<id>` est l'`id` de l'en-tête (par exemple
`m1-eveil.md`), sans préfixe numérique. L'ordre de lecture est celui du champ `episodes` de
`domaine.yml` : tout fichier du dossier doit y être listé, sinon `build.py` le refuse.

````markdown
---
id: m3-performance
module: 3
titre: "Le miroir aux alouettes : 99 % de réussite, presque aucun bot attrapé"
resume: "Une phrase qui dit ce que l'épisode fait vivre."
objectifs:
  - "Trois à cinq objectifs, chacun une phrase entre guillemets."
prerequis: [m2a-supervise]
livrable: "Un rapport de performance honnête et un modèle régularisé."
questions_critiques: [1, 3]
---

## L'expérience

## Le choc

## La théorie

## La correction

## Le livrable

## Ce que tu sais maintenant demander

## Sources
````

| Champ | Valeur |
|---|---|
| `id` | Unique dans tout le site, comme celui d'une question ; `[[id]]` dans une prose mène à l'épisode. |
| `module` | Le numéro du module, suivi au besoin d'une lettre majuscule : `1`, `2A`, `2B`, `3`. |
| `titre`, `resume`, `livrable` | Des textes non vides. Le livrable est ce que le lecteur a en main à la fin. |
| `objectifs` | Trois à cinq phrases. |
| `prerequis` | Des id d'épisodes, écrits ou annoncés dans `episodes`, placés avant celui-ci. Vide pour le premier. |
| `questions_critiques` | Une à six questions distinctes de `matrice_critique`, par leur numéro (1 à 6). |

Aucun autre champ n'est admis. Les sept sections sont toutes obligatoires, dans cet ordre
exact, sans texte avant la première. Les quatre premières sont les quatre temps du cycle que
la page rend visibles par une couleur chacun.

| Section | Ce qu'elle fait |
|---|---|
| L'expérience | Un résultat immédiat et gratifiant. Un code court dans un bloc `python`, sa sortie relevée dans le conteneur de labo dans un bloc `console`, et une scène. `build.py` exige au moins un bloc `python` et un bloc `console` ici. |
| Le choc | La donnée piège ou le scénario qui fait échouer le modèle malgré de bonnes métriques, avec des chiffres réels. Le lecteur est invité à prédire avant de voir. |
| La théorie | Le concept, introduit comme la seule explication de l'échec, jamais avant lui, et pas plus que ce que le choc exige. Chaque formule est écrite en mots et montrée dans une scène. |
| La correction | Le lecteur applique la théorie, le modèle est réparé, chiffres réels à l'appui ; une phrase renvoie par `[[id-du-module]]` au module du Labo ML qui fait refaire le geste. |
| Le livrable | Le script ou le rapport du module, complet, qui tourne dans le conteneur. |
| Ce que tu sais maintenant demander | Les questions de la matrice que l'épisode arme, reformulées pour le détecteur de bots. La page affiche sous la prose le texte des questions citées dans `questions_critiques`. |
| Sources | Les sources primaires, chacune marquée `#link`, comme pour une question. |

Les contrôles des questions s'appliquent à chaque section : aucune URL hors de Sources, chaque
option d'un bloc `bash` expliquée dans la section, sources en `https` sur un domaine de
`sources_admises`. Un épisode montre au moins une scène. Il se lit en 20 à 35 minutes ;
l'en-tête de la page affiche une durée estimée à 200 mots par minute, hors code.

Chaque épisode devient `docs/mlops/ep-<id>.html`, avec des liens vers l'épisode écrit
précédent et suivant. La page `docs/mlops/parcours.html` présente le cycle, la frise des
épisodes (les épisodes annoncés mais pas encore écrits y sont grisés) et la matrice ; c'est la
première page de la sous-navigation du domaine et la cible de sa carte sur le portail. Les
ancres des sections valent `<id>-experience`, `<id>-choc`, `<id>-theorie`, `<id>-correction`,
`<id>-livrable`, `<id>-demander` et `<id>-sources`.

### Une scène

Un bloc `scene` décrit en YAML une visualisation que le moteur ML calcule en direct sur le jeu
publié : le lecteur bouge un curseur, change de semaine ou appuie sur un bouton, et voit le
choc se produire. Rien n'est tiré au hasard dans le navigateur ; les données viennent de
`content/mlops/donnees/`. Ce contrat est celui que suivent `theme/sim/ml/engine.js` et
`theme/sim/ml/scene.js` ; `build.py` le contrôle champ par champ et refuse un champ qu'il ne
connaît pas.

`build.py` rend une figure `<figure class="scene scene-<type>" id="scene-<id>"
data-scene='…' data-scene-type="<type>" data-donnees="<noms>">` : l'attribut `data-scene` porte
le YAML converti en JSON, `data-donnees` les noms des jeux séparés par une espace. La figure
contient une zone `<div class="scene-stage" data-scene-stage>`, que `scene.js` remplace par le
dessin, puis la légende `<figcaption>`. Sans JavaScript, ou tant que le moteur n'existe pas, la
zone affiche le type de la scène et sa `description`. Chaque jeu cité est embarqué une seule
fois par page dans `<script type="application/json" class="ml-data" data-nom="<nom>">`. Un jeu en lignes y est réduit aux colonnes que lisent les scènes de la page (plus `est_bot`, `profil` et `semaine`), au format colonnaire sans perte `{"format": "colonnes", "source", "n", "colonnes": {nom: [valeurs]}}` ; le détail est dans `.cache/sysbank/mlops-format-donnees.md`.

Deux contrôles portent sur les données elles-mêmes. Toute semaine dont la scène a besoin (semaines affichées, `modele.entraine_sur`, `reference` d'une dérive, semaine 1 d'une chronique) doit figurer dans `donnees`, sinon c'est une erreur ; une dérive ou une chronique couvre au moins deux semaines. Un filtre (`filtre`, `filtres`, `surligne`, `revele.surligne`) qui ne sélectionne aucune ligne des jeux cités produit un avertissement : `session_id` est un entier, `est_bot` vaut 0 ou 1.

Toute scène se lit sans souris : chaque curseur a un libellé, chaque bouton un texte, et la
`description` dit au lecteur d'écran ce que la scène dessine.

#### Les types

| Type | Obligatoires (en plus de `type`, `caption`, `description`) | Facultatifs (en plus des champs communs) | `param` des curseurs |
|---|---|---|---|
| `histogramme` | `donnees`, `x` | `couleur`, `normalisation`, `cote`, `extreme`, `log`, `curseurs` | `seuil` |
| `nuage-2d` | `donnees`, `x`, `y` | `couleur`, `log`, `surligne`, `modele`, `normalisation` | aucun |
| `frontiere-2d` | `donnees`, `x`, `y`, `modele` ou `modeles` | `couleur`, `log`, `surligne`, `normalisation`, `curseurs` | `C`, `max_depth`, `n_estimators`, `k`, `seuil` |
| `clusters-2d` | `donnees`, `x`, `y`, `modele` (kmeans ou dbscan) | `couleur`, `log`, `surligne`, `normalisation`, `pas_a_pas`, `curseurs` | `k`, `eps`, `min_samples` |
| `matrice-seuil` | `donnees`, `modele` | `curseurs` | `seuil` |
| `courbe` | `mesure` (et selon la mesure, voir plus bas) | `donnees`, `modele`, `balayage`, `tailles`, `series`, `x`, `curseurs` | `position`, `seuil`, `seuil_alerte` |
| `derive` | `donnees`, `x` | `tranches`, `reference`, `curseurs` | `tranches` |
| `vue-3d` | `donnees`, `x`, `y`, `z` | `couleur`, `normalisation`, `surligne` | aucun |
| `barres` | `donnees`, `modele` ou `modeles`, `importance` | `normalisation` | aucun |

Les champs communs, admis par tous les types : `id`, `hauteur`, `lie_a`, `semaine`, `filtre`,
`filtres`, `revele`.

#### Les champs

| Champ | Valeur |
|---|---|
| `type` | L'un des neuf types ci-dessus. |
| `caption` | La phrase de ce que le lecteur doit remarquer, affichée sous la scène. Markdown en ligne, sans URL. |
| `description` | Ce que la scène dessine, en une ou deux phrases, pour un lecteur d'écran ; affichée aussi quand la scène ne peut pas se dessiner. |
| `id` | Unique dans le domaine ; la figure reçoit l'ancre `scene-<id>`. Obligatoire pour qu'une autre scène s'y lie. |
| `hauteur` | La hauteur du dessin, un entier de 160 à 720 pixels. |
| `lie_a` | L'`id` d'une autre scène du même fichier dont le curseur est partagé : la courbe de validation et la frontière de la même profondeur bougent ensemble. |
| `donnees` | Un fichier de `content/mlops/donnees/` (avec ou sans `.json`), ou une liste de 1 à 4 fichiers, par exemple `[semaine1, semaine2]`. Chaque fichier doit exister et être un JSON valide. |
| `x`, `y`, `z` | Des noms de colonnes. Quand chaque jeu déclare ses colonnes, un nom inconnu produit un avertissement (une colonne calculée par le moteur, comme `regularite`, passe alors en avertissement, pas en erreur). |
| `semaine` | Un numéro de semaine, ou une liste (`[1, 2]`) que le lecteur fait alterner par un bouton. Elle choisit les lignes par la colonne `semaine`. |
| `couleur` | La colonne qui colore les points ou les barres (`est_bot`, `profil`), ou `aucune` ; une liste fait alterner les couleurs par un bouton, par exemple `[aucune, profil]`. |
| `normalisation` | `aucune`, `standard` (StandardScaler, colonnes centrées-réduites) ou `minmax` (MinMaxScaler) ; une liste fait alterner, par exemple `[aucune, standard]` pour la bascule « mise à l'échelle ». |
| `log` | La liste des axes en échelle logarithmique, parmi ceux de la scène : `[x, y]`. La légende doit le dire. |
| `filtre` | Un filtre fixe, `{colonne: valeur}` ou `{colonne: [valeurs]}`, par exemple `{profil: [bot_rapide, bot_lent]}`. |
| `filtres` | Un choix de filtres proposé au lecteur, au moins deux : `[{libelle: "toutes les sessions", filtre: {}}, {libelle: "bots", filtre: {est_bot: true}}]`. Le premier est l'état de départ. |
| `surligne` | Des lignes entourées : `{filtre: {profil: bot_furtif}, libelle: "bots furtifs", bouton: true}`. Avec `bouton: true`, le lecteur les affiche à la demande. |
| `revele` | Ce que la scène cache jusqu'à ce que le lecteur appuie, après avoir prédit : `{bouton: "Qui passe ?", texte: …, couleur: profil, surligne: {…}}`. `bouton` est obligatoire, avec au moins un de `texte`, `couleur` ou `surligne` (un filtre). Le `texte` se relève dans le labo, comme tout chiffre. |
| `cote` | (`histogramme`) Le côté du seuil où la règle crie au bot : `droite` (par défaut pour le moteur) ou `gauche`. Le moteur compte les bots attrapés et les humains bloqués de ce côté. |
| `extreme` | (`histogramme`) Une valeur ajoutée par un bouton pour montrer l'effet d'un point extrême sur la normalisation : `{valeur: 5000, bouton: "Ajouter une session aberrante"}`. |
| `modele` | Le modèle que le moteur entraîne : `{type, colonnes, entraine_sur, libelle, …hyperparamètres}`. `colonnes` (les colonnes d'entrée) vaut par défaut `[x, y]` ; `entraine_sur` est la semaine d'apprentissage. Types et hyperparamètres : `logistique` (`C`, `class_weight`), `arbre` (`max_depth`, `min_samples_leaf`, `class_weight`), `foret` (`n_estimators`, `max_depth`, `min_samples_leaf`, `class_weight`), `knn` (`k`), et pour `clusters-2d` seulement `kmeans` (`k`, `init`) et `dbscan` (`eps`, `min_samples`). `max_depth: null` veut dire sans limite ; `class_weight` vaut `null` ou `balanced` ; `init` vaut `k-means++`, `premiers` ou une liste de centres. |
| `modeles` | Deux modèles côte à côte (`frontiere-2d`), deux ou trois (`barres`), chacun avec son `libelle`. Exclut `modele`. |
| `curseurs` | Une liste de curseurs, un par `param` admis pour le type. Chaque curseur a un `param` et un `libelle`, puis soit `min`, `max` (min < max), `pas` (positif) et `valeur` (départ, entre min et max), soit `valeurs` (au moins deux positions fixes, `null` pour « sans limite ») et `valeur` (l'une d'elles). Un curseur sur un hyperparamètre remplace la valeur écrite dans `modele`. |
| `pas_a_pas` | (`clusters-2d`, k-means seulement) `true` ajoute le bouton « itération suivante ». |
| `mesure` | (`courbe`) `validation`, `apprentissage`, `pr`, `roc` ou `chronique`. Les quatre premières exigent `donnees` et `modele`. |
| `balayage` | (`courbe`, mesure `validation`, obligatoire) `{param: hyperparamètre du modèle, valeurs: [au moins deux, null = sans limite]}`. |
| `tailles` | (`courbe`, mesure `apprentissage`) Les parts du jeu d'apprentissage, des nombres entre 0 et 1. |
| `series` | (`courbe`, mesure `chronique`, obligatoire) Parmi `psi` (exige `x`, la colonne surveillée), `part_bot` et `rappel` (exigent `modele`, le modèle surveillé). Une chronique exige aussi `donnees`. |
| `tranches` | (`derive`) Le nombre de tranches du PSI, de 2 à 50 (10 : les déciles). |
| `reference` | (`derive`) La semaine de référence, dont les quantiles fixent les tranches. |
| `importance` | (`barres`) `coefficients` (exige une logistique), `impurete` (arbre ou forêt), `permutation` (tout modèle supervisé), ou une liste de ces valeurs. |

#### Un exemple par type

Chaque exemple passe le contrôle de `build.py` tel quel.

```scene
type: histogramme
id: m1-seuil-semaines
donnees: [semaine1, semaine2]
x: clics_par_min
semaine: [1, 2]
couleur: est_bot
cote: droite
curseurs:
  - {param: seuil, libelle: "seuil de vitesse, en clics par minute", min: 0, max: 200, pas: 1, valeur: 40}
revele:
  bouton: "Qui passe ?"
  couleur: profil
caption: "En semaine 2, la bosse des bots glisse dans celle des humains : aucun seuil ne les sépare plus."
description: "Histogramme du nombre de sessions par vitesse de clic, humains et bots en deux couleurs, avec une ligne verticale pour le seuil ; un bouton change de semaine, un autre colore les sessions par profil."
```

```scene
type: nuage-2d
id: m1-intervalles
donnees: [semaine1, semaine2]
x: intervalle_moyen_ms
y: intervalle_ecart_type_ms
log: [x, y]
semaine: [1, 2]
couleur: profil
caption: "Les bots rapides et les bots lents sont loin l'un de l'autre sur chaque axe, mais sur la même droite penchée (axes logarithmiques)."
description: "Nuage de points, intervalle moyen entre requêtes en abscisse et son écart-type en ordonnée, tous deux en échelle logarithmique, une couleur par profil ; un bouton change de semaine."
```

```scene
type: frontiere-2d
id: m2a-foret-arbres
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
normalisation: [aucune, standard]
modele: {type: foret, n_estimators: 25, max_depth: null, entraine_sur: 1}
curseurs:
  - {param: n_estimators, libelle: "nombre d'arbres", valeurs: [1, 5, 25, 200], valeur: 1}
  - {param: max_depth, libelle: "profondeur maximale", valeurs: [2, 4, 8, null], valeur: null}
surligne: {filtre: {session_id: 4810042}, libelle: "une session de bot rapide", bouton: false}
caption: "Un arbre seul dessine des rectangles bruités ; le vote de 200 arbres lisse la frontière."
description: "Plan vitesse de clic contre linéarité de la souris, fond coloré selon la classe prédite par la forêt, points des sessions par étiquette ; deux curseurs règlent le nombre d'arbres et la profondeur."
```

```scene
type: clusters-2d
id: m2b-kmeans
donnees: semaine2
x: intervalle_moyen_ms
y: linearite_souris
normalisation: [standard, aucune]
modele: {type: kmeans, k: 3, init: k-means++}
pas_a_pas: true
curseurs:
  - {param: k, libelle: "nombre de groupes k", min: 2, max: 8, pas: 1, valeur: 3}
surligne: {filtre: {profil: bot_furtif}, libelle: "bots furtifs", bouton: true}
caption: "Les centres migrent à chaque itération ; les bots furtifs restent noyés quel que soit k."
description: "Nuage de points coloré par groupe k-means, centres marqués d'une croix, inertie affichée ; un curseur règle k, un bouton avance d'une itération, un autre entoure les bots furtifs."
```

```scene
type: matrice-seuil
id: m3-matrice
donnees: [semaine1, semaine2]
modele: {type: arbre, max_depth: 4, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
semaine: [1, 2]
curseurs:
  - {param: seuil, libelle: "seuil de décision sur la probabilité de bot", min: 0, max: 1, pas: 0.01, valeur: 0.5}
caption: "Quatre cases qui se lisent, et une case « bots ratés » qui explose en semaine 2."
description: "Matrice de confusion deux sur deux avec l'exactitude, la précision, le rappel et le F1 en dessous ; un curseur règle le seuil de décision, un bouton change la semaine de test."
```

```scene
type: courbe
id: m3-validation
mesure: validation
donnees: semaine1
modele: {type: arbre, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
balayage: {param: max_depth, valeurs: [1, 2, 3, 4, 6, 8, 12, null]}
curseurs:
  - {param: position, libelle: "profondeur maximale de l'arbre", valeurs: [1, 2, 3, 4, 6, 8, 12, null], valeur: 4}
caption: "Plus l'arbre est profond, plus l'écart s'ouvre entre le F1 d'apprentissage et le F1 de validation."
description: "Deux courbes du F1, apprentissage et validation, selon la profondeur maximale de l'arbre ; un curseur place un point sur l'axe et affiche les deux valeurs."
```

```scene
type: courbe
id: m5-chronique
mesure: chronique
donnees: [semaine1, semaine2]
semaine: 2
x: linearite_souris
series: [psi, part_bot, rappel]
modele: {type: foret, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris]}
curseurs:
  - {param: seuil_alerte, libelle: "seuil d'alerte du PSI", min: 0, max: 0.5, pas: 0.01, valeur: 0.2}
caption: "Le PSI alerte le premier, mais pour une dérive qui vient des humains ; le rappel, lui, n'arrive qu'en retard."
description: "Trois séries jour par jour sur la semaine 2 : le PSI de la linéarité de la souris, la part de sessions classées bot et le rappel connu en retard, avec une ligne horizontale réglable pour le seuil d'alerte."
```

```scene
type: derive
id: m5-derive-linearite
donnees: [semaine1, semaine2]
x: linearite_souris
reference: 1
filtres:
  - {libelle: "toutes les sessions", filtre: {}}
  - {libelle: "humains", filtre: {est_bot: false}}
  - {libelle: "bots", filtre: {est_bot: true}}
curseurs:
  - {param: tranches, libelle: "nombre de tranches du PSI", min: 4, max: 20, pas: 1, valeur: 10}
caption: "La dérive de la linéarité vient des humains sur écran tactile, pas des bots."
description: "Deux histogrammes superposés de la linéarité de la souris, semaine 1 et semaine 2, avec le PSI, la statistique de Kolmogorov-Smirnov et sa valeur p ; un choix restreint aux humains ou aux bots, un curseur règle le nombre de tranches."
```

```scene
type: vue-3d
id: m2b-vue-3d
donnees: semaine2
x: intervalle_moyen_ms
y: intervalle_ecart_type_ms
z: linearite_souris
normalisation: standard
couleur: [aucune, profil]
caption: "Le petit groupe dense existe avant qu'on sache ce qu'il est."
description: "Nuage de points en trois dimensions sur trois colonnes centrées-réduites, que l'on fait tourner à la souris ou aux flèches du clavier ; un bouton colore les points par profil."
```

```scene
type: barres
id: m4-importances
donnees: semaine1
modeles:
  - {type: foret, libelle: "avec session_id", colonnes: [session_id, clics_par_min, intervalle_moyen_ms, linearite_souris, nb_requetes]}
  - {type: foret, libelle: "sans session_id", colonnes: [clics_par_min, intervalle_moyen_ms, linearite_souris, nb_requetes]}
importance: impurete
caption: "Une colonne sans aucun sens de comportement passe en tête des importances."
description: "Deux diagrammes en barres côte à côte, l'importance par impureté de chaque colonne pour la forêt avec puis sans l'identifiant de session, barres triées de la plus forte à la plus faible."
```

### La preuve par le conteneur de labo

Dans ce domaine, le laboratoire est un conteneur Docker jetable sur le PC, `lab/mlops/`, et
non une VM : rien ici ne touche au noyau. Tout chiffre publié (accuracy, F1, frontière,
cluster, dérive) sort d'un script lancé dans ce conteneur, et la sortie se recopie telle
quelle dans un bloc `console`. On peut retirer des lignes d'une sortie longue, jamais en
inventer ni en corriger une.

```bash
lab/mlops/x.sh -- python3 lab/mlops/scenarios/01-regle-if-else.py
```

- `--` : sépare les options de `x.sh` de la commande lancée dans le conteneur.

Le dépôt est monté sous `/labo`, le nom d'hôte est `labo` et le réseau est coupé sauf demande
explicite : une sortie recopiée ne contient aucun nom, chemin ou adresse du PC. `py.sh
script.py` est le raccourci de `x.sh -- python script.py`. Les versions exactes (image Python,
numpy, pandas, scikit-learn…) sont dans `lab/mlops/versions.env` : les changer oblige à
rejouer les scénarios et à revérifier les chiffres publiés. Le moteur ML du site est confronté
à scikit-learn, lancé dans le même conteneur, par `tools/oracle_ml.py`.

Pour une question du domaine MLOps, `verifie: labo` veut dire : les commandes et les sorties
ont été relevées dans le conteneur `lab/mlops` (`x.sh` ou `py.sh`), aux versions de
`versions.env`, jamais sur le PC lui-même. Les tests du moteur se lancent avec
`make test-mlsim` (`node --test tests/mlsim/`), le contrôle des modules du Labo ML avec
`make check-labo-ml` (`node tools/check_labo.mjs --domaine mlops`), qui sort en erreur tant que
`theme/sim/ml/engine.js` n'existe pas.
