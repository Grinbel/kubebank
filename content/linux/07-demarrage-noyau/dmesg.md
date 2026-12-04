---
id: boot-dmesg
titre: "dmesg ou journalctl -k : que lit-on dans le journal du noyau ?"
niveau: 2
tags: [dmesg, journald, noyau, diagnostic]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où le noyau écrit ses messages, pourquoi `dmesg` peut les
avoir perdus, et comment retrouver ceux d'un démarrage précédent. Il attend quelques
messages types que tu sais reconnaître : OOM killer, segfault, erreur d'entrée-sortie,
tâche bloquée. Ne connaître que `dmesg | tail`, sans savoir que le tampon tourne et
s'efface au redémarrage, est la réponse qui inquiète.

## Réponse en 30 secondes

Le noyau écrit ses messages dans un tampon circulaire en mémoire, de taille fixe : les
plus anciens sont écrasés quand il est plein, et tout disparaît au redémarrage. `dmesg`
lit ce tampon, avec un horodatage en secondes depuis le démarrage, `-T` pour une date
lisible et `--level` pour filtrer par gravité. journald recopie aussi ces messages dans le
journal : `journalctl -k` les affiche, et avec un journal persistant, `journalctl -k -b -1`
retrouve ceux du démarrage précédent. Sur Debian, `kernel.dmesg_restrict` vaut 1, ce qui
réserve `dmesg` aux administrateurs. On y cherche les OOM, les segfaults, les erreurs de
disque et les tâches bloquées.

## Comprendre

Sur la VM de labo, vingt-trois minutes après le démarrage, `sudo dmesg | head -1` ne
commence plus par `Linux version` mais par un message de systemd à 2,39 s. Les deux
premières secondes ont été écrasées. Le noyau du labo est compilé avec
`CONFIG_LOG_BUF_SHIFT=17`, soit un tampon de 2 puissance 17 octets, 128 Kio, et les
2 347 lignes qu'il contient à cet instant l'ont rempli. `journalctl -k -b` commence, lui, par
`Linux version`, parce que journald a recopié chaque message au fil de l'eau dans des
fichiers.

```diagram
type: blocks
caption: dmesg lit le tampon circulaire en mémoire ; journald en fait une copie sur disque qui survit au tampon et au redémarrage.
nodes:
  - {id: k, label: noyau, sub: "printk", at: [1, 1], style: ext}
  - {id: ring, label: tampon circulaire, sub: "128 Kio, écrasé", at: [2, 1], style: accent}
  - {id: dmesg, label: dmesg, sub: "CAP_SYSLOG requis", at: [3, 1]}
  - {id: jd, label: journald, sub: "lit /dev/kmsg", at: [2, 2]}
  - {id: disk, label: /var/log/journal, sub: "persistant", at: [3, 2], style: store}
  - {id: jk, label: "journalctl -k -b -1", sub: "démarrage précédent", at: [4, 2]}
edges:
  - k -> ring
  - ring -> dmesg: lecture
  - ring -> jd: copie
  - jd -> disk
  - disk -> jk
```

Chaque message porte un niveau de gravité, de 0 pour `emerg` à 7 pour `debug`, que
`dmesg -x` affiche avec la catégorie. Le sysctl `kernel.printk`, qui vaut `7 4 1 7` sur le
labo, règle entre autres le seuil d'affichage sur la console. `dmesg_restrict` à 1 exige
la capacité `CAP_SYSLOG` : sur le labo, `dmesg` lancé par le compte `admin` sans `sudo`
répond `Operation not permitted`, alors que `journalctl -k` fonctionne, parce que ce
compte appartient au groupe `adm`, autorisé à lire le journal.

Quelques messages reviennent dans tout diagnostic. Le plus fréquent est l'OOM killer :
une ligne `invoked oom-killer`, une pile d'appels, la table des processus, puis
`Killed process 953 (stress-ng-vm)`, précédée de `Memory cgroup out of memory` quand
c'est la limite d'un cgroup qui a été atteinte, comme ici. Une tâche coincée en état D,
l'attente non interruptible d'un disque ou d'un système de fichiers, donne au-delà de
`hung_task_timeout_secs`, 120 s sur le labo, la ligne `INFO: task … blocked for more
than … seconds`, suivie de sa pile. Les plantages de programmes et les erreurs de disque
s'y lisent de la même façon, chacun avec le nom du processus ou du périphérique.

Le journal persistant change le diagnostic après un incident. La VM de labo garde ses
journaux dans `/var/log/journal`, et un clone qui avait provoqué une tâche bloquée la
retrouve trois démarrages plus tard avec `journalctl -k -b -3`. Une panique, en
revanche, n'y apparaît presque jamais, parce que le noyau s'arrête avant que journald ait
pu écrire : c'est le rôle de la console série et de kdump, vus dans [[boot-panique-oops]].

## Vérifie-le toi-même

Prédis si `dmesg` fonctionne sans `sudo` pour le compte `admin`.

