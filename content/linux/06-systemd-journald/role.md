---
id: sysd-role
titre: "Qu'est-ce que systemd, et que fait le PID 1 d'une Debian moderne ?"
niveau: 1
tags: [systemd, pid1, cgroup, journald]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu vois systemd comme un gestionnaire de services complet, et pas
comme « le remplaçant des scripts d'init ». Il attend les unités, le rangement de chaque
service dans un cgroup et les démons compagnons comme journald, logind et udev. Répondre
« c'est ce qui lance les services au démarrage » montre que tu n'as jamais lu un
`systemctl status`.

## Réponse en 30 secondes

systemd est le gestionnaire du système et des services : c'est le premier processus
lancé par le noyau, le PID 1, et il le reste jusqu'à l'arrêt. Il décrit tout ce qu'il
gère sous forme d'unités, des fichiers déclaratifs pour les services, les sockets, les
timers, les points de montage ou les cibles. Il démarre ces unités en parallèle selon
leurs dépendances, surveille leurs processus et les relance si on le demande. Chaque
service vit dans son propre cgroup, ce qui permet de le suivre, de le limiter et de
tuer tous ses processus d'un coup. Autour de lui, des démons séparés fournissent le
journal, journald, les sessions, logind, et les périphériques, udev.

## Comprendre

Sur la VM de labo, le processus 1 s'appelle `/sbin/init`, mais ce n'est qu'un lien
symbolique vers `/lib/systemd/systemd`. Le noyau lance ce programme une fois la racine
montée, et tous les autres processus en descendent.

```console
$ ps -o pid,ppid,user,cmd -p 1
    PID    PPID USER     CMD
      1       0 root     /sbin/init
$ ls -l /sbin/init
lrwxrwxrwx 1 root root 22 Apr 13  2026 /sbin/init -> ../lib/systemd/systemd
```

Le mot clé de systemd est l'unité. Une unité est un objet que systemd sait démarrer et
arrêter, décrit par un fichier au format INI dont le suffixe donne le type :
`ssh.service` pour un démon, `ssh.socket` pour une socket d'écoute, `apt-daily.timer`
pour une tâche planifiée, `multi-user.target` pour un point de synchronisation qui
regroupe d'autres unités. La VM en charge 327 au démarrage, comme l'indique la ligne
`Units` de `systemctl status`.

Le deuxième mécanisme est le rangement dans les cgroups. Un cgroup, ou control group,
est un groupe de processus que le noyau suit et peut limiter ensemble. systemd crée un
cgroup par service, sous une tranche appelée slice : `system.slice` pour les services du
système, `user.slice` pour les sessions des utilisateurs. Un processus ne peut pas quitter
son cgroup en se détachant de son parent, donc systemd sait toujours quels processus
appartiennent à quel service, même après un double fork.

```diagram
type: blocks
caption: systemd range chaque service dans son cgroup, sous system.slice ou user.slice ; lui-même vit dans init.scope.
nodes:
  - {id: root, label: "cgroup racine", sub: "/", at: [2, 1], style: muted}
  - {id: init, label: init.scope, sub: "PID 1 systemd", at: [1, 2], style: accent}
  - {id: sys, label: system.slice, sub: "services du système", at: [2, 2]}
  - {id: usr, label: user.slice, sub: "sessions", at: [3, 2]}
  - {id: jd, label: systemd-journald.service, sub: "PID 313", at: [1, 3]}
  - {id: ssh, label: ssh.service, sub: "PID 724", at: [2, 3]}
  - {id: u1, label: user-1000.slice, sub: "session-5.scope", at: [3, 3]}
edges:
  - root -> init
  - root -> sys
  - root -> usr
  - sys -> jd
  - sys -> ssh
  - usr -> u1
```

Ce rangement explique plusieurs comportements qu'on croise vite. `systemctl stop` tue
tous les processus du cgroup, pas seulement le principal, parce qu'il connaît la liste
exacte. `systemctl status` affiche l'arbre des processus du service pour la même raison.
Et les limites de mémoire ou de CPU se posent sur l'unité, que systemd traduit en
réglages du cgroup.

Enfin, systemd n'est pas un seul programme. Le PID 1 orchestre, et des démons séparés,
chacun dans son propre service, remplissent les autres rôles. `systemd-journald` collecte
les journaux de tous les services, `systemd-logind` suit les sessions et les sièges des
utilisateurs, et `systemd-udevd` réagit aux périphériques qui apparaissent. Sur la VM, on
trouve aussi `systemd-networkd` pour le réseau et `systemd-resolved` pour la résolution
de noms.

