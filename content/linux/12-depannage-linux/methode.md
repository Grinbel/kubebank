---
id: diag-methode
titre: "Une machine « ne va pas bien » : par quoi commences-tu ?"
niveau: 1
tags: [methode, diagnostic, use, journal]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une méthode reproductible plutôt qu'une liste de commandes favorites : préciser
le symptôme, chercher ce qui a changé, lire ce que le noyau et systemd ont déjà écrit, puis
passer les ressources en revue. Il écoute aussi la discipline : une hypothèse à la fois, et
des notes. Le candidat qui redémarre la machine d'emblée, ou qui lance `top` et attend
l'illumination, inquiète.

## Réponse en 30 secondes

Je commence par préciser le symptôme : quoi, depuis quand, pour qui, sur une machine ou sur
toutes. Je demande ce qui a changé. Ensuite je lis ce que la machine a déjà noté : `uptime`
pour la charge et un éventuel redémarrage, le journal du noyau pour l'OOM, les erreurs disque
ou les segfaults, et les services en échec ou qui redémarrent en boucle. Puis je passe chaque
ressource au crible de la méthode USE : utilisation, saturation, erreurs, pour le CPU, la
mémoire, le disque et le réseau. Je teste une seule hypothèse à la fois, et je note chaque
commande avec son heure, pour la post-mortem.

## Comprendre

Dans un clone de la VM, une panne est posée : un service `lr12-gourmand` demande 1,2 Go de
mémoire sur une machine qui en a moins d'un, avec un redémarrage automatique en cas d'échec.
La machine répond, mais quelque chose « ne va pas ». Les premières commandes sont rassurantes
à tort : la charge vaut 1,78, `free` montre 780 Mo disponibles, le disque est à 16 %, et
`systemctl --failed` ne liste aucune unité. Le journal du noyau, lui, contient trois OOM en
une minute, toutes les 22 secondes environ.

```diagram
type: blocks
caption: Préciser, chercher le changement, lire ce qui est déjà écrit, puis seulement mesurer ; la revue aboutit à une seule hypothèse, testée, avant la mitigation.
nodes:
  - {id: sym, label: préciser le symptôme, sub: "quoi, depuis quand, qui", at: [1, 1], style: ext}
  - {id: chg, label: "qu'est-ce qui a changé ?", sub: "paquets, config, déploiement", at: [2, 1]}
  - {id: jrn, label: ce qui est déjà écrit, sub: "journal noyau, services", at: [3, 1], style: accent}
  - {id: use, label: méthode USE, sub: "CPU, mémoire, disque, réseau", at: [3, 2]}
  - {id: hyp, label: une hypothèse, sub: "un test, une note horodatée", at: [2, 2]}
  - {id: fix, label: mitigation puis cause, sub: "vérifier que ça cesse", at: [1, 2], style: muted}
edges:
  - sym -> chg
  - chg -> jrn
  - jrn -> use
  - use -> hyp
  - hyp -> fix
```

Pourquoi lire avant de mesurer ? Parce qu'une mesure est une photo, et que la panne est
souvent intermittente. `free` a été lancé entre deux redémarrages du service, au moment où
la mémoire venait d'être libérée par l'OOM killer. Le journal, lui, est un film : le noyau y
écrit chaque OOM avec le processus tué, et systemd y écrit chaque échec et chaque relance.

Pourquoi `systemctl --failed` ne montre-t-il rien ? Parce que l'unité n'est pas en échec :
elle est en `activating (auto-restart)`, entre deux tentatives, avec `Result: oom-kill`.
Elle n'apparaîtra en échec que le jour où systemd renoncera à la relancer, par exemple si elle
démarre trop souvent dans l'intervalle fixé par `StartLimitIntervalSec=` et
`StartLimitBurst=`. `systemctl status` et la propriété `NRestarts` révèlent la boucle.

La méthode USE, proposée par Brendan Gregg, donne ensuite l'ordre de la revue : pour chaque
ressource, vérifier l'utilisation, la part du temps où elle est occupée, la saturation, le
travail en attente, et les erreurs. Elle évite le piège du candidat qui ne regarde que ce
qu'il connaît. Pour la mémoire, ici, l'utilisation semble normale, mais les erreurs, les OOM
du journal, disent tout.

