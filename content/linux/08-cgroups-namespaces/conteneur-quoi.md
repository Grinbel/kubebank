---
id: iso-conteneur-quoi
titre: "Qu'est-ce qu'un conteneur, vu du noyau ?"
niveau: 1
tags: [conteneur, namespaces, cgroups, isolation]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un conteneur n'est pas un objet du noyau, mais un processus
ordinaire assemblé à partir de mécanismes séparés. Il attend les namespaces pour la vue,
le cgroup pour les ressources, la racine propre et la réduction des droits. Parler d'une
« petite machine virtuelle » avec son propre noyau est la réponse qui inquiète.

## Réponse en 30 secondes

Pour le noyau, un conteneur est un processus comme un autre, visible dans le `ps` de
l'hôte avec son PID. Ce qui le distingue, c'est ce qu'on a réglé autour de lui. Des
namespaces lui donnent sa propre vue du système : son arbre de PID où il est le numéro 1,
son nom d'hôte, ses interfaces réseau, ses montages. Un cgroup borne ce qu'il consomme en
CPU, en mémoire et en nombre de tâches. Une racine propre, montée avec overlayfs puis
installée par `pivot_root`, lui cache les fichiers de l'hôte. Enfin, le runtime retire des
capabilities et pose un filtre seccomp. Il n'y a pas de noyau à lui : tous les conteneurs
partagent celui de l'hôte.

## Comprendre

Dans la VM de labo, une seule commande `unshare` suffit à fabriquer un conteneur
rudimentaire, sans Docker. Lancé dans une unité systemd, le processus `sleep 600` reçoit
un namespace PID, un namespace UTS pour le nom d'hôte et un namespace mount. Vu de l'hôte,
c'est le PID 14557, enfant de `unshare`. Vu de l'intérieur, c'est le PID 1, seul avec la
commande qui l'observe, et la machine s'appelle `boite` au lieu de `labo`.

Un **namespace** est un espace de noms du noyau : il enveloppe une ressource globale,
comme la table des PID ou le nom d'hôte, et donne aux processus qui y sont une copie
isolée de cette ressource. Il change ce que le processus voit, rien d'autre. Un cgroup,
pour control group, est un groupe de processus auquel le noyau applique des compteurs et
des limites de ressources. Il change ce que le processus peut consommer, rien d'autre. Les
deux mécanismes sont indépendants, donc un processus peut avoir l'un sans l'autre.

```diagram
type: blocks
caption: Le conteneur fabriqué par unshare est un processus de l'hôte ; trois namespaces sont neufs, les autres restent ceux de l'hôte, et seul le cgroup de l'unité l'encadre.
nodes:
  - {id: neufs, label: namespaces neufs, sub: "mnt, uts, pid", at: [1, 1]}
  - {id: hote, label: namespaces de l'hôte, sub: "net, ipc, user, cgroup, time", at: [1, 3], style: muted}
  - {id: proc, label: sleep 600, sub: "PID 14557 dehors, 1 dedans", at: [2, 2], style: accent}
  - {id: cg, label: cgroup, sub: "system.slice/lr08-ctr.service", at: [3, 1]}
  - {id: droits, label: droits, sub: "CapEff complet, Seccomp 0", at: [3, 2]}
  - {id: racine, label: racine, sub: "/ de l'hôte, pas de pivot_root", at: [3, 3], style: muted}
edges:
  - proc -> neufs: ce qu'il voit
  - proc --> hote: hérités
  - proc -> cg: ce qu'il consomme
  - proc -> droits
  - proc --> racine
```

Ce conteneur montre aussi ce qui lui manque, et c'est instructif. `lsns` indique qu'il
partage encore les namespaces réseau, IPC, user, cgroup et time de l'hôte. Sa racine est
celle de l'hôte, parce qu'aucun `pivot_root` n'a eu lieu. Son masque `CapEff` vaut
`000001ffffffffff`, c'est-à-dire toutes les capabilities de root, et `Seccomp: 0` signifie
qu'aucun filtre d'appels système n'est posé. Un runtime comme runc ajoute précisément ces
couches : tous les namespaces demandés par sa configuration, une racine montée avec
overlayfs, un jeu réduit de capabilities, un profil seccomp et les limites du cgroup.

La conséquence pratique est double. Comme le conteneur est un processus de l'hôte, tous
les outils de l'hôte le voient : `ps`, `top`, `kill`, `strace`, `nsenter`. Et comme le
noyau est partagé, une faille du noyau ou un réglage global touche tous les conteneurs à la
fois. La question [[pod-podspec-linux]] montre comment Kubernetes traduit un Pod en ces
mêmes réglages.

## Vérifie-le toi-même

Lance un processus dans de nouveaux namespaces PID, UTS et mount, à l'intérieur d'une
unité transitoire.

```bash
sudo systemd-run --unit lr08-ctr unshare --fork --pid --mount-proc --uts sh -c "hostname boite; exec sleep 600"
```

- `systemd-run --unit lr08-ctr` : lance la commande dans une unité de service transitoire nommée `lr08-ctr.service`, donc dans son propre cgroup.
- `unshare` : exécute un programme dans de nouveaux namespaces.
- `--fork` : `unshare` crée un enfant au lieu de s'exécuter lui-même, nécessaire pour que cet enfant soit le premier processus du nouveau namespace PID.
- `--pid` : crée un namespace PID.
- `--mount-proc` : monte un `/proc` neuf, qui ne montre que les processus du namespace ; il implique un namespace mount.
- `--uts` : crée un namespace UTS, donc un nom d'hôte modifiable sans toucher celui de la machine.
- `sh -c "hostname boite; exec sleep 600"` : change le nom d'hôte puis se remplace par `sleep`.

