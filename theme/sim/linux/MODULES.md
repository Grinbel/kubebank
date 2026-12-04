# Écrire un module du simulateur Linux

Ce document dit comment écrire un module du laboratoire Linux, tel que le moteur
(`theme/sim/linux/engine.js`) l'accepte et que l'interface (`theme/sim/linux/ui.js`)
l'affiche. Il complète deux autres documents :

- `ENGINE.md` donne la référence complète du moteur (chaque question, objectif, action, outil
  et diagnostic) ;
- `theme/sim/MODULES.md` §12 fixe le contrat commun aux simulateurs (publication, page unique,
  préfixes).

Tout ce qui suit a été vérifié sur les 14 modules de `tests/linsim/exemples/` : le contrôle
`check_labo` passe, et l'interface montre chaque exercice en échec puis résolu.

## 1. Fichier, chargement, publication

- **Emplacement et nom.** Un module est un fichier `content/linux/labo/NN-<id>.yml`. `NN` est
  le numéro sur deux chiffres ; `<id>` doit être l'`id` du module (`check_labo` refuse un autre
  nom). Écris l'id en minuscules, chiffres et tirets.
- **Construction.** `python3 build.py` construit `docs/linux/labo.html` et l'onglet « Simulateur
  Linux » de `dist/sysbank.html`.
- **Ce qui est retiré à la publication.** `build.py` enlève `solution`, `erreurs_typiques` et
  `preuve_moteur`, et ajoute `empreintes` (FNV-1a) à leur place. **La solution n'arrive donc
  jamais dans la page.** Le moteur juge contre les empreintes. L'interface n'affiche aucune
  valeur attendue : elle montre le diagnostic du moteur et trois indices.
- **Écrire les modes entre guillemets.** Un mode s'écrit `"0750"`, jamais `0750` sans
  guillemets : YAML lirait 488 en décimal. `verifierModule` refuse un mode non cité.

## 2. Champs du module

| Champ | Obligatoire | Rôle dans l'interface |
|---|---|---|
| `id` | oui | route `#/linux/<id>/…`, clé de progression |
| `numero` | conseillé | ordre et pastille de la carte |
| `titre` | oui | carte, fil d'Ariane |
| `resume` | non | une phrase sous le titre, sur la carte |
| `exercices` | oui | liste, dans l'ordre affiché |

## 3. Champs communs à tout exercice

| Champ | Obligatoire | Rôle |
|---|---|---|
| `id` | oui | `[a-z0-9-]`, unique dans le module ; route `#/linux/<module>/<id>` |
| `titre` | oui | titre de la page, pastille des étapes |
| `type` | oui | un des neuf types (sections 7 à 15) |
| `consigne` | oui | ce que l'apprenant doit faire. Le texte accepte `` `code` `` et `**gras**`. |
| `concept` | conseillé | encadré « Le concept », ouvert tant qu'il n'y a pas eu d'essai. Paragraphes séparés par une ligne vide. |
| `types_erreur` | conseillé | étiquettes pour l'auteur ; l'interface ne les montre pas |
| `champs` | selon le type | questions de prédiction (section 4) ; obligatoires pour `calcul` |
| `objectifs` | selon le type | ce que le système doit vérifier (section 5) |
| `modifiable` | selon le type | ce que l'apprenant a le droit de changer (section 6) |
| `indices` | oui en pratique | exactement trois phrases par jeu (section 4.3) ; obligatoires pour `panne` |
| `visuel` | non | `{grille: "0755", libelle?, type?}` : grille de bits en lecture seule. `verifierModule` refuse une grille qui montre une valeur de la solution. |
| `solution` | oui | la réponse au format du type ; jamais publiée |
| `erreurs_typiques` | conseillé | `[{nom, reponse, code, ou?, objectif?}]` (section 16) ; jamais publiées |

Un exercice `arbre-fs`, `processus`, `redirections` ou `panne` doit avoir au moins un
objectif ou un champ. L'état de départ doit échouer avec un diagnostic localisé (un `ou` non
vide) : `check_labo` refuse un départ qui réussit déjà.

