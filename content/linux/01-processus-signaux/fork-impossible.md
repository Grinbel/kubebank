---
id: proc-fork-impossible
titre: "La machine ne peut plus créer de processus : comment diagnostiques-tu, et comment t'en protèges-tu ?"
niveau: 5
tags: [fork, pids, cgroups, limites]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury part d'un message, « fork: retry: Resource temporarily unavailable », et attend
que tu le relies à EAGAIN puis à la bonne limite parmi quatre : par utilisateur, par
cgroup, et deux globales au noyau. Il veut une méthode de diagnostic qui marche quand
lancer la moindre commande échoue, et des protections réglées à l'avance. Répondre
« la mémoire est pleine » ou « on redémarre » montre que le mécanisme n'est pas connu.

## Réponse en 30 secondes

Ce message veut dire que `fork` ou `clone` a échoué avec EAGAIN : une limite du nombre de
tâches est atteinte, pas la mémoire. Quatre limites existent : `RLIMIT_NPROC`, par
utilisateur réel ; `pids.max` du cgroup, que systemd règle par `TasksMax=` ;
`kernel.threads-max` et `kernel.pid_max`, pour tout le système. Chaque thread compte comme
une tâche. Pour diagnostiquer, je garde une session root ouverte et j'utilise des
commandes internes du shell si besoin, puis `systemd-cgtop` trié par tâches,
`pids.events` et le journal du noyau désignent le cgroup coupable. La protection est
justement `TasksMax=` sur chaque service : une fuite reste confinée à son cgroup.

## Comprendre

Dans la VM, un scope systemd limité à 20 tâches lance une boucle qui crée 25 `sleep`.
Voici ce qu'affiche bash, puis ce que montre le cgroup.

```console
/usr/bin/bash: fork: retry: Resource temporarily unavailable
/usr/bin/bash: fork: retry: Resource temporarily unavailable
/usr/bin/bash: fork: retry: Resource temporarily unavailable
/usr/bin/bash: fork: retry: Resource temporarily unavailable
/sys/fs/cgroup/system.slice/lr01-fork.scope/pids.max:20
/sys/fs/cgroup/system.slice/lr01-fork.scope/pids.current:20
/sys/fs/cgroup/system.slice/lr01-fork.scope/pids.events:max 4
Dec 04 09:09:58 labo kernel: cgroup: fork rejected by pids controller in /system.slice/lr01-fork.scope
```

« Resource temporarily unavailable » est le texte de l'erreur EAGAIN. Bash la reçoit de
`fork`, attend un peu et réessaie, d'où les lignes `retry`. `pids.current` est à 20, égal
à `pids.max` : le bash et ses 19 `sleep`. `pids.events` compte quatre refus, un par
tentative, et le noyau écrit dans son journal quel cgroup a refusé. Les tentatives sont
espacées d'une, deux, quatre puis huit secondes. Relu une quinzaine de secondes après le
lancement, le fichier se termine par `fork: Resource temporarily unavailable`, sans
`retry` : bash a abandonné et s'est terminé, donc `pids.current` redescend à 19, les seuls
`sleep`, et `pids.events` compte cinq refus.

```diagram
type: blocks
caption: Un fork doit respecter quatre limites ; la première atteinte renvoie EAGAIN, et seule celle du cgroup confine la panne à un service.
nodes:
  - {id: f, label: fork ou clone, sub: "une tâche de plus", at: [1, 1], style: ext}
  - {id: nproc, label: RLIMIT_NPROC, sub: "par UID réel, 7782", at: [2, 1]}
  - {id: pids, label: pids.max du cgroup, sub: "TasksMax=, ici 20", at: [3, 1], style: accent}
  - {id: tm, label: kernel.threads-max, sub: "tout le système, 15564", at: [2, 2]}
  - {id: pm, label: kernel.pid_max, sub: "numéros de PID, 4194304", at: [3, 2]}
  - {id: err, label: EAGAIN, sub: "fork: retry…", at: [4, 1], style: ext}
edges:
  - f -> nproc
  - f -> tm
  - nproc -> pids
  - tm -> pm
  - pids => err: atteinte ici
```

Les quatre limites se lisent dans la VM. `ulimit -u` donne 7782 tâches par utilisateur,
`/proc/sys/kernel/threads-max` 15564 pour tout le système, `/proc/sys/kernel/pid_max`
4194304 numéros de PID. Côté systemd, `DefaultTasksMax=2334` s'applique à chaque service :
la documentation fixe 15 % du minimum entre `pid_max`, `threads-max` et la limite du cgroup
racine, et 15 % de 15564 donnent 2334. Les tranches des utilisateurs ont `TasksMax=33%`,
soit 5136, ce qui borne aussi les sessions SSH. Le coupable d'une saturation globale est
donc rarement le système entier : c'est un service ou un utilisateur qui atteint sa propre
limite.

Le diagnostic est délicat parce que chaque commande externe demande un `fork`. Une session
déjà ouverte en root aide doublement : `RLIMIT_NPROC` ne s'applique pas à root, et cette
session vit dans un autre cgroup que le service fautif. Dans un shell coincé dans le cgroup saturé, il reste les
commandes internes : `read v < /sys/fs/cgroup/…/pids.current; echo $v` lit un fichier
sans créer de processus. De l'extérieur, `systemd-cgtop --order=tasks` classe les cgroups
par nombre de tâches, et le journal du noyau nomme le cgroup qui refuse.

