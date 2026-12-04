---
id: proc-arret-propre
titre: "Comment un service doit-il s'arrêter, et que lui envoie systemd ?"
niveau: 4
tags: [systemd, sigterm, arret, killmode]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend la séquence complète : SIGTERM à tous les processus du cgroup, un délai,
puis SIGKILL. Il veut les valeurs par défaut, `KillMode=control-group` et 90 secondes, et
surtout ce que le service doit faire de son côté : finir le travail en cours et sortir
vite. Un senior parle aussi du délai à régler selon la durée réelle d'une requête, et de
ce qu'un SIGKILL coûte.

## Réponse en 30 secondes

`systemctl stop` lance d'abord la commande `ExecStop=` s'il y en a une, puis systemd
envoie le signal de `KillSignal=`, SIGTERM par défaut, suivi d'un SIGCONT pour réveiller
un processus arrêté. Avec `KillMode=control-group`, la valeur par défaut, tous les
processus du cgroup du service le reçoivent, pas seulement le principal. Le service doit
intercepter SIGTERM, refuser le nouveau travail, terminer l'actuel et sortir. Si des
processus restent après `TimeoutStopSec=`, 90 secondes par défaut, systemd envoie SIGKILL
et marque l'unité en échec avec le résultat `timeout`. Le délai se règle par service,
selon la durée d'une requête.

## Comprendre

Le script `/srv/lr01/service.sh` joue un service qui sait s'arrêter. Il intercepte
SIGTERM, prend deux secondes pour finir sa requête en cours, puis sort avec le code 0.
Il lance aussi un enfant, `sleep infinity`, pour montrer qui reçoit le signal.

```text
#!/bin/bash
terminer() {
  echo "SIGTERM reçu : je termine la requête en cours"
  sleep 2
  echo "travail fini, sortie propre"
  exit 0
}
trap terminer TERM
echo "démarré, pid $$"
sleep infinity &
wait
```

Lancé par `systemd-run --unit lr01-arret`, il reçoit les réglages par défaut de systemd
257 : `KillMode=control-group`, `KillSignal=15`, `TimeoutStopUSec=1min 30s`,
`SendSIGKILL=yes`, `FinalKillSignal=9`. Voici le journal de son arrêt, à la microseconde.

```console
Dec 04 08:46:17.090412 labo service.sh[9705]: démarré, pid 9705
Dec 04 08:46:18.103329 labo service.sh[9705]: SIGTERM reçu : je termine la requête en cours
Dec 04 08:46:18.103525 labo systemd[1]: Stopping lr01-arret.service - [systemd-run] /srv/lr01/service.sh...
Dec 04 08:46:20.105552 labo service.sh[9705]: travail fini, sortie propre
Dec 04 08:46:20.106180 labo systemd[1]: lr01-arret.service: Deactivated successfully.
```

`systemctl stop` a duré 2,011 secondes : le temps que le gestionnaire finisse. Le
`sleep infinity`, enfant du script, a reçu SIGTERM lui aussi, parce que
`control-group` vise tous les processus du cgroup `/system.slice/lr01-arret.service`. C'est
voulu : aucun processus ne survit à l'arrêt de son service.

```diagram
type: sequence
caption: systemd envoie SIGTERM à tout le cgroup, attend la sortie jusqu'à TimeoutStopSec, puis envoie SIGKILL aux survivants.
actors: [systemctl, systemd, script principal, enfant sleep]
steps:
  - systemctl -> systemd: stop lr01-arret
  - systemd => script principal: SIGTERM puis SIGCONT
  - systemd -> enfant sleep: SIGTERM puis SIGCONT
  - note script principal: service.sh finit sa requête, 2 s
  - script principal --> systemd: exit 0, Deactivated
  - == variante : sourd.sh ignore SIGTERM ==
  - note systemd: attend TimeoutStopSec, ici 5 s
  - systemd -> script principal: SIGKILL
  - systemd -> enfant sleep: SIGKILL, résultat timeout
```

Le second script, `/srv/lr01/sourd.sh`, ignore SIGTERM, et son enfant `sleep` hérite de
ce réglage. Lancé avec `-p TimeoutStopSec=5`, il montre la suite de la procédure.

```text
#!/bin/bash
trap '' TERM
echo "démarré, pid $$, SIGTERM ignoré"
sleep infinity &
wait
```

```console
Dec 04 08:46:26.121297 labo systemd[1]: Stopping lr01-sourd.service - [systemd-run] /srv/lr01/sourd.sh...
Dec 04 08:46:31.358807 labo systemd[1]: lr01-sourd.service: State 'stop-sigterm' timed out. Killing.
Dec 04 08:46:31.358916 labo systemd[1]: lr01-sourd.service: Killing process 9777 (sourd.sh) with signal SIGKILL.
Dec 04 08:46:31.359100 labo systemd[1]: lr01-sourd.service: Killing process 9821 (sleep) with signal SIGKILL.
Dec 04 08:46:31.360032 labo systemd[1]: lr01-sourd.service: Main process exited, code=killed, status=9/KILL
Dec 04 08:46:31.360377 labo systemd[1]: lr01-sourd.service: Failed with result 'timeout'.
```

Cinq secondes après « Stopping », l'état `stop-sigterm` expire, et systemd tue le script et
son enfant d'un coup. L'unité finit `failed` avec `Result=timeout`, ce qui alerte une
supervision bien réglée. Avec la valeur par défaut, l'arrêt de la machine aurait attendu
90 secondes pour ce seul service.

