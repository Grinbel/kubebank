# Écrire une question pour kubebank

Ce guide décrit le format d'une question, la façon de la vérifier et le ton du livre. Le
script `build.py` contrôle le format : il refuse de construire le site tant qu'une question
ne le respecte pas. La commande `python3 build.py --check` donne la liste des défauts.

## Le lecteur

Le lecteur prépare un entretien d'embauche pour un poste mid-level ou senior. Il connaît
Linux, Docker et le shell. Il lit chaque réponse une seule fois, souvent fatigué, et doit
ensuite pouvoir la redire à voix haute et tenir trois relances. Chaque réponse vise ce
résultat et s'arrête quand il est atteint.

## Un fichier par question

Une question est un fichier Markdown dans le dossier de son chapitre,
`content/<chapitre>/<nom-court>.md`. Le nom du fichier est libre, en minuscules avec des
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
| `id` | Identifiant unique et définitif, en minuscules, chiffres et tirets, préfixé par le chapitre (`svc-`, `pod-`, `sched-`). Il sert d'ancre dans les URL et de clé pour les notes du lecteur : on ne le change plus après publication. |
| `titre` | La question telle qu'un intervieweur la pose à l'oral, terminée par un point d'interrogation. |
| `niveau` | De 1 à 5 : 1 Fondamentaux, 2 Mid-level, 3 Mid-level confirmé, 4 Senior, 5 Expert. |
| `tags` | Une à quatre étiquettes en minuscules. |
| `verifie` | `cluster` si les commandes et les sorties ont été relevées sur le laboratoire ; `docs` si la réponse s'appuie seulement sur la documentation officielle. |

### Les sections, dans cet ordre

| Section | Obligatoire | Contenu |
|---|---|---|
| Ce que l'intervieweur cherche | oui | Deux ou trois phrases : ce que la question teste, et la réponse qui inquiète un jury. |
| Réponse en 30 secondes | oui | Ce qu'on dit à voix haute, en 130 mots au plus. Des phrases complètes, pas de liste. |
| Comprendre | oui | L'explication développée, de 250 à 600 mots hors code. |
| Vérifie-le toi-même | si `verifie: cluster` | Les commandes à rejouer et les sorties relevées. |
| Idée reçue | non | Une croyance fausse et répandue, citée entre guillemets, puis réfutée. |
| Relances probables | oui | Deux à quatre questions de relance, chacune en gras suivie d'une réponse de deux ou trois phrases. |
| Ce qui distingue une réponse senior | niveaux 4 et 5 | Ce qu'un senior ajoute : un arbitrage, une limite, un chiffre, un incident vécu. |
| Sources | oui | Les sources primaires, chacune marquée `#link`. |

## Comment une réponse enseigne

Ces règles viennent de ce que la recherche sait de l'apprentissage. Elles sont détaillées
et sourcées dans `content/pages/methode.md`.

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

**Par une source primaire.** La documentation officielle du projet, son dépôt, une
spécification. Un blog tiers, un forum ou une réponse d'IA n'est pas une source. Les
domaines admis sont listés dans `content/book.yml`. Tout numéro de version, toute valeur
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

Une action par bloc `bash`. Sous chaque bloc, une liste explique **chaque option** utilisée,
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

`[[id]]` dans la prose devient un lien vers la question, avec son titre. Le script refuse
un renvoi vers un identifiant qui n'existe pas.

## Le glossaire

Le fichier `content/glossaire.yml` liste les termes que les réponses en 30 secondes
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

Un entretien est un fichier dans `content/entretiens/`, avec l'en-tête `id`, `titre`,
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
