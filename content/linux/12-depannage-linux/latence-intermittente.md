---
id: diag-latence-intermittente
titre: "Ton service a des pics de latence toutes les N minutes : comment les rattaches-tu à une cause ?"
niveau: 4
tags: [latence, psi, timers, sar]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu traites une panne périodique comme une enquête de corrélation : une
période régulière désigne presque toujours une tâche planifiée. Il attend les bons
instruments, avec une résolution assez fine pour voir un pic de trente secondes, et la
prudence d'un senior qui sait qu'une coïncidence n'est pas une cause. Proposer d'ajouter du
CPU sans avoir mesuré la période inquiète.

## Réponse en 30 secondes

Une période régulière est un indice précieux : je mesure d'abord la période exacte, puis je
cherche ce qui tourne à ce rythme. Sur la machine, `systemctl list-timers` et le journal
donnent l'heure de chaque déclenchement de timer ; il faut aussi penser à cron, à logrotate,
aux sauvegardes, au ramasse-miettes de l'application et aux tâches d'une autre équipe. Pour
la ressource touchée, j'utilise PSI, `/proc/pressure/`, qui dit quelle part du temps des
tâches ont attendu le CPU, la mémoire ou les entrées-sorties, avec une moyenne sur dix
secondes. `sar` garde un historique, mais toutes les dix minutes par défaut, ce qui lisse un
pic de trente secondes. Je confirme enfin en déplaçant la tâche suspecte.

## Comprendre

Dans un clone de la VM, un timer `lr12-lot` lance toutes les deux minutes une charge CPU de
trente secondes. Une sonde mesure toutes les dix secondes le temps d'un petit calcul fixe,
qui joue le rôle de la requête d'un client. Au repos, elle prend 155 à 180 ms. À 09:22:25 et
à 09:24:07, elle monte à 250 ou 270 ms, et la pression CPU sur dix secondes passe de presque
0 % à plus de 90 %. Le journal dit que `lr12-lot.service` a démarré à 09:22:14 et à 09:24:01.

```diagram
type: sequence
caption: La sonde ralentit quand la pression CPU monte, juste après chaque démarrage du timer ; la corrélation désigne le suspect.
actors: [lr12-lot.timer, stress-ng, CPU, sonde]
steps:
  - "lr12-lot.timer -> stress-ng: 09:22:14 démarre"
  - "stress-ng -> CPU: 4 workers sur 2 vCPU"
  - "note CPU: some avg10 de 0 à 93 %"
  - "sonde -> CPU: calcul fixe"
  - "CPU --> sonde: 270 ms au lieu de 160 ms"
  - "stress-ng -> stress-ng: 09:22:44 fin"
  - "== deux minutes plus tard, même scène =="
  - "lr12-lot.timer => stress-ng: 09:24:01 démarre"
```

La première étape est d'écrire les heures exactes des pics. Une période de deux, cinq,
quinze ou soixante minutes ressemble à une expression de calendrier. Remarque que le timer,
réglé sur `*:0/2`, a démarré à 09:22:14 puis à 09:24:01, et non pile à l'heure : par défaut,
systemd s'accorde une fenêtre d'une minute, `AccuracySec=1min`, pour grouper les réveils.
Une corrélation à la seconde près ne marche donc pas avec un timer systemd ; il faut comparer
les heures réelles de démarrage, lues dans le journal.

La deuxième étape est de choisir la bonne mesure. PSI, Pressure Stall Information, est
exposé par le noyau dans `/proc/pressure/cpu`, `memory` et `io`. La ligne `some` donne la
part du temps pendant laquelle au moins une tâche était prête mais attendait la ressource,
en moyennes sur 10, 60 et 300 secondes, plus un compteur total en microsecondes. Un pic de
trente secondes se lit bien sur `avg10`, et se noie dans `avg300`. Les cgroups ont aussi leur
propre fichier `cpu.pressure`, pour savoir quel service souffre.

La troisième étape est la résolution de l'historique. `sar` enregistre toutes les dix
minutes sur Debian : une moyenne sur dix minutes ne peut pas montrer un pic de trente
secondes répété toutes les deux minutes, elle le transforme en légère hausse de fond. Pour une
panne intermittente, il faut une collecte plus fine le temps de l'enquête, ou une supervision
à la seconde.