## 4. Champs de prédiction (`champs`)

Chaque champ pose une question que le moteur sait calculer : il juge seul la réponse de
l'apprenant. Les questions et leurs `entree` sont dans `ENGINE.md` §10.1, §18.3 et §19.4.

```yaml
champs:
  - {id: a, libelle: "a) -rwsr-x--- en octal", question: mode-octal, entree: {symbolique: "-rwsr-x---"}, saisie: octal}
```

| Clé | Rôle |
|---|---|
| `id` | unique dans l'exercice ; c'est aussi la clé de la réponse (`{a: "4750"}`) |
| `libelle` | intitulé affiché (accepte `` `code` ``) |
| `question` | nom d'une question du moteur (`verifierModule` refuse une question inconnue) |
| `entree` | les données de la question |
| `saisie` | le contrôle affiché (tableau ci-dessous). Sans `saisie`, l'interface choisit d'après la question. |
| `choix` | liste de choix pour `saisie: choix` (section 4.2) |
| `aide` | texte d'exemple dans un champ vide (n'y mets jamais la réponse) |
| `depart` | valeur préremplie |
| `visuel` | grille de bits en lecture seule, au-dessus du contrôle |
| `indices` | indices propres à ce champ (section 4.3) |

### 4.1 Saisies reconnues par l'interface

| `saisie` | Contrôle affiché | Valeur envoyée |
|---|---|---|
| `texte` | champ texte | la chaîne, sans espaces aux bords |
| `nombre` | champ texte, clavier numérique sur mobile | la chaîne (le moteur la convertit) |
| `octal` | grille cliquable de 12 bits (setuid, setgid, sticky, rwx ×3) et champ octal | `"0750"` |
| `choix` | boutons radio jusqu'à 4 choix, liste déroulante au-delà | la `valeur` choisie |
| `ouinon` | deux boutons radio, oui et non | `oui` ou `non` |
| `errno` | liste : `ok` puis EPERM, ENOENT, … ELOOP, EADDRINUSE (`LinuxSim.errno`) | `ok` ou le nom |

L'interface refuse toute autre saisie (`core.verifierModule`, appelé par `check_labo`).

Sur la grille octale, en cas d'erreur :

- après « Vérifier », le bloc (propriétaire, groupe, autres ou spéciaux) que désignent les
  `bits` du diagnostic est encadré en rouge ;
- à partir du deuxième indice, le bit lui-même est encadré aussi.

### 4.2 `choix`

Le moteur n'expose pas les choix de ses questions. L'interface a donc ses listes par défaut,
avec les valeurs que le moteur compare (`ENGINE.md`) :

| Question | Choix par défaut |
|---|---|
| `proc-etat` | R, S, D, T, Z, disparu |
| `proc-issue` | termine, ignore, gestionnaire, arrete, continue, en-attente, sans-effet, non-recu |
| `unite-etat` | active, inactive, failed, activating, deactivating |
| `unite-resultat` | success, exit-code, signal, core-dump, timeout, start-limit-hit, oom-kill, resources |
| `unite-job` | done, failed, dependency, timeout, canceled, skipped, aucun |
| `cible-atteinte` | multi-user.target, graphical.target, rescue.target, emergency.target, aucune |
| `ns-isole` | isole, partage |
| `ns-signal` | delivre, ignore |
| `use-cellule` | utilisation, saturation, erreurs |
| `propagation` | visible, invisible |
| `res-portee` | locale, globale, aucune |
| `res-allocation` | reussit, echoue |

Pour une autre question en `saisie: choix`, ou pour proposer d'autres libellés, donne
`choix`. Les trois formes s'acceptent et se mélangent :

```yaml
choix: [active, failed]                          # valeur = libellé
choix: [[locale, "locale (cgroup)"], [globale, "globale"]]
choix: [{valeur: oui, libelle: "il survit"}, {valeur: non, libelle: "il meurt"}]
```

Une `saisie: choix` sans `choix` sur une question qui n'a pas de liste par défaut est refusée
par `check_labo`.

### 4.3 Indices

