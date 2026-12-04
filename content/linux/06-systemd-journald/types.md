---
id: sysd-types
titre: "Type=simple, exec, forking, oneshot, notify : comment systemd sait-il qu'un service est prêt ?"
niveau: 2
tags: [systemd, service, type, notify]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que « démarré » a un sens précis pour systemd, fixé par
`Type=`, et que toutes les unités ordonnées `After=` le service attendent ce moment. Il
attend l'erreur classique, `Type=forking` sur un programme qui reste au premier plan, et
la différence entre `simple` et `exec`. Choisir le type au hasard, ou croire que systemd
attend que le service réponde sur son port, inquiète.

## Réponse en 30 secondes

`Type=` dit à systemd à quel moment le service compte comme démarré, et donc quand
lancer les unités qui l'attendent. Avec `simple`, c'est juste après le fork, avant même
d'exécuter le binaire. Avec `exec`, c'est après l'`execve` réussi, donc un binaire absent
fait échouer le `systemctl start`. Avec `forking`, systemd attend que le processus lancé
sorte, comme un démon classique qui se détache. Avec `oneshot`, il attend la fin du
processus, utile pour un script d'initialisation. Avec `notify`, c'est le programme qui
envoie `READY=1` quand il est vraiment prêt : avec sa variante `notify-reload`, c'est le
type qui reflète le mieux l'état réel de l'application. Mettre `forking` sur un programme qui ne se détache pas fait attendre
systemd jusqu'au délai, 90 secondes par défaut, puis échouer.

## Comprendre

Sur la VM de labo, un `sleep 600` est lancé comme service avec `Type=forking` et un délai
réduit à cinq secondes. `sleep` ne se détache jamais : il reste au premier plan.

```console
$ time sudo systemd-run --unit lr06-fork -p Type=forking -p TimeoutStartSec=5 /bin/sleep 600
Job for lr06-fork.service failed because a timeout was exceeded.
See "systemctl status lr06-fork.service" and "journalctl -xeu lr06-fork.service" for details.

real	0m5.163s
```

systemd a attendu que le processus lancé sorte, ce qui pour `forking` signifie « le
démon s'est détaché, son enfant fait le travail ». Ce moment n'arrive jamais, le délai
expire, et systemd tue le service. Sans `TimeoutStartSec=`, l'attente aurait duré
1 min 30 s, la valeur par défaut relevée sur la VM.

```diagram
type: sequence
caption: Chaque Type= place le moment « démarré » à un endroit différent ; les unités ordonnées après le service attendent ce moment.
actors: [systemd, processus, unités suivantes]
steps:
  - systemd -> processus: fork()
  - note systemd: simple, démarré ici
  - processus -> processus: execve(binaire)
  - note systemd: exec, démarré ici
  - processus -> processus: initialisation
  - processus --> systemd: READY=1 sur la socket
  - note systemd: notify, démarré ici
  - processus --> systemd: le parent sort (forking)
  - processus --> systemd: le processus finit (oneshot)
  - systemd => unités suivantes: lance les unités After=
```

`simple` et `exec` ne diffèrent que d'un instant, mais il compte. Avec `simple`, systemd
déclare le service démarré dès le fork, avant d'avoir tenté l'exécution du binaire. Un
binaire absent est donc découvert après coup : `systemctl start` répond avec succès, puis
le service passe en échec. Avec `exec`, systemd attend que l'`execve` ait réussi, et
l'erreur remonte à la commande. La documentation recommande `exec` pour les services de
longue durée pour cette raison.

`oneshot` sert aux tâches qui font quelque chose puis s'arrêtent. Le service compte comme
démarré quand le processus a fini, ce qui permet d'ordonner d'autres unités après une
migration ou une préparation. Sans `RemainAfterExit=yes`, l'unité repasse aussitôt à
`inactive` ; avec, elle reste `active (exited)`, ce qui dit « c'est fait ».

Avec `notify`, et sa variante `notify-reload`, le programme dit lui-même qu'il est prêt, par un message
`READY=1` envoyé sur une socket dont systemd donne l'adresse dans la variable
`NOTIFY_SOCKET`. Un serveur peut ainsi charger sa configuration, ouvrir ses connexions,
puis seulement se déclarer prêt. C'est ce qu'utilisent beaucoup de démons modernes,
dont `systemd-journald` lui-même. Pour un script, l'outil `systemd-notify --ready` envoie
ce message ; il faut alors `NotifyAccess=all`, puisque c'est un processus enfant, et non
le processus principal, qui l'envoie.

`forking` reste nécessaire pour les vieux démons qui se détachent seuls, de préférence
avec `PIDFile=` pour que systemd sache lequel des processus restants est le principal. La
documentation le déconseille pour tout nouveau programme.

## Vérifie-le toi-même

Crée deux unités qui lancent un binaire inexistant, l'une en `Type=simple`, l'autre en
`Type=exec`. Prédis le code de retour de chaque `systemctl start`.

```text
# /etc/systemd/system/lr06-simple.service, puis lr06-exec.service avec Type=exec
[Service]
Type=simple
ExecStart=/usr/local/bin/absent
```