Reste la discipline. Une hypothèse à la fois : si tu changes deux choses et que la panne
cesse, tu ne sais pas laquelle a agi. La mitigation vient avant la cause, ici arrêter le
service gourmand, puis vérifier que les OOM cessent. Et chaque commande se note avec son
heure : ces notes deviennent la chronologie de la post-mortem.

## Vérifie-le toi-même

Dans un clone, parce qu'un OOM du système entier touche toute la machine, pose la panne.

```bash
sudo systemd-run --unit lr12-gourmand -p Restart=on-failure -p RestartSec=20 stress-ng --vm 1 --vm-bytes 1200M --vm-keep --timeout 600s
```

- `systemd-run --unit lr12-gourmand` : service transitoire, sans limite de mémoire.
- `-p Restart=on-failure` : relance après un échec ; `-p RestartSec=20` : vingt secondes plus tard.
- `stress-ng --vm 1 --vm-bytes 1200M` : un processus qui occupe 1 200 Mo.
- `--vm-keep` : garde la mémoire au lieu de la libérer ; `--timeout 600s` : dix minutes au plus.

Une minute plus tard, fais tes premiers pas comme sur une machine inconnue. Prédis d'abord
ce que montrera chaque commande.

```bash
uptime
sudo journalctl -k -b --since "-6min" --no-pager -o short | grep -E "invoked oom-killer|Out of memory" | cut -c1-150
```

- `uptime` : depuis quand la machine tourne, et sa charge moyenne.
- `journalctl -k -b` : messages du noyau depuis le démarrage ; `--since "-6min"` : les six dernières minutes.
- `grep -E` : garde les lignes de l'OOM killer ; `cut -c1-150` : tronque les lignes longues.
- `--no-pager` : sans pager ; `-o short` : format classique avec date et machine.

```console
 09:57:21 up 36 min,  1 user,  load average: 1.78, 2.81, 2.51
Dec 04 09:56:33 labo kernel: stress-ng-vm invoked oom-killer: gfp_mask=0x140dca(GFP_HIGHUSER_MOVABLE|__GFP_COMP|__GFP_ZERO), order=0, oom_score_adj=10
Dec 04 09:56:33 labo kernel: Out of memory: Killed process 3501 (stress-ng-vm) total-vm:1017320kB, anon-rss:835360kB, file-rss:0kB, shmem-rss:0kB, UID
Dec 04 09:56:55 labo kernel: stress-ng-vm invoked oom-killer: gfp_mask=0x140dca(GFP_HIGHUSER_MOVABLE|__GFP_COMP|__GFP_ZERO), order=0, oom_score_adj=10
Dec 04 09:56:55 labo kernel: Out of memory: Killed process 3516 (stress-ng-vm) total-vm:1017320kB, anon-rss:833392kB, file-rss:20kB, shmem-rss:0kB, UI
Dec 04 09:57:17 labo kernel: stress-ng-vm invoked oom-killer: gfp_mask=0x140dca(GFP_HIGHUSER_MOVABLE|__GFP_COMP|__GFP_ZERO), order=0, oom_score_adj=10
Dec 04 09:57:17 labo kernel: Out of memory: Killed process 3520 (stress-ng-vm) total-vm:1017320kB, anon-rss:831664kB, file-rss:0kB, shmem-rss:0kB, UID
```

Regarde maintenant les services.

```bash
systemctl --failed --no-pager; systemctl status lr12-gourmand --no-pager | head -12
```

- `systemctl --failed` : unités en échec ; `--no-pager` : sans pager.
- `systemctl status` : état détaillé de l'unité ; `head -12` : ses douze premières lignes.