Il y a toujours trois indices, révélés un par un ; ils s'adressent à quelqu'un qui cherche et ne
contiennent jamais la valeur attendue. `check_labo` exige exactement trois phrases par jeu. Il
refuse aussi un indice qui contient un nombre de deux chiffres ou plus présent dans la
solution.

L'interface cherche le jeu d'indices dans cet ordre, et prend le premier trouvé :

1. `indices` du champ que désigne le diagnostic (`ou.genre: champ`) ;
2. `indices` de l'exercice.

Dans chacun, `indices` peut être :

- une liste de trois phrases ;
- un dictionnaire, lu dans cet ordre : clé du sous-type du champ (`calcul-octal`,
  `soustraction`, `statut-sortie`), puis clé du code du diagnostic (`FS_COMPOSANT_SANS_X`…),
  puis clé `"*"`.

Si rien ne correspond, elle prend les indices génériques du diagnostic du moteur. Le compteur
d'indices repart à zéro quand le diagnostic change de code ou d'emplacement.

## 5. Objectifs (`objectifs`)

`objectifs: [{id, type, …}]` : la liste des types et de leurs champs obligatoires est dans
`ENGINE.md` §10.2, §18.3 et §19.3. Chaque objectif figure dans le verdict avec ✓ ou ✗ et son
constat. Le texte affiché est `libelle` s'il est donné, sinon une phrase tirée de ses champs
(par exemple « alice : lire /srv/demo/projet/notes.txt réussit »). Donne `libelle` quand la
phrase par défaut ne dit pas l'intention :

```yaml
- {id: bob-refuse, type: acces, acteur: bob, op: lire, chemin: /srv/demo/projet/notes.txt, attendu: EACCES, libelle: "bob ne voit pas les notes"}
```

## 6. Ce qui est modifiable (`modifiable`)

Pour tous les types sauf `processus`, `modifiable` est une liste de règles :

```yaml
modifiable:
  - {cible: /srv/demo/projet, champs: [mode]}            # un fichier, un champ
  - {cible: /etc/sysctl.d/, champs: [contenu]}            # « / » final : tout fichier de ce répertoire
  - {cible: "cgroup:system.slice/api.service", champs: [memory.max, memory.high]}
  - {commandes: [truncate, kill, "systemctl restart"]}   # commandes du terminal permises
```

Le moteur rejette tout ce qui sort de ces règles (`OBJ_MODIF_INTERDITE`). L'interface ne
dessine un éditeur que pour ce qui est permis. Une commande refusée par le moteur s'affiche
comme refusée et n'est pas gardée. Éditeur affiché selon le champ :

| Champ | Éditeur |
|---|---|
| `mode` | grille de 12 bits et champ (octal, ou symbolique comme `g+x`) |
| `umask` | champ octal |
| `proprio`, `groupe`, `cible` et les autres valeurs simples | champ texte. Un entier sans zéro de tête est envoyé comme nombre. |
| `acl` | une entrée par ligne (`user:bob:r--`) |
| `groupes`, `groupes_session`, `options`, `attributs`, `subtree_control`, `fds` | liste séparée par des virgules |
| `capabilities` | liste, ou `all` |
| `userns` | deux zones, `uid_map` et `gid_map`, une ligne `dedans hôte nombre` par entrée |
| `arrete`, `supprime`, `memory.oom.group` | case à cocher |
| `contenu` | éditeur de fichier avec numéros de ligne |

La valeur de départ est lue dans l'exercice. Seuls les champs que l'apprenant a changés partent
au moteur.

Préfixes de `cible`, comme dans `ENGINE.md` §11 et §19.3 : un chemin (`/srv/x`), `acteur:<id>`,
`utilisateur:<nom>`, `montage:<point>`, `processus:<pid>`, `cgroup:<chemin>`, `tmpfs:<point>`,
`sysctl`, `machine`.

## 7. Type `calcul`

Des questions seulement ; chaque champ est vérifié à part.

