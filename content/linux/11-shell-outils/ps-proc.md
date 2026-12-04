---
id: sh-ps-proc
titre: "Comment trouves-tu un processus et sais-tu tout de lui en trois commandes ?"
niveau: 3
tags: [ps, pgrep, proc, processus]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais passer d'un nom vague à un PID, puis lire l'essentiel d'un
processus sans outil exotique : son parent, son état, son utilisateur, sa ligne de commande,
son répertoire, son binaire, ses limites. Il attend `/proc/PID/` comme source de vérité.
Un candidat qui enchaîne `ps aux | grep` et s'arrête là n'a vu que la surface.

## Réponse en 30 secondes

Je commence par `pgrep -af motif`, qui donne les PID et les lignes de commande complètes sans
se trouver lui-même. Ensuite `ps -eo pid,ppid,user,stat,etime,cmd --forest` place le
processus dans l'arbre, avec son parent, son état et son âge. Enfin je lis
`/proc/PID/` : `status` pour l'état, les identifiants et la mémoire, `cmdline` pour les
arguments exacts, les liens `cwd` et `exe` pour le répertoire courant et le binaire réel,
`limits` pour les plafonds effectifs, et `cgroup` pour savoir quelle unité systemd le
porte. Tous les outils comme `ps` lisent ces mêmes fichiers.

## Comprendre

Dans la VM, un service transitoire `lr11-worker` tourne sous le compte `alice`. Il exécute
une boucle shell qui lance `sleep 30` à répétition. Tu ne connais que le mot « sleep ».

```console
$ pgrep -af 'sleep 30'
16169 /bin/bash -c while true; do sleep 30; done
16171 sleep 30
```

`pgrep -f` cherche le motif dans toute la ligne de commande, et `-a` l'affiche. Deux
processus correspondent : la boucle et son enfant du moment. `ps` en arbre dit qui est le
parent de qui.

```console
$ ps -eo pid,ppid,user,stat,etime,cmd --forest | grep -E -B1 'PID|sleep 30$'
    PID    PPID USER     STAT     ELAPSED CMD
[…]
  16169       1 alice    Ss         00:10 /bin/bash -c while true; do sleep 30; done
  16171   16169 alice    S          00:10  \_ sleep 30
```

Le PPID de la boucle vaut 1 : son parent est systemd, puisqu'elle a été lancée comme service.
La colonne STAT donne `S`, endormi en attente d'un événement, et le `s` minuscule signale un
chef de session. ELAPSED donne le temps écoulé depuis le lancement. Ces colonnes ne sont pas
calculées par `ps` : il les lit dans `/proc/16169/stat` et `/proc/16169/status`, des fichiers
virtuels que le noyau fabrique à chaque lecture.

```diagram
type: blocks
caption: ps et pgrep ne font que lire /proc/PID/ ; chaque fichier répond à une question précise sur le processus.
nodes:
  - {id: st, label: status, sub: "état, PPid, Uid, VmRSS", at: [1, 1]}
  - {id: cmd, label: cmdline, sub: "arguments exacts", at: [2, 1]}
  - {id: env, label: environ, sub: "environnement initial", at: [3, 1]}
  - {id: cwd, label: cwd, sub: "-> /srv/lr11", at: [1, 2]}
  - {id: pid, label: "/proc/16169/", sub: "bash, service lr11-worker", at: [2, 2], style: accent}
  - {id: exe, label: exe, sub: "-> /usr/bin/bash", at: [3, 2]}
  - {id: lim, label: limits, sub: "Max open files 4096", at: [1, 3]}
  - {id: fd, label: "fd/", sub: "descripteurs ouverts", at: [2, 3]}
  - {id: cg, label: cgroup, sub: "lr11-worker.service", at: [3, 3]}
edges:
  - pid -- st
  - pid -- cmd
  - pid -- env
  - pid -- cwd
  - pid -- exe
  - pid -- lim
  - pid -- fd
  - pid -- cg
```

Chaque fichier répond à une question qu'on se pose en incident. `cmdline` donne les
arguments séparés par des octets nuls, sans troncature, alors qu'une colonne de `ps` peut
être coupée par la largeur du terminal. `exe` désigne le binaire réellement chargé : après une
mise à jour qui a remplacé le fichier, le lien se termine par « (deleted) », signe que le
processus tourne encore sur l'ancienne version et doit être redémarré. `cwd` explique un
chemin relatif qui ne marche pas. `limits` donne les plafonds réellement appliqués, qui
diffèrent souvent de ceux de ton shell, parce qu'un service reçoit les siens de son unité
systemd, ou à défaut des valeurs `DefaultLimit…=` du gestionnaire, et non de ta session.
Ici, `LimitNOFILE=4096` donné à l'unité apparaît tel quel.