```console
  UNIT LOAD ACTIVE SUB DESCRIPTION

0 loaded units listed.
● lr12-gourmand.service - [systemd-run] /usr/bin/stress-ng --vm 1 --vm-bytes 1200M --vm-keep --timeout 600s
     Loaded: loaded (/run/systemd/transient/lr12-gourmand.service; transient)
  Transient: yes
     Active: activating (auto-restart) (Result: oom-kill) since Fri 2026-12-04 09:57:17 UTC; 12s ago
 Invocation: a45f1cb0759948a2b4ea6a59377c3fac
    Process: 3518 ExecStart=/usr/bin/stress-ng --vm 1 --vm-bytes 1200M --vm-keep --timeout 600s (code=exited, status=0/SUCCESS)
   Main PID: 3518 (code=exited, status=0/SUCCESS)
   Mem peak: 831.1M
        CPU: 338ms
```

Les mesures, prises à cet instant, semblent normales.

```bash
systemctl show lr12-gourmand -p NRestarts -p Result; free -m; df -h /; cat /proc/pressure/memory
```

- `systemctl show -p` : propriétés nommées ; `NRestarts` compte les relances automatiques.
- `free -m` : mémoire en mégaoctets ; `df -h /` : place sur la racine.
- `/proc/pressure/memory` : part du temps passé à attendre la mémoire.

```console
Result=oom-kill
NRestarts=2
               total        used        free      shared  buff/cache   available
Mem:             967         187         821           0          56         780
Swap:              0           0           0
Filesystem      Size  Used Avail Use% Mounted on
/dev/vda1       9.7G  1.4G  7.9G  16% /
some avg10=0.08 avg60=0.10 avg300=0.02 total=150489
full avg10=0.08 avg60=0.10 avg300=0.02 total=142729
```

Mitige, puis vérifie que les OOM cessent pendant une minute.

```bash
sudo systemctl stop lr12-gourmand; sleep 60; sudo journalctl -k -b --since "-1min" --no-pager | grep -c "Out of memory"
```

- `systemctl stop` : arrête le service et annule la relance prévue.
- `grep -c` : compte les lignes trouvées au lieu de les afficher.

```console
0
```

Le clone se supprime entier à la fin.

## Idée reçue

« Si `free`, `top` et `df` sont normaux, la machine va bien. » Ce sont des photos prises à
un instant. Une panne qui revient toutes les vingt secondes passe entre deux photos, alors
que le journal du noyau et celui de systemd l'ont notée à chaque fois. On lit ce qui est
écrit avant de mesurer.

## Relances probables

- **Et si tu n'as que soixante secondes ?** La liste de Netflix et de Brendan Gregg tient en
  dix commandes : `uptime`, `dmesg | tail`, `vmstat 1`, `mpstat -P ALL 1`, `pidstat 1`,
  `iostat -xz 1`, `free -m`, `sar -n DEV 1`, `sar -n TCP,ETCP 1` et `top`.
- **Comment retrouver ce qui a changé ?** Paquets, fichiers de configuration, commandes
  `sudo` et redémarrages laissent des traces, voir [[diag-ce-qui-a-change]].
- **Et si la panne touche le réseau ?** La démarche est la même, couche par couche, voir
  [[dep-methode]].

## Sources

- #link https://www.brendangregg.com/usemethod.html — Brendan Gregg, The USE Method : pour chaque ressource, vérifier l'utilisation, la saturation et les erreurs, tôt dans l'enquête.
- #link https://www.brendangregg.com/Articles/Netflix_Linux_Perf_Analysis_60s.pdf — Brendan Gregg et l'équipe performance de Netflix, « Linux Performance Analysis in 60,000 Milliseconds » : les dix commandes des premières soixante secondes.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#%5BUNIT%5D_SECTION_OPTIONS — systemd.unit(5), `StartLimitIntervalSec=` et `StartLimitBurst=` : au-delà de ce nombre de démarrages dans l'intervalle, l'unité n'est plus relancée.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#FILTERING_OPTIONS — journalctl(1), `-k`, `-b` et `--since` : messages du noyau, démarrage courant, fenêtre de temps.
- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), `Restart=` et `RestartSec=` : relance automatique d'un service et délai avant la relance.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#OPTIONS — systemctl(1), section « Options », `--failed` : liste les unités en état failed, équivalent de `--state=failed` ; les commandes `status` et `show` sont décrites dans la section « Commands » de la même page.
