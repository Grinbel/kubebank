---
id: iso-cgroups-v2
titre: "Qu'est-ce qu'un cgroup v2, et comment lis-tu l'arbre /sys/fs/cgroup ?"
niveau: 2
tags: [cgroups, systemd, slice, controleurs]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où vivent les cgroups, comment ils s'organisent et qui les
gère sur une machine réelle. Il attend la hiérarchie unique, les deux fichiers
`cgroup.controllers` et `cgroup.subtree_control`, et le rôle de systemd. Décrire les
cgroups comme un réglage propre à Docker, ou ignorer la règle des processus dans les
feuilles, est la réponse qui inquiète.

## Réponse en 30 secondes

Un cgroup est un groupe de processus auquel le noyau applique des compteurs et des limites,
par l'intermédiaire de contrôleurs : `cpu`, `memory`, `io`, `pids` et quelques autres. En
version 2, il n'existe qu'une seule hiérarchie, montée sur `/sys/fs/cgroup` : chaque
répertoire est un cgroup, et chaque processus appartient à exactement un cgroup.
`cgroup.controllers` liste les contrôleurs disponibles à un niveau, `cgroup.subtree_control`
ceux que ce niveau distribue à ses enfants. Un cgroup qui distribue des ressources à ses
enfants ne peut pas contenir lui-même de processus, sauf la racine. Sur une machine
systemd, c'est systemd qui possède l'arbre : slices, services et scopes.

## Comprendre

Sur la VM de labo, `cat /proc/self/cgroup` affiche
`0::/user.slice/user-1000.slice/session-138.scope`. Le `0::` signale la hiérarchie v2,
la seule montée ici, et le chemin dit où se trouve le shell : dans le scope de la session
ssh, sous la slice de l'utilisateur 1000, sous la slice des utilisateurs. Ce chemin est
aussi un répertoire réel de `/sys/fs/cgroup`, où chaque fichier est un compteur ou une
limite qu'on lit avec `cat` et qu'on écrit avec `echo`.

Un contrôleur est le module du noyau qui gère une ressource : `cpu` répartit et plafonne
le temps processeur, `memory` compte et borne la mémoire, `io` le débit des disques,
`pids` le nombre de tâches. La racine de la VM en propose huit, listés dans
`cgroup.controllers`. Un contrôleur ne s'applique aux enfants d'un cgroup que s'il figure
dans le `cgroup.subtree_control` de ce cgroup, et il ne peut y figurer que s'il est
lui-même disponible, donc activé chez le parent. Les ressources descendent ainsi l'arbre
niveau par niveau.

```diagram
type: blocks
caption: Une seule hiérarchie ; systemd y range les sessions sous user.slice et les services sous system.slice, et, sous la racine, seuls les cgroups feuilles portent des processus.
nodes:
  - {id: racine, label: /sys/fs/cgroup, sub: "racine, 8 contrôleurs", at: [2, 1], style: store}
  - {id: user, label: user.slice, at: [1, 2]}
  - {id: init, label: init.scope, sub: "PID 1", at: [2, 2], style: muted}
  - {id: sys, label: system.slice, sub: "distribue cpu memory pids", at: [3, 2]}
  - {id: u1000, label: user-1000.slice, at: [1, 3]}
  - {id: deleg, label: lr08-deleg.service, sub: "Delegate=yes, vide", at: [3, 3]}
  - {id: sess, label: session-138.scope, sub: "le shell ssh", at: [1, 4]}
  - {id: enfant, label: enfant, sub: "PID 5344, memory actif", at: [3, 4], style: accent}
edges:
  - racine -> user
  - racine -> init
  - racine -> sys
  - user -> u1000
  - u1000 -> sess
  - sys -> deleg
  - deleg -> enfant
```

La règle qui surprend s'appelle la contrainte « pas de processus interne ». Un cgroup
autre que la racine ne peut activer un contrôleur dans son `cgroup.subtree_control` que
s'il ne contient aucun processus. Le noyau l'impose parce qu'un parent qui garderait des
processus les mettrait en concurrence avec ses propres enfants, sans règle claire de
partage. Conséquence : les processus vivent dans les feuilles, et un niveau intermédiaire
ne sert qu'à répartir. L'expérience ci-dessous le montre : écrire `+memory` dans un cgroup
qui contient encore son processus échoue avec `Device or resource busy`, puis réussit
après avoir déplacé ce processus dans un enfant.

Sur une machine systemd, l'arbre appartient à systemd. Une slice est un nœud intermédiaire
qui regroupe des unités, un service est un cgroup où systemd lance un démon, un scope
est un cgroup où systemd range des processus lancés par d'autres, comme une session ssh.
systemd active les contrôleurs à la demande, sur toute la branche, quand une unité en a
besoin, et les retire ensuite : sur la VM, la racine distribue `cpu memory pids`, et `io`
n'y apparaît que pendant la vie d'une unité qui limite les disques ou qui demande la
délégation. Un programme qui veut gérer son propre sous-arbre, comme un runtime de conteneurs,
le demande par `Delegate=yes`.

## Vérifie-le toi-même

Prédis les contrôleurs disponibles à la racine, puis ceux qu'elle distribue réellement.