Les suspects classiques sont nombreux : timers systemd et cron, logrotate qui compresse un
gros fichier, sauvegarde ou instantané de disque, ramasse-miettes d'une JVM, compaction des
huge pages transparentes, voisin bruyant sur l'hyperviseur. Chacun laisse une trace
différente : PSI CPU pour un calcul, PSI io pour une sauvegarde, temps volé pour un voisin.
La preuve finale reste l'expérience : déplacer ou suspendre la tâche suspecte et vérifier que
les pics se déplacent avec elle.

## Vérifie-le toi-même

Dans un clone, crée le timer de charge.

```bash
sudo systemd-run --on-calendar='*:0/2' --unit lr12-lot stress-ng --cpu 4 --timeout 30s
```

- `systemd-run --on-calendar='*:0/2'` : timer transitoire, toutes les deux minutes.
- `--unit lr12-lot` : nom du timer et du service.
- `stress-ng --cpu 4` : quatre processus de calcul sur les deux vCPU ; `--timeout 30s` : trente secondes.

Écris le script de sonde : il mesure vingt hachages d'un fichier fixe, puis lit la pression
CPU, toutes les dix secondes.

```bash
sudo install -d -o admin /srv/lr12
cat > /srv/lr12/sonde.sh <<'EOF'
#!/bin/bash
for i in $(seq 1 27); do
  t0=$(date +%s%N)
  for k in $(seq 20); do sha256sum /usr/bin/gdb >/dev/null; done
  t1=$(date +%s%N)
  printf '%s  sonde %4d ms  cpu %s\n' "$(date +%T)" $(( (t1 - t0) / 1000000 )) \
    "$(awk '/^some/{print $2}' /proc/pressure/cpu)"
  sleep 10
done
EOF
chmod 755 /srv/lr12/sonde.sh
```

