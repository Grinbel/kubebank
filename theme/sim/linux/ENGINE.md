# Moteur du simulateur Linux (LinuxSim) — référence de l'API

Ce document décrit tout ce que l'interface et les exercices peuvent utiliser du moteur
`theme/sim/linux/engine.js`. Ce qui n'y figure pas est interne et peut changer. Le moteur ne
touche jamais au DOM : il reçoit un état en JSON (arbre de fichiers, table de processus et
programme, ligne de shell, machine complète), le fait évoluer pas à pas et renvoie des objets
JSON (résultats, événements, diagnostics, sorties de terminal). L'affichage est entièrement du
ressort de l'interface.

Le comportement suit le noyau Linux 6.12 (résolution de chemin, contrôle d'accès, execve,
signaux, tubes), coreutils 9.7, bash 5.2, util-linux et procps-ng tels qu'installés dans la VM
de labo `lab/linux` (Debian 13, systemd 257). Chaque règle cite sa source dans le code (page de
manuel de man7.org, documentation de docs.kernel.org, fonction du noyau) ou la mesure faite dans
la VM le 2026-12-04. Chaque écart volontaire est listé à la section « Simplifications ».

Ce moteur couvre les familles M01 à M07 du programme (`.cache/sysbank/linux-labo-programme.md`
§2.1 à §2.3). Les familles suivantes s'y ajoutent par `LinuxSim.register`, sans toucher au
cœur : voir la section 15, « Étendre le moteur ». Le sous-système `systemd` (unités, services,
journald, démarrage et noyau, familles M10 à M12, §2.4 et §2.7) est décrit à la section 18 ;
le sous-système `ressources` (mémoire et OOM, cgroups v2, namespaces, performance, familles
M08, M09, M13, M14 et les pannes M15, §2.5, §2.6 et §2.8) à la section 19.

## Sommaire

1. Chargement
2. Vue d'ensemble
3. Le système de fichiers (format `systeme`)
4. Identités et opérations sur les fichiers
5. Processus : départ, programme, frise
6. Shell : une ligne avec tubes et redirections
7. Machine et terminal simulé
8. Événements pas à pas
9. Diagnostics et indices gradués
10. Calculs, objectifs, lint
11. Exercices : `LinuxSim.exercise.evaluate`
12. Contrôles d'auteur : `verifierModule`, `verifierPreuve`
13. Fidélité : ce qui est modélisé, avec les sources
14. Simplifications
15. Étendre le moteur
16. Tests et oracle
17. Annexe : catalogue des diagnostics
18. Sous-système `systemd` : unités, services, journald, démarrage
19. Sous-système `ressources` : mémoire, cgroups v2, namespaces, performance

## 1. Chargement

- Navigateur : `<script src="assets/sim/linux/engine.js">` expose `window.LinuxSim`. Aucune
  autre déclaration globale (forme UMD, MODULES.md §12.3).
- Node : `const LinuxSim = require('theme/sim/linux/engine.js')`.
- Pas de dépendance. Le noyau commun `theme/sim/core.js` (empreintes) n'est pas chargé par le
  moteur : l'appelant le passe à `evaluate` (`{ core }`).
- Le fichier est la concaténation de parties numérotées (A socle, B fichiers, C processus,
  D shell, E rendu et terminal, F catalogue, calculs, objectifs et lint, G exercices, H
  sous-système systemd, I sous-système ressources) dans une seule fonction.

## 2. Vue d'ensemble

| Espace | Rôle |
|---|---|
| `LinuxSim.register(def)` | ajoute un sous-système (section 15) |
| `LinuxSim.diag` | catalogue des diagnostics, fabrique `make(code, ou, constat)` |
| `LinuxSim.mode` | modes : lecture, octal, symbolique, umask, chmod |
| `LinuxSim.signaux`, `LinuxSim.errno`, `LinuxSim.capabilities` | tables de référence |
| `LinuxSim.fs` | système de fichiers, identités, résolution, opérations, console |
| `LinuxSim.proc` | processus : simulation d'un programme horodaté |
| `LinuxSim.shell` | analyse et exécution d'une ligne de shell |
| `LinuxSim.render` | sorties au format des vrais outils |
| `LinuxSim.machine`, `LinuxSim.term` | machine complète et terminal simulé |
| `LinuxSim.calc` | questions des exercices `calcul` et champs de prédiction |
| `LinuxSim.goals` | objectifs vérifiables |
| `LinuxSim.lint(etat)` | incohérences repérées sans rien exécuter |
| `LinuxSim.exercise` | `evaluate`, `types`, `verifierModule`, `verifierPreuve`, `valeursAffichees`, `scenario` |
| `LinuxSim.systemd` | unités, jobs, services, sockets, timers, journald, démarrage et noyau (section 18) |
| `LinuxSim.ressources` | mémoire, OOM, cgroups v2, namespaces, performance : simulation et rendus (section 19) |

Le moteur est déterministe : temps discret (entier `t`), PID attribués dans l'ordre à partir
de `pid_base`, aucune valeur tirée au hasard, date fixe dans les sorties (« Dec  4 08:40 »).
Deux évaluations de la même configuration donnent le même verdict.

## 3. Le système de fichiers (format `systeme`)

Format du programme §3.3 :

```yaml
systeme:
  utilisateurs: [{nom: alice, groupes: [dev]}, {nom: bob, groupes: []}]
  groupes: [{nom: dev}]
  montages:
    - {point: /, fs: ext4, options: [rw]}
    - {point: /srv/m03/t, fs: tmpfs, options: [rw, noexec, nosuid], inodes: 8, taille: 1M}
  arbre:
    - {chemin: /srv/m02/projet, type: d, mode: "2770", proprio: root, groupe: dev}
    - {chemin: /srv/m02/projet/notes.txt, type: f, mode: "0640", proprio: alice, groupe: dev, contenu: "…"}
    - {chemin: /srv/m02/run.sh, type: f, mode: "4755", interpreteur: /bin/sh}
    - {chemin: /srv/m02/lien, type: l, cible: projet/notes.txt}
    - {chemin: /srv/m02/projet/copie, type: f, lien_dur: /srv/m02/projet/notes.txt}
    - {chemin: /srv/m02/secret, type: f, mode: "0640", acl: ["user:bob:r--", "mask::r--"], attributs: [i]}
    - {chemin: /srv/m02/py, type: f, mode: "0755", capabilities: "cap_net_bind_service=ep"}
    - {chemin: /srv/m03/t/f{n}, type: f, mode: "0644", nombre: 7}        # f1 … f7
    - {chemin: /var/data/vieux, type: f, taille: 2G, sous_montage: true}  # caché sous le montage /var/data
  processus:
    - {pid: 2001, comm: app, utilisateur: bob, fds: [{fd: 3, chemin: /var/log/app.log, supprime: true, taille: 3G}]}
```

- **Comptes.** Ceux de la VM de labo sont toujours connus, avec leurs UID et GID
  (`lab/linux/README.md`, relevés dans `/etc/passwd` de la VM) : root 0, admin 1000 (gid 1001),
  alice 1001 (gid 1002), bob 1002 (gid 1003) ; groupes dev 1000, adm 4, systemd-journal 999.
  `utilisateurs` change seulement les groupes supplémentaires. Dans la VM, bob n'est pas dans
  dev.
- **Modes** : chaînes octales entre guillemets (YAML lit `0755` sans guillemets comme un
  nombre ; `verifierModule` le refuse). Répertoires parents créés en 0755 root:root s'ils ne
  sont pas déclarés. Un montage `tmpfs` a pour racine 1777 root:root, comme `/tmp` de la VM.
- **Tailles** : `taille` accepte `900M`, `3G`, `512K` (puissances de 1024). Un fichier occupe
  des blocs de 4 Kio (`IO Block: 4096` de stat dans la VM).
- **Attributs** : `i` (immuable), `a` (ajout seul) ; **ACL** : entrées au format de
  `setfacl`, masque recalculé s'il n'est pas donné (acl(5)) ; le masque s'affiche dans les bits
  du groupe du mode.
- **`processus`** (facultatif) : processus qui tiennent des fichiers, pour `lsof`, `df` et les
  pannes. Un descripteur `supprime: true` crée un inode sans nom (`nlink` 0) qui occupe ses
  blocs jusqu'à la fermeture. Champs acceptés en plus : `ppid`, `pgid`, `sid`, `tty`,
  `dispositions`, `masque`, `capabilities`, `nnp`.

`LinuxSim.fs.construire(systeme)` renvoie l'état construit `sys` : `{ users, groups, mounts,
inodes, racine, procs, erreurs }`. `sys.erreurs` liste ce qui n'a pas pu être construit (le
lint les reprend). `LinuxSim.fs.copier(sys)` en fait une copie indépendante.

## 4. Identités et opérations sur les fichiers

### 4.1 Acteurs et identités

Un **acteur** est un processus qui agit : `{ id, utilisateur, groupes_session?, umask?,
capabilities?, ambiantes?, heritables?, nnp?, cwd?, uid?, euid?, gid? }`.
`LinuxSim.fs.cred(sys, acteur)` donne son identité : `{ uid, euid, suid, fsuid, gid, egid,
groupes, caps: { eff, perm, inh, amb }, umask, nnp, cwd }`. `groupes_session` fige les groupes
du processus (session ouverte avant un `usermod -aG`) ; root a toutes les capabilities.

### 4.2 Résolution : `LinuxSim.fs.resoudre(sys, cred, chemin, { suivre, parent })`

Renvoie `{ ok, ino, chemin, etapes, errno, cause }`. `etapes` liste chaque composant :
`{ rang, nom, chemin, ino, type, classe, ok, lien? }` (pour l'animation composant par
composant). En cas d'échec, `cause` est `{ code, ou, constat }` (section 9).

### 4.3 Opérations : `LinuxSim.fs.operer(sys, cred, op, args)`

Renvoie `{ ok, errno?, cause?, etapes, valeur? }` et modifie `sys` (passer une copie pour
une simple question). Opérations (`LinuxSim.fs.OPERATIONS`) :

| `op` | `args` | `valeur` en cas de succès |
|---|---|---|
| `lire` | `chemin` | contenu |
| `ecrire` | `chemin`, `texte`, `ajout`, `creer` | `{ ino, cree }` |
| `executer` | `chemin` | `{ uid, euid, suid, egid, capabilities, ignore, script }` ; `r.cred` est l'identité après execve |
| `interpreter` | `chemin` | « sh fichier » : lecture seule |
| `lister`, `traverser`, `stat` | `chemin` | noms, inode |
| `creer`, `mkdir` | `chemin`, `type`, `mode` | `{ mode, gid, … }` (umask et setgid appliqués) |
| `supprimer` | `chemin`, `recursif`, `rmdir` | |
| `renommer` | `chemin`, `vers` | |
| `lien-dur` | `chemin` (existant), `vers` (nouveau nom) | |
| `lien-symbolique` | `vers` (nouveau nom), `cible` (texte du lien) | |
| `chmod` | `chemin`, `mode` (octal ou symbolique) | |
| `chown` | `chemin`, `proprio`, `groupe` | |
| `setfacl` | `chemin`, `ajouter`, `retirer`, `tout_retirer` | |
| `chattr` | `chemin`, `ajouter`, `retirer` | |
| `tronquer` | `chemin` (aussi `/proc/PID/fd/N`) | |
| `kill` | `pid`, `signal` | ferme ses descripteurs |
| `remonter` | `point`, `options` | |
| `usermod` | `utilisateur`, `groupes` | |

Ordre des contrôles, arrêt au premier refus (programme §3.3) : résolution composant par
composant ; drapeaux du montage (EROFS, noexec, nosuid) ; attribut immuable (EPERM) ; contrôle
d'accès sur la cible ou le parent ; capabilities ; règles propres (EXDEV, lien dur vers un
répertoire, protected_hardlinks, sticky, ENOSPC par inodes).

### 4.4 Console : `LinuxSim.fs.commande(sys, cred, ligne)`

Commandes qui modifient l'état, avec les messages de coreutils 9.7 relevés dans la VM :
`chmod`, `chown`, `chgrp`, `setfacl`, `chattr`, `ln [-s] [-f]`, `rm [-r] [-f]`, `rmdir`,
`mkdir [-m]`, `touch`, `mv`, `cat`, `truncate`, `: > chemin`, `mount -o remount,…`,
`usermod -aG`, `gpasswd -a`, `kill [-SIG]`, `newgrp`, `reconnexion` (nouvelle session),
`umask`, `sudo <commande>`. Renvoie `{ ok, statut, sortie: [lignes], cred?, resultat }` ;
`cred` est la nouvelle identité de la console après `newgrp`, `umask` ou `reconnexion`.

### 4.5 Modes : `LinuxSim.mode`

`lire("0755")` → nombre (NaN si illisible) ; `octal(n, 4)` ; `symbolique(n, type)` comme
`ls -l` (s/S, t/T) ; `depuisSymbolique("-rwsr-x---")` ; `appliquerUmask(demande, umask)` ;
`chmod(ancien, spec, estRepertoire, umask)` (règle de coreutils pour les répertoires) ;
`bitsDifferents(a, b)` → positions parmi `POSITIONS` (`setuid`, `setgid`, `sticky`, `u.r` …
`o.x`) pour surligner la grille sans donner la valeur.

## 5. Processus : départ, programme, frise

Format du programme §3.4 :

```yaml
depart:
  pid_base: 1000
  pids_max: 64                       # facultatif (cgroup pids.max)
  ip_unprivileged_port_start: 1024   # facultatif (valeur de la VM)
  processus:
    - {pid: 1, comm: systemd, recolte: true}
    - {pid: 900, ppid: 1, comm: bash, pgid: 900, sid: 900, tty: pts/0, interactif: true}
    - {pid: 950, ppid: 1, comm: srv, utilisateur: alice, capabilities: [CAP_NET_BIND_SERVICE],
       dispositions: {TERM: gestionnaire, HUP: ignore}, masque: [USR1], limites: {nofile: 16, nproc: 4},
       fds: [{fd: 0, terminal: true}, {fd: 1, chemin: /srv/log, mode: a}, {fd: 3, port: 80}]}
programme:
  - {t: 1, pid: 900, action: lance, commandes: [yes, head]}
evenements:
  - {t: 3, terminal: pts/0, touche: ctrl-c}      # ctrl-c, ctrl-z, ctrl-backslash, fermeture
