---
id: diag-heure
titre: "L'horloge d'une machine dérive ou fait un saut : quelles conséquences, et comment le vérifies-tu ?"
niveau: 3
tags: [ntp, horloge, timedatectl, journal]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies une horloge fausse à des pannes qui n'ont pas l'air liées :
certificats TLS refusés, jetons expirés, journaux dans le désordre, tâches qui partent à la
mauvaise heure. Il attend la distinction entre horloge réelle et horloge monotone, et les
commandes qui disent si la machine est synchronisée. Ignorer l'heure dans un diagnostic
d'authentification qui échoue « au hasard » inquiète.

## Réponse en 30 secondes

Une horloge fausse casse tout ce qui compare des dates : un certificat paraît pas encore
valide ou déjà expiré, un jeton signé est refusé, Kerberos rejette au-delà de quelques
minutes d'écart, et les journaux de plusieurs machines ne se corrèlent plus. Linux a deux
horloges : l'horloge réelle, `CLOCK_REALTIME`, réglable et sujette aux sauts, et l'horloge
monotone, qui avance toujours depuis le démarrage. Les délais doivent se mesurer avec
l'horloge monotone. Je vérifie avec `timedatectl status`, qui dit si l'horloge est synchronisée, puis avec
le client NTP : `timedatectl timesync-status` pour systemd-timesyncd, `chronyc tracking` pour
chrony.

## Comprendre

Dans un clone de la VM, coupe la synchronisation et recule l'horloge de deux heures avec
`date -s "-2 hours"`. `date` passe de 10:30:08 à 08:30:08, mais `/proc/uptime`, le temps
écoulé depuis le démarrage, passe seulement de 760,19 à 760,20 secondes. Le journal garde les
deux mesures : en horodatage réel, une commande à 08:30:11 suit une commande à 10:30:08 ; en
horodatage monotone, les mêmes lignes se suivent à 760,2 puis 763,4 secondes.

```diagram
type: blocks
caption: date -s déplace l'horloge réelle ; l'horloge monotone, celle des délais, continue sans saut, comme le compteur de /proc/uptime.
nodes:
  - {id: admin, label: "date -s '-2 hours'", sub: "clock_settime", at: [1, 1], style: ext}
  - {id: real, label: CLOCK_REALTIME, sub: "10:30:08 vers 08:30:08", at: [2, 1], style: accent}
  - {id: mono, label: CLOCK_MONOTONIC, sub: "uptime : 760,19 puis 760,20 s", at: [2, 2]}
  - {id: tls, label: "TLS, jetons, OnCalendar=", sub: "comparent des dates", at: [3, 1], style: muted}
  - {id: delais, label: "délais, OnActiveSec=", sub: "mesurent des durées", at: [3, 2], style: muted}
edges:
  - admin => real: saut
  - real -> tls
  - mono -> delais
```

`CLOCK_REALTIME` est l'heure du calendrier. Elle se règle, par un administrateur ou par un
client NTP, et elle subit donc des sauts. `CLOCK_MONOTONIC` compte le temps depuis le
démarrage et ne se règle pas : aucun saut ne l'affecte. Un programme qui mesure un délai avec
l'heure réelle peut donc voir une durée négative, ou attendre deux heures de trop. systemd
fait la même distinction pour ses timers : `OnCalendar=` suit l'heure réelle, `OnActiveSec=`
et `OnBootSec=` suivent l'horloge monotone.

Les effets d'un saut se voient dans le journal. systemd-resolved écrit « Clock change
detected. Flushing caches » et vide son cache DNS, parce que les durées de vie qu'il a
enregistrées n'ont plus de sens. Un tri par heure réelle mélange les événements d'avant et
d'après le saut ; `journalctl -o short-monotonic` garde l'ordre vrai pour un démarrage donné.