Prédis ce que montre le `ps` de l'hôte : le processus y est-il, et avec quel PID ?

```bash
ps -o pid,ppid,user,cmd -p 14555,14557
```

- `-o pid,ppid,user,cmd` : choisit les colonnes affichées.
- `-p 14555,14557` : limite l'affichage à ces PID, ceux de `unshare` et de son enfant.

```console
    PID    PPID USER     CMD
  14555       1 root     /usr/bin/unshare --fork --pid --mount-proc --uts sh -c hostname boite; exec sleep 600
  14557   14555 root     sleep 600
```

Regarde maintenant de l'intérieur, en entrant dans ses namespaces.

```bash
sudo nsenter -t 14557 -p -m ps -ef
```

- `nsenter -t 14557` : exécute une commande dans les namespaces du processus 14557.
- `-p` : entre dans son namespace PID.
- `-m` : entre dans son namespace mount, donc voit son `/proc`.
- `ps -ef` : liste tous les processus visibles, au format complet.

```console
UID          PID    PPID  C STIME TTY          TIME CMD
root           1       0  0 08:53 ?        00:00:00 sleep 600
root           3       0  0 08:53 ?        00:00:00 ps -ef
```

Le même processus porte le PID 14557 dehors et le PID 1 dedans. Liste ensuite ses
namespaces.

```bash
sudo lsns -p 14557
```

- `lsns` : liste les namespaces.
- `-p 14557` : seulement ceux du processus 14557.

```console
        NS TYPE   NPROCS   PID USER COMMAND
4026531834 time      153     1 root /sbin/init
4026531835 cgroup    153     1 root /sbin/init
4026531837 user      153     1 root /sbin/init
4026531839 ipc       153     1 root /sbin/init
4026531840 net       152     1 root /sbin/init
4026532544 mnt         2 14555 root ├─/usr/bin/unshare --fork --pid --mount-proc --uts sh -c hostname boite; exec sleep 600
4026532545 uts         2 14555 root └─/usr/bin/unshare --fork --pid --mount-proc --uts sh -c hostname boite; exec sleep 600
4026532546 pid         1 14557 root   └─sleep 600
```

Cinq namespaces sont ceux de `/sbin/init`, le PID 1 de l'hôte : ils sont partagés. Le
namespace PID neuf ne contient que `sleep`, car `unshare` lui-même reste dans celui de
l'hôte. Termine par le cgroup et les droits.

```bash
cat /proc/14557/cgroup
grep -E "^(CapEff|Seccomp)" /proc/14557/status
```

- `/proc/14557/cgroup` : le chemin du cgroup du processus dans la hiérarchie v2.
- `grep -E` : filtre avec une expression régulière étendue, ici les lignes qui commencent par `CapEff` ou `Seccomp`.

```console
0::/system.slice/lr08-ctr.service
CapEff:	000001ffffffffff
Seccomp:	0
Seccomp_filters:	0
```

Arrête l'unité avec `sudo systemctl kill -s SIGKILL lr08-ctr`, puis efface son échec avec
`sudo systemctl reset-failed lr08-ctr`. Un simple `systemctl stop` attendrait 90 secondes
avant de tuer : `unshare` bloque `SIGTERM` (masque `SigBlk` de `/proc/PID/status`), et
`sleep`, PID 1 de son namespace sans gestionnaire, l'écarte.

## Idée reçue

« Un conteneur, c'est une machine virtuelle légère. » Une machine virtuelle exécute son
propre noyau sur un matériel émulé par l'hyperviseur. Un conteneur n'a pas de noyau : la
sortie de `uname -r` y est celle de l'hôte, et ses processus apparaissent dans le `ps` de
l'hôte avec un PID ordinaire, comme le montre l'expérience.

## Relances probables

- **Quels namespaces existent, et qu'isole chacun ?** Il y en a huit, du montage au temps,
  chacun visible dans `/proc/PID/ns` ; voir [[iso-namespaces]].
- **Que veut dire « limité à 0,5 CPU » pour le noyau ?** C'est un quota de temps CPU par
  période dans le fichier `cpu.max` du cgroup ; voir [[iso-cpu-max]].
- **Pourquoi le processus principal est-il le PID 1, et qu'est-ce que ça change ?** Il
  hérite des devoirs d'init dans son namespace, récolter les orphelins et filtrer les
  signaux ; voir [[iso-pid-namespace]].
- **Comment un conteneur obtient-il sa propre racine ?** Par overlayfs et `pivot_root`
  dans un namespace mount ; voir [[iso-rootfs]].

## Sources

- #link https://man7.org/linux/man-pages/man7/namespaces.7.html#DESCRIPTION — namespaces(7), « DESCRIPTION » : un namespace enveloppe une ressource globale et donne aux processus membres leur propre instance isolée ; tableau des huit types.
- #link https://man7.org/linux/man-pages/man7/cgroups.7.html#DESCRIPTION — cgroups(7), « DESCRIPTION » : un cgroup est un groupe de processus dont l'usage des ressources est compté et limité par des contrôleurs.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), « OPTIONS » : `--fork`, `--pid`, `--mount-proc` et `--uts`.
- #link https://man7.org/linux/man-pages/man7/capabilities.7.html#DESCRIPTION — capabilities(7) : les privilèges de root découpés en unités, et les masques `CapEff` des processus.
- #link https://man7.org/linux/man-pages/man2/seccomp.2.html#DESCRIPTION — seccomp(2) : le filtre des appels système qu'un processus peut faire.
- #link https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md — spécification OCI, configuration Linux : namespaces, cgroups, seccomp et chemins masqués qu'un runtime applique au conteneur.