```

Un processus sans `fds` reçoit 0, 1, 2 vers son terminal, ou vers `/dev/null` s'il n'en a pas.
Un shell `interactif` ignore SIGTERM, SIGQUIT, SIGTTIN, SIGTTOU, SIGTSTP et intercepte SIGINT
(bash(1), « SIGNALS ») ; les commandes qu'il lance retrouvent le défaut.

**Actions** (`LinuxSim.proc.ACTIONS`) :

| Action | Champs | Effet |
|---|---|---|
| `fork` | | enfant au PID suivant ; EAGAIN au-delà de `nproc` ou `pids_max` |
| `exec` | `comm`, `fichier` (`{mode, proprio, script, capabilities, nosuid}`) | ferme les close-on-exec, remet les gestionnaires au défaut, garde les « ignoré » et le masque, applique setuid et capabilities de fichier |
| `exit` | `code` | zombie jusqu'au `wait` du parent |
| `wait` | `cible` | bloque jusqu'à la fin d'un enfant ; ECHILD sans enfant |
| `kill` | `cible` (PID ou `-PGID`), `signal` | |
| `disposition` | `signal`, `valeur` (`defaut`, `ignore`, `gestionnaire`) | EINVAL pour SIGKILL et SIGSTOP |
| `masque` | `bloquer`, `debloquer` | délivre les signaux en attente débloqués |
| `setsid`, `setpgid` | `pgid` | EPERM si déjà chef de groupe |
| `sommeil`, `calcul` | `jusqua` | état S ou R |
| `attente-noyau` | `jusqua` | état D, signaux différés |
| `stop`, `cont` | `cible` | |
| `open` | `chemin`, `mode` (`r`, `w`, `a`), `cloexec`, `fd` | EMFILE au-delà de `nofile` |
| `close`, `dup`, `dup2`, `cloexec` | `fd`, `vers`, `valeur` | |
| `pipe` | `cloexec` | deux descripteurs, lecture puis écriture |
| `write` | `fd`, `texte` ou `octets` | SIGPIPE et EPIPE sans lecteur |
| `read` | `fd`, `jusqua_eof`, `puis` | bloque tant qu'un écrivain existe |
| `setuid`, `capabilities`, `nnp`, `subreaper` | `uid`, `effectives`, `heritables`, `ambiantes` | |
| `unshare-pid` | | les enfants suivants entrent dans un nouveau namespace PID |
| `bind` / `ecoute` | `port` | EACCES sous `ip_unprivileged_port_start` sans CAP_NET_BIND_SERVICE ; EADDRINUSE |
| `lance` | `commandes` (un pipeline), `arriere_plan`, `nohup`, `setsid`, `fds` | ce que fait un shell : fork, exec, groupe de tâche, attente du premier plan |
| `lance-async` | idem | `lance` en arrière-plan |
| `rien` | | ligne supprimée par l'apprenant (le rang des suivantes ne change pas) |

Une action d'un processus bloqué (S en attente, D, T) est reportée et rejouée quand il
reprend ; une action d'un processus disparu est ignorée (événement `ignoree`).

`LinuxSim.proc.simuler(scenario)` → **trace** : `{ instants: [{ t, processus }], evenements,
final, duree, signaux, forks, execs, fins, eofs, sigpipes, erreurs, ecrasements, recoltes,
reparentages, reportes, fichiers, terminal, programme }`. `LinuxSim.proc.a(trace, t)` donne
l'instantané à `t` : par PID, `{ pid, ppid, pgid, sid, tty, comm, etat (R, S, D, T, Z,
disparu), uid, euid, suid, caps, nnp, masque, pendants, dispositions, fds: { n: { cible,
cloexec } }, nspid, fin, statut, dernierStatut }`. `cible` d'un descripteur : chemin,
`terminal`, `/dev/null`, `pipe:T1 (lecture)`, `pipe:T1 (écriture)`, `socket:port 80`.

Chaque livraison de signal est notée dans `trace.signaux` : `{ t, pid, signal, issue, cause,
de, rang, groupe }`, `issue` parmi `termine`, `ignore`, `gestionnaire`, `arrete`, `continue`,
`en-attente`, `sans-effet` ; `cause` parmi `pid1`, `etat-d`, `masque`, `ignore`,
`ignore-herite`, `nohup`, `defaut-ignore`, `zombie`.

## 6. Shell : une ligne avec tubes et redirections

Grammaire (programme §3.5) : `etage ( '|' etage )*`, redirections `[n]>`, `[n]>>`, `[n]<`,
`[n]>&m`, `[n]<&m`, `[n]>&-`, `&>`, `&>>`, entre les mots ou après ; guillemets simples et
doubles. `&&`, `||`, `;` et `&` sont refusés (erreur d'analyse).

- `LinuxSim.shell.analyser(ligne)` → `{ etages: [{ numero, mots, redirs: [{ op, fd, dup |
  ferme | cible, jeton, rang }] }], erreurs }`.
- `LinuxSim.shell.executer(ligne, { systeme | sys, acteur | cred, pipefail })` →
  `{ etages: [{ numero, argv, redirections: [{ rang, op, fd, ok, errno, cause, cible }], fds,
  statut, sigpipe, sansFin, sudo, sortie, sousLigne }], terminal: [{ flux, texte, etage }],
  sortieTerminal, statut, pipestatus, fichiers, erreurs, sys, analyse }`.

Commandes simulées (`LinuxSim.shell.COMMANDES`) : `echo`, `printf`, `true`, `false`, `:`,
`sleep`, `yes`, `cat`, `ls`, `grep`, `head [-n N]`, `tail`, `sort`, `wc [-l]`, `tee [-a]`, `id`,
`whoami`, plus `sudo [-u u] commande` et `sh -c '…'` / `bash -c '…'` (sous-ligne analysée de
même, qui écrit là où pointent les descripteurs de l'étage appelant). Une commande inconnue
donne 127. Les droits viennent de `systeme` (opérations de la section 4) ; `/dev/null` existe
toujours.

## 7. Machine et terminal simulé

`LinuxSim.machine.construire({ systeme, acteur, limites, … })` → `{ def, sys, cred,
compteurs, historique }`. Un sous-système y ajoute son état par un crochet `machine`
(section 15).

`LinuxSim.term.executer(machine, ligne, { outils })` → `{ lignes, statut, outil, refuse? }`.
Une commande hors de `outils` répond « commande non disponible dans ce scénario » et liste les
outils ; chaque usage est compté dans `machine.compteurs[outil]`. Identifiants d'outil et
options acceptées :

| Outil | Ligne | Format (relevé dans la VM) |
|---|---|---|
| `ls` | `ls [-l] [-d] [-a] chemin…`, `ls -l /proc/PID/fd` | colonnes de coreutils, `total`, `+` d'une ACL, `?` sans droit x |
| `stat` | `stat chemin…` | quatre lignes de coreutils 9.7 et les dates |
| `namei` | `namei -l chemin` | ligne d'erreur alignée sous les noms, lien suivi en retrait |
| `id` | `id [utilisateur]` | `uid=1001(alice) gid=1002(alice) [euid=…] groups=…` |
| `df`, `df-i` | `df [-h] [chemin]`, `df -i` | en-têtes et largeurs de coreutils 9.7 |
| `du` | `du [-h] chemin` | fichiers nommés seulement |
| `lsof` | `lsof +L1`, `lsof -p PID` | alignement de `lsof +L1` |
| `getfacl` | `getfacl chemin` | `#effective:` quand le masque réduit l'entrée |
| `findmnt` | `findmnt [point]` | options dans l'ordre du noyau |
| `ps` | `ps -eo pid,ppid,pgid,sid,tty,stat,user,uid,wchan,comm`, `ps -ef`, `ps -p` | colonnes de procps-ng |
| `cat-proc`, `cat` | `cat /proc/PID/status`, `cat fichier` | extrait de proc_pid_status(5) |
| `ulimit` | `ulimit -n`, `ulimit -u` | |
| corrections | `chmod`, `chown`, `rm`, `: > /proc/PID/fd/N`, `kill`, `mount -o remount`, … | console de la section 4.4 |

`LinuxSim.render` produit ces sorties séparément : `lsl`, `stat`, `namei`, `id`, `df`, `du`,
`lsof`, `procStatus`, `ps`, `procFd`, `getfacl`, `findmnt`, `tailleHumaine`, `masqueSignaux`,
`masqueCaps`. Les noms d'hôte et chemins de la VM n'apparaissent pas : hôte `labo`, comptes
`alice` et `bob`.

## 8. Événements pas à pas

Chaque opération de fichier renvoie `etapes` (section 4.2) : l'interface anime la résolution,
composant réussi en vert, composant fautif en rouge, reste grisé. Chaque frise renvoie
`trace.evenements` : `{ t, type, pid, texte, … }` dans l'ordre où le moteur les produit.
Types : `fork`, `exec`, `fin`, `zombie`, `recolte`, `reparentage`, `signal`, `etat`,
`reportee`, `ignoree`, `pipe`, `open`, `close`, `dup2`, `cloexec`, `write`, `read`, `eof`,
`sigpipe`, `bind`, `erreur`, `terminal`, `lance`, `setsid`, `setpgid`, `ns`. `texte` est une
phrase prête à afficher. Une ligne de shell renvoie, par étage, la table des descripteurs
(`fds`) après les redirections, et les redirections une à une avec leur résultat.

## 9. Diagnostics et indices gradués

Un diagnostic est `{ code, type, categorie, titre, ou, constat, indices: [3 phrases] }` :

- `type` : le type du catalogue du programme (§2) ; `categorie` : `fichiers`, `identites`,
  `processus`, `signaux`, `descripteurs`, `shell`, `calcul`, `diagnostic`, `saisie`,
  `exercice` ;
- `ou` : la localisation, que l'interface surligne (programme §1). Genres produits par le
  cœur : `chemin` (`chemin`, `composant` à partir de 1, `classe` parmi `proprietaire`,
  `groupe`, `autres`, `acl:user:bob`, `capability`), `inode` (`chemin`, `attribut`),
  `montage` (`point`, `option`), `processus` (`pid`, `attribut` : `etat`, `ppid`, `pgid`,
  `sid`, `signal:SIGTERM`, `action:3`, `capabilities`, `nnp`, `limite`), `descripteur`
  (`pid` ou `etage`, `fd`), `redirection` (`etage`, `rang`), `sortie` (`outil`, `ligne`,
  `colonne`), `champ` (`id`), `position` (`rangs`). Les champs sans valeur sont omis ;
- `constat` : ce que le système a fait, en clair (« /srv/t/n refuse le droit w à alice : la
  classe appliquée est « autres » ») ;
- `indices` : niveau 1 l'endroit, niveau 2 la notion, niveau 3 une question qui mène à la
  correction. **Jamais la valeur attendue** : ni mode, ni bit à poser, ni errno, ni nom de
  capability à donner, ni ordre. Un emplacement peut porter un nom ou un numéro (chemin, PID,
  rang). Les gabarits du catalogue prennent `{chemin}`, `{composant}`, `{classe}`, `{point}`,
  `{option}`, `{pid}`, `{fd}`, `{etage}`, `{rang}`, `{id}`, `{signal}`, `{attribut}`,
  `{outil}`, `{acteur}`, `{action}`, remplis depuis `ou` ; un champ absent devient une
  formule neutre (« ce chemin »).

`LinuxSim.diag.make(code, ou, constat)` fabrique un diagnostic ; `LinuxSim.diag.catalogue`
donne, par code, `{ code, sousSysteme, type, categorie, titre, indices }`. Le catalogue
complet est en annexe.

## 10. Calculs, objectifs, lint

### 10.1 `LinuxSim.calc.verifier(champ, reponse, ctx)`

`champ = { id, question, entree, saisie? }`, `ctx = { ex, core, moduleId }`. Renvoie
`{ ok, vide?, diagnostic?, bits?, positions?, sous_type? }`. Questions (programme §3.1) :

| `question` | `entree` | Réponse |
|---|---|---|
| `mode-octal` | `symbolique` | octal ; bits faux dans `bits` |
| `mode-symbolique` | `octal`, `type` | 10 caractères (9 acceptés) ; `positions` fausses |
| `umask-resultat` | `demande`, `umask` | octal ; `sous_type: soustraction` si l'erreur est une soustraction |
| `acces` | `systeme`, `acteur`, `op`, `chemin` (ou ceux de l'exercice) | oui/non (`saisie: ouinon`) |
| `errno` | idem | `ok` ou nom d'errno |
| `statut-sortie` | `fin: {code}` ou `{signal}`, ou `pipeline` + `pipefail` | entier |
| `signal-numero` | `signal` | numéro x86-64 |
| `uid-exec` | `systeme`, `acteur`, `chemin`, `quoi` (`reel`, `effectif`, `sauvegarde`) | UID ou nom |
| `proc-etat`, `proc-parent`, `proc-statut`, `proc-issue`, `proc-survit`, `proc-fd`, `proc-pid-ns` | `pid`, `t`, … | calculées sur la frise de départ de l'exercice |
| `shell-statut`, `shell-pipestatus` | `ligne`, `pipefail` | sur la ligne de l'exercice |
| `lecture`, `libre` | `outil`, `ligne`, `colonne` | comparées par empreinte (`ex.empreintes[id]`) |

Un champ faux reçoit le code de la notion en jeu : `CALC_OCTAL`, `CALC_SYMBOLIQUE`,
`CALC_UMASK`, `CALC_STATUT`, ou, pour une prédiction, le code de la cause réelle (par exemple
`FS_COMPOSANT_SANS_X` pour un errno mal prédit, `SIG_PID1_NAMESPACE` pour une issue de signal),
avec un constat qui ne dit pas le résultat. `champ.code_erreur` force le code.

### 10.2 `LinuxSim.goals.check(ctx, objectif)`

Renvoie `{ id, type, ok, constat, diagnostic, detail? }`. `ctx` porte l'état évalué : `sys`,
`sys0`, `credDe(id)` (fichiers), `trace` (processus), `shell` (redirections), `machine`
(panne). Types d'objectifs du cœur :

| Famille | `type` | Champs |
|---|---|---|
| fichiers | `acces` | `acteur`, `op`, `chemin`, `attendu` (`ok` ou errno), autres arguments de l'opération |
| | `cree-avec` | `acteur`, `chemin`, `mode`, `avec`, `sans`, `groupe`, `mode_demande` |
| | `identite-exec` | `acteur`, `chemin`, `euid` |
| | `mode-max` | `chemin`, `masque` |
| | `resout-vers` | `chemin`, `cible`, `acteur` |
| | `espace` / `inodes` | `point`, `libre_min` / `libres_min` |
| | `inchange` | `chemin` ou `chemins` |
| | `vivant` | `pid` (machine ou frise) |
| processus | `etat`, `parent` | `pid`, `t`, `attendu` |
| | `issue-signal` | `pid`, `signal`, `t`, `attendu` |
| | `statut` | `pid` ou `shell`, `attendu` |
| | `aucun-zombie`, `aucune-erreur` | `t` ; `pid`, `errno`, `action` |
| | `eof`, `sigpipe` | `pid`, `fd`, `t` ; `attendu` |
| | `descripteur`, `descripteurs-max` | `pid`, `fd`, `t`, `cible` ; `max` |
| | `ressource-liberee` | `port` ou `chemin`, `t` |
| | `bind`, `identite` | `pid`, `port` ; `euid`, `uid`, `capabilities`, `sans_autres_capabilities` |
| | `fichier-contient` | `chemin`, `lignes`, `contient`, `ne-contient-pas`, `vide`, `ordre` |
| redirections | `fichier-contient`, `terminal` | idem ; `contient`, `ne-contient-pas`, `vide`, `lignes` |
| | `statut`, `pipestatus`, `descripteur` | `attendu` ; `etage`, `fd`, `cible` |

Chaque échec porte le diagnostic de la cause, pas du symptôme : un accès refusé donne le code
du composant ou de la règle qui refuse ; un zombie désigne le parent et l'action qui l'a créé ;
un fichier non vidé par un tube désigne le processus qui garde l'extrémité d'écriture ; un port
encore tenu distingue l'héritage par fork (`FD_HERITE`) du passage à travers execve
(`FD_CLOEXEC`) ; une redirection ratée sous `sudo` donne `REDIR_PAR_SHELL` ; une copie de
descripteur faite avant la redirection qu'elle devait suivre donne `REDIR_ORDRE`.

### 10.3 `LinuxSim.lint(etat)`

`etat` : un `systeme`, un scénario `{ depart, programme }`, `{ ligne }`, ou un exercice
(`systeme`, `machine.systeme`). Renvoie une liste de diagnostics avec `gravite` :
`erreur` (l'état ne peut pas être simulé tel quel : mode illisible ou non cité, compte inconnu,
action inconnue, `t` manquant, ligne illisible, système impossible à construire) ou
`avertissement` (piège pédagogique simulé tel quel : setuid sur un script, boucle de liens,
lien pendant, nom déclaré deux fois, option de montage inconnue, PID ni présent ni créé,
disposition de SIGKILL). Un sous-système ajoute ses règles par `lint`.

## 11. Exercices : `LinuxSim.exercise.evaluate(exercice, reponse, { moduleId, core })`

`exercice` est la version publiée (sans `solution`, avec `empreintes`) ; `reponse` vaut `null`
pour l'état de départ ; `core` est `theme/sim/core.js`. Verdict commun :

```js
{ ok, objectifs: [{ id, type, ok, constat, diagnostic, bits?, positions? }], lint: [...],
  diagnostic?,            // diagnostic principal
  journal? | trace? | shell? | compteurs? | sorties? | diagnosticJuste? }
```

Le diagnostic principal est le premier objectif en échec, sinon le premier champ faux rempli,
sinon le premier champ vide. Les champs de prédiction (`champs`) s'ajoutent aux objectifs de
tout type. Forme de la réponse par type :

| Type | Réponse | Ce que fait le moteur |
|---|---|---|
| `calcul` | `{ <champ>: valeur }` | chaque champ vérifié à part (section 10.1) |
| `ordre` | `[ids]` ou `{ ordre: [ids] }` | position par position contre les empreintes `0`, `1`… ; `groupes_libres` (listes d'ids interchangeables) ; diagnostic `ORDRE_FAUX`, `ou: { genre: position, rangs }` ; `null` évalue l'ordre affiché |
| `arbre-fs` | `{ modifications: { "<chemin>": { mode, proprio, groupe, acl, attributs, cible }, "acteur:<id>": { umask, groupes_session, capabilities }, "utilisateur:<nom>": { groupes }, "montage:<point>": { options }, "processus:<pid>": { fds, arrete } }, commandes: [lignes] }` | chaque cible et champ doit figurer dans `modifiable: [{ cible, champs }]`, chaque commande dans `modifiable: [{ commandes: [noms] }]`, sinon `OBJ_MODIF_INTERDITE` ; commandes passées à la console (`ex.console`, défaut root) |
| `processus` | `{ modifications: { programme: { <rang>: action | null }, ajouts: { "<pid>": [actions] } ou [actions avec pid], depart: { <pid>: { dispositions, … } } } }` | contrôle contre `modifiable: { programme: [rangs], actions: [palette], ajouts, depart: [pids] }`, puis frise rejouée |
| `redirections` | `{ ligne }` (ou la chaîne) | `null` évalue `ligne_depart` ; objectifs `statut` et `descripteur` lus sur la ligne |
| `panne` | `{ diagnostic: { objet, cause }, commandes: [lignes], modifications }` | diagnostic comparé aux empreintes `diagnostic.objet` et `diagnostic.cause` ; corrections passées au terminal (contrôlées contre `modifiable`) ; objectifs ; tant que le diagnostic est faux, `diagnostic: PANNE_DIAGNOSTIC` (`ou: { genre: sortie, outil }`, outil de `ex.diagnostic.piste` ou le premier de `outils`) et les objectifs sont cochés sans leurs diagnostics |

Dans une solution, une valeur secrète ne doit pas être aussi un emplacement que les indices
nomment : `check_labo` refuse un indice qui contient un nombre de deux chiffres ou plus présent
dans `modifications`. D'où la forme `ajouts: { "900": [...] }` (le PID est une clé) et les
chemins en clés de `modifications`.

## 12. Contrôles d'auteur : `verifierModule`, `verifierPreuve`

`check_labo --domaine linux` appelle `LinuxSim.exercise.evaluate`, `LinuxSim.lint` et, s'il
existe, `LinuxSim.exercise.verifierModule(module)` (liste de messages, vide si tout va bien).
Ce dernier signale : type d'exercice inconnu ; mode écrit sans guillemets ; champ sans id, en
double, ou de question inconnue ; objectif de type inconnu ou sans ses champs obligatoires ;
exercice sans objectif ni champ ; panne sans `outils`, sans `diagnostic.objets` et
`diagnostic.causes`, sans `indices`, avec un outil inconnu du terminal, ou dont la solution
n'est pas parmi les objets et causes proposés ; ordre dont la solution ne reprend pas
exactement les éléments ou qui les affiche déjà dans l'ordre ; preuve moteur fausse ; figure
(`visuel.grille`) qui montre une valeur de la solution ; état de départ avec une erreur de
lint.

`LinuxSim.exercise.verifierPreuve(ex)` compare `ex.preuve_moteur` à `ex.solution` d'un
`ordre`. Preuve du cœur : `{ scenario: { depart, programme, evenements }, evenements: {
<id d'élément>: motif } }` ; l'ordre attendu est celui de la première occurrence, dans la
frise, d'un enregistrement qui contient tous les champs du motif ; `liste` choisit la liste de
la trace (`fork`, `exec`, `fin`, `signal`, `eof`, `sigpipe`, `recolte`, `reparentage`,
`erreur` ; sans `liste`, `evenements`). Exemple : `fork: {liste: fork, enfant: 1000}`.
`LinuxSim.exercise.valeursAffichees(ex)` donne les valeurs montrées par les figures.

## 13. Fidélité : ce qui est modélisé, avec les sources

Mesures faites dans la VM de labo (Debian 13, noyau 6.12, coreutils 9.7, bash 5.2) le
2026-12-04, dans un répertoire de travail puis nettoyées ; pages de manuel de man7.org ; code
du noyau 6.12 (fs/namei.c, fs/exec.c, kernel/signal.c, security/commoncap.c).

**Fichiers et droits**
- Résolution : x sur chaque répertoire, vérifié avant la recherche du nom (may_lookup) ;
  ENOENT, ENOTDIR ; liens relatifs interprétés depuis le répertoire du lien ; 40 liens suivis,
  ELOOP au 41ᵉ (path_resolution(7), MAXSYMLINKS ; VM : chaîne de 40 lisible, de 41 « Too many
  levels of symbolic links »).
- Une seule classe : propriétaire, puis entrée ACL nommée (masquée), puis classe groupe (toute
  entrée correspondante, masquée), puis autres (acl(5), « ACCESS CHECK ALGORITHM » ; VM :
  fichier 0064 refusé à sa propriétaire, lisible par bob ; fichier 0604 lisible par sa
  propriétaire).
- Capabilities (generic_permission) : sur un répertoire, CAP_DAC_READ_SEARCH accorde r et x,
  CAP_DAC_OVERRIDE tout ; sur un fichier, CAP_DAC_READ_SEARCH la lecture, CAP_DAC_OVERRIDE
  lecture et écriture, et l'exécution seulement si un bit x existe (VM : root lit un 000, ne
  lance pas un 0644).
- Ordre : EROFS, puis immuable (EPERM, même root ; VM : « rm: cannot remove 'nox': Operation
  not permitted »), puis droits ; noexec avant les droits (may_open ; VM : statut 126, puis
  « sh fichier » qui marche).
- Sticky : propriétaire du fichier, du répertoire ou CAP_FOWNER (VM : rm et mv refusés).
  Supprimer : w et x sur le parent (VM : rm d'un 0444 dans un 0777 ; refus dans un répertoire
  non inscriptible).
- link(2) : EEXIST, EROFS, EXDEV (VM : « Invalid cross-device link »), EPERM pour un
  répertoire (VM : « hard link not allowed for directory »), protected_hardlinks=1 (VM).
- chown retire setuid, et setgid si g+x ; chmod retire setgid quand l'appelant n'est pas dans
  le groupe et n'a pas CAP_FSETID (chown(2), chmod(2)). chmod numérique de coreutils sur un
  répertoire à quatre chiffres au plus garde setuid et setgid (VM : 3775 puis `chmod 0755` →
  2755).
- umask est un masque (VM : umask 033 → 644). Répertoire setgid : le fichier créé prend son
  groupe, un sous-répertoire hérite du bit (VM : f 644 alice:dev, d 2755).
- Espace : un inode sans nom occupe ses blocs tant qu'un descripteur est ouvert (unlink(2) ;
  VM : `lsof +L1` montre `(deleted)`, NLINK 0) ; ENOSPC par manque d'inodes (VM : tmpfs
  nr_inodes=8, « No space left on device »).