```bash
dmesg | head -1
/usr/sbin/sysctl kernel.dmesg_restrict
```

- `dmesg` : lit le tampon des messages du noyau.
- `/usr/sbin/sysctl kernel.dmesg_restrict` : lit le réglage qui réserve cette lecture aux
  administrateurs ; le chemin complet est nécessaire, car `/usr/sbin` n'est pas dans le
  `PATH` d'un compte ordinaire sur Debian.

```console
dmesg: read kernel buffer failed: Operation not permitted
kernel.dmesg_restrict = 1
```

Affiche les avertissements et les erreurs avec une date lisible.

```bash
sudo dmesg -T --level=err,warn | grep -E "oom|Killed"
```

- `grep -E` : filtre avec une expression régulière étendue, ici deux mots.
- `-T` : convertit l'horodatage en date ; la page de manuel prévient qu'elle peut être
  fausse après une mise en veille.
- `--level=err,warn` : ne garde que ces deux niveaux de gravité.

```console
[Fri Dec  4 08:36:12 2026] stress-ng-vm invoked oom-killer: gfp_mask=0x100cca(GFP_HIGHUSER_MOVABLE), order=0, oom_score_adj=1000
[Fri Dec  4 08:36:12 2026]  oom_kill_process.cold+0x8/0x8d
[Fri Dec  4 08:36:12 2026] Memory cgroup out of memory: Killed process 953 (stress-ng-vm) total-vm:272904kB, anon-rss:47828kB, file-rss:564kB, shmem-rss:0kB, UID:0 pgtables:180kB oom_score_adj:1000
[…]
```

Compare le début du tampon et le début du journal.

```bash
sudo dmesg | head -1
journalctl -k -b --no-pager | head -1
```

- `journalctl -k` : seulement les messages du noyau ; `-b` : du démarrage en cours.
- `--no-pager` : écrit directement, sans `less`.

```console
[    2.388962] systemd[1]: Installed transient /etc/machine-id file.
Dec 04 08:35:52 labo kernel: Linux version 6.12.118+deb13-cloud-amd64 (debian-kernel@lists.debian.org) (x86_64-linux-gnu […]
```

Dans un clone qui a redémarré plusieurs fois, retrouve un message d'un démarrage passé.

```bash
journalctl -k -b -3 --no-pager -o short-monotonic | grep "blocked for more"
```

- `-b -3` : le troisième démarrage avant celui-ci ; `journalctl --list-boots` les liste.
- `-o short-monotonic` : horodatage en secondes depuis le démarrage, comme `dmesg`.

```console
[   63.876382] labo kernel: INFO: task sh:827 blocked for more than 10 seconds.
[   74.140272] labo kernel: INFO: task sh:827 blocked for more than 20 seconds.
```

## Idée reçue

« `dmesg` contient tout ce que le noyau a dit depuis le démarrage. » Il ne contient que ce
qui tient encore dans le tampon : sur une machine bavarde, les messages du démarrage ont
disparu en quelques minutes. Pour l'historique, c'est le journal qu'il faut lire, et il
doit être persistant pour couvrir les démarrages précédents.

## Relances probables

- **Comment suivre les messages en direct ?** `dmesg -w` attend les nouveaux messages, et
  `journalctl -k -f` fait de même depuis le journal.
- **Le journal n'a pas de démarrage précédent : pourquoi ?** Avec `Storage=auto`, la
  valeur par défaut de journald, il reste en mémoire dans `/run/log/journal` tant que le
  dossier `/var/log/journal` n'existe pas.
- **Que signifie une tâche bloquée ?** Un processus en attente non interruptible depuis
  trop longtemps, souvent un disque ou un système de fichiers figé ; voir
  [[boot-panique-oops]].

## Sources

- #link https://man7.org/linux/man-pages/man1/dmesg.1.html#OPTIONS — dmesg(1) : options `-T`, `--level`, `-x` et `-w`, et la lecture du tampon des messages du noyau.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#dmesg-restrict — Documentation for /proc/sys/kernel/, `dmesg_restrict` : à 1, il faut `CAP_SYSLOG` pour utiliser dmesg.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#printk — Documentation for /proc/sys/kernel/, `printk` : les quatre niveaux, dont le seuil de la console.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#hung-task-timeout-secs — Documentation for /proc/sys/kernel/, `hung_task_timeout_secs` : avertissement quand une tâche en état D n'a pas été ordonnancée pendant ce délai.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-journald.service.html — systemd-journald.service(8) : journald collecte aussi les messages du noyau, par kmsg.
- #link https://www.freedesktop.org/software/systemd/man/257/journald.conf.html#Storage= — journald.conf(5), `Storage=` : `auto` vaut `persistent` si `/var/log/journal` existe et `volatile` sinon.
- #link https://www.freedesktop.org/software/systemd/man/257/journalctl.html#-k — journalctl(1), `-k` : les messages du noyau ; avec `-b`, ceux d'un démarrage donné.