```bash
sudo systemctl daemon-reload
sudo systemctl start lr06-simple; echo rc=$?
sudo systemctl start lr06-exec; echo rc=$?
```

- `daemon-reload` : fait relire les deux nouveaux fichiers.
- `echo rc=$?` : affiche le code de retour de la commande précédente.

```console
rc=0
Job for lr06-exec.service failed because the control process exited with error code.
See "systemctl status lr06-exec.service" and "journalctl -xeu lr06-exec.service" for details.
rc=1
```

Les deux services sont pourtant en échec, avec le même code 203, celui d'un `execve`
raté.

```bash
journalctl -u lr06-simple -o short-precise --no-pager
```

- `-u lr06-simple` : entrées de cette unité.
- `-o short-precise` : horodatage à la microseconde.
- `--no-pager` : écrit directement sans passer par `less`.

```console
Dec 04 08:42:16.093837 labo systemd[1]: Started lr06-simple.service.
Dec 04 08:42:16.125573 labo (absent)[1809]: lr06-simple.service: Unable to locate executable '/usr/local/bin/absent': No such file or directory
Dec 04 08:42:16.125855 labo (absent)[1809]: lr06-simple.service: Failed at step EXEC spawning /usr/local/bin/absent: No such file or directory
Dec 04 08:42:16.130500 labo systemd[1]: lr06-simple.service: Main process exited, code=exited, status=203/EXEC
```

Le journal dit `Started` avant l'échec. Lance ensuite un service `notify` qui met trois
secondes à se déclarer prêt.

```bash
sudo systemd-run --unit lr06-notify -p Type=notify -p NotifyAccess=all /bin/sh -c "echo initialisation; sleep 3; systemd-notify --ready; echo pret; exec sleep 600"
```

- `systemd-run --unit lr06-notify` : crée un service transitoire de ce nom.
- `-p Type=notify` : systemd attend le message `READY=1`.
- `-p NotifyAccess=all` : accepte ce message de tout processus du service.
- `/bin/sh -c "…"` : fait exécuter par le shell la commande donnée en texte.
- `systemd-notify --ready` : envoie `READY=1` à systemd.

```console
Dec 04 08:42:22.763856 labo systemd[1]: Starting lr06-notify.service - [systemd-run] /bin/sh -c "echo initialisation; sleep 3; systemd-notify --ready; echo pret; exec sleep 600"...
Dec 04 08:42:22.787061 labo sh[1836]: initialisation
Dec 04 08:42:25.799239 labo systemd[1]: Started lr06-notify.service - [systemd-run] /bin/sh -c "echo initialisation; sleep 3; systemd-notify --ready; echo pret; exec sleep 600".
```

`Starting` puis `Started` trois secondes plus tard : pendant ce temps, l'unité était
`activating`. Nettoie avec `sudo systemctl stop lr06-notify` et
`sudo systemctl reset-failed`.

## Idée reçue

« Avec `Type=notify`, systemd vérifie que le service répond. » systemd ne teste rien : il
croit le message `READY=1`. Si le programme l'envoie trop tôt, les unités suivantes
démarrent trop tôt. La vérification applicative reste le rôle d'une sonde, comme les
probes de Kubernetes, voir [[pod-probes]].

## Relances probables

- **Pourquoi mon service oneshot apparaît-il `inactive (dead)` alors qu'il a réussi ?**
  Parce que le processus est fini ; `RemainAfterExit=yes` le garde `active (exited)`.
- **Que donne Type=simple quand une autre unité est `After=` lui ?** Elle démarre presque
  en même temps, avant que le serveur écoute ; voir [[sysd-dependances-ordre]], ou mieux
  l'activation par socket, [[sysd-socket-activation]].
- **Combien de temps systemd attend-il le démarrage ?** `TimeoutStartSec=`, 90 secondes
  par défaut, réglé globalement par `DefaultTimeoutStartSec=`.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), « Options », `Type=` : moment où chaque type est considéré démarré, `exec` recommandé, `forking` déconseillé, `RemainAfterExit=`, `NotifyAccess=`, `TimeoutStartSec=`.
- #link https://man7.org/linux/man-pages/man1/systemd-notify.1.html#DESCRIPTION — systemd-notify(1) : envoie une notification d'état, dont `READY=1`, au gestionnaire.
- #link https://man7.org/linux/man-pages/man1/systemd.1.html#ENVIRONMENT — systemd(1), « Environment » : `$NOTIFY_SOCKET` est posé par le gestionnaire pour les notifications d'état et de disponibilité de ses services.
- #link https://man7.org/linux/man-pages/man5/systemd-system.conf.5.html#TIMEOUTS_AND_RATE_LIMITS — systemd-system.conf(5), « Timeouts and Rate Limits » : `DefaultTimeoutStartSec=` vaut 90 s.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#PROCESS_EXIT_CODES — systemd.exec(5), « Process Exit Codes » : 203 `EXIT_EXEC`, l'exécution du processus a échoué.