- Suppression, renommage et lien dans un répertoire immuable ou en ajout seul : EPERM, même
  pour root (may_delete, fs/namei.c ; VM). chmod, chown et setfacl sur un inode en ajout seul :
  EPERM (notify_change, fs/attr.c). `touch` d'un fichier existant : propriétaire, droit w,
  CAP_FOWNER ou CAP_DAC_OVERRIDE (utimensat(2) ; VM « Permission denied »).
- rmdir d'un fichier : ENOTDIR ; chemin terminé par « / » sur un fichier : ENOTDIR
  (path_resolution(7)) ; la racine ne se supprime ni ne se renomme (EBUSY) ; dernier composant
  « . » : EINVAL. rename(2) : deux liens du même inode, rien et succès ; destination sous la
  source, EINVAL ; fichier sur répertoire, EISDIR ; répertoire sur fichier, ENOTDIR ; répertoire
  non vide, ENOTEMPTY ; un répertoire qui change de parent demande w sur lui-même (vfs_rename ;
  VM). `rm -r` lit chaque répertoire non vide (r et x ; VM).
- chown et chgrp : donner un UID ou un GID, même inchangé, demande d'être propriétaire ou
  CAP_CHOWN (chown_ok, chgrp_ok ; VM). chown retire les capabilities de fichier ; write et
  truncate retirent setuid (et setgid avec g+x) sans CAP_FSETID, et les capabilities de fichier
  (file_remove_privs ; VM 4755 → 755). `setfacl -x` de la dernière entrée nommée garde l'ACL
  étendue et son masque (VM : « + » gardé).
- `chmod u+x,g+X` : X se décide sur le mode en cours (mode_adjust ; VM 644 → 754). open(2)
  O_CREAT à travers un lien pendant crée sa cible (VM).
- Composant fautif d'un chemin relatif numéroté sur le chemin absolu (section 9).

**Identités**
- execve : setuid et setgid ignorés sur un script, sous nosuid et avec no_new_privs (execve(2),
  binfmt_script ; VM : script setuid → UID effectif 1001 ; binaire setuid → `euid=0(root)` ;
  nosuid → identité inchangée ; nnp → refus de bind).
- Transformation des capabilities (capabilities(7)) : P'(ambient) = fichier privilégié ? 0 :
  P(ambient) ; P'(permitted) = (P(inheritable) & F(inheritable)) | (F(permitted) &
  P(bounding)) | P'(ambient) ; P'(effective) = F(effective) ? P'(permitted) : P'(ambient) ;
  root compte comme tout à un. Port < 1024 sans CAP_NET_BIND_SERVICE : EACCES
  (ip_unprivileged_port_start=1024 dans la VM).
- Groupes supplémentaires figés à l'ouverture de session (credentials(7)) ; `Groups:` de
  `/proc/PID/status` trié (groups_sort ; VM).
- Capabilities de fichier : sans le drapeau « e » (`cap_x=p`), l'ensemble effectif reste vide
  à l'execve (VM : bind 80 refusé). capset(2) : sans CAP_SETPCAP, l'hérité ne s'élargit qu'à
  l'intérieur de l'ancien hérité et du permis ; prctl(2) PR_CAP_AMBIENT_RAISE : EPERM hors du
  permis et de l'hérité (VM : setpriv et prctl refusés à alice).
- User namespace : un acteur dont l'UID dans le namespace n'est pas 0 (correspondance
  identité, ou aucune) a perdu ses capabilities à l'execve de son shell (VM : `unshare -U
  --map-user=1001`, `CapEff: 0`).

**Processus et signaux**
- Table x86-64 de signal(7) ; SIGKILL et SIGSTOP ni interceptés, ni bloqués, ni ignorés ;
  signal bloqué en attente puis délivré au déblocage ; état D : signaux différés à la fin de
  l'attente.
- PID 1 d'un namespace : seulement les signaux qui ont un gestionnaire, plus SIGKILL et SIGSTOP
  venus d'un namespace ancêtre (pid_namespaces(7)).
- execve remet les gestionnaires au défaut et garde les « ignoré » et le masque.
- Shell non interactif : commandes d'arrière-plan avec SIGINT et SIGQUIT ignorés (VM :
  `SigIgn: 0000000000000006`). Bash interactif : ignore SIGTERM et SIGQUIT, intercepte SIGINT,
  renvoie SIGHUP à ses tâches (bash(1)). Fermeture du terminal : SIGHUP au chef de session
  (credentials(7), termios(3)).
- Orphelin : subreaper le plus proche, sinon PID 1 (prctl(2) ; VM : systemd). Zombie jusqu'au
  wait, sauf SIGCHLD ignoré explicitement (sigaction(2)) ; dans ce cas un wait en cours repart
  en ECHILD quand le dernier enfant finit (wait(2), NOTES ; VM).
- Contrôle des tâches : une tâche de premier plan arrêtée (Ctrl-Z) rend le terminal au shell
  (bash(1), « JOB CONTROL ») ; un groupe d'arrière-plan qui lit le terminal reçoit SIGTTIN et
  s'arrête, EIO si SIGTTIN est ignoré ou bloqué (VM : `cat &` en T, do_sig). Un shell non
  interactif attend tous les étages d'un pipeline, statut du dernier (bash(1), « Pipelines » ;
  VM : `sh -c "sleep 2 | true"` dure 2 s).
- Console `kill` : dispositions du processus respectées (ignoré, gestionnaire), signal 0 sans
  effet, SIGCONT qui relance un processus arrêté, nom inconnu refusé (« invalid signal
  specification »).
- Statut vu du shell : 128 + n (VM : 130, 137, 143, 139).

**Descripteurs et shell**
- Tube : capacité 65 536 octets (pipe(7)), EOF quand tous les écrivains ont fermé, SIGPIPE
  puis EPIPE sans lecteur. VM : `yes | head -1` donne PIPESTATUS 141 0 et 141 avec pipefail ;
  `yes | grep -q y` → 141 0 (grep -q s'arrête au premier résultat). Dans une frise, `write` d'un
  nombre d'`octets` au-delà de la place libre bloque l'écrivain jusqu'à une lecture (SIGPIPE si
  le dernier lecteur part pendant l'attente ; VM : écriture de 100 000 octets bloquée).
- Position partagée après fork et dup ; O_APPEND écrit à la fin (open(2)).
- Redirections de gauche à droite ; le message d'une redirection ratée va sur la sortie
  d'erreur courante (VM : `echo x 2>e1 >/srv/…/root-seul` écrit le message dans e1) ; sudo
  n'élève pas les redirections du shell (sudo(8)).
- Messages relevés : ls (« cannot access … », statut 2 ; « cannot open directory », statut 2 ;
  `?` et statut 1 sur un répertoire lisible sans x), cat, ln, rm, mv, touch ; `bash: line 1:`
  pour bash -c, `sh: 1: X: not found` et `sh: 1: cannot create F: …` (statut 2) pour sh -c
  (dash) ; `< répertoire` ouvre sans erreur et `cat: -: Is a directory` ; écriture sur une
  sortie fermée : `bash: echo: write error: …` pour un builtin seulement, `cat: standard
  output: Bad file descriptor` et statut 1 pour cat.
- Commandes du shell : `printf` réutilise son format ; `tail` et `sort` lisent le fichier
  nommé ; `wc` sans option (lignes, mots, octets ; largeur 7 sur l'entrée standard) ; `ls` cache
  les noms en « . » sans -a et trie ses arguments ; `grep` lit le motif en BRE de GNU (`\|`,
  `\(`… actifs, `|`, `(`… littéraux ; `-E` étendu) et préfixe le nom du fichier dès deux
  fichiers ; `sudo -u COMPTE` inconnu refusé (deux lignes de sudo, VM).
- Console (`LinuxSim.fs.commande`) : opérandes manquants et saisies invalides avec les messages
  de coreutils (« missing operand », « invalid mode: ‘xyz’ », « invalid user: ‘zz’ »,
  `kill: usage: …` statut 2) ; `chmod -w` limité par le umask : « new permissions are …, not … »
  et statut 1 ; `mkdir -p` ; `mkdir` cite avec ‘…’ ; `mv` et `ln` vers un répertoire existant y
  entrent ; `mv` entre deux systèmes de fichiers copie puis supprime (fichier ordinaire) ; `mv`
  sur le même fichier : « are the same file » ; `rm -r /` refusé (--preserve-root), `rm -r d/.`
  refusé ; `: > f` crée f ; `setfacl` et `newgrp` vers un compte inconnu refusés ; `mount`
  refusé en deux lignes, statut 32.

**Formats de sortie** relevés : `ls -l` et `total` (plusieurs fichiers dans une seule table,
`-a` avec `.` et `..`), bloc de `stat`, `namei -l` (chemin relatif depuis le répertoire
courant), `id`, `df`, `df -h`, `df -i`, `lsof +L1`, `/proc/PID/status`, `ls -l /proc/PID/fd`,
`getfacl` avec `#effective` (et l'avertissement « Removing leading '/' » sans -p), `findmnt`,
`ps -o` (TT 8, USER 8, UID 5, WCHAN : do_wai, do_sig, pipe_r, hrtime, io_sch), `ps -ef` et `ps`
par défaut aux colonnes de procps ; répertoire sur tmpfs : 40 + 20 octets par entrée, 0 bloc ;
`df` et `du` d'un chemin absent refusés ; `sudo` relance n'importe quel outil du terminal en
root (ou `-u COMPTE`).

## 14. Simplifications

- **SIGPIPE déterministe.** La course entre producteur et lecteur est tranchée : un producteur
  sans fin reçoit SIGPIPE dès que son lecteur s'arrête ; un producteur fini le reçoit s'il a
  écrit plus que ce que le lecteur a lu plus la capacité du tube. Un producteur sans fin dont le
  lecteur lit tout ne s'arrête jamais (statut `null`).
- **Exécution étage par étage.** Les étages d'un pipeline s'exécutent dans l'ordre, chacun
  voyant tout ce que le précédent a écrit ; l'entrelacement réel au terminal n'est pas modélisé
  (stdout puis stderr dans l'ordre d'écriture de chaque étage).
- **df et du.** Taille des fichiers arrondie aux blocs de 4 Kio, sans métadonnées du système
  de fichiers ni blocs réservés ; taille par défaut d'un montage : 10 Gio ; inodes par défaut :
  647 168 pour `/` (valeur de la VM), 65 536 ailleurs.
- **lsof.** L'alignement reproduit `lsof +L1` de la VM ; les autres listes (cwd, txt, mem) ne
  sont pas produites ; les numéros de périphérique sont fixes (254,n pour ext4, 0,n pour tmpfs).
- **Dates** fixes (« Dec  4 08:40 ») et numéros d'inode attribués dans l'ordre de l'arbre.
- **ACL** : pas d'ACL par défaut (héritage à la création) ; `getfacl` sans `-p` affiche le
  chemin sans « / » initial, comme l'outil.
- **Non modélisés** : protected_symlinks et protected_regular, sémantique des fichiers dans
  `/proc` hors `status`, `fd` et des fichiers de la section 19, SELinux et
  AppArmor, quotas, verrous de fichiers, signaux temps réel et `sigqueue`, file de signaux
  multiples du même numéro (un seul en attente, comme les signaux standard).
- **Capabilities de fichier** : format `cap_x,cap_y=eip` de `setcap` ; la limite (bounding)
  vaut tout l'ensemble.
- **Shell** : grammaire réduite de la section 6, sans variables, globbing, `&&`, `;` ni
  sous-shells hors `sh -c`. `grep` : BRE traduite en expression JavaScript (classes POSIX,
  références arrière et `\<` non garantis).
- **ps** : sans horloge réelle, `C` vaut 0, `STIME` l'heure simulée et `TIME` 00:00:00.
- **mv entre systèmes de fichiers** : copie d'un fichier ordinaire seulement (un répertoire
  garde le refus EXDEV) ; le mode est recopié, pas le propriétaire.
- **Frise** : une écriture donnée en `octets` n'a pas de contenu (résumé « [N octets] ») ;
  la lecture d'un tube vide tout le tampon d'un coup.
- **Processus de la machine `panne`** : décrits par `systeme.processus` (état fixe, sans
  programme) ; une frise se simule par un exercice `processus`.

## 15. Étendre le moteur

Le cœur est enregistré comme le sous-système `coeur`. Tout ajout passe par
`LinuxSim.register(def)`, appelé dans un fichier chargé après `engine.js` ou, de préférence,
dans une nouvelle partie du même fichier, avant le `return LS` final (le cœur reste dans
`engine.js`, une seule source de vérité). Deux enregistrements du même nom, ou d'un code,
objectif, question, commande, type d'exercice ou preuve déjà défini, lèvent une erreur : un
sous-système ne remplace jamais le comportement d'un autre.

```js
LinuxSim.register({
  nom: 'systemd',                       // obligatoire, unique
  description: 'Unités, dépendances, démarrage (M10 à M12)',
  diagnostics: {                        // catalogue : code -> { type, categorie, titre, indices: [3 gabarits] }
    UNIT_ORDRE_MANQUANT: { type: 'ordre-sans-dependance', categorie: 'systemd', titre: '…',
      indices: ['Regarde {unite}, ligne {ligne}.', 'After= ordonne sans tirer…', 'Quelle unité doit être prête avant… ?'] },
  },
  objectifs: {                          // type -> function (ctx, objectif) -> { ok, constat, diagnostic? }
    'etat-unite': function (ctx, o) { /* ctx.machine.systemd … */ },
  },
  questions: {                          // question de calcul -> function (entree, ctx) -> { valeur, saisie }
    'cpu-max': function (e) { return { valeur: …, saisie: 'nombre' }; },
  },
  commandes: {                          // terminal : nom -> { outil(argv), executer(machine, argv, ligne), modifie? }
    systemctl: { outil: function (argv) { return 'systemctl-' + argv[1]; }, executer: function (m, argv) { return { lignes: […], statut: 0 }; } },
  },
  exercices: {                          // type d'exercice -> function (ex, reponse, opts) -> verdict (section 11)
    'unites-systemd': function (ex, rep, opts) { … },
  },
  preuves: {                            // clé présente dans preuve_moteur -> function (ex) -> [ids dans l'ordre]
    demarrage: function (ex) { … },
  },
  machine: function (m, def) { m.systemd = construireSystemd(def.unites); },  // état ajouté à chaque machine
  lint: function (etat) { return [/* diagnostics avec gravite */]; },
});
```

Points d'attache et règles à respecter :

- **Diagnostics.** Un code par cause, dans le catalogue du sous-système, rattaché à un type du
  programme (§2.4 à §2.8). Les gabarits suivent la règle de la section 9 ; les remplissages
  disponibles sont ceux de `LinuxSim.diag.remplir` (ajouter un champ de `ou` nouveau, par
  exemple `{unite}`, `{directive}`, `{ligne}`, `{fichier}`, `{cgroup}`, demande d'étendre
  `remplir` dans la partie A, sans changer les champs existants). Le test
  `tests/linsim/catalogue.test.js` exige un scénario par code du sous-système `coeur` ; un
  nouveau sous-système ajoute son propre fichier de test avec un scénario par code, et la
  vérification des gabarits (aucun mode, errno ou nom de capability) s'applique à tout le
  catalogue.
- **Objectifs.** La fonction lit l'état dans `ctx` (le type d'exercice choisit ce qu'il y met :
  `ctx.machine` pour une panne, sinon ses propres clés) et renvoie le diagnostic de la cause.