```yaml
- id: modes-et-statuts
  titre: "Modes, umask et statut"
  type: calcul
  consigne: "Remplis les quatre champs."
  visuel: {grille: "0755"}
  champs:
    - {id: a, libelle: "a) -rwsr-x--- en octal", question: mode-octal, entree: {symbolique: "-rwsr-x---"}, saisie: octal}
    - {id: b, libelle: "b) 0640 comme ls -l", question: mode-symbolique, entree: {octal: "0640", type: f}, saisie: texte}
    - {id: c, libelle: "c) open avec 0666 sous umask 0033", question: umask-resultat, entree: {demande: "0666", umask: "0033"}, saisie: octal}
    - {id: d, libelle: "d) $? après un processus tué par SIGKILL", question: statut-sortie, entree: {fin: {signal: SIGKILL}}, saisie: nombre}
  indices: ["…", "…", "…"]
  solution: {a: "4750", b: "-rw-r-----", c: "0644", d: "137"}
  erreurs_typiques:
    - {nom: "setuid oublié", reponse: {a: "0750", b: "-rw-r-----", c: "0644", d: "137"}, code: CALC_OCTAL, ou: {id: a}}
```

Ce que montre l'interface :

- chaque champ juste ou faux est marqué ✓ ou ✗, avec le titre du diagnostic ;
- un champ vide est marqué « à remplir » ;
- les indices portent sur le champ que désigne le diagnostic.

## 8. Type `ordre`

```yaml
- id: fork-exec-wait
  titre: "fork, exec, exit, wait"
  type: ordre
  consigne: "Range les étapes dans l'ordre où elles se produisent."
  elements:
    - {id: recolte, libelle: "Le parent récupère le statut"}
    - {id: exec, libelle: "L'enfant exécute un autre programme"}
    - {id: fork, libelle: "Le parent crée l'enfant"}
    - {id: exit, libelle: "L'enfant se termine"}
  rendu: liste              # liste (défaut), pile ou frise
  indices: ["…", "…", "…"]
  solution: [fork, exec, exit, recolte]
  preuve_moteur: { … }      # facultatif : ENGINE.md §12
```

- **Ordre de départ.** `elements` est affiché tel quel. Il ne doit pas déjà être dans l'ordre
  de la solution. `depart: [ids]` impose un autre ordre initial.
- **Champs d'un élément.** `libelle` et, en option, `detail` (une ligne en petit).
- **Éléments interchangeables.** `groupes_libres: [[a, b]]` déclare des listes d'ids que le
  moteur accepte dans n'importe quel ordre.
- **Au clavier.** Espace ou Entrée saisit un élément, les flèches le déplacent. Il y a aussi
  les boutons ↑ et ↓ (← et → en `frise`).
- **Après vérification.** Les positions fausses (`ou.rangs`) sont marquées « mal placé ».

## 9. Type `arbre-fs`

Système de fichiers (`ENGINE.md` §3), acteurs, objectifs d'accès.

```yaml
- id: projet-du-groupe
  titre: "Le projet du groupe dev"
  type: arbre-fs
  consigne: "alice (groupe dev) doit lire notes.txt ; bob, hors du groupe, ne doit rien voir."
  systeme:
    utilisateurs: [{nom: alice, groupes: [dev]}, {nom: bob, groupes: []}]
    groupes: [{nom: dev}]
    arbre:
      - {chemin: /srv/demo, type: d, mode: "0755", proprio: root, groupe: root}
      - {chemin: /srv/demo/projet, type: d, mode: "0700", proprio: root, groupe: dev}
      - {chemin: /srv/demo/projet/notes.txt, type: f, mode: "0640", proprio: root, groupe: dev, contenu: "réunion lundi\n"}
  acteurs:
    - {id: alice, utilisateur: alice}
    - {id: bob, utilisateur: bob}
  modifiable:
    - {cible: /srv/demo/projet, champs: [mode]}
  objectifs:
    - {id: alice-lit, type: acces, acteur: alice, op: lire, chemin: /srv/demo/projet/notes.txt, attendu: ok}
    - {id: bob-refuse, type: acces, acteur: bob, op: lire, chemin: /srv/demo/projet/notes.txt, attendu: EACCES}
  indices: ["…", "…", "…"]
  solution:
    modifications:
      /srv/demo/projet: {mode: "0750"}
```