Chaque thread compte comme une tâche, dans `pids.max` comme dans `RLIMIT_NPROC`. Un
serveur Java qui crée un thread par connexion atteint la limite avec un seul PID, et
`ps -eLf | wc -l` en rend compte mieux que `ps -e`. Les zombies comptent aussi tant que
leur parent ne les récolte pas.

## Vérifie-le toi-même

En root dans la VM, prédis combien de `sleep` naîtront sur les 25 demandés.

```bash
setsid -f systemd-run --scope --unit lr01-fork -p TasksMax=20 --uid=alice --expand-environment=no bash -c 'for i in $(seq 1 25); do sleep 90 & done; wait' > /srv/lr01/fork.log 2>&1 < /dev/null
```

- `setsid -f` : lance la commande dans une nouvelle session, en arrière-plan, pour garder
  la main.
- `systemd-run --scope` : exécute la commande dans un scope, un cgroup créé autour d'elle.
- `--unit lr01-fork` : nomme le scope ; `-p TasksMax=20` : écrit 20 dans son `pids.max`.
- `--uid=alice` : exécute la commande sous le compte alice.
- `--expand-environment=no` : laisse `$(seq 1 25)` intact pour bash, au lieu de laisser
  systemd tenter de l'interpréter.
- `bash -c` : exécute la chaîne donnée ; la boucle lance 25 `sleep` en arrière-plan puis
  attend avec `wait`.

```bash
cat /srv/lr01/fork.log
grep . /sys/fs/cgroup/system.slice/lr01-fork.scope/pids.{max,current,events}
journalctl -k --no-pager -g 'fork rejected' | tail -1
```

- `grep .` : affiche chaque ligne non vide, précédée du nom de son fichier.
- `journalctl -k` : messages du noyau ; `-g 'fork rejected'` : filtre sur ce motif.
- `--no-pager` : écrit directement la sortie, sans pagineur.

Lue dans les quinze secondes qui suivent le lancement, la sortie est celle de la section
précédente ; plus tard, bash a abandonné, comme expliqué plus haut. Cherche le coupable
comme sur une machine inconnue, puis libère-le.

```bash
systemd-cgtop -b -n 1 --order=tasks | head -4
ps -eLf | wc -l
systemctl stop lr01-fork.scope
```

- `systemd-cgtop -b` : mode non interactif ; `-n 1` : un seul relevé ; `--order=tasks` :
  trie par nombre de tâches.
- `ps -eLf` : une ligne par thread de toute la machine ; `wc -l` les compte, en-tête
  compris.
- `systemctl stop` : tue tous les processus du scope.

```console
/                                                                        162      -   284.1M        -        -
system.slice                                                              40      -   252.1M        -        -
system.slice/lr01-fork.scope                                              20      -     4.2M        -        -
user.slice                                                                13      -   581.7M        -        -
163
```

## Idée reçue

« Resource temporarily unavailable, c'est que la machine manque de mémoire. » Un manque de
mémoire au moment du `fork` donne ENOMEM, « Cannot allocate memory ». EAGAIN désigne une
limite de nombre de tâches, et la machine peut avoir toute sa mémoire libre, comme ici.

## Relances probables

- **Pourquoi une bombe fork ne s'étend-elle plus à toute la machine sous systemd ?**
  Parce que chaque service et chaque utilisateur a son `TasksMax=`, donc son `pids.max` ;
  la bombe bute sur la limite de son cgroup, comme `lr01-fork` sur 20.
- **Où règle-t-on ces limites pour un conteneur ?** Par le même contrôleur `pids` : le
  conteneur a son cgroup, et son `pids.max` borne tous ses processus et threads, comme
  `TasksMax=` le fait pour un service.
- **Que vaut `pids.events` ?** Le nombre de fois où la limite a été atteinte ; un compteur
  qui monte sur un service est une alerte utile avant la panne.

## Ce qui distingue une réponse senior

Un senior lit d'abord le message exact : EAGAIN et ENOMEM ne mènent pas au même endroit.
Il sait que `kernel.pid_max` est rarement en cause sur un noyau 64 bits, puisqu'il vaut
plus de quatre millions dans la VM, et cherche plutôt un service sans `TasksMax=`
raisonnable ou un `RLIMIT_NPROC` trop bas pour un serveur multithread. Il garde un accès
de secours, une console ou une session root déjà ouverte, parce qu'il sait qu'on ne peut
pas toujours se connecter à une machine saturée. Enfin, il traite la cause : une fuite de
threads, des zombies non récoltés ou une boucle de relance, et pas seulement la limite.

## Sources

- #link https://man7.org/linux/man-pages/man2/fork.2.html#ERRORS — fork(2), ERRORS : EAGAIN quand RLIMIT_NPROC, threads-max, pid_max ou pids.max du cgroup est atteint ; ENOMEM quand la mémoire manque.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#pid — cgroup-v2, contrôleur PID : `pids.max`, `pids.current`, `pids.events` ; fork et clone renvoient EAGAIN si la limite serait dépassée ; les PID comptés sont des TID.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#TasksMax=N — systemd.resource-control(5), v257, `TasksMax=` : règle `pids.max` de l'unité.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-system.conf.html#DefaultTasksMax= — systemd-system.conf(5), v257, `DefaultTasksMax=` : 15 % du minimum de `kernel.pid_max`, `kernel.threads-max` et du `pids.max` racine.
- #link https://man7.org/linux/man-pages/man2/setrlimit.2.html#DESCRIPTION — setrlimit(2), RLIMIT_NPROC : limite du nombre de processus et de threads par UID réel, non appliquée à root ni aux processus qui ont CAP_SYS_ADMIN ou CAP_SYS_RESOURCE.