- **Terminal.** `outil(argv)` renvoie l'identifiant compté et contrôlé contre `outils` (par
  exemple `systemctl-status`, `journalctl`, `cat-cgroup`) ; `verifierModule` reconnaît un
  outil si `outil([nom])`, `outil([nom, '-i'])` ou `outil([nom, '/proc/1/status'])` le
  renvoie : un outil à sous-commande (systemctl) doit accepter d'être appelé ainsi ou être
  ajouté à cette liste. `modifie: true` marque une correction : elle n'est permise dans une
  panne que si `modifiable: [{ commandes: [...] }]` la nomme.
- **Machine.** Le crochet `machine(m, def)` reçoit la machine en construction et la définition
  `ex.machine` entière : il y range son état (`m.systemd`, `m.cgroups`…). Les objectifs de la
  panne reçoivent cette machine dans `ctx.machine`.
- **Exercices.** Un nouveau type renvoie le verdict commun ; il réutilise les champs de
  prédiction en appelant `LinuxSim.calc.verifier` pour chaque `ex.champs`, et `LinuxSim.lint`
  pour `lint`. `check_labo` exige que l'état de départ (`reponse = null`) échoue avec un
  diagnostic localisé et que la solution réussisse sans erreur de lint.
- **Frises et événements.** Un sous-système à temps discret produit, comme `proc.simuler`,
  des instantanés par `t` et une liste d'événements `{ t, type, texte, … }`, pour que
  l'interface rejoue de la même façon.
- **Sources.** Chaque règle ajoutée cite sa source dans le code et dans une section
  « Fidélité » de ce document (freedesktop.org pour systemd 257, docs.kernel.org, man7.org,
  code du noyau 6.12), ou la mesure faite dans un clone de la VM.

## 16. Tests et oracle

`node --test tests/linsim/` (point d'entrée `tests/linsim/index.js`) : 367 tests, tous verts
le 2026-12-04, dont 47 qui rejouent l'oracle (ci-dessous).

| Fichier | Contenu |
|---|---|
| `catalogue.test.js` | un scénario par code du cœur : code, `ou` non vide, trois indices sans valeur ; gabarits de tout le catalogue |
| `fichiers.test.js` | modes, umask, chmod, résolution, liens, classes, capabilities, montages, ACL, setuid, espace et inodes |
| `processus.test.js` | fork, exec, wait, zombies, orphelins, signaux, terminal, namespaces, tubes, descripteurs, limites |
| `shell.test.js` | analyse, ordre des redirections, sudo, SIGPIPE et pipefail, commandes |
| `render.test.js` | sorties du terminal contre les formats relevés dans la VM |
| `exercices.test.js` | les six exemples (comme check_labo), formes de réponse, `modifiable`, `verifierModule`, lint, extension |
| `systemd.test.js` | sous-système systemd : un scénario par code (section 18), comportements et rendus relevés dans la VM |
| `ressources.test.js` | sous-système ressources : un scénario par code (section 19), formules du noyau, comportements et rendus relevés dans la VM |
| `oracle.test.js` | rejoue `verification/oracle-linux.json` sans VM : chaque sonde trouvée identique à la VM doit le rester (un test par scénario, plus un test du résumé) |
| `oracle-harness.js` | (pas un test) côté moteur de l'oracle : construit l'état de chaque scénario dans le moteur et rend la forme canonique de chaque sonde |

Les modules d'exemple, au moins un par type (07 à 10 pour systemd et le démarrage, 11 à 14 pour
les ressources), sont dans `tests/linsim/exemples/` et passent
`node tools/check_labo.mjs --domaine linux --dossier tests/linsim/exemples`.

### Oracle : le moteur face à un vrai système

`python3 tools/oracle_linux.py` (ou `make oracle-linux`) joue chaque scénario dans un clone
jetable de la VM de labo (`lab/linux/clone.sh lorc` : Debian 13, noyau 6.12.118, systemd 257.13,
coreutils 9.7, bash 5.2.37), relève des issues discrètes, construit le même état dans le
moteur (`tests/linsim/oracle-harness.js`) et compare sonde par sonde, à l'identique. Un seul
clone sert à tous les scénarios, joués l'un après l'autre et nettoyés entre deux (le choix
et la remise à l'état sont décrits en tête du script) ; il est supprimé à la fin. Résultat :
`verification/oracle-linux.json` (résumé, environnement relevé, et pour chaque scénario la
définition du moteur, les mesures, et chaque sonde avec `reel`, `prediction`, `verdict`).

Dernière passe (2026-12-04) : **46 scénarios, 215 sondes, 215 identiques, 0 divergence**,
aucun scénario en erreur, rien laissé dans le clone. Une passe complète dure environ quatre
minutes ; deux passes complètes de suite ont donné le même résultat.

| Famille | Scénarios | Sondes | Ce qui est comparé |
|---|---|---|---|
| fichiers | 9 | 67 | accès accordé ou errno le long d'un chemin (x des répertoires, classe unique, sticky, parent non inscriptible), mode et groupe créés sous umask et setgid, liens durs et compteur, lien pendant, boucle (ELOOP), EXDEV, protected_hardlinks, noexec, ro (EROFS), immuable, inodes épuisés (ENOSPC), ACL et masque |
| identites | 2 | 11 | UID effectif après execve (binaire setuid, script setuid, nosuid), root et CAP_DAC_OVERRIDE (x exigé) |
| namespaces | 2 | 12 | user namespace (création, chown projeté ou EINVAL, droits de l'hôte, propriétaire vu de l'hôte), namespace PID (PID 1 dedans, TERM ignoré de l'intérieur et du parent, SIGKILL du parent) |
| shell | 1 | 13 | `yes \| head` (141 dans PIPESTATUS, $? avec et sans pipefail), ordre des redirections, redirection refusée et message, `>>`, commande inconnue (127) |
| processus | 6 | 16 | zombie jusqu'au wait, orphelin réadopté par PID 1 ou par un subreaper, SIGCHLD ignoré, RLIMIT_NPROC (EAGAIN), RLIMIT_NOFILE (EMFILE), état D qui diffère SIGKILL |
| signaux | 2 | 11 | intercepté, ignoré, par défaut, masqué puis délivré, SIGKILL non ignorable (EINVAL), SIGSTOP (T), dispositions après execve |
| descripteurs | 4 | 10 | héritage par fork, O_CLOEXEC fermé par execve, socket héritée qui garde le port (EADDRINUSE) ou non en close-on-exec, SIGPIPE (statut 141) ou EPIPE si ignoré |
| systemd | 10 | 46 | Requires= contre Wants= (job en dependency, statut de `systemctl start`), ordre (After=), Restart=always et limite de démarrage, Restart=on-failure, priorité /etc > /run > /usr/lib et drop-ins, daemon-reload, activation par socket, Type= (simple, exec, oneshot, RemainAfterExit, 203/EXEC), BindsTo=, Requires=, PartOf= à l'arrêt, TimeoutStartSec= |
| memoire | 5 | 13 | victime de l'OOM du cgroup et du système, oom_score_adj (1000 et -1000), OOMPolicy=stop, surengagement en mode 0 et en mode 2 |
| cgroups | 4 | 14 | memory.events (oom, oom_kill, max, high), memory.high sans OOM, pids.max (fork en EAGAIN, pids.events), cpu.max (nr_throttled > 0, et 0 sans quota) |
| performance | 1 | 2 | load average qui monte de plus de 1 (et de moins de 3) avec quatre tâches en D pendant 30 s |

Corrections du moteur tirées de l'oracle (chacune avec un test qui échoue sans elle, dans
`systemd.test.js`) :

- **Ramasse-miettes des unités** (sd05) : une unité inactive, sans job et que rien de gardé ne
  référence est déchargée par systemd ; elle relit ses fichiers au prochain accès, sans
  daemon-reload (VM : unité jamais démarrée ou arrêtée → nouvelle configuration,
  NeedDaemonReload=no ; unité active ou en échec → ancienne configuration). Le scénario
  `SD_DAEMON_RELOAD` du catalogue part désormais d'une unité active.
- **Socket « running »** (sd06) : une socket Accept=no passe en SubState=running tant que son
  service tourne, puis revient à listening (socket_trigger_notify).
- **Documentation** : l'opération `lien-symbolique` prend `vers` (nouveau nom) et `cible`, comme
  le code et la commande `ln -s` du moteur (la table de la section 4.3 disait `chemin`).

Scénarios mal construits corrigés en route (le moteur avait raison) : OOM du système avec une
tâche fixe à 50 % de MemAvailable (le noyau récupère un peu plus que cette estimation, la
tâche qui grossit finissait plus grosse : la tâche fixe est passée à 65 %) ; création dans un
user namespace (le umask par défaut d'alice sous sudo est 002 dans la VM, et `stat` vu de
l'intérieur donne le GID projeté : la sonde relève désormais le propriétaire vu de l'hôte) ;
lecture du compteur de dmesg (tampon circulaire, vidé au début de chaque scénario).

Ce que l'oracle ne compare pas : les sorties formatées des outils (relevées à part dans les
tests de rendu), les durées et tailles mesurées (seules des issues discrètes se comparent),
le démarrage et l'initramfs (pas de redémarrage du clone), les timers, la propagation des
montages et cpu.weight.

## 17. Annexe : catalogue des diagnostics

<!-- CATALOGUE:DEBUT (généré depuis engine.js, ne pas éditer à la main) -->

154 codes. Les indices complets sont dans `LinuxSim.diag.catalogue`.