Pour ouvrir une console, ajoute `{commandes: [chmod, chown, …]}` à `modifiable`, et en option
`console: <acteur>` (root par défaut).

Ce que montre l'interface :

- **l'arbre** : mode symbolique (`+` pour une ACL), propriétaire, liens symboliques, attributs,
  montages, processus qui tiennent des fichiers ;
- **l'inode sélectionné**, avec sa grille de bits ;
- **les acteurs** : utilisateur, groupes, umask, capabilities, user namespace ;
- **l'éditeur** des cibles modifiables, et la console.

Après « Vérifier », la résolution du chemin de l'objectif en échec est rejouée composant par
composant (`detail.etapes`) : ✓ en vert, ✗ en rouge sur le composant qui refuse. Sur l'inode
de ce composant, la classe que le noyau a appliquée (`ou.classe`) est encadrée, et l'éditeur
du fichier en cause est entouré de rouge. Chaque objectif d'accès a un bouton « rejouer ».

## 10. Type `processus`

Départ, programme daté, frise (`ENGINE.md` §5). Ici `modifiable` est un **objet** :

```yaml
- id: recolter-enfant
  titre: "Récolter son enfant"
  type: processus
  consigne: "Ajoute au programme du parent ce qu'il faut pour qu'il ne reste aucun zombie, puis donne le statut de l'enfant."
  depart:
    pid_base: 1000
    processus:
      - {pid: 1, comm: systemd, recolte: true}
      - {pid: 900, ppid: 1, comm: serveur}
  programme:
    - {t: 1, pid: 900, action: fork}
    - {t: 2, pid: 1000, action: exec, comm: tache}
    - {t: 3, pid: 1000, action: exit, code: 3}
    - {t: 5, pid: 900, action: sommeil}
  modifiable: {actions: [wait], ajouts: true}    # aussi : programme: [rangs], depart: [pids]
  champs:
    - {id: statut, libelle: "Statut de l'enfant vu par le parent", question: proc-statut, entree: {pid: 1000}, saisie: nombre}
  objectifs:
    - {id: pas-de-zombie, type: aucun-zombie}
  indices: ["…", "…", "…"]
  solution:
    statut: "3"
    modifications:
      ajouts:
        "900": [{t: 4, action: wait}]
```

Pour les ajouts, mets le PID en clé (`"900": […]`) : un PID écrit en valeur est un nombre de la
solution, et les indices ne peuvent plus le nommer.

`modifiable` détermine ce que l'interface laisse faire :

| Clé | Ce que l'interface permet |
|---|---|
| `programme: [rangs]` | modifier, supprimer ou rétablir ces lignes |
| `actions` | la palette du formulaire d'ajout. Sans `actions`, toutes les actions de `ENGINE.md` §5 sont proposées. |
| `ajouts: true` | ajouter des actions, avec PID, instant `t` et champs de l'action |

Sous le programme, l'interface montre :

- l'arbre des processus à l'instant t, avec l'état R S D T Z, les uid, pgid et sid, le
  terminal, les signaux en attente et le masque ;
- la table des descripteurs du processus choisi (fichier, tube, terminal, socket,
  close-on-exec) ;
- une frise des événements, avec un curseur, lecture et pas à pas.

Après vérification, le processus, le descripteur et la ligne du programme désignés par le
diagnostic sont marqués en rouge.

Écart de nommage : la trace du moteur appelle `exit` l'événement de fin, alors que
`ENGINE.md` parle de `fin`. L'interface accepte les deux.

## 11. Type `redirections`

```yaml
- id: sortie-et-erreurs
  titre: "Sortie et erreurs dans le même fichier"
  type: redirections
  consigne: "Corrige la ligne pour que journal reçoive la sortie et les erreurs de ls, et que rien n'arrive au terminal."
  systeme:
    arbre:
      - {chemin: /srv/demo, type: d, mode: "0777", proprio: root, groupe: root}
      - {chemin: /srv/demo/existe, type: f, mode: "0644", proprio: root, groupe: root}
  acteur: {id: alice, utilisateur: alice, cwd: /srv/demo}
  ligne_depart: "ls existe absent 2>&1 > journal"
  objectifs:
    - {id: journal-complet, type: fichier-contient, chemin: /srv/demo/journal, contient: ["existe", "cannot access"]}
    - {id: terminal-muet, type: terminal, vide: true}
  indices: ["…", "…", "…"]
  solution: {ligne: "ls existe absent > journal 2>&1"}
```