```bash
cat /sys/fs/cgroup/cgroup.controllers
cat /sys/fs/cgroup/cgroup.subtree_control
cat /proc/self/cgroup
```

- `cgroup.controllers` : les contrôleurs disponibles dans ce cgroup.
- `cgroup.subtree_control` : les contrôleurs activés pour ses enfants.
- `/proc/self/cgroup` : le cgroup du processus qui lit, ici `cat`.

```console
cpuset cpu io memory hugetlb pids rdma misc
cpu memory pids
0::/user.slice/user-1000.slice/session-138.scope
```

Vérifie ensuite que la VM ne monte que la version 2.

```bash
mount -t cgroup2
```

- `-t cgroup2` : ne liste que les montages de type `cgroup2`.

```console
cgroup2 on /sys/fs/cgroup type cgroup2 (rw,nosuid,nodev,noexec,relatime,nsdelegate,memory_recursiveprot)
```

Mets maintenant la règle des feuilles à l'épreuve dans un cgroup délégué.

```bash
sudo systemd-run --unit lr08-deleg -p Delegate=yes sleep 600
cat /sys/fs/cgroup/system.slice/lr08-deleg.service/cgroup.procs
sudo mkdir /sys/fs/cgroup/system.slice/lr08-deleg.service/enfant
echo "+memory" | sudo tee /sys/fs/cgroup/system.slice/lr08-deleg.service/cgroup.subtree_control
```

- `--unit` : donne un nom fixe à l'unité transitoire, pour la retrouver ensuite.
- `-p Delegate=yes` : systemd confie le sous-arbre de l'unité au programme et y rend tous les contrôleurs disponibles.
- `cgroup.procs` : la liste des PID qui sont dans ce cgroup.
- `mkdir` : créer un répertoire dans `/sys/fs/cgroup` crée un cgroup enfant.
- `sudo tee` : écrit son entrée standard dans le fichier avec les droits de root, ce qu'une redirection `>` ne ferait pas.

```console
Running as unit: lr08-deleg.service; invocation ID: b74690b5d5444b7e90048811f184f58e
5344
+memory
tee: /sys/fs/cgroup/system.slice/lr08-deleg.service/cgroup.subtree_control: Device or resource busy
```

Le cgroup contient encore `sleep`, donc il ne peut pas distribuer `memory`. Déplace le
processus dans la feuille et recommence.

```bash
echo 5344 | sudo tee /sys/fs/cgroup/system.slice/lr08-deleg.service/enfant/cgroup.procs
echo "+memory" | sudo tee /sys/fs/cgroup/system.slice/lr08-deleg.service/cgroup.subtree_control
cat /proc/5344/cgroup
```

- écrire un PID dans `cgroup.procs` : déplace ce processus dans ce cgroup.

```console
5344
+memory
0::/system.slice/lr08-deleg.service/enfant
```

Arrête l'unité avec `sudo systemctl stop lr08-deleg` ; systemd supprime son sous-arbre.

## Idée reçue

« Avec cgroup v2, chaque contrôleur a sa propre hiérarchie, comme en v1. » C'est
l'inverse : la v1 montait une hiérarchie par contrôleur, et un processus pouvait se
trouver dans des groupes différents pour le CPU et la mémoire. La v2 n'a qu'une
hiérarchie, montée une seule fois, et un processus n'est que dans un cgroup.

## Relances probables

- **Comment systemd traduit-il `CPUQuota=50%` dans l'arbre ?** Il écrit `50000 100000`
  dans le `cpu.max` du cgroup de l'unité ; voir [[iso-cpu-max]].
- **Que se passe-t-il quand un cgroup atteint `memory.max` ?** L'OOM killer agit dans ce
  seul cgroup ; voir [[res-memoire-oom-swap]] pour ce que Kubernetes en fait.
- **Comment limiter le nombre de processus d'un groupe ?** Avec le contrôleur `pids` et
  `pids.max` ; voir [[iso-pids-max]].
- **Un conteneur voit-il tout l'arbre des cgroups ?** Non, s'il a son namespace cgroup :
  son propre cgroup lui apparaît comme la racine ; voir [[iso-namespaces]].

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#mounting — Control Group v2, « Mounting » : contrairement à la v1, la v2 n'a qu'une seule hiérarchie.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#enabling-and-disabling — « Enabling and Disabling » : `cgroup.controllers`, `cgroup.subtree_control` et l'écriture `+memory`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#no-internal-process-constraint — « No Internal Process Constraint » : un cgroup non racine n'active des contrôleurs pour ses enfants que s'il n'a aucun processus.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#what-is-cgroup — « What is cgroup? » : les cgroups forment un arbre et chaque processus appartient à un seul cgroup.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#processes — « Processes » : créer un sous-répertoire crée un cgroup enfant, et écrire un PID dans `cgroup.procs` déplace le processus.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#Enabling%20and%20disabling%20controllers — systemd.resource-control(5), version 257, « Enabling and disabling controllers » : systemd active un contrôleur pour les parents et les voisins d'une unité qui en a besoin.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.scope.html — systemd.scope(5), version 257 : un scope regroupe des processus créés hors de systemd, enregistrés ensuite auprès de lui.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#Delegate= — `Delegate=` : délégation du sous-arbre et activation de tous les contrôleurs pris en charge.