| Code | Catégorie | Type (programme §2) | Titre |
|---|---|---|---|
| `FS_COMPOSANT_SANS_X` | fichiers | composant-sans-x | Un répertoire du chemin refuse la traversée |
| `FS_BIT_MODE` | fichiers | bit-mode | Un bit manque à la classe qui s'applique |
| `FS_CLASSE_PRIORITAIRE` | fichiers | classe-prioritaire | La classe propriétaire décide seule |
| `FS_PARENT_NON_INSCRIPTIBLE` | fichiers | repertoire-non-inscriptible | Le répertoire parent refuse la modification |
| `FS_STICKY` | fichiers | sticky | Répertoire sticky : seul le propriétaire supprime |
| `FS_UMASK` | fichiers | umask | Le mode obtenu vient du umask |
| `FS_PROPRIETAIRE` | fichiers | proprietaire | L'opération est réservée au propriétaire |
| `FS_GROUPE_MANQUANT` | fichiers | groupe-manquant | L'utilisateur n'est pas dans le groupe du fichier |
| `FS_GROUPE_SESSION_PERIMEE` | identites | groupe-session-perimee | Groupes de session périmés |
| `FS_SETUID_SCRIPT` | identites | setuid-script | Bit setuid ignoré sur un script |
| `FS_SETUID_BINAIRE` | identites | setuid-binaire | Identité effective inattendue à l'exécution |
| `FS_SETGID_REPERTOIRE` | fichiers | setgid-repertoire | Le groupe du fichier créé n'est pas celui du répertoire |
| `FS_ACL_MASQUE` | fichiers | acl-masque | Le masque de l'ACL réduit l'entrée |
| `FS_IMMUABLE` | fichiers | immuable | Attribut immuable |
| `FS_MONTAGE_RO` | fichiers | montage-ro | Montage en lecture seule |
| `FS_MONTAGE_NOEXEC` | fichiers | montage-noexec | Exécution refusée par le montage |
| `FS_MONTAGE_NOSUID` | identites | montage-nosuid | Bit setuid ignoré par le montage |
| `FS_MONTAGE_MASQUE` | fichiers | montage-masque | Données cachées sous un point de montage |
| `FS_LIEN_CASSE` | fichiers | lien-symbolique-casse | Lien symbolique pendant |
| `FS_LIEN_RELATIF` | fichiers | lien-relatif | Lien relatif interprété depuis son répertoire |
| `FS_BOUCLE_LIENS` | fichiers | boucle-liens | Trop de liens symboliques |
| `FS_LIEN_DUR_INTER_FS` | fichiers | lien-dur-inter-fs | Lien dur entre deux systèmes de fichiers |
| `FS_LIEN_DUR_REPERTOIRE` | fichiers | lien-dur-repertoire | Lien dur vers un répertoire |
| `FS_SUPPRIME_OUVERT` | fichiers | fichier-supprime-ouvert | Fichier supprimé encore ouvert |
| `FS_INODES_EPUISES` | fichiers | inodes-epuises | Plus d'inode libre |
| `CAP_MANQUANTE` | identites | capability-manquante | Capability absente de l'ensemble effectif |
| `CAP_EXEC_PERDUE` | identites | capability-exec-perdue | Capability perdue à l'execve |
| `CAP_NO_NEW_PRIVS` | identites | no-new-privs | no_new_privs : pas de privilège à l'execve |
| `FS_CHEMIN_ABSENT` | fichiers | chemin-absent | Nom absent |
| `FS_PAS_UN_REPERTOIRE` | fichiers | chemin-absent | Un composant du chemin n'est pas un répertoire |
| `FS_EST_UN_REPERTOIRE` | fichiers | chemin-absent | La cible est un répertoire |
| `FS_EXISTE` | fichiers | chemin-absent | Le nom existe déjà |
| `FS_LIEN_DUR_PROTEGE` | fichiers | proprietaire | Lien dur refusé par protected_hardlinks |
| `FS_ACCES_TROP_LARGE` | fichiers | bit-mode | Accès accordé alors qu'il devait être refusé |
| `FS_ACCES_ACCORDE` | fichiers | bit-mode | Prédiction d'accès fausse |
| `FS_MODE_TROP_LARGE` | fichiers | bit-mode | Droits plus larges que nécessaire |
| `FS_INCHANGE` | fichiers | bit-mode | Élément modifié qui devait rester tel quel |
| `FS_RESOLUTION_AUTRE` | fichiers | lien-relatif | Le chemin mène ailleurs |
| `FS_ESPACE_INSUFFISANT` | fichiers | espace | Espace libre insuffisant |
| `FS_MODE_ILLISIBLE` | saisie | saisie | Mode illisible |
| `FS_COMPTE_INCONNU` | saisie | saisie | Utilisateur ou groupe inconnu |
| `FS_OPERATION_INCONNUE` | saisie | saisie | Opération inconnue |
| `PROC_ZOMBIE` | processus | zombie-non-recolte | Enfant terminé non récolté |
| `PROC_ORPHELIN` | processus | orphelin | Nouveau parent d'un orphelin |
| `SIG_IGNORE` | signaux | signal-ignore | Signal ignoré |
| `SIG_HERITE_IGNORE` | signaux | signal-herite-ignore | Disposition « ignoré » héritée |
| `SIG_NON_INTERCEPTABLE` | signaux | signal-non-interceptable | SIGKILL ou SIGSTOP |
| `SIG_GESTIONNAIRE_REMIS` | signaux | gestionnaire-remis-a-zero | Gestionnaire remis au défaut par execve |
| `SIG_GROUPE` | signaux | groupe-processus | Processus ou groupe de processus |
| `SIG_SIGHUP_SESSION` | signaux | sighup-session | SIGHUP à la fin de la session |
| `SIG_MASQUE` | signaux | signal-masque | Signal bloqué par le masque |
| `PROC_ETAT_D` | processus | etat-d | Sommeil ininterruptible (D) |
| `SIG_PID1_NAMESPACE` | signaux | pid1-namespace | PID 1 d'un namespace protégé des signaux |
| `PROC_FORK_LIMITE` | processus | fork-limite | fork refusé par une limite |
| `PROC_STATUT_SORTIE` | processus | statut-sortie | Code de sortie ou signal |
| `PROC_ETAT` | processus | etat | État inattendu |
| `PROC_SURVIE` | processus | etat | Processus terminé à tort |
| `PROC_ABSENT` | processus | etat | Processus inexistant |
| `PROC_ERREUR` | processus | etat | Une action du programme échoue |
| `PROC_PARENT` | processus | orphelin | Parent inattendu |
| `FD_HERITE` | descripteurs | fd-herite | Descripteur hérité qui garde la ressource |
| `FD_CLOEXEC` | descripteurs | cloexec | Descripteur sans close-on-exec |
| `FD_EOF_ECRIVAIN` | descripteurs | eof-ecrivain-ouvert | Pas de fin de fichier : un écrivain garde le tube |
| `FD_SIGPIPE` | descripteurs | sigpipe | SIGPIPE : écriture sans lecteur |
| `REDIR_ORDRE` | shell | ordre-redirections | Ordre des redirections |
| `REDIR_PAR_SHELL` | shell | redirection-par-shell | Redirection faite par le shell appelant |
| `FD_OFFSET_PARTAGE` | descripteurs | offset-partage | Positions d'écriture qui se recouvrent |
| `FD_NOFILE` | descripteurs | nofile-limite | Trop de descripteurs ouverts |
| `PROC_DESCRIPTEUR` | descripteurs | fd-herite | Descripteur inattendu |
| `REDIR_SYNTAXE` | shell | saisie | Ligne illisible |
| `SHELL_CONTENU` | shell | ordre-redirections | Contenu du fichier inattendu |
| `SHELL_TERMINAL` | shell | ordre-redirections | Sortie du terminal inattendue |
| `SHELL_SANS_FIN` | shell | sigpipe | Pipeline sans fin |
| `CALC_OCTAL` | calcul | calcul-octal | Conversion octale fausse |
| `CALC_SYMBOLIQUE` | calcul | calcul-octal | Chaîne de mode fausse |
| `CALC_UMASK` | calcul | umask | Masquage par le umask |
| `CALC_STATUT` | calcul | statut-sortie | Statut de sortie faux |
| `CALC_FAUX` | calcul | champ | Réponse fausse |
| `CALC_VIDE` | calcul | champ | Champ vide |
| `CALC_SYNTAXE` | calcul | saisie | Réponse illisible |
| `ORDRE_FAUX` | calcul | position | Éléments mal placés |
| `PANNE_DIAGNOSTIC` | diagnostic | cause-racine | Diagnostic pas encore juste |
| `OBJ_MODIF_INTERDITE` | exercice | saisie | Modification hors de l'exercice |
| `EX_FORME` | exercice | saisie | Réponse mal formée |
| `SD_DEPENDANCE_SANS_ORDRE` | systemd | dependance-vs-ordre | Dépendance sans ordre |
| `SD_ORDRE_SANS_DEPENDANCE` | systemd | dependance-vs-ordre | Ordre sans dépendance |
| `SD_CYCLE_ORDRE` | systemd | dependance-vs-ordre | Cycle d'ordre |
| `SD_DEPENDANCE_TROP_FAIBLE` | systemd | requires-vs-wants | Dépendance trop faible |
| `SD_DEPENDANCE_TROP_FORTE` | systemd | requires-vs-wants | Dépendance trop forte |
| `SD_ARRET_NON_LIE` | systemd | bindsto-partof | Arrêt ou redémarrage non propagé |
| `SD_TYPE_SERVICE` | systemd | type-service | Type= ne correspond pas au programme |
| `SD_RESTART_BOUCLE` | systemd | restart-boucle | Redémarrage automatique inadapté |
| `SD_START_LIMIT` | systemd | start-limit | Limite de démarrage atteinte |
| `SD_DROPIN_PRIORITE` | systemd | drop-in-priorite | Un autre fichier l'emporte |
| `SD_LISTE_NON_VIDEE` | systemd | liste-non-videe | Directive de liste complétée au lieu d'être remplacée |
| `SD_UNITE_REFUSEE` | systemd | liste-non-videe | Unité refusée au chargement |
| `SD_DAEMON_RELOAD` | systemd | daemon-reload-oublie | Configuration chargée périmée |
| `SD_INSTALL_ABSENT` | systemd | install-absent | Rien n'est activé au démarrage |
| `SD_NON_ACTIVEE` | systemd | install-absent | Unité non activée |
| `SD_MASQUE` | systemd | masque | Unité masquée |
| `SD_SOCKET` | systemd | socket-activation | Socket et service ne se correspondent pas |
| `SD_TIMER` | systemd | timer-calendrier | Le timer ne déclenche pas comme voulu |
| `SD_EXEC` | systemd | exec-introuvable | Programme introuvable ou non exécutable |
| `SD_UTILISATEUR` | systemd | utilisateur-inconnu | Utilisateur du service inconnu |
| `SD_ENVIRONNEMENT` | systemd | environnement-minimal | Variable absente de l'environnement du service |
| `SD_PROGRAMME_ECHEC` | systemd | cause-racine | Le programme du service échoue |
| `SD_UNITE_ABSENTE` | systemd | saisie | Unité introuvable |
| `SD_CONDITION` | systemd | dependance-vs-ordre | Condition non remplie : unité sautée |
| `SD_LINT` | systemd | saisie | Directive ignorée par systemd |
| `SD_ETAT_UNITE` | systemd | cause-racine | État de l'unité inattendu |
| `SD_CONNEXION` | systemd | socket-activation | Connexion non servie |
| `SD_FSTAB` | systemd | fstab-bloquant | Un montage de fstab bloque le démarrage |
| `SD_JOURNAL_VOLATILE` | systemd | journal-volatile | Journal en mémoire seulement |
| `SD_DEMARRAGE_BLOQUE` | demarrage | etape-demarrage | Le démarrage attend une unité qui ne finit pas |
| `BOOT_INITRAMFS` | demarrage | initramfs-perime | Pilote de la racine absent de l'initramfs |
| `BOOT_MODULE_ABSENT` | demarrage | module-absent | Module non chargé au démarrage |
| `BOOT_MODULE_LISTE_NOIRE` | demarrage | module-absent | Module en liste noire |
| `BOOT_SYSCTL_NON_PERSISTANT` | demarrage | sysctl-non-persistant | Valeur posée à chaud seulement |
| `BOOT_SYSCTL_PRIORITE` | demarrage | sysctl-priorite | Un autre fichier sysctl l'emporte |
| `BOOT_CMDLINE` | demarrage | cmdline | Paramètre absent de la ligne de commande |
| `BOOT_UPDATE_GRUB` | demarrage | cmdline | Configuration de GRUB non régénérée |
| `BOOT_SECOURS` | demarrage | cmdline | Mode secours non atteint |
| `BOOT_ETAPE` | demarrage | etape-demarrage | Le démarrage n'atteint pas la cible |
| `MEM_OOM_CIBLE` | memoire | oom-cible | La victime de l'OOM n'est pas celle prévue |
| `MEM_OOM_SCORE_ADJ` | memoire | oom-score-adj | oom_score_adj protège ou expose le mauvais processus |
| `MEM_OOM_PORTEE` | memoire | oom-portee | OOM du cgroup ou OOM du système |
| `MEM_OOM_SYSTEME` | memoire | oom-portee | OOM du système entier |
| `CG_OOM_POLICY` | cgroups | oom-portee | systemd a arrêté toute l'unité après l'OOM |
| `MEM_OVERCOMMIT` | memoire | overcommit | L'allocation dépend du mode de surengagement |
| `MEM_CACHE_RECUPERABLE` | memoire | cache-pas-utilise | Le cache de pages est récupérable |
| `MEM_HIGH_VS_MAX` | memoire | memory-high-vs-max | Seuil de freinage et limite dure confondus |
| `MEM_CGROUP_LIMITE` | memoire | cgroup-limite | Limite mémoire du cgroup trop basse pour la charge |
| `MEM_TMPFS` | memoire | tmpfs-memoire | Le tmpfs occupe de la mémoire non récupérable |
| `MEM_SWAP` | memoire | swap-confusion | Le swap ne se comporte pas comme prévu |
| `MEM_DISPONIBLE` | memoire | cgroup-limite | Mémoire disponible insuffisante |
| `CG_CPU_BRIDAGE` | cgroups | cpu-bridage | Bridage par cpu.max |
| `CG_CPU_WEIGHT_VS_MAX` | cgroups | cpu-weight-vs-max | Part relative et plafond confondus |
| `CG_CPU_CALCUL` | calcul | unite-mesure | Conversion de cpu.max fausse |
| `CG_PIDS_MAX` | cgroups | pids-max | fork refusé par pids.max |
| `CG_IO_LIMITE` | cgroups | io-limite | Débit plafonné par io.max |
| `CG_CONTROLEUR_NON_ACTIVE` | cgroups | controleur-non-active | Contrôleur non activé pour ce cgroup |
| `CG_PROCESSUS_INTERNE` | cgroups | processus-interne | Processus dans un nœud intérieur |
| `CG_VALEUR` | cgroups | cgroup-limite | Valeur d'interface inattendue |
| `NS_PID` | namespaces | namespace-pid | PID vu depuis un autre namespace |
| `NS_MANQUANT` | namespaces | namespace-manquant | Namespace hérité du parent au lieu d'un nouveau |
| `NS_USER_MAPPAGE` | namespaces | user-namespace | Correspondance d'UID absente ou fausse |
| `NS_PROPAGATION` | namespaces | mount-propagation | Propagation des montages |
| `PERF_LOAD_D` | performance | load-d-state | La charge vient de tâches en D |
| `PERF_LOAD_R` | performance | saturation-vs-utilisation | La charge vient de tâches exécutables |
| `PERF_LOAD_PAR_CPU` | calcul | load-par-cpu | Charge non rapportée au nombre de CPU |
| `PERF_LOAD_CALCUL` | calcul | load-par-cpu | Moyenne de charge fausse |
| `PERF_STEAL` | performance | steal | Temps volé par l'hyperviseur |
| `PERF_UTIL_TROMPEUR` | performance | util-trompeur | %util au maximum n'est pas une saturation |
| `PERF_USE` | performance | saturation-vs-utilisation | Utilisation et saturation confondues |
| `PERF_UNITE` | calcul | unite-mesure | Unité confondue |

<!-- CATALOGUE:FIN -->

## 18. Sous-système `systemd` : unités, services, journald, démarrage (M10 à M12)

Partie H d'`engine.js`, entre les marqueurs `DEBUT PARTIE H` et `FIN PARTIE H`, enfermée dans
une fonction pour ne masquer aucun nom du cœur. Elle s'enregistre par `LinuxSim.register({ nom:
'systemd', … })` comme le prévoit la section 15 : catalogue de 38 diagnostics, objectifs,
questions, commandes du terminal, types d'exercice `unites-systemd` et `demarrage`, preuves
`unites` et `demarrage`, crochet `machine` et lint. Deux points d'attache du cœur sont
complétés sans changer leur code : `LinuxSim.diag.hints` remplit en plus `{unite}`,
`{directive}`, `{fichier}`, `{ligne}`, `{etape}`, `{cle}`, `{module}`, `{port}`, `{cible}`
pour les codes de ce sous-système ; `LinuxSim.exercise.verifierModule` accepte les outils à
sous-commande (`systemctl-status`, `systemd-analyze-verify`…) et contrôle les champs des
objectifs systemd.

Valeurs par défaut de systemd 257.13 relevées dans la VM (`systemctl show -p` sur une unité
transitoire) : `TimeoutStartSec` et `TimeoutStopSec` 1 min 30 s (infinity pour un oneshot),
`RestartSec` 100 ms, `StartLimitIntervalSec` 10 s, `StartLimitBurst` 5, attente d'un
périphérique 1 min 30 s. `LinuxSim.systemd.DEFAUTS` les expose.

### 18.1 L'état : une machine systemd

`LinuxSim.systemd.definitionMachine(def)` change une définition d'exercice en définition de
machine ; `LinuxSim.machine.construire(...)` appelle alors le crochet, qui range l'état dans
`machine.systemd`. Une panne y accède de la même façon : `machine: { systeme: {…}, systemd:
{…} }`.

```yaml
fichiers:                         # chemin -> contenu ; {lien: cible} pour un lien (masque : /dev/null)
  /usr/lib/systemd/system/web.service: |
    [Unit]
    Requires=db.service
    [Service]
    ExecStart=/srv/demo/web
  /etc/systemd/system/web.service.d/10-port.conf: "[Service]\nEnvironment=PORT=8080\n"
programmes:                       # ce que fait chaque programme lancé (le fichier est créé, 0755)
  /srv/demo/web: {exige_pret: [db.service], port: 8080}
  /srv/demo/db: {notify: true, pret_apres: 3s}
  /srv/demo/absent: {existe: false}