`pipefail: true` active `set -o pipefail`. La grammaire et les commandes sont dans `ENGINE.md`
§6.

Ce que montre l'interface :

- une carte par étage du tube : argv, redirections de gauche à droite (✓ ou errno), table
  des descripteurs après les redirections, statut, SIGPIPE ;
- le terminal (stderr en rouge), les fichiers écrits, `$?` et `PIPESTATUS`.

« Exécuter » rejoue la ligne sans compter d'essai. Après vérification, l'étage, la
redirection (`ou.etage`, `ou.rang`) et le descripteur désignés sont marqués.

## 12. Type `unites-systemd`

Des fichiers d'unité, des programmes simulés et un scénario (`ENGINE.md` §18).

```yaml
- id: requires-sans-after
  titre: "La base n'est pas prête"
  type: unites-systemd
  consigne: "Corrige web.service pour qu'il ne lance son programme qu'une fois la base démarrée."
  fichiers:
    /etc/systemd/system/web.service: |
      [Unit]
      Description=Service web
      Requires=db.service

      [Service]
      ExecStart=/srv/demo/web
    /etc/systemd/system/db.service: |
      [Unit]
      Description=Base de données

      [Service]
      Type=notify
      ExecStart=/srv/demo/db
  programmes:
    /srv/demo/web: {exige_pret: [db.service]}
    /srv/demo/db: {notify: true, pret_apres: 3s}
  daemon_reload: auto
  scenario: ["systemctl start web"]
  duree: 10s
  modifiable:
    - {cible: /etc/systemd/system/web.service, champs: [contenu]}
  objectifs:
    - {id: ordre, type: avant, a: db.service, b: web.service}
    - {id: web-actif, type: etat-unite, unite: web.service, attendu: active}
  indices: ["…", "…", "…"]
  solution:
    modifications:
      /etc/systemd/system/web.service:
        contenu: |
          [Unit]
          Description=Service web
          Requires=db.service
          After=db.service

          [Service]
          ExecStart=/srv/demo/web
```

- **Fichiers modifiables.** `champs: [contenu]` rend un fichier modifiable, `champs: [supprime]`
  autorise sa suppression. Une cible qui finit par `/` permet de créer un nouveau fichier dans
  ce répertoire (`Nouveau fichier dans …`).
- **Terminal.** `{commandes: ["systemctl enable", …]}` ouvre le terminal. Les lignes du
  `scenario` y apparaissent, marquées « (scénario) ».

Ce que montre l'interface :

- **le graphe des unités.** Les colonnes suivent l'ordre After=/Before=. Chaque relation a son
  trait, avec une légende :

  | Relation | Trait |
  |---|---|
  | Wants= | fin, bleu |
  | Requires= | épais, bleu |
  | Requisite= | épais, cyan |
  | BindsTo= | très épais, violet |
  | PartOf= | tirets, violet |
  | Conflicts= | pointillés, rouge |
  | After= / Before= | tirets orange, flèche pleine |

  La couleur de chaque nœud donne l'état de l'unité.
- **la pile des fichiers** de l'unité choisie : fichier principal puis drop-ins, et pour chaque
  directive ses affectations (fichier:ligne) et celle qui l'emporte ;
- **le chronogramme**, après vérification : jobs, lancements, états, avec « Rejouer le
  démarrage » qui anime le graphe, et le journal.

Le fichier et la ligne désignés par le diagnostic (`ou.fichier`, `ou.ligne`) sont marqués dans
la marge de l'éditeur. L'unité en cause clignote dans le graphe.

## 13. Type `demarrage`

