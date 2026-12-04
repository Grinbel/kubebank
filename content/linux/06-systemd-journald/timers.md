---
id: sysd-timers
titre: "Remplacer une crontab par un timer systemd : quels avantages, quels pièges ?"
niveau: 3
tags: [systemd, timer, cron, oncalendar]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend la structure en deux unités, le timer et le service qu'il déclenche, et
les options qui font la différence avec cron : `Persistent=` pour les exécutions manquées,
`RandomizedDelaySec=` pour étaler une flotte. Il vérifie que tu sais tester une
expression avec `systemd-analyze calendar` et que tu connais les pièges, précision par
défaut d'une minute et environnement minimal. Dire « c'est pareil que cron, en plus
compliqué » ne suffit pas.

## Réponse en 30 secondes

Un timer, ce sont deux unités : `sauve.timer` dit quand, avec `OnCalendar=`, et déclenche
`sauve.service`, un service `Type=oneshot` qui dit quoi. On gagne ce que systemd apporte
à tout service : un journal par exécution avec son code de retour, un échec visible dans
`systemctl --failed`, des limites de ressources, des dépendances, et l'impossibilité de
lancer deux exécutions à la fois. `Persistent=true` rattrape une exécution manquée
pendant que la machine était éteinte, et `RandomizedDelaySec=` étale les machines d'une
flotte. `systemd-analyze calendar` vérifie l'expression avant de la déployer. Les pièges :
`AccuracySec=` vaut une minute par défaut, et le service tourne avec un environnement
réduit, sans le `PATH` ni les variables de ton shell.

## Comprendre

Sur la VM de labo, Debian livre déjà ses tâches périodiques sous forme de timers. Celui
qui télécharge les mises à jour, `apt-daily.timer`, montre les trois options utiles.

```console
$ systemctl cat apt-daily.timer --no-pager
# /usr/lib/systemd/system/apt-daily.timer
[Unit]
Description=Daily apt download activities

[Timer]
OnCalendar=*-*-* 6,18:00
RandomizedDelaySec=12h
Persistent=true

[Install]
WantedBy=timers.target
```

`OnCalendar=*-*-* 6,18:00` vise 6 h et 18 h chaque jour. `RandomizedDelaySec=12h`
ajoute à chaque échéance un délai tiré au hasard entre zéro et douze heures, pour que des
millions de machines Debian ne frappent pas les miroirs à la même seconde. Et
`Persistent=true` enregistre la dernière exécution sur le disque : si la machine était
éteinte à l'heure prévue, le service est lancé dès que le timer redémarre. cron, lui,
oublie simplement l'exécution manquée.

```diagram
type: sequence
caption: Le timer ne fait que démarrer le service à l'échéance ; chaque exécution est un démarrage de service, journalisé à part.
actors: [systemd PID 1, lr06-sauve.timer, lr06-sauve.service, journald]
steps:
  - systemd PID 1 -> lr06-sauve.timer: enable --now
  - note lr06-sauve.timer: calcule la prochaine échéance
  - lr06-sauve.timer -> lr06-sauve.service: 08:45:00, start
  - lr06-sauve.service --> journald: sortie, code de retour
  - note lr06-sauve.service: oneshot, repasse à inactive
  - lr06-sauve.timer -> lr06-sauve.service: 08:45:20, start
  - lr06-sauve.service --> journald: nouvelle invocation
```

Le timer déclenche un démarrage de service ordinaire. D'où les avantages : chaque
exécution a son identifiant d'invocation et ses lignes dans le journal, filtrables par
`journalctl -u` ; un code de retour non nul met le service en `failed`, visible par une
supervision, au lieu d'un courriel que personne ne lit. Et si l'exécution précédente
tourne encore à l'échéance suivante, systemd la laisse finir sans lancer de seconde
copie, parce qu'une unité n'existe qu'en un exemplaire. Pour la même raison, un service
avec `RemainAfterExit=yes` ne s'exécuterait qu'une fois : il resterait actif pour
toujours.

Le premier piège est la précision. `AccuracySec=` vaut une minute par défaut : systemd
regroupe les réveils pour économiser l'énergie et peut déclencher n'importe quand dans la
minute qui suit l'échéance. Pour un timer de démonstration toutes les vingt secondes, il
faut `AccuracySec=1s`.

Le second est l'environnement. Le service ne lit ni ton `.bashrc` ni la crontab. Sur la
VM, le service de démonstration voit un `PATH` fixe, `LANG`, `USER` et quelques variables
propres à systemd, comme `TRIGGER_UNIT` qui nomme le timer déclencheur. Un script qui
marchait à la main parce qu'il trouvait un outil dans `~/bin` échoue alors avec un
`command not found`, qu'on lit heureusement dans le journal.

Enfin, l'expression de calendrier a sa propre syntaxe, `jour-de-semaine
année-mois-jour heure:minute:seconde`, avec des raccourcis comme `daily` ou `weekly`.
`systemd-analyze calendar` la normalise et donne les prochaines échéances, ce qui évite de
découvrir une erreur au premier mois.

## Vérifie-le toi-même

Crée un service et un timer qui le lance toutes les vingt secondes.

```text
# /etc/systemd/system/lr06-sauve.service
[Unit]
Description=lr06-sauve : sauvegarde simulee

[Service]
Type=oneshot
ExecStart=/bin/sh -c "echo sauvegarde; env | sort"