fstab: ["UUID=0b7c-root / ext4 defaults 0 1"]     # facultatif ; texte ou lignes
peripheriques: ["UUID=0b7c-root"]                # présents au démarrage
journald: {Storage: auto, var_log_journal: false}
horloge: "2026-12-04 02:00"                      # heure murale du départ (UTC)
cible_defaut: graphical.target                   # sans lien default.target (VM : graphical)
etat: {charge: [unités chargées], actives: [démarrées au départ], activees: [enable au départ],
       masquees: [...], stamps: {x.timer: "2026-12-03 03:00"}, duree_depart: 5s, commandes: [...]}
noyau: {}                         # présent : démarrage modélisé (exercices demarrage)
```

Comportement d'un programme : `pret_apres` (durée avant d'être prêt), `fork` (se détache : le
parent sort en 0, le démon reste), `notify` (envoie READY=1 quand il est prêt), `socket` (sait
recevoir le descripteur d'une socket), `port` (ouvre lui-même ce port), `sort: {apres, code |
signal}`, `duree` (oneshot), `infini` (ne finit jamais), `besoin_env: [VAR]`, `besoin_fichier:
[chemin]`, `exige_pret: [unité]` (sort en 1 si l'unité n'est pas prête quand il démarre),
`delai_echec`, `ignore_sigterm`, `journal: [{apres, texte, prio}]`, `existe: false`,
`executable: false`, `mode`. Les durées s'écrivent comme dans systemd (`2s`, `1min 30s`, un
nombre seul compte en secondes).

`noyau` : `materiel: {racine: {controleur, uuid}, racine_apres_reboot}`, `initramfs: [modules]`
(par défaut les pilotes de stockage de MODULES=most), `modules_dispo`, `modules_integres`,
`modules_auto`, `sysctl: {clé: valeur par défaut}`, `grub_cfg` (ligne générée en vigueur, sinon
calculée depuis `/etc/default/grub`), `cmdline_courante`.

État (`LinuxSim.systemd.construire(sys, def)` ; lecture seule pour l'interface) : `t` (ms depuis
le départ), `boot`, `charge` (configuration chargée par unité : `eff` directives effectives,
`src` affectations par fichier et ligne, `dropins`, `fichier`, `etatChargement` loaded |
not-found | bad-setting | masked), `rt` (état d'exécution : `actif`, `sous`, `resultat`,
`nRestarts`, `pid`, `historique`), `jobs`, `jobsFinis` (`resultat` done | failed | dependency
| timeout | canceled | skipped, `via`, `parent`), `journal` (entrées `{t, mur, boot, unite,
ident, pid, prio, texte, noyau}`), `evenements` (frise : `etat`, `job`, `fin-job`, `lancement`,
`cycle`, `etape`, `condition`, `daemon-reload`, `sysctl`, `module`…), `demarrages` (par
démarrage : `etapes` firmware → chargeur → noyau → initramfs → racine → systemd → cibles,
`cible`, `atteintes`, `secours`, `echec`), `connexions`, `noyau` (`cmdline`, `sysctl`,
`sysctlSources`, `modules`, `refuses`).

Fonctions exposées dans `LinuxSim.systemd` : `commande(st, ligne)` → `{lignes, statut}` (tout le
terminal ci-dessous), `charger(st, unite)`, `recharger(st)` (daemon-reload),
`transaction(st, unite, type)`, `avancer(st, ms)`, `redemarrer(st, {horsTension})`,
`proprietes(st, unite)` (comme `systemctl show`), `pile(st, unite)` (pour chaque directive, les
affectations et le fichier qui l'emporte : la « pile des fichiers » du visuel), `resume(st)`
(graphe des unités avec `aretes` pleines, pointillées ou de conflit, jobs, journal, démarrages,
pour l'interface), `causeInactif(st, unite)`, `lint(st)`, `evaluerScenario(ex, reponse)`,
`etatFichier`, `modifieSurDisque`, `deps`, `rt`, `ecrire(sys, chemin, texte)`.

### 18.2 Terminal

| Commande | Identifiant d'outil |
|---|---|
| `systemctl start|stop|restart|try-restart|enable [--now]|disable [--now]|mask|unmask|daemon-reload|reset-failed|status [-n N]|cat|show [-p A,B] [--value]|list-dependencies [--reverse] [--all]|list-units|--failed|is-active|is-enabled|is-failed|get-default|set-default|isolate|is-system-running|list-jobs|kill [-s SIG]|reboot` | `systemctl-<verbe>`, `systemctl-failed` |
| `journalctl [-u U] [-b [N]] [-p PRIO[..PRIO]] [-n N] [-k] [-o cat|short-monotonic] [--list-boots] [--flush]` | `journalctl` |
| `systemd-analyze critical-chain [U]`, `verify FICHIER|U`, `cat-config` | `systemd-analyze-<verbe>` |
| `cat /proc/cmdline` (fichier tenu à jour), `lsmod`, `modprobe [-r]`, `sysctl [-n] [-w] [-p F] [--system] CLÉ[=V]`, `dmesg`, `update-grub`, `update-initramfs -u`, `reboot`, `kill [-SIG] PID` | nom de la commande |
| gestes simulés : `avancer DURÉE`, `eteindre DURÉE` (arrêt puis démarrage), `connexion PORT`, `brancher PÉRIPH`, `debrancher PÉRIPH`, `menu-grub PARAMÈTRES` (édition du menu pour un démarrage) | nom du geste |

`systemctl start` attend la fin du job comme la commande réelle (10 min simulées au plus) et
répond comme elle : `Job for X failed because …` d'après `Result`, `A dependency job for X
failed. See 'journalctl -xe' for details.`, `Failed to start X: Unit Y not found.` (code 5),
avertissement `changed on disk` quand les fichiers ont changé depuis le dernier chargement.

### 18.3 Objectifs

| Type | Champs | Réussi si |
|---|---|---|
| `etat-unite` | `unite`, `attendu` (active), `t` (instant depuis le départ), `apres: reboot` | état actif de l'unité |
| `resultat` | `unite`, `attendu` (success) | propriété Result |
| `job` | `unite`, `attendu` (done) | issue du dernier job de l'unité |
| `avant` | `a`, `b` | a démarré (prêt) avant le lancement de b, et b ordonné après a |
| `redemarrages` | `unite`, `min`, `max` | NRestarts |
| `active-au-demarrage` | `unite` | active après redémarrage (évaluée sur le scénario suivi d'un reboot) |
| `directive-effective` | `unite`, `directive`, `variable` (Environment), `valeur`, `contient`, `nombre`, `empreinte` | valeur dans la configuration chargée |
| `connexion` | `port`, `attendu` (servie) | issue de la dernière connexion sur le port |
| `monte` | `point` | unité mount active |
| `declenche` | `unite`, `min`, `apres: reboot` | déclenchements par un timer |
| `journal-persistant` | | le journal survit au redémarrage |
| `lint` | `unite` | aucun avertissement de chargement |
| `atteint`, `demarrage-atteint` | `cible` (multi-user.target), `apres: maintenant` | cible active après redémarrage |
| `cmdline-contient` | `parametre` | paramètre dans la ligne de commande du redémarrage |
| `sysctl` | `cle`, `valeur`, `apres: maintenant` | valeur après redémarrage (ou tout de suite) |
| `module-charge` | `module` | module chargé après redémarrage |
| `mode-secours` | | un démarrage a atteint rescue.target |

En échec, l'objectif renvoie le diagnostic de la cause : il remonte l'issue des jobs, la
configuration chargée et la frise (Requires= vers une unité qui échoue → `SD_DEPENDANCE_TROP_FORTE`
sur la ligne du Requires= ; lancement simultané faute d'After= → `SD_DEPENDANCE_SANS_ORDRE` ;
statut 203 → `SD_EXEC` sur ExecStart= ; démarrage arrêté dans l'initramfs → `BOOT_INITRAMFS`…).
`ou` vaut `{genre: 'unite', unite, directive, fichier, ligne}` ou `{genre: 'etape', processus:
'demarrage', etape, cle | module | fichier}`.

Questions des champs de prédiction : `unite-etat`, `unite-resultat`, `unite-job`,
`unite-redemarrages`, `directive-effective`, `sysctl-valeur`, `cible-atteinte` (entrée : `unite`,
`directive`, `cle`, `commandes`, `apres_reboot`).

### 18.4 Exercices `unites-systemd` et `demarrage`

L'exercice porte la définition de 18.1 plus : `scenario` (commandes jouées après celles de
l'apprenant), `duree` (temps qui s'écoule ensuite), `daemon_reload: auto` (rechargement
implicite après les modifications de fichiers), `modifiable` (`{cible: chemin, champs:
[contenu, supprime]}`, une cible terminée par « / » vise tout fichier du répertoire ;
`{commandes: [nom | "systemctl <verbe>"]}`), `objectifs`, `champs`.

Réponse : `{modifications: {"<chemin>": {contenu} | {supprime: true}}, commandes: [lignes],
<champ>: valeur}`. Les fichiers sont écrits sur le disque sans rechargement (sauf
`daemon_reload: auto`) : oublier `systemctl daemon-reload` laisse l'ancienne configuration
chargée, comme dans la VM. Les objectifs « après redémarrage » sont évalués en rejouant le
scénario puis `reboot` (sauf si la dernière commande était déjà un redémarrage). Le verdict
ajoute `sorties` (chaque commande et sa sortie), `systemd` et `systemdApresReboot` (le
`resume` de 18.1).

Preuves des exercices `ordre` : `preuve_moteur: {unites: {<définition>, commande, elements:
{id: unité}}}` (ordre où les unités deviennent actives) et `preuve_moteur: {demarrage:
{<définition avec noyau>, elements: {id: étape ou cible}}}` (ordre des étapes d'un démarrage).
Exemples : `tests/linsim/exemples/07` à `10`.

### 18.5 Fidélité, avec les sources

Sources : systemd.unit(5), systemd.service(5), systemd.socket(5), systemd.timer(5),
systemd.time(7), systemd.special(7), systemd.exec(5), systemd-fstab-generator(8),
systemd.device(5), journald.conf(5), sysctl.d(5), modules-load.d(5), modprobe.d(5),
kernel-command-line(7), bootup(7) (freedesktop.org, systemd 257) ; code de systemd 257
(src/core/transaction.c, job.c, service.c, unit.c) pour les règles signalées dans `engine.js` ;
initramfs-tools(7) et scripts/local de Debian 13. Mesures dans un clone de la VM (préfixe
`lsim2`, 2026-12-04), recopiées dans `tests/linsim/systemd.test.js` :

- **Chargement** : fichier principal pris dans /etc, puis /run, puis /usr/lib ; drop-ins de
  tous les répertoires triés par nom ; affectation vide qui remet une liste à zéro ; lien vers
  /dev/null qui masque. Deux ExecStart= hors oneshot : `bad-setting`, « Service has more than
  one ExecStart= setting, which is only allowed for Type=oneshot services. Refusing. » ; démarrage
  refusé « Unit X has a bad unit file setting. ». Fichier modifié sans daemon-reload : ancienne
  configuration gardée, `NeedDaemonReload=yes`, avertissements de `systemctl` et de `systemctl
  cat` mot pour mot. Une unité inactive (ni active ni en échec), sans job et que rien de
  gardé ne référence est déchargée : elle relit ses fichiers au prochain accès, sans
  daemon-reload (oracle sd05, clone de la VM). Messages de `systemd-analyze verify` (clé inconnue, valeur illisible,
  section inconnue à sa ligne, durée illisible « Failed to parse X= parameter, ignoring »,
  erreurs triées par ligne ; `verify CHEMIN` lit ce fichier). Règles de service_verify dans
  l'ordre de systemd 257 : plusieurs ExecStart= hors oneshot ; ni ExecStart= ni ExecStop= ;
  sans ExecStart= hors oneshot ; sans ExecStart= ni RemainAfterExit=yes ; oneshot avec
  Restart=always ou on-success ; Type= vaut oneshot par défaut sans ExecStart= ; le refus est
  journalisé une fois par chargement. Diagnostic `SD_UNITE_REFUSEE` quand aucun code plus précis
  ne s'applique. Une unité ramassée repart d'un état neuf (status sans « since », Process ni
  Main PID ; Result=success ; NRestarts et compteur de la limite remis à zéro). ExecStart=
  relatif cherché dans /usr/local/sbin, /usr/local/bin, /usr/sbin, /usr/bin. Alias= (lien,
  état `alias`, nom résolu vers l'unité, créé avant les liens .wants, retiré par disable) ;
  [Install] réduit à Also= : `indirect` ; lien sous /run : `enabled-runtime`.
- **Transaction et jobs** : Requires=, BindsTo= vers une unité introuvable refusent la
  transaction (code 5) ; Wants= introuvable ignoré ; Requisite= vers une unité arrêtée fait
  échouer le seul dépendant ; Conflicts= arrête l'autre ; un ordre ne s'applique qu'entre jobs
  de la même transaction ; arrêts avant démarrages ; un redémarrage relance les unités qui ont
  Requires=, BindsTo= ou PartOf= vers elle ; un arrêt les arrête ; une chute imprévue n'arrête
  que celles qui ont BindsTo= (VM : `kill -9` → failed, active, inactive, active). L'arrêt se
  propage aussi par Requisite= ; start et restart (ou try-restart) d'une même unité fusionnent
  en restart (job.c) ; une condition non remplie termine le job en `done` ; isolate refusé
  sans AllowIsolate= (code 4), arrête ce qui n'est pas dans la transaction sauf
  IgnoreOnIsolate= (slices, scopes, devices, swap, mounts, automounts par défaut) ; Upholds=
  démarre et relance l'unité tant que l'unité qui la maintient est active. Cycle :
  « X: Found ordering cycle on Y/start », « Found dependency on X/start », « Job Y/start deleted
  to break ordering cycle starting with X/start », le job tiré est retiré.
- **Services** : Type=simple « Started » dès le lancement (même si execve échoue, code 0 de
  `systemctl start`) ; Type=exec attend execve ; forking à la sortie du parent (parent qui sort
  sans démon : « Deactivated successfully » puis « Started ») ; notify à READY=1 ; oneshot à la
  fin (« Deactivated successfully », « Finished »). 203/EXEC et 217/USER : lignes du processus
  fils, nommé « (programme)[pid] ». Sortie propre journalisée au niveau debug seulement
  (unit_log_process_exit). Délai de démarrage : « start operation timed out. Terminating. »,
  Result=timeout. Arrêt d'un programme sourd à SIGTERM : « State 'stop-sigterm' timed out.
  Killing. », Result=timeout, unité en échec. Restart=always à 100 ms sur un programme qui
  sort en 1 au bout d'une seconde : 5 redémarrages, « Start request repeated too quickly. »,
  Result reste exit-code ; un démarrage manuel dans la fenêtre est refusé (« … control process
  exited with error code. »). Entre deux tentatives : `activating (auto-restart)`, NRestarts
  augmenté au lancement de la tentative.
- **Sockets** : SubState=running tant que le service déclenché tourne, listening sinon
  (oracle sd06) ; Accept=no active `<socket>.service` ou Service= ; service absent : « Socket
  service X not loaded, refusing. », « Failed to listen on X. », socket inactive, `systemctl` «
  Job failed. See "journalctl -xe" for details. ». Accept=yes : une instance de `x@.service`
  par connexion, nommée `x@N-127.0.0.1:PORT-127.0.0.1:CLIENT.service` et décrite par
  l'adresse du client, NAccepted et NConnections ; le modèle n'est cherché qu'à la connexion :
  sans lui, la socket écoute, puis la première connexion est coupée et la socket échoue en
  `resources` (« Failed to load connection service unit: No such file or directory ») ;
  Accept=yes avec Service= : `bad-setting` (« Explicit service configuration for accepting
  socket units not supported. Refusing. »). Port déjà pris : quatre lignes de journal et
  Result=resources.
- **Timers** : tampon `/var/lib/systemd/timers/stamp-*` créé au premier démarrage du timer,
  sans déclenchement ; avec Persistent=true et un tampon antérieur au dernier instant prévu,
  déclenchement immédiat au démarrage du timer ; sans Persistent, rien. OnUnitActiveSec= part
  de la dernière sortie de l'état inactif de l'unité ; un timer dont l'unité est absente
  journalise « Failed to start » et son job échoue ; seul un OnCalendar= lisible compte comme
  déclencheur.
- **fstab** : unités générées dans /run/systemd/generator (texte relevé : What= en
  /dev/disk/by-uuid, x-systemd.* retirés, Options= omise si elle vaut defaults) ; sans nofail
  `Before=local-fs.target` et requise par elle, avec nofail seulement voulue ; un système de
  fichiers réseau (nfs, cifs…) ou `_netdev` va vers remote-fs.target (voulue par
  multi-user.target) ; périphérique
  absent : « Expecting device … », « Job X.device/start timed out. », « Timed out waiting for
  device X.device - /dev/disk/by-uuid/… », « Dependency failed for … » ; échec de local-fs.target
  → emergency.target (OnFailure=, OnFailureJobMode=replace-irreversibly relevés dans l'unité).
- **journald** : Storage=auto persistant seulement si /var/log/journal existe ; après un
  redémarrage en mémoire, `journalctl -b -1` répond « Specifying boot ID or boot offset has no
  effect, no persistent journal was found. » (code 0) ; format de `--list-boots`.
- **Démarrage et noyau** : ligne de commande = image, racine, `ro`, GRUB_CMDLINE_LINUX puis
  GRUB_CMDLINE_LINUX_DEFAULT, prise dans grub.cfg régénéré par `update-grub` ; /etc/default/grub
  et /etc/default/grub.d/*.cfg recopiés de la VM (10_cloud.cfg, 15_timeout.cfg), lus dans
  l'ordre avec `$VAR` et `${VAR}` développés ; cible de la ligne de commande : le dernier mot
  qui en désigne une gagne (systemd.unit=, emergency, rescue, 1, 2 à 4, 5) ; `rd.modules_load=`
  ignoré hors initrd ; NVMe intégré au noyau cloud (CONFIG_BLK_DEV_NVME=y), il ne manque
  jamais à l'initramfs ; bannière du noyau
  et sortie de `dmesg` ; systemd-modules-load : « Inserted module 'x' », « Module 'x' is
  deny-listed (by kmod) », « Failed to find module 'x' » sans échec du service ; `modprobe x`
  par le nom ignore `blacklist`, `install x /bin/false` l'empêche ; systemd-sysctl : fichiers
  de sysctl.d par ordre de nom, dernière affectation gagnante ; `sysctl --system` (« * Applying
  … » puis chaque affectation), `-w`, `-p`, clé inconnue (code 1). Racine sur un contrôleur
  dont le pilote manque à l'initramfs : messages de scripts/local d'initramfs-tools (« Gave up
  waiting for root file system device », « ALERT! … does not exist. Dropping to a shell! »).
- **Rendus** : `systemctl status` (puce, Loaded avec `static` ou `enabled; preset: enabled`,
  Drop-In, Active avec sous-état et Result, TriggeredBy, Trigger et Triggers toujours avec « ● »,
  Listen, Main PID, `signal=KILL`, fin du journal ; une ligne vide entre deux unités),
  `systemctl show` (ordre des propriétés), `--failed`, `list-dependencies` (cibles en dernier,
  ordre sans casse, system.slice d'un service), `list-jobs`, `is-active`/`is-failed`/`is-enabled`
  sur plusieurs unités, `enable`/`disable`/`set-default`/`mask`, `reload` (« Reloading … » /
  « Reloaded … » avec ExecReload=, sinon « Job type reload is not applicable », code 3),
  `kill` (« on client request »), verbe inconnu avec suggestion (« did you mean 'stop'? »),
  conseil `reset-failed` après start-limit-hit, `daemon-reload` (« Reload requested from client
  PID … », « Reloading... », « Reloading finished in … »), `journalctl` court et `-o cat`,
  `-p a..b` dans les deux sens, `-b +N` absent (« No journal boot entry found … »),
  `--list-boots`, `lsmod`, `sysctl`, `update-grub`, `update-initramfs`.
- **Instant** : après chaque job de `systemctl`, ce qui arrive au même instant se joue (un
  programme qui meurt dès son départ est en échec à la commande suivante, comme dans la VM).

### 18.6 Simplifications et points non vérifiés

- Temps discret en millisecondes ; programmes décrits par leur comportement, pas exécutés ;
  pas de cgroups ni de ressources (MemoryMax=, TasksMax=, CPUQuota= sont lus mais sans effet
  ici ; ils relèvent du sous-système `ressources`, section 19, où `systemctl set-property` et
  les clés des cgroups les traduisent).
- Unités intégrées réduites (cibles de base, rescue, emergency, journald, modules-load,
  sysctl, slices) ; les lignes systemd-fsck@ et blockdev@ du générateur de fstab ne sont pas
  modélisées ; pas de chemins .path, swap, automount, templates hors Accept=yes, ni de
  dépendances implicites autres que DefaultDependencies, sockets, timers et mounts.
- Calendrier : `minutely`, `hourly`, `daily`, `weekly`, `HH:MM[:SS]`, `*-*-* HH:MM:SS`,
  `*:MM`, `*:0/N`, en UTC.
- Mode d'urgence et mode secours : atteints et journalisés, mais leur console n'est pas
  simulée au-delà du message de sulogin (relevé dans le binaire) ; la machine réelle n'y
  répond plus par ssh, ce qui a empêché de relever la séquence complète dans la VM : elle suit
  bootup(7) et les unités relevées.
- Relevés dans le binaire de systemd 257 ou dans le code, sans scénario complet dans la VM :
  « A dependency job … » pour BindsTo=, le texte exact de sulogin, le format relatif
  des dates au-delà des trois cas relevés (999ms, 9s, 13h). `reload` d'une unité inactive qui a
  ExecReload= suit le code de systemctl (« cannot be reloaded because it is inactive »), sans
  relevé dans la VM.
- Les identifiants de démarrage, PID et tailles de modules sont fixes ou attribués dans
  l'ordre ; les lignes `Duration`, `Invocation`, `Mem peak`, `CPU`, `Tasks` de `systemctl status`
  ne sont pas produites.

Tests : `tests/linsim/systemd.test.js` (un scénario par code du catalogue systemd, avec `ou`
attendu et indices sans valeur ; puis 24 comportements et rendus relevés dans la VM).
Exemples : `tests/linsim/exemples/07-demo-unites-systemd.yml` (dépendance et ordre, drop-in et
daemon-reload, limite de démarrage, [Install], socket, timer), `08-demo-demarrage.yml` (fstab,
sysctl, modules, ligne de commande, journal, initramfs), `09-demo-ordre-systemd.yml` (preuves
`unites` et `demarrage`), `10-demo-panne-systemd.yml` (panne sur une machine systemd).

## 19. Sous-système `ressources` : mémoire, cgroups v2, namespaces, performance (M08, M09, M13, M14, M15)

Partie I d'`engine.js`, entre les marqueurs `DEBUT PARTIE I` et `FIN PARTIE I`, enfermée dans
une fonction comme la partie H. Elle s'enregistre par `LinuxSim.register({ nom: 'ressources',
… })` : catalogue de 32 diagnostics, 13 objectifs, 25 questions, commandes du terminal, type
d'exercice `ressources`, crochet `machine` (pannes) et lint. Elle complète cinq points du cœur
sans changer leur comportement ailleurs : `LinuxSim.fs.cred` et `LinuxSim.fs.permission` (user
namespace), `LinuxSim.fs.operer` (chown dans un user namespace), `Calc.verifier` (questions de
ce sous-système seulement), `cat` et `ls` du terminal (chemins virtuels de `/proc` et
`/sys/fs/cgroup`), plus `verifierModule` et `LinuxSim.diag.hints` comme la partie H.

### 19.1 Définition d'une machine de ressources

Le même format sert à l'exercice `ressources` (champs à la racine de l'exercice) et à une panne
(`machine.ressources`). Toutes les tailles acceptent `K`, `M`, `G` (puissances de 1024) ;
les durées `ms`, `s`, `min`, `h`.

```yaml
machine: {ram: 2G, swap: 0, cpus: 2, noyau: 128M, cache: 0, uptime: 1h, steal: 0,
          latence_disque: 1, taches: 0, engage: 0}