La dérive est plus sournoise que le saut. L'oscillateur d'une machine n'est jamais exact :
la VM mesure un écart de fréquence de -28 ppm, soit environ 2,4 secondes par jour sans
correction. systemd-timesyncd compense cet écart par petites corrections quand le décalage
est faible, et fait un saut quand il est grand, comme après notre recul de deux heures. `timedatectl timesync-status`
montre le serveur, le décalage mesuré, ici -2,2 ms, et la fréquence corrigée.

La VM utilise systemd-timesyncd, un client SNTP simple qui interroge les serveurs
`debian.pool.ntp.org`. chrony, l'autre client courant, implémente NTP complet ; il se lit
avec `chronyc tracking` et `chronyc sources`. Dans les deux cas, la ligne utile de `timedatectl status` est
« System clock synchronized ».

## Vérifie-le toi-même

Dans la VM, lis l'état de l'horloge et du client NTP.

```bash
timedatectl status
timedatectl timesync-status
```

- `timedatectl status` : heure locale, heure universelle, horloge matérielle, état de synchronisation.
- `timesync-status` : état de systemd-timesyncd, le client NTP de la VM.

```console
               Local time: Fri 2026-12-04 08:44:28 UTC
           Universal time: Fri 2026-12-04 08:44:28 UTC
                 RTC time: Fri 2026-12-04 08:44:28
                Time zone: UTC (UTC, +0000)
System clock synchronized: yes
              NTP service: active
          RTC in local TZ: no
[…]
Poll interval: 8min 32s (min: 32s; max 34min 8s)
         Leap: normal
      Version: 4
      Stratum: 2
[…]
       Offset: -2.201ms
        Delay: 26.045ms
       Jitter: 3.531ms
 Packet count: 5
    Frequency: -28.076ppm
```

Le reste se fait dans un clone, parce que changer l'heure touche toute la machine. Prédis
ce que deviendra `/proc/uptime` après le saut.

```bash
sudo timedatectl set-ntp false; date; cat /proc/uptime; sudo date -s "-2 hours"; cat /proc/uptime
```

- `timedatectl set-ntp false` : arrête le client NTP, qui sinon corrigerait aussitôt.
- `cat /proc/uptime` : secondes écoulées depuis le démarrage, puis temps d'inactivité cumulé.
- `date -s "-2 hours"` : règle l'horloge réelle deux heures plus tôt.

```console
Fri Dec  4 10:30:08 UTC 2026
760.19 1498.08
Fri Dec  4 08:30:08 UTC 2026
760.20 1498.09
```

Compare les mêmes lignes du journal en horodatage réel puis monotone.

```bash
sudo journalctl -b -o short --no-pager _COMM=sudo | grep COMMAND | grep -B1 -A1 "date -s" | cut -c1-120
sudo journalctl -b -o short-monotonic --no-pager _COMM=sudo | grep COMMAND | grep -B1 -A1 "date -s" | cut -c1-120
```

- `journalctl -b` : démarrage courant ; `_COMM=sudo` : messages émis par `sudo`.
- `-o short` : horodatage réel ; `-o short-monotonic` : secondes depuis le démarrage.
- `grep -B1 -A1` : une ligne avant et une après ; `cut -c1-120` : tronque les lignes.
- `--no-pager` : écrit directement sur la sortie, sans pager.

```console
Dec 04 10:30:07 labo sudo[3202]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/timedatectl set-ntp false
Dec 04 10:30:08 labo sudo[3245]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/date -s '-2 hours'
Dec 04 08:30:11 labo sudo[3262]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/journalctl -b -o short --no-p
```

```console
[  759.933734] labo sudo[3202]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/timedatectl set-ntp false
[  760.201584] labo sudo[3245]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/date -s '-2 hours'
[  763.410986] labo sudo[3262]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/journalctl -b -o short --no-pa
```

Rétablis la synchronisation et regarde le client corriger.

```bash
sudo timedatectl set-ntp true; sleep 8; date; sudo journalctl -u systemd-timesyncd -b --no-pager -o short-monotonic | tail -3
```