- `install -d -o admin` : crée `/srv/lr12` et le donne au compte `admin`, sous lequel tu travailles.
- `cat > … <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.
- `date +%s%N` : l'heure en nanosecondes, pour mesurer la durée du calcul.
- `chmod 755` : rend le script exécutable.

Lance-la quatre minutes et demie. Prédis à quelles heures la sonde ralentira.

```bash
/srv/lr12/sonde.sh
```

```console
09:21:14  sonde  156 ms  cpu avg10=1.58
09:21:24  sonde  181 ms  cpu avg10=0.58
[…]
09:22:05  sonde  156 ms  cpu avg10=0.00
09:22:15  sonde  222 ms  cpu avg10=0.54
09:22:25  sonde  270 ms  cpu avg10=62.64
09:22:35  sonde  227 ms  cpu avg10=85.45
09:22:46  sonde  170 ms  cpu avg10=93.21
09:22:56  sonde  175 ms  cpu avg10=34.31
09:23:06  sonde  158 ms  cpu avg10=12.63
[…]
09:23:57  sonde  161 ms  cpu avg10=0.06
09:24:07  sonde  250 ms  cpu avg10=40.11
09:24:17  sonde  257 ms  cpu avg10=77.70
09:24:28  sonde  241 ms  cpu avg10=91.79
09:24:38  sonde  159 ms  cpu avg10=55.75
09:24:48  sonde  168 ms  cpu avg10=20.52
[…]
```

Rapproche ces heures du journal du service et du réglage de précision du timer.

```bash
sudo journalctl -u lr12-lot.service --no-pager -o short --since 09:20 | grep -E "Started|Deactivated"
systemctl show lr12-lot.timer -p AccuracyUSec -p RandomizedDelayUSec
```

- `journalctl -u … --since 09:20` : journal du service depuis cette heure.
- `grep -E "Started|Deactivated"` : ne garde que les démarrages et les fins.
- `--no-pager` : sans pager ; `-o short` : format classique, avec date et machine.
- `systemctl show -p` : affiche les propriétés nommées du timer.

```console
Dec 04 09:22:14 labo systemd[1]: Started lr12-lot.service - [systemd-run] /usr/bin/stress-ng --cpu 4 --timeout 30s.
Dec 04 09:22:44 labo systemd[1]: lr12-lot.service: Deactivated successfully.
Dec 04 09:24:01 labo systemd[1]: Started lr12-lot.service - [systemd-run] /usr/bin/stress-ng --cpu 4 --timeout 30s.
Dec 04 09:24:31 labo systemd[1]: lr12-lot.service: Deactivated successfully.
Dec 04 09:26:00 labo systemd[1]: Started lr12-lot.service - [systemd-run] /usr/bin/stress-ng --cpu 4 --timeout 30s.
AccuracyUSec=1min
RandomizedDelayUSec=0
```

Regarde enfin ce qu'en a retenu l'historique de `sar`, qui a enregistré à 09:40 la
période de 09:30 à 09:40, qui contient plusieurs pics. Prédis la valeur de `ldavg-1`.

```bash
sar -q | tail -4
sudo systemctl stop lr12-lot.timer
```

- `sar -q` : file d'exécution et charge moyenne, lues dans l'historique du jour.
- `systemctl stop lr12-lot.timer` : arrête le timer, plus aucune charge n'est lancée.

```console
09:30:01      runq-sz  plist-sz   ldavg-1   ldavg-5  ldavg-15   blocked
09:40:01            1       130      0.41      0.87      0.71         0
Average:            1       130      0.41      0.87      0.71         0
```

Une seule ligne pour dix minutes, une charge moyenne sous 1 : rien ne laisse deviner des
pics de pression à plus de 90 %. Le clone se supprime entier à la fin.

## Idée reçue

« Les pics arrivent toutes les cinq minutes, c'est forcément notre cron de cinq minutes. »
La période désigne un suspect, elle ne le condamne pas : plusieurs tâches peuvent partager
la même période, et un timer systemd glisse dans sa fenêtre de précision. Seule
l'expérience, déplacer la tâche et voir les pics la suivre, établit la cause.

## Relances probables

- **Comment trouver le service qui souffre, et pas seulement la machine ?** Chaque cgroup a
  son fichier `cpu.pressure`, `memory.pressure` et `io.pressure` ; on compare ceux des
  services pour voir qui attend.
- **Et si la cause est sur l'hyperviseur ?** Le temps volé, la colonne `st` de `vmstat` ou
  `%steal` de `sar`, mesure le temps où la VM voulait tourner sans obtenir de CPU physique,
  voir [[perf-steal]].
- **Comment étaler des tâches qui démarrent toutes à la même minute ?** Avec
  `RandomizedDelaySec=` dans le timer, qui ajoute un délai aléatoire à chaque déclenchement,
  ou en choisissant des minutes différentes pour chaque machine.

## Ce qui distingue une réponse senior

Un senior demande la distribution de la latence, pas sa moyenne : un p99 qui saute toutes
les cinq minutes se voit, une moyenne sur une minute le cache. Il choisit la résolution de
mesure en fonction de la durée du pic, et sait que `sar` à dix minutes, ou une supervision à
la minute, ne verront rien d'un pic de vingt secondes. Il cherche aussi hors de la machine :
une sauvegarde de l'hyperviseur, un voisin bruyant, un job de l'équipe données sur la base
partagée. Enfin, il corrige par la planification, en étalant les tâches avec
`RandomizedDelaySec=` ou en les bornant par des limites de cgroup, plutôt qu'en ajoutant
des machines.

## Sources

- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI, Pressure Interface : lignes `some` et `full`, moyennes sur 10, 60 et 300 secondes, compteur `total` en microsecondes ; fichiers `cpu.pressure`, `memory.pressure` et `io.pressure` par cgroup.
- #link https://man7.org/linux/man-pages/man5/systemd.timer.5.html#OPTIONS — systemd.timer(5), `OnCalendar=`, `AccuracySec=` à 1 minute par défaut et `RandomizedDelaySec=`.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), `list-timers` : timers chargés avec leur dernier et leur prochain déclenchement.
- #link https://man7.org/linux/man-pages/man1/sar.1.html#OPTIONS — sar(1), option `-q` : longueur de la file d'exécution et charge moyenne enregistrées par sadc.