sysctl: {vm.overcommit_memory: 0, vm.overcommit_ratio: 50, vm.swappiness: 60}
tmpfs: [{point: /dev/shm, taille: 1G, utilise: 200M, cgroup: …}]
cgroups:
  - {chemin: system.slice/api.service, memory.max: 300M, memory.high: max,
     memory.swap.max: max, cpu.max: "max 100000", cpu.weight: 100, pids.max: max,
     io.max: "vda rbps=10485760", subtree_control: [cpu, memory], oom_policy: stop}
processus:
  - {pid: 1201, comm: api, cgroup: system.slice/api.service, utilisateur: root,
     oom_score_adj: 0, depart: 0, arret: …, etat: …,
     charge: {anon: [100M, "+10M/s", 400M], fichiers_lus: 500M, shmem: 0, mappe: 0,
              cpu: 0.3, threads: 1, rafales: {cpu_ms: 240, toutes_les: 500ms},
              taches: [1, "+2/s"], bloques: 0, io: {lecture: 20M/s, ecriture: 0, periph: vda},
              reserve: 1536M},
     appels: [{nom: openat, usecs: 242, appels: 35, erreurs: 13}], trace: ["…"]}
duree: 60
load_initial: [0, 0, 0]
```

- Une charge `[v0, pente, plafond]` croît de `pente` par seconde depuis le départ du
  processus ; un scalaire est fixe. `anon` est la mémoire anonyme voulue, `fichiers_lus` le
  cache de pages produit par `read()` (hors RSS), `mappe` les pages de fichiers projetées
  (dans le RSS), `reserve` une réservation de mémoire virtuelle passée au contrôle de
  surengagement au démarrage.
- `cpu` est la demande moyenne en CPU (bornée par `threads`), `rafales` une demande en
  rafales synchronisées (toutes les rafales d'un cgroup de même cadence tombent ensemble),
  `bloques` un nombre de tâches en sommeil ininterruptible (D) sur un disque, `taches` le
  nombre de tâches (processus et fils) que le processus veut créer.
- Clés systemd acceptées comme synonymes : `MemoryMax`, `MemoryHigh`, `MemorySwapMax`,
  `MemoryMin`, `MemoryLow`, `CPUQuota` (`50%` → `50000 100000`), `CPUWeight`, `TasksMax`,
  `OOMPolicy` (systemd.resource-control(5), systemd.service(5), systemd 257).
- `memory.max: 50%` est relatif à la RAM, comme `MemoryMax=50%`.

`LinuxSim.ressources.simuler(def)` rejoue la machine seconde par seconde et renvoie l'état ;
`resume(S)` en donne un résumé JSON (mémoire, load, cgroups et leurs compteurs, processus avec
fin et cause, OOM avec candidats et scores, événements, instantanés, lignes du noyau et de
systemd). Autres fonctions : `normaliser`, `fichierCg(S, cgroup, fichier)`, `render.{free,
meminfo, loadavg, uptime, top, vmstat, pidstat, iostat, straceC}`, `badness`, `oomScore`,
`commitLimitKo`, `calcLoad`, `loadApres(phases, depart)`, `loadTexte`, `nsUnshare(commande)`,
`propagationVisible(hote, option, sens)`, `userns.{versDedans, versDehors, projete,
mapPermise}`, `definition(ex)`.

### 19.2 Ordre d'un pas d'une seconde

1. Démarrages (réservation contrôlée par le surengagement) et arrêts prévus.
2. Mémoire anonyme, puis cache de pages, processus par PID croissant. Pour chaque allocation :
   seuil `memory.high` de la chaîne (réclamation du cache du cgroup, swap permis, puis
   freinage : la tâche passe en D et n'obtient que ce qui tient sous le seuil, compteur
   `high`) ; puis la page (réclamation du cache de toute la machine, swap, sinon OOM du
   système) ; puis la facturation au cgroup (`memory.max` de chaque ancêtre : réclamation,
   swap, compteur `max`, sinon OOM du cgroup). C'est l'ordre du noyau : `alloc_anon_folio`
   alloue la page avant `mem_cgroup_charge`.
3. `pids.max`, `io.max`, puis le CPU : demande par cgroup, plafonds hiérarchiques de `cpu.max`,
   partage par `cpu.weight` (remplissage par niveaux), compteurs de `cpu.stat`.
4. Toutes les 5 s, load average ; toutes les 2 s, moyennes PSI.

### 19.3 Exercice `ressources`

Réponse : `{ <champs>, modifications: {…}, commandes: […] }`.

| Cible de `modifications` | Champs |
|---|---|
| `cgroup:<chemin>` | `memory.max`, `memory.high`, `memory.swap.max`, `memory.min`, `memory.low`, `memory.oom.group`, `cpu.max`, `cpu.weight`, `pids.max`, `io.max`, `subtree_control`, `oom_policy`, ou leurs équivalents systemd |
| `processus:<pid>` | `oom_score_adj`, `cgroup` (déplacement), `arrete` |
| `sysctl` | `vm.overcommit_memory`, `vm.overcommit_ratio`, `vm.overcommit_kbytes`, `vm.swappiness` |
| `machine` | `swap`, et toute clé de `machine` |
| `tmpfs:<point>` | `taille`, `utilise` |

Chaque champ doit être permis par `modifiable: [{cible, champs}]` (sinon
`OBJ_MODIF_INTERDITE`). Les commandes sont traduites en modifications puis contrôlées de même :
`echo V > /sys/fs/cgroup/<chemin>/<fichier>` (dont `cgroup.subtree_control` avec `+x -y` et
`cgroup.procs`), `echo N > /proc/<pid>/oom_score_adj`, `echo V > /proc/sys/vm/<clé>`,
`sysctl -w clé=valeur`, `systemctl set-property [--runtime] <unité> Clé=valeur…`,
`kill <pid>`. Le verdict porte `ressources` (résumé de la simulation corrigée).

Objectifs :

| Type | Champs | Réussi si |
|---|---|---|
| `survit` | `pid`, `t?`, `memoire_high?`, `code_erreur?` | le processus vit à `t` (fin de la durée par défaut) |
| `victime` | `attendu`, `cgroup?` | le premier OOM (du cgroup donné) tue ce PID (`aucune` sinon) |
| `aucun-oom` | `cgroup?`, `code_erreur?` | aucun OOM (dans ce sous-arbre, ou tuant un de ses processus) |
| `oom-portee` | `attendu` (`locale`, `globale`, `aucune`), `cgroup?` | portée du premier OOM |
| `bridage` | `cgroup`, `max?`, `min?`, `plafond?` | `nr_throttled` dans la borne ; `plafond: true` exige qu'un `cpu.max` reste posé |
| `allocation` | `pid`, `attendu` (`reussit`, `echoue`) | issue de la réservation |
| `fork` | `pid`, `attendu?` | les fork réussissent (ou échouent) |
| `valeur` | `cgroup`, `fichier`, `valeur` ou `min`/`max`, `ligne?` | contenu du fichier d'interface |
| `disponible-min` | `valeur` | MemAvailable au moins égale |
| `limite-inchangee` | `cgroup`, `fichier?`, `code_erreur?` | le fichier n'a pas changé (correction inutile) |
| `debit` | `pid`, `min`, `sens?` | débit disque obtenu |
| `charge-max` | `max`, `fenetre?` | load average au plus égale |
| `userns-vu` | `acteur`, `chemin`, `attendu` (UID, nom, `nobody`) | propriétaire vu dans le user namespace (exercice `arbre-fs`) |

Le diagnostic d'un processus mort dépend de sa cause : arrêt de l'unité par systemd
(`CG_OOM_POLICY`), OOM du système (`MEM_OOM_SCORE_ADJ` si un ajustement a pesé, sinon
`MEM_OOM_SYSTEME` sur le cgroup qui a le plus grossi), OOM d'un cgroup (`MEM_SWAP` si la
machine avait du swap interdit au cgroup, `MEM_HIGH_VS_MAX` si l'objectif porte
`memoire_high`, sinon `MEM_CGROUP_LIMITE`).

### 19.4 Questions (`calcul` et champs de prédiction)

| Question | Entrée | Valeur |
|---|---|---|
| `charge-par-cpu` | `load`, `cpus` | load / CPU, à 0,05 près ; la charge brute donne `PERF_LOAD_PAR_CPU` |
| `cpu-max` | `ligne` | quota / période |
| `cpu-quota` | `pourcentage`, `periode?` | ligne de `cpu.max` |
| `commit-limit` | `ram`, `swap`, `ratio`, `kbytes?` | CommitLimit en kB (à 4 près) ; un facteur 1024 ou 1000 donne `PERF_UNITE` |
| `oom-badness` | `total`, `processus: {rss, swap, tables}`, `oom_score_adj` | points en pages ; l'ajustement oublié donne `MEM_OOM_SCORE_ADJ` |
| `oom-score` | idem | `/proc/PID/oom_score` |
| `oom-victime` | `total`, `processus: [{pid, rss, swap, tables, oom_score_adj}]` | PID choisi |
| `load-moyenne` | `phases: [{actives, duree}]`, `depart?`, `fenetre` | load average exacte du noyau, à 0,05 près |
| `ns-isole` | `commande` (unshare) ou `namespaces`, ou `lsns: {processus, hote}`, `ns` | `isole` ou `partage` |
| `ns-pid` | `pids` (de la racine au plus profond), `depuis` ou `niveau` | PID vu |
| `ns-signal` | `signal`, `depuis` (`dedans`, `parent`), `gestionnaire` | `delivre` ou `ignore` |
| `userns-uid` | `uid_map`, `uid` (hôte) | UID vu dans le namespace |
| `userns-acces` | `systeme`, `utilisateur`, `uid_map`, `gid_map`, `op`, `chemin` | `ok` ou errno |
| `propagation` | `hote`, `unshare` (`private` par défaut, `slave`, `shared`, `unchanged`), `sens` | `visible` ou `invisible` |
| `use-cellule` | `mesure` | `utilisation`, `saturation` ou `erreurs` |
| `res-victime`, `res-portee`, `res-evenement`, `res-survit`, `res-allocation`, `res-bridage`, `res-disponible`, `res-charge`, `res-valeur`, `res-sortie` | sur la machine de départ de l'exercice | prédiction de ce qui va se passer ou de ce qu'un outil affiche |

Le lieu (`ou`) d'un champ faux désigne le champ et ce que l'énoncé nomme déjà, jamais la
valeur attendue (un PID de victime n'y figure pas).

### 19.5 Terminal et pannes

Une panne qui porte `machine.ressources` est simulée sur `duree` au moment de construire la
machine (ce qui s'est passé jusqu'à maintenant) : les processus vivants rejoignent la table du
cœur (`ps`, `kill`), les lignes du noyau (OOM, surengagement, pids) et de systemd (« A process
of this unit has been killed by the OOM killer. », « Failed with result 'oom-kill'. ») entrent
dans le journal du sous-système systemd (`dmesg`, `journalctl -k`). Commandes :

| Commande | Identifiant d'outil | Sortie |
|---|---|---|
| `free [-h\|-m\|-g]` | `free` | procps-ng 4.0.4 |
| `uptime` | `uptime` | procps-ng 4.0.4 |
| `vmstat [d n]` | `vmstat` | procps-ng 4.0.4, colonne `gu` |
| `top` | `top` | `top -b -n 1` |
| `pidstat [-p PID]` | `pidstat` | sysstat 12.7.5, avec `%wait` |
| `iostat` | `iostat` | `iostat -xz`, sysstat 12.7.5 |
| `strace -c -p PID`, `strace -p PID` | `strace` | tableau de strace 6.13 tiré de `appels`, ou les lignes `trace` |
| `cat /proc/meminfo`, `/proc/loadavg`, `/proc/pressure/{cpu,memory,io}`, `/proc/PID/oom_score`, `/proc/PID/oom_score_adj`, `/proc/sys/vm/*` | `cat-proc` | formats du noyau 6.12 |
| `cat /sys/fs/cgroup/<chemin>/<fichier>`, `ls /sys/fs/cgroup/<chemin>` | `cat-cgroup` | fichiers d'interface présents selon les contrôleurs actifs |
| `echo V > …` | `echo` (modifie) | corrige la définition ; les objectifs rejouent la même durée |

Les objectifs d'une panne rejouent la machine corrigée, en retirant les processus tués par
`kill` pendant la séance.

### 19.6 Fidélité : ce qui est modélisé, avec les sources

| Règle | Source |
|---|---|
| Score de l'OOM : `rss + swapents + pgtables_bytes / PAGE_SIZE`, `adj × totalpages / 1000`, -1000 exclu, égalité gagnée par le dernier examiné | `oom_badness`, `oom_evaluate_task`, mm/oom_kill.c (linux-6.12.y) |
| totalpages : RAM + swap (système) ; `memory.max + min(memory.swap.max, swap)` (cgroup, si swappiness ≠ 0) | `constrained_alloc`, mm/oom_kill.c ; `mem_cgroup_get_max`, mm/memcontrol.c |
| `/proc/PID/oom_score = (1000 + badness × 1000 / totalpages) × 2 / 3` | `proc_oom_score`, fs/proc/base.c ; VM : 879 pour 300 Mio résidents sur 1 Gio |
| Lignes « invoked oom-killer », « oom-kill:constraint=… », « Memory cgroup out of memory: Killed process … » et « Out of memory: Killed process … » | VM, scope `MemoryMax=100M` (référence) et OOM du système (clone) |
| memory.events : `oom` dans le cgroup limité, `oom_kill` dans celui de la victime, valeurs hiérarchiques ; `.local` sans les descendants | admin-guide/cgroup-v2, « memory.events » ; `memcg_memory_event`, mm/memcontrol.c |
| OOMPolicy= : `stop` par défaut (l'unité est arrêtée et passe en échec `oom-kill`), `continue`, `kill` (memory.oom.group) | systemd.service(5), systemd 257 ; VM : `DefaultOOMPolicy=stop`, scope arrêté |
| memory.high : réclamation puis freinage, jamais d'OOM ; la tâche freinée est en D | admin-guide/cgroup-v2 ; VM : `MemoryHigh=50M`, état D, wchan `mem_cgroup_handle_over_high`, `high` qui monte, aucun OOM |
| Surengagement : mode 0 refuse une demande plus grande que RAM + swap, mode 1 accepte tout, mode 2 compare Committed_AS à CommitLimit | `__vm_enough_memory`, mm/util.c ; mm/overcommit-accounting ; VM (clone 990 888 kB) : 0,9 Gio accepté et 1,5 Gio refusé en mode 0, 0,3 accepté et 0,6 refusé en mode 2 |
| CommitLimit = swap + pages de RAM × ratio / 100 (ou overcommit_kbytes) | mm/util.c `vm_commit_limit` ; VM : 2 021 548 kB → 1 010 772 kB |
| Message « __vm_enough_memory: pid: N, comm: X, bytes: N not enough memory for the allocation » | mm/util.c |
| `free` : used = total − available ; buff/cache = Buffers + Cached + SReclaimable ; formats `-h`, `-m` | procps-ng 4.0.4, free(1) ; VM |
| `/proc/meminfo` : libellé sur 16 colonnes, valeur sur 8, « kB » | proc_meminfo(5), mm/show_mem.c ; VM |
| Load average : `calc_load` toutes les 5 s, FIXED_1 2048, EXP_1 1884, EXP_5 2014, EXP_15 2037, active = R + D, arrondi FIXED_1/200 | kernel/sched/loadavg.c, include/linux/sched/loadavg.h, fs/proc/loadavg.c ; VM : 4 tâches en D 65 s → `2.65 0.78 0.27` |
| Une tâche bridée par cpu.max ne compte pas dans la charge | `throttle_cfs_rq`, kernel/sched/fair.c |
| PSI : moyennes avg10/60/300 tous les 2 s, EXP_10s 1677, EXP_60s 1981, EXP_300s 2034 ; format `some … total=` et `full …` | kernel/sched/psi.c, accounting/psi ; VM |
| cpu.max « quota période » en µs, période par défaut 100000 ; CPUQuota=50% → `50000 100000` | admin-guide/cgroup-v2 ; systemd.resource-control(5) ; VM |
| Bridage par période, `nr_periods`, `nr_throttled`, `throttled_usec` ; format complet de cpu.stat | scheduler/sched-bwc ; VM : boucle infinie à 50 % → 30 périodes bridées sur 31 ; 4 × 60 ms toutes les 500 ms → 36 sur 64 à 50 %, 0 à 300 % ; 4 × 20 ms → 0 |
| cpu.weight : partage proportionnel sous contention seulement | admin-guide/cgroup-v2, « Weights » |
| pidstat : le temps bridé compte dans `%wait` | VM : CPUQuota=30 % → `%CPU 29.00`, `%wait 70.50` |
| pids.max : chaque tâche compte, fork refusé (EAGAIN), `pids.events max` par refus, message « cgroup: fork rejected by pids controller in … » | admin-guide/cgroup-v2, « PID » ; VM : TasksMax=4 → `max 4` |
| Contrôleurs : un fichier de limite n'existe que si le parent a activé le contrôleur ; à la racine de la VM, `cpu memory hugetlb pids rdma misc` (ni io ni cpuset) ; pas de processus dans un nœud intérieur qui distribue | admin-guide/cgroup-v2, « Controlling Controllers », « No Internal Process Constraint » ; VM |
| io.max par `MAJ:MIN` (vda = 254:0) | admin-guide/cgroup-v2, « IO Interface Files » ; VM (lsblk) |
| Formats de top, vmstat, uptime, pidstat, iostat -xz, strace -c | VM (procps-ng 4.0.4, sysstat 12.7.5, strace 6.13) |
| unshare : options et implications (`-r` → `-U`, `--mount-proc` → `-m`), namespaces non demandés partagés | unshare(1), namespaces(7) ; VM : `unshare -fp --mount-proc` → PID 1 ; `unshare -C` → `0::/` |
| User namespace : UID non projeté vu comme 65534, un processus sans privilège ne projette que son UID, capabilities limitées aux inodes dont l'UID et le GID sont projetés, chown vers un UID non projeté → EINVAL | user_namespaces(7) ; `capable_wrt_inode_uidgid`, kernel/capability.c ; `generic_permission`, fs/namei.c ; VM : alice dans `unshare -U` et `unshare -Ur` |
| Propagation : unshare rend tout privé par défaut ; slave reçoit sans renvoyer ; shared dans les deux sens ; unchanged garde shared | mount_namespaces(7), unshare(1) ; VM |
| Écritures dans les fichiers d'interface : valeur illisible ou fichier en lecture seule → `write error: Invalid argument` ; nœud absent → ENOENT ; `+ctrl` absent de cgroup.controllers → ENOENT ; nœud non racine avec processus → EBUSY ; cgroup.procs vers un nœud qui distribue → EBUSY ; PID inconnu → ESRCH | admin-guide/cgroup-v2 ; VM (echo dans /sys/fs/cgroup) |
| memory.oom.group : tout le groupe le plus haut entre la victime et le domaine de l'OOM est tué ; OOM d'un cgroup sans victime : « Huh VM_FAULT_OOM leaked out to the #PF handler. Retrying PF » une fois | mm/oom_kill.c, mm/memcontrol.c ; VM |
| unshare : lecture des options jusqu'au premier mot qui n'en est pas une ou `--`, arguments des options sautés, `-c` et `-r` impliquent `-U` | unshare(1) |
| Tailles humaines de top et free (scale_size de procps-ng) ; pidstat sans ligne Average ; iostat (préfixe avg-cpu, colonne périphérique, r_await et w_await nuls sans requête) | procps-ng 4.0.4, sysstat 12.7.5 ; VM |
| tmpfs : une taille inférieure au contenu ne libère rien (le remontage est refusé, « Too small a size for current use ») | shmem_reconfigure, mm/shmem.c ; VM (clone lmod3) |
| PID d'un namespace et signaux à son init | pid_namespaces(7) |

### 19.7 Simplifications et points non vérifiés

- **Temps discret d'une seconde**, allocations par blocs (la croissance d'une seconde arrive
  d'un coup) ; un OOM tombe donc à la seconde près. Les compteurs `max` et `oom` sont comptés
  une fois par dépassement simulé, alors que le noyau en compte un par tentative de charge
  (VM : `max 83`, `oom 3` pour `oom_kill 2`) : leur ordre de grandeur n'est pas fidèle,
  `oom_kill` l'est.
- **Mémoire** : pas de zones, de watermarks, de kswapd ni de LRU actif/inactif ; le cache est
  propre et entièrement récupérable ; MemAvailable = libre + cache − `machine.reserve`
  (le noyau, si_mem_available, retire aussi les réserves des zones et une part du cache bornée par les watermarks ;
  en sens inverse, une allocation obtient un peu plus que MemAvailable avant l'OOM : oracle r10, 832 Mio
  alloués pour 794 Mio disponibles) ; le noyau de base
  (`machine.noyau`) est fixe. Les tables de pages valent 8 octets par page projetée si elles ne
  sont pas données.
- **memory.high** : le freinage est modélisé par une tâche en D qui n'obtient que ce qui tient
  sous le seuil ; le noyau la laisse dépasser un peu (VM : 57 Mio pour 50 Mio de seuil).
- **Swap** : échange de l'anonyme du plus gros processus d'abord, sans préférence de
  swappiness autre que 0 (interdit) ou non nul (permis) ; pas de SwapCached ni de si/so.
- **Surengagement** : seul le contrôle à la réservation est modélisé ; en mode 2, la marge
  `admin_reserve_kbytes` et `user_reserve_kbytes` (3 % de la mémoire du processus, au plus
  128 Mio) n'est pas retirée.
- **OOM** : pas de `oom_reaper`, de tâches en sortie ignorées, ni de cpuset ou mempolicy ;
  l'allocateur est désigné comme le processus dont la demande a déclenché l'OOM.
- **CPU** : demande moyenne ; le bridage d'un cgroup chargé en continu compte toutes ses
  périodes, celui des rafales suit la règle empirique tirée des relevés (une rafale de B µs sur
  w fils couvre `ceil(B / (w × période)) + 1` périodes, elle est toujours supposée chevaucher
  une frontière ; elle est bridée si B dépasse le quota de ces périodes) ; `cpu.max.burst`,
  `nr_bursts` et `system_usec` restent à 0. Sous un quota intermédiaire, l'issue réelle dépend
  de la phase des rafales par rapport à la période (VM : 4 × 30 ms bridées à 70 % et pas à
  100 %, que la règle ne bride pas à 70 % ; 4 × 60 ms bridées à 100 %, que la règle ne bride
  pas) : un exercice n'utilise que des quotas nettement au-dessus ou au-dessous.
- **iowait et %util** : `wa` est la part de CPU au repos pendant qu'au moins une tâche est en D
  sur un disque ; %util et aqu-sz viennent de requêtes de 4 Kio et d'une latence fixe
  (`machine.latence_disque`, 1 ms par défaut) ; pas de file de périphérique.
- **PSI** : approximation : `some` vaut 1 sur un pas où au moins une tâche attend (CPU saturé ou
  bridé, freinage par memory.high, tâche en D sur un disque), `full` quand en plus aucune tâche
  n'avance ; les moyennes suivent les constantes du noyau. VM : 98,85 sur un cgroup freiné, 99,61
  et 98,84 sur un disque suspendu.
- **ps** : la colonne `wchan` du cœur suit l'état (`io_sch` pour un état D), y compris pour une
  tâche freinée par memory.high (le noyau montre `mem_cgroup_handle_over_high`).
- **Namespaces** : pas d'arbre de namespaces dans la machine ; `lsns` n'affiche que son en-tête ;
  le namespace PID se simule par l'exercice `processus` (`unshare-pid` du cœur) ; un user
  namespace est un attribut d'acteur (`userns: {uid_map, gid_map}`) de l'arbre de fichiers.
- **Dates et identités** : horloge fixe (`horloge`, 08:40:00 par défaut), PID et UID de la VM
  (root 0, admin 1000, alice 1001, bob 1002).
- **io** : io.max plafonne le débit en octets par seconde ; `riops` et `wiops` sont lus mais
  sans effet ; pas de io.weight ni de io.latency.

Écarts constatés avec le programme (`.cache/sysbank/linux-labo-programme.md`) :

- M08-5 dit qu'une allocation de 3 Gio réussit en mode 0 sur 2 Gio : c'est faux sur le noyau
  6.12, où `__vm_enough_memory` refuse en mode 0 une seule demande plus grande que RAM + swap
  (VM, clone de 1 Gio sans swap : 1,5 Gio et 3 Gio refusés en ENOMEM). Le moteur suit le noyau.
- M13-5 (user namespace sans correspondance) : écrire dans son propre répertoire reste
  possible sans uid_map, le fichier appartient à l'UID de l'hôte et apparaît sous 65534 (VM).
- io n'est pas activé sous la racine par défaut (systemd ne l'active que si une unité utilise
  une directive IO*=) : un exercice io.max doit l'activer (`subtree_control` de la racine ou du
  parent).

Tests : `tests/linsim/ressources.test.js` (un scénario par code du catalogue ressources, avec
`ou` attendu et indices sans valeur ; puis les comportements et rendus relevés dans la VM et
les formules du noyau). Exemples : `tests/linsim/exemples/11-demo-ressources.yml` (OOM du cgroup,
memory.high, bridage en rafales, oom_score_adj, surengagement, contrôleur absent),
`12-demo-calcul-ressources.yml` (charge, cpu.max, CommitLimit, load average, badness, namespaces),
`13-demo-panne-ressources.yml` (pannes : l'OOM du système tue la victime d'un service sans limite ; saturation du CPU, plafond contre poids),
`14-demo-userns.yml` (correspondance d'UID d'un conteneur sans privilège).