Le fichier `cgroup` relie le processus à son unité : `0::/system.slice/lr11-worker.service`
veut dire que `systemctl status lr11-worker` et `journalctl -u lr11-worker` montreront son
état et ses journaux. Les droits comptent aussi : `cmdline` et `status` sont lisibles par
tous, mais `environ`, `cwd`, `exe` et `fd/` d'un processus qui ne t'appartient pas demandent
d'être root, d'où le `sudo` des commandes suivantes.

## Vérifie-le toi-même

Avant de lancer chaque commande, prédis l'utilisateur, le répertoire courant et la limite de
fichiers ouverts, à partir de la façon dont le service a été lancé.

```bash
sudo systemd-run --unit lr11-worker -p WorkingDirectory=/srv/lr11 -p User=alice -p LimitNOFILE=4096 /bin/bash -c 'while true; do sleep 30; done'
```

- `systemd-run --unit lr11-worker` : lance la commande comme service transitoire nommé.
- `-p WorkingDirectory=/srv/lr11` : répertoire courant du processus.
- `-p User=alice` : compte sous lequel il tourne.
- `-p LimitNOFILE=4096` : plafond de descripteurs ouverts.
- `/bin/bash -c '…'` : la boucle exécutée par le service.

```console
Running as unit: lr11-worker.service; invocation ID: e3be3244a883460bb39d4a1ec2046368
```

```bash
sudo grep -E '^(Name|State|PPid|Uid|VmRSS|Threads)' /proc/16169/status
```

- `grep -E '^(…)'` : ne garde que les lignes qui commencent par l'un de ces champs.

```console
Name:	bash
State:	S (sleeping)
PPid:	1
Uid:	1001	1001	1001	1001
VmRSS:	    3172 kB
Threads:	1
```

Les quatre valeurs de `Uid` sont l'identifiant réel, effectif, sauvegardé et celui du système
de fichiers ; 1001 est `alice`. `VmRSS` est la mémoire résidente.

```bash
sudo ls -l /proc/16169/cwd /proc/16169/exe
sudo grep -E 'Limit|open files' /proc/16169/limits
cat /proc/16169/cgroup
```

- `ls -l` : affiche la cible de chaque lien symbolique.

```console
lrwxrwxrwx 1 alice alice 0 Dec  4 08:57 /proc/16169/cwd -> /srv/lr11
lrwxrwxrwx 1 alice alice 0 Dec  4 08:57 /proc/16169/exe -> /usr/bin/bash
Limit                     Soft Limit           Hard Limit           Units     
Max open files            4096                 4096                 files     
0::/system.slice/lr11-worker.service
```

Pour voir un binaire supprimé, copie `sleep`, lance la copie, puis efface-la : le lien `exe`
affiche `/srv/lr11/monsleep (deleted)`. Arrête le service avec
`sudo systemctl stop lr11-worker`.

## Idée reçue

« `ps aux | grep nginx` suffit pour savoir si nginx tourne. » La commande se trouve souvent
elle-même, car la ligne du `grep` contient le motif, et elle ne dit rien du binaire chargé
ni des limites. `pgrep` s'exclut de ses résultats, et `/proc/PID/` donne les faits que
`ps` résume.

## Relances probables

- **Que veulent dire les états D et Z ?** D est un sommeil non interruptible, souvent une
  entrée-sortie bloquée, qui compte dans la charge ; Z est un zombie terminé que son parent
  n'a pas encore récupéré avec `wait`.
- **Comment voir l'environnement du processus ?** Avec `/proc/PID/environ`, qui montre
  l'environnement reçu au lancement, voir [[sh-env-export]].
- **Comment trouver qui tient un fichier ouvert ?** En parcourant les liens de
  `/proc/*/fd/`, ce que font `lsof` et `fuser`.

## Sources

- #link https://man7.org/linux/man-pages/man1/pgrep.1.html — pgrep(1) : `-f` cherche dans la ligne de commande complète, `-a` l'affiche ; pgrep ne se signale jamais lui-même.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1), « Process state codes » : S sommeil interruptible, D non interruptible, Z zombie, `s` chef de session ; options `-o` et `--forest`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html — proc_pid_status(5) : champs `State`, `PPid`, `Uid` (réel, effectif, sauvegardé, système de fichiers) et `VmRSS`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_exe.5.html — proc_pid_exe(5) : lien vers le binaire exécuté ; un binaire supprimé apparaît suivi de « (deleted) ».
- #link https://man7.org/linux/man-pages/man5/proc_pid_cwd.5.html — proc_pid_cwd(5) : lien vers le répertoire courant du processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_limits.5.html — proc_pid_limits(5) : limites souples et dures en vigueur pour le processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_cgroup.5.html — proc_pid_cgroup(5) : en cgroup v2, une ligne `0::chemin` donne le cgroup du processus.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html — systemd.exec(5), version 257 : `WorkingDirectory=`, `User=` et `LimitNOFILE=` fixent le répertoire, le compte et les limites du service ; sans réglage explicite, les limites viennent des options `DefaultLimit…=` de systemd-system.conf.