Même forme que `unites-systemd`. Le scénario redémarre la machine (`ENGINE.md` §18.4). Les
clés propres au démarrage sont `noyau: {sysctl, modules, cmdline}`, `fstab`, `initramfs`, les
fichiers de `/etc/sysctl.d/`, `/etc/modules-load.d/` et `/etc/default/grub`.

```yaml
- id: sysctl-persistant
  titre: "Un réglage qui s'oublie"
  type: demarrage
  consigne: "vm.swappiness doit valoir 10 après chaque redémarrage. Un fichier de l'éditeur fixe déjà cette clé ; ne le modifie pas."
  noyau: {sysctl: {vm.swappiness: "60"}}
  fichiers:
    /etc/sysctl.d/90-editeur.conf: |
      # Réglages de l'éditeur
      vm.swappiness = 60
  modifiable:
    - {cible: /etc/sysctl.d/, champs: [contenu]}
    - {commandes: [sysctl]}
  objectifs:
    - {id: valeur, type: sysctl, cle: vm.swappiness, valeur: "10"}
  indices: ["…", "…", "…"]
  solution:
    modifications:
      /etc/sysctl.d/99-swap.conf:
        contenu: |
          vm.swappiness = 10
```

La séquence de démarrage (firmware, chargeur, noyau, initramfs, racine, systemd, puis les
cibles) reste neutre avant « Vérifier ». Ensuite elle est colorée d'après le dernier
démarrage : ✓ jusqu'à l'étape qui casse (✗ rouge), le reste grisé. L'interface montre aussi
`/proc/cmdline`, la console, les sysctl et les modules chargés, et le journal du démarrage.

## 14. Type `ressources`

Machine, cgroups v2, processus avec leur charge (`ENGINE.md` §19).

```yaml
- id: oom-du-cgroup
  titre: "Le service tué par sa propre limite"
  type: ressources
  consigne: "Prédis la portée de l'OOM, puis règle sa limite pour qu'il tienne la minute."
  machine: {ram: 2G, swap: 0, cpus: 2}
  cgroups:
    - {chemin: system.slice/api.service, memory.max: 100M}
  processus:
    - {pid: 1201, comm: api, cgroup: system.slice/api.service, charge: {anon: [40M, "+2M/s", 160M]}}
    - {pid: 1202, comm: api-worker, cgroup: system.slice/api.service, charge: {anon: 30M}}
  duree: 60
  modifiable:
    - {cible: "cgroup:system.slice/api.service", champs: [memory.max, memory.high]}
  champs:
    - {id: portee, libelle: "Portée de l'OOM au départ", question: res-portee, entree: {}, saisie: choix}
  objectifs:
    - {id: api-vivant, type: survit, pid: 1201}
    - {id: pas-oom, type: aucun-oom, cgroup: system.slice/api.service}
  indices: ["…", "…", "…"]
  solution:
    portee: locale
    modifications:
      "cgroup:system.slice/api.service": {memory.max: 256M}
```

Avant « Vérifier », l'interface montre la configuration : machine, sysctl, cgroups et leurs
limites, processus et leur charge. Après, elle montre la simulation seconde par seconde, avec
un curseur :

- la mémoire de la machine, empilée : noyau, anonyme, shmem, cache, libre ;
- une jauge par cgroup, avec les seuils memory.high (tirets orange) et memory.max (trait
  rouge) ; les marques freiné, bridé et OOM ; les compteurs de `memory.events` et
  `nr_throttled` ;
- les processus avec RSS, oom_score et oom_score_adj ;
- pour chaque OOM, la table des candidats avec la victime ;
- les événements et les messages du noyau.

Le curseur se place une seconde avant l'instant du diagnostic (`ou.instant`), quand la jauge
touche la limite. Le cgroup et le fichier en cause (`ou.chemin`, `ou.fichier`) sont marqués.

## 15. Type `panne`

Une machine cachée, des outils de mesure, un diagnostic à poser, puis une correction.