## Vérifie-le toi-même

Demande à systemd un résumé de son état. Prédis : combien d'unités en échec sur une VM
qui vient de démarrer ?

```bash
systemctl status --no-pager | head -8
```

- `systemctl status` : sans nom d'unité, affiche l'état global du gestionnaire.
- `--no-pager` : écrit directement sur la sortie, sans passer par `less`.
- `head -8` : ne garde que les huit premières lignes.

```console
● labo
    State: running
    Units: 327 loaded (incl. loaded aliases)
     Jobs: 0 queued
   Failed: 0 units
    Since: Fri 2026-12-04 08:39:19 UTC; 24s ago
  systemd: 257.13-1~deb13u1
  Tainted: unmerged-bin
```

`State: running` signifie que le démarrage est terminé et qu'aucune unité n'a échoué.
Regarde maintenant l'arbre des cgroups.

```bash
systemd-cgls --no-pager | head -40
```

- `systemd-cgls` : affiche la hiérarchie des cgroups avec les processus de chacun.

```console
CGroup /:
-.slice
├─user.slice
│ └─user-1000.slice
│   ├─user@1000.service …
│   │ └─init.scope
│   │   ├─857 /usr/lib/systemd/systemd --user
│   │   └─859 (sd-pam)
│   └─session-5.scope
│     ├─852 sshd-session: admin [priv]
[…]
├─init.scope
│ └─1 /sbin/init
└─system.slice
  ├─systemd-networkd.service
  │ └─518 /usr/lib/systemd/systemd-networkd
  ├─systemd-udevd.service …
  │ └─udev
  │   └─373 /usr/lib/systemd/systemd-udevd
[…]
  ├─systemd-journald.service
  │ └─313 /usr/lib/systemd/systemd-journald
[…]
  ├─ssh.service
  │ └─724 sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups
```

Chaque processus se retrouve aussi dans `/proc`, où le noyau écrit son cgroup.

```bash
cat /proc/1/cgroup /proc/313/cgroup
```

- `/proc/PID/cgroup` : le cgroup du processus ; `0::` désigne la hiérarchie unique de cgroup v2.

```console
0::/init.scope
0::/system.slice/systemd-journald.service
```

La première ligne de l'arbre montre aussi `user@1000.service` : chaque utilisateur
connecté a son propre gestionnaire systemd, lancé avec `--user`, pour ses services
personnels.

## Idée reçue

« systemd, c'est juste un init plus rapide parce qu'il démarre en parallèle. » Le
parallélisme n'est qu'une conséquence. L'essentiel est la supervision : systemd connaît
chaque processus de chaque service grâce aux cgroups, il sait les relancer, les limiter
et les arrêter tous, et il centralise leurs journaux. Les anciens scripts d'init lançaient
un démon puis l'oubliaient.

## Relances probables

- **Comment écris-tu ton propre service ?** Un fichier `.service` dans
  `/etc/systemd/system`, avec `[Unit]`, `[Service]` et `[Install]`, puis
  `systemctl daemon-reload` ; voir [[sysd-unite-service]].
- **Où vivent les fichiers d'unité ?** Ceux des paquets dans `/usr/lib/systemd/system`,
  ceux de l'administrateur dans `/etc/systemd/system`, qui a priorité, et les unités
  créées à la volée dans `/run/systemd`. `systemctl cat` affiche le fichier retenu ; voir
  [[sysd-drop-ins]].
- **Quelle différence entre un service et un scope ?** Un service est un processus que
  systemd lance lui-même ; un scope regroupe des processus lancés par un autre, comme une
  session ssh que logind range dans `session-5.scope`.

## Sources

- #link https://man7.org/linux/man-pages/man1/systemd.1.html#DESCRIPTION — systemd(1), « Description » : gestionnaire du système et des services, lancé en PID 1, qui gère des unités de onze types.
- #link https://man7.org/linux/man-pages/man1/systemd-cgls.1.html#DESCRIPTION — systemd-cgls(1) : affiche récursivement la hiérarchie des cgroups.
- #link https://man7.org/linux/man-pages/man5/systemd.resource-control.5.html#DESCRIPTION — systemd.resource-control(5) : les unités sont rangées dans des cgroups sous des slices, sur lesquels portent les limites de ressources.
- #link https://man7.org/linux/man-pages/man7/systemd.special.7.html#UNITS_MANAGED_BY_THE_SYSTEM_SERVICE_MANAGER — systemd.special(7) : `init.scope`, `system.slice` et `user.slice`.