# /etc/systemd/system/lr06-sauve.timer
[Unit]
Description=lr06-sauve : toutes les 20 secondes

[Timer]
OnCalendar=*:*:0/20
AccuracySec=1s

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lr06-sauve.timer
systemctl list-timers --no-pager lr06-sauve.timer
```

- `enable --now` : active le timer pour les démarrages suivants et le démarre tout de suite.
- `list-timers` : affiche la prochaine et la dernière échéance de chaque timer.
- `--no-pager` : écrit directement sans passer par `less`.

```console
NEXT                        LEFT LAST PASSED UNIT             ACTIVATES
Fri 2026-12-04 08:45:00 UTC  11s -         - lr06-sauve.timer lr06-sauve.service

1 timers listed.
```

Prédis les variables que verra le script, puis attends deux échéances.

```bash
journalctl -u lr06-sauve.service --no-pager
```

- `-u lr06-sauve.service` : entrées du service, toutes exécutions confondues.

```console
Dec 04 08:45:00 labo systemd[1]: Starting lr06-sauve.service - lr06-sauve : sauvegarde simulee...
Dec 04 08:45:00 labo sh[2835]: sauvegarde
Dec 04 08:45:00 labo sh[2837]: INVOCATION_ID=a665d9b08fac435aa67ad3a625ba85b2
Dec 04 08:45:00 labo sh[2837]: JOURNAL_STREAM=9:21971
Dec 04 08:45:00 labo sh[2837]: LANG=C.UTF-8
[…]
Dec 04 08:45:00 labo sh[2837]: PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
Dec 04 08:45:00 labo sh[2837]: PWD=/
[…]
Dec 04 08:45:00 labo sh[2837]: TRIGGER_UNIT=lr06-sauve.timer
Dec 04 08:45:00 labo sh[2837]: USER=root
Dec 04 08:45:00 labo systemd[1]: Finished lr06-sauve.service - lr06-sauve : sauvegarde simulee.
Dec 04 08:45:20 labo systemd[1]: Starting lr06-sauve.service - lr06-sauve : sauvegarde simulee...
Dec 04 08:45:20 labo sh[2844]: sauvegarde
Dec 04 08:45:20 labo sh[2846]: INVOCATION_ID=a6d870014d7e4f5ba4a2db0991a0a0cd
[…]
```

Deux exécutions, deux identifiants d'invocation. Teste ensuite des expressions de
calendrier sans rien installer.

```bash
systemd-analyze calendar --iterations=3 "Mon..Fri 02:30"
```

- `calendar` : normalise l'expression et calcule ses prochaines échéances.
- `--iterations=3` : affiche les trois prochaines au lieu d'une seule.

```console
  Original form: Mon..Fri 02:30
Normalized form: Mon..Fri *-*-* 02:30:00
    Next elapse: Mon 2026-12-07 02:30:00 UTC
       From now: 2 days left
   Iteration #2: Tue 2026-12-08 02:30:00 UTC
       From now: 3 days left
   Iteration #3: Wed 2026-12-09 02:30:00 UTC
       From now: 4 days left
```

Le 4 décembre 2026 est un vendredi, déjà passé 2 h 30 : la première échéance est bien le
lundi. Termine par `sudo systemctl disable --now lr06-sauve.timer` et supprime les deux
fichiers.

## Idée reçue

« Un timer sans `Persistent=true` rattrape quand même ce qu'il a manqué. » Par défaut,
une échéance passée pendant l'arrêt de la machine est perdue, comme avec cron. Seul
`Persistent=true` garde la date de la dernière exécution et déclenche le rattrapage, et
seulement pour les timers `OnCalendar=`.

## Relances probables

- **Comment lancer la tâche à la main pour tester ?** `systemctl start lr06-sauve.service` :
  le service s'exécute exactement comme sous le timer, avec le même environnement.
- **Comment déclencher dix minutes après le démarrage puis toutes les heures ?**
  `OnBootSec=10min` et `OnUnitActiveSec=1h`, des échéances relatives au lieu d'un calendrier.
- **Comment éviter que toute la flotte s'exécute à minuit pile ?** `RandomizedDelaySec=`,
  avec `FixedRandomDelay=true` si chaque machine doit garder le même décalage d'une fois
  sur l'autre.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.timer.5.html#OPTIONS — systemd.timer(5), « Options » : `OnCalendar=`, `AccuracySec=` à 1 min par défaut, `RandomizedDelaySec=`, `FixedRandomDelay=`, `Persistent=` réservé à `OnCalendar=`, `OnBootSec=` et `OnUnitActiveSec=`.
- #link https://man7.org/linux/man-pages/man7/systemd.time.7.html#CALENDAR_EVENTS — systemd.time(7), « Calendar Events » : syntaxe des expressions et raccourcis `daily`, `weekly`.
- #link https://man7.org/linux/man-pages/man1/systemd-analyze.1.html#DESCRIPTION — systemd-analyze(1) : `calendar` normalise une expression et calcule ses prochaines échéances, `--iterations=`.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#ENVIRONMENT_VARIABLES_IN_SPAWNED_PROCESSES — systemd.exec(5), « Environment Variables in Spawned Processes » : variables posées par systemd, dont `INVOCATION_ID`, `TRIGGER_UNIT` et le `PATH` fixe.