```yaml
- id: disque-plein
  titre: "/var est plein"
  type: panne
  consigne: "/var est plein alors que du n'y trouve presque rien. Trouve la cause, puis rends de l'espace sans arrêter le service."
  machine:
    systeme:
      montages:
        - {point: /, fs: ext4, options: [rw]}
        - {point: /var, fs: ext4, options: [rw], source: /dev/vdb1, taille: 1G}
      arbre:
        - {chemin: /var/log, type: d, mode: "0755", proprio: root, groupe: root}
      processus:
        - {pid: 2001, comm: app, utilisateur: bob, fds: [{fd: 3, chemin: /var/log/app.log, supprime: true, taille: 900M}]}
  outils: [df, du, lsof, ps, ls]
  modifiable:
    - {commandes: [truncate, kill]}
  diagnostic:
    objets: ["/var", "/var/log", "pid:2001"]
    causes:
      - {id: supprime-ouvert, libelle: "Un fichier supprimé est encore ouvert"}
      - {id: inodes, libelle: "Plus d'inode libre"}
    piste: {outil: lsof}
  objectifs:
    - {id: espace-rendu, type: espace, point: /var, libre_min: 500M}
    - {id: service-vivant, type: vivant, pid: 2001}
  indices: ["…", "…", "…"]
  solution:
    diagnostic: {objet: "pid:2001", cause: supprime-ouvert}
    commandes: [": > /proc/2001/fd/3"]
```

- **Variantes.** Une panne systemd met ses unités dans `machine.systeme.arbre` et ses
  programmes dans `machine.systemd`. Une panne de ressources met sa définition dans
  `machine.ressources` (exemples `10-` et `13-` de `tests/linsim/exemples/`).
- **Outils.** `outils` liste les outils du terminal (`ENGINE.md` §7, §18.2, §19.5). Chaque
  outil devient un bouton qui préremplit sa commande, avec un compteur d'usages.
- **Diagnostic.** `diagnostic.causes` doit être une liste de `{id, libelle}`. L'apprenant pose
  son diagnostic avec deux listes (objet, cause), puis corrige avec les commandes ou les
  éditeurs que permet `modifiable`.

Ce que montre l'interface :

- le terminal a un historique (↑ ↓), et `clear` vide l'écran ;
- chaque commande est rejouée par le moteur, qui fournit la sortie ;
- tant que le diagnostic est faux, le verdict dit seulement « le système ne fonctionne pas
  encore » et désigne l'outil à regarder (`piste`) : le point de panne reste caché ;
- quand le diagnostic est juste, les objectifs et le diagnostic complet apparaissent.

## 16. Erreurs typiques

```yaml
erreurs_typiques:
  - {nom: "lecture sans traversée", reponse: {modifications: {/srv/demo/projet: {mode: "0740"}}}, code: FS_COMPOSANT_SANS_X, objectif: alice-lit}
  - {nom: "setuid oublié", reponse: {a: "0750"}, code: CALC_OCTAL, ou: {id: a}}
```

`check_labo` évalue chaque `reponse` et vérifie trois choses :

- le code du diagnostic principal est bien `code` ;
- chaque clé de `ou` vaut ce que dit le diagnostic ;
- si `objectif` est donné, c'est bien le premier objectif en échec.

`reponse` a la même forme que `solution`. Écris au moins une erreur typique par confusion
connue : c'est ce qui prouve que le diagnostic et les indices visent juste.

## 17. Contrôler un module

Depuis `sysbank/` :

```sh
python3 build.py
node tools/check_labo.mjs --domaine linux
node tools/check_labo.mjs --domaine linux --dossier tests/linsim/exemples
```

- `python3 build.py` construit `docs/` et `dist/`.
- `--domaine linux` contrôle les modules du simulateur Linux seulement.
- `--dossier <chemin>` contrôle un autre dossier de modules que `content/linux/labo/`.

`check_labo` appelle `LinuxSim.exercise.verifierModule` (`ENGINE.md` §12), puis
`core.verifierModule` de l'interface. Ce dernier refuse ce que la page ne saurait pas
afficher : un type inconnu, une saisie inconnue, une `saisie: choix` sans choix, un `ordre`
sans `elements`, une cause de panne sans `id` ou sans `libelle`. Ensuite il évalue le départ,
la solution et chaque erreur typique.