Côté programme, un bon gestionnaire de SIGTERM fait trois choses dans l'ordre. Il cesse
d'accepter du travail nouveau, par exemple en fermant sa socket d'écoute. Il termine ce
qui est en cours, requêtes, écritures, transactions, dans un temps borné. Puis il sort avec
le code 0, que systemd interprète comme un arrêt réussi : c'est ce qu'a fait
`service.sh`, et l'unité est passée à « Deactivated successfully ». S'il existe une
commande `ExecStop=`, elle passe avant le signal : systemd l'exécute d'abord, avec le même
délai, et n'envoie SIGTERM qu'aux processus encore présents après elle.

Les autres valeurs de `KillMode=` changent la cible. `mixed` envoie SIGTERM au seul
processus principal, qui doit arrêter ses enfants, puis SIGKILL à tout ce qui reste.
`process` ne vise que le principal, et `none` ne tue rien ; la documentation les
déconseille, parce que des processus échappent alors au suivi de leur service.

## Vérifie-le toi-même

En root, lance le service, lis ses réglages, puis prédis la durée de l'arrêt.

```bash
systemd-run --unit lr01-arret /srv/lr01/service.sh
systemctl show lr01-arret -p KillMode -p KillSignal -p TimeoutStopUSec -p SendSIGKILL -p FinalKillSignal
```

- `systemd-run --unit lr01-arret` : lance le script comme service transitoire nommé.
- `systemctl show -p` : affiche les propriétés demandées, avec leur valeur effective.

```console
TimeoutStopUSec=1min 30s
KillMode=control-group
KillSignal=15
FinalKillSignal=9
SendSIGKILL=yes
```

```bash
time systemctl stop lr01-arret
journalctl -u lr01-arret -o short-precise --no-pager | tail -8
```

- `time` : mesure la durée de la commande.
- `journalctl -u` : journal d'une unité ; `-o short-precise` : horodatage à la
  microseconde ; `--no-pager` : sortie directe, sans pagineur.

```console
real	0m2.011s
```

Passe au service sourd, avec un délai court.

```bash
systemd-run --unit lr01-sourd -p TimeoutStopSec=5 /srv/lr01/sourd.sh
time systemctl stop lr01-sourd
systemctl show lr01-sourd -p Result -p ActiveState
systemctl reset-failed lr01-sourd
```

- `-p TimeoutStopSec=5` : délai entre SIGTERM et SIGKILL pour cette unité.
- `systemctl reset-failed` : efface l'état d'échec de l'unité, qui sinon reste listée.

```console
real	0m5.248s
Result=timeout
ActiveState=failed
```

## Idée reçue

« `systemctl stop` envoie SIGTERM au processus principal. » Par défaut, il l'envoie à tous
les processus du cgroup en même temps. Un service qui compte arrêter lui-même ses
travailleurs dans un ordre précis doit passer en `KillMode=mixed`, sinon ses enfants
reçoivent le signal en même temps que lui.

## Relances probables

- **Pourquoi systemd envoie-t-il SIGCONT juste après SIGTERM ?** Pour qu'un processus
  arrêté par SIGSTOP puisse traiter SIGTERM ; sinon le signal resterait en attente
  jusqu'au délai.
- **Comment Kubernetes arrête-t-il un conteneur ?** Avec la même séquence, SIGTERM puis
  SIGKILL après `terminationGracePeriodSeconds` ; voir [[pod-arret-sans-perte]].
- **Que vaut le statut d'un service tué par SIGKILL ?** `code=killed, status=9/KILL`
  dans le journal, et l'unité finit `failed` ; voir [[proc-signaux-bases]] pour la lecture
  des statuts.

## Ce qui distingue une réponse senior

Un senior règle `TimeoutStopSec=` sur une mesure : la durée de la plus longue requête
légitime, plus une marge, et pas une valeur au hasard. Il sait qu'un délai trop court
transforme chaque déploiement en coupures, et qu'un délai trop long ralentit chaque
redémarrage de la machine, puisque systemd attend chaque service. Il vérifie que le
processus principal reçoit vraiment SIGTERM : un script shell qui lance le serveur sans
`exec` garde le signal pour lui. Enfin, il surveille `Result=timeout`, signe qu'un service
ne sait pas s'arrêter et qu'il perd du travail à chaque arrêt.

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/systemd.kill.html#KillMode= — systemd.kill(5), v257, `KillMode=` : control-group par défaut, mixed, process et none, ces deux derniers déconseillés ; SIGTERM puis SIGKILL après `TimeoutStopSec=`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.kill.html#KillSignal= — systemd.kill(5), v257, `KillSignal=` : SIGTERM par défaut, toujours suivi de SIGCONT.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.kill.html#SendSIGKILL= — systemd.kill(5), v257, `SendSIGKILL=` et `FinalKillSignal=` : SIGKILL aux processus restants après le délai.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-system.conf.html#DefaultTimeoutStartSec= — systemd-system.conf(5), v257 : `DefaultTimeoutStopSec=` vaut 90 s.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.service.html#TimeoutStopSec= — systemd.service(5), v257, `TimeoutStopSec=` : délai d'attente de chaque ExecStop= puis de l'arrêt du service lui-même, après lequel il est tué par SIGKILL ; vaut DefaultTimeoutStopSec= par défaut.