- `set-ntp true` : réactive et démarre le client NTP.
- `-u systemd-timesyncd` : journal du client NTP ; `tail -3` : ses trois dernières lignes.

```console
Fri Dec  4 10:30:29 UTC 2026
[  774.086898] labo systemd[1]: Started systemd-timesyncd.service - Network Time Synchronization.
[…]
[  774.112619] labo systemd-timesyncd[3341]: Initial clock synchronization to Fri 2026-12-04 10:30:21.988181 UTC.
```

## Idée reçue

« Quelques minutes d'écart, ce n'est pas grave tant que les journaux restent lisibles. »
Kerberos refuse par défaut au-delà de cinq minutes, un jeton à durée de vie courte devient
invalide, et un certificat tout juste émis paraît « pas encore valide » à une machine en
retard. L'écart d'horloge est une cause d'échec d'authentification à vérifier tôt.

## Relances probables

- **Quelle différence entre timesyncd et chrony ?** systemd-timesyncd n'implémente que SNTP
  et ne fait que régler l'horloge locale ; chrony peut aussi suivre des horloges de
  référence et servir l'heure à d'autres machines comme serveur NTPv4. Il se surveille avec
  `chronyc tracking`.
- **Quels timers systemd sont touchés par un saut ?** Ceux qui suivent l'heure réelle,
  `OnCalendar=` ; les timers monotones comme `OnActiveSec=` ou `OnBootSec=` comptent une
  durée et ne voient pas le saut. Les tâches planifiées sont traitées dans
  [[diag-tache-muette]].
- **Et l'horloge d'une VM ?** La VM lit ici la source `kvm-clock`, une horloge
  paravirtualisée dont l'hyperviseur KVM tient les paramètres dans une zone de mémoire
  partagée avec l'invité. Elle donne une base stable, mais seul le client NTP aligne
  l'horloge sur l'heure réelle.

## Sources

- #link https://man7.org/linux/man-pages/man2/clock_gettime.2.html#DESCRIPTION — clock_gettime(2) : `CLOCK_REALTIME` réglable et sujette aux sauts, `CLOCK_MONOTONIC` non réglable, insensible aux sauts, depuis le démarrage sous Linux.
- #link https://man7.org/linux/man-pages/man1/timedatectl.1.html#COMMANDS — timedatectl(1), `status`, `set-ntp` et `timesync-status`.
- #link https://man7.org/linux/man-pages/man8/systemd-timesyncd.service.8.html#DESCRIPTION — systemd-timesyncd(8) : SNTP seulement ; saut d'horloge pour un grand décalage, ajustement lent pour un petit.
- #link https://manpages.debian.org/trixie/chrony/chronyd.8.en.html#DESCRIPTION — chronyd(8) de Debian : synchronisation sur des serveurs NTP et des horloges de référence, fonctionnement possible comme serveur NTPv4.
- #link https://manpages.debian.org/trixie/krb5-doc/krb5.conf.5.en.html#clockskew — krb5.conf(5), `clockskew` : écart d'horloge toléré par Kerberos, 300 secondes par défaut.
- #link https://man7.org/linux/man-pages/man5/systemd.timer.5.html#OPTIONS — systemd.timer(5) : `OnCalendar=` suit l'heure réelle, `OnActiveSec=` et `OnBootSec=` sont des timers monotones.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#OUTPUT_OPTIONS — journalctl(1), `-o short-monotonic` : horodatage monotone au lieu de l'heure réelle.
- #link https://docs.kernel.org/virt/kvm/x86/msr.html — KVM-specific MSRs, `MSR_KVM_SYSTEM_TIME_NEW` : l'invité indique une zone de sa mémoire où l'hôte publie les paramètres de l'horloge paravirtualisée kvmclock.
- #link https://man7.org/linux/man-pages/man5/proc_uptime.5.html#DESCRIPTION — proc_uptime(5) : secondes depuis le démarrage, puis temps passé inactif.
