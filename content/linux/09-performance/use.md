---
id: perf-use
titre: "Qu'est-ce que la méthode USE, et comment l'appliques-tu à une machine Linux ?"
niveau: 2
tags: [use, methode, saturation, diagnostic]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu as une méthode qui couvre toutes les ressources, plutôt que de
regarder ce que tu connais déjà. Il attend les trois mots, utilisation, saturation,
erreurs, une commande pour chaque case et la raison de l'ordre : erreurs et saturation
d'abord, parce qu'elles se lisent sans ambiguïté. Citer l'acronyme sans savoir le remplir
pour le disque ou le réseau inquiète.

## Réponse en 30 secondes

USE est une méthode de Brendan Gregg : pour chaque ressource, je regarde l'utilisation,
la part du temps où elle travaille, la saturation, le travail qu'elle ne peut pas servir
et qui attend, et les erreurs. Je fais la liste des ressources, CPU, mémoire, disques,
interfaces réseau, puis je remplis le tableau. Pour le CPU, `mpstat` et `vmstat` ; la
saturation, c'est `r` au-dessus du nombre de CPU ou la pression PSI. Pour la mémoire,
`free` et l'échange ou l'OOM. Pour le disque, `iostat -x` et sa file d'attente. Pour le
réseau, `sar -n DEV`, les compteurs d'erreurs et les retransmissions. Une case anormale
désigne la ressource à creuser ; un tableau propre dit que le problème est ailleurs.

## Comprendre

Voici le tableau rempli sur un clone du labo à deux vCPU, pendant qu'un `dd` écrit des
blocs de 4 Kio en contournant le cache. Chaque case porte la commande et la valeur
relevée.

```diagram
type: blocks
caption: Le tableau USE du clone pendant l'écriture ; seule la ligne disque est anormale, avec une saturation visible dans la pression E/S.
nodes:
  - {id: hu, label: utilisation, sub: part du temps occupée, at: [2, 1], style: muted}
  - {id: hs, label: saturation, sub: travail en attente, at: [3, 1], style: muted}
  - {id: he, label: erreurs, sub: événements comptés, at: [4, 1], style: muted}
  - {id: cpu, label: CPU, sub: "2 vCPU", at: [1, 2], style: ext}
  - {id: cu, label: "vmstat 1", sub: "us+sy 12 %", at: [2, 2]}
  - {id: cs, label: "r, pressure/cpu", sub: "r 1, some 2,39 %", at: [3, 2]}
  - {id: ce, label: "dmesg MCE", sub: "0 erreur matérielle", at: [4, 2]}
  - {id: mem, label: mémoire, sub: "967 Mio", at: [1, 3], style: ext}
  - {id: mu, label: "free -m", sub: "available 721", at: [2, 3]}
  - {id: ms, label: "si/so, pressure", sub: "0, some 0 %", at: [3, 3]}
  - {id: me, label: "dmesg OOM", sub: "0 processus tués", at: [4, 3]}
  - {id: dsk, label: disque vda, sub: virtio, at: [1, 4], style: ext}
  - {id: du, label: "iostat -x", sub: "%util 76,4", at: [2, 4]}
  - {id: ds, label: "aqu-sz, pressure/io", sub: "1,07, full 58 %", at: [3, 4], style: accent}
  - {id: de, label: "dmesg I/O error", sub: "0", at: [4, 4]}
  - {id: net, label: réseau enp1s0, sub: "", at: [1, 5], style: ext}
  - {id: nu, label: "sar -n DEV", sub: "0,04 ko/s", at: [2, 5]}
  - {id: ns, label: "nstat", sub: "0 retransmission", at: [3, 5]}
  - {id: ne, label: "ip -s link", sub: "0 erreur", at: [4, 5]}
```

La ligne CPU est propre : 12 % d'utilisation, une seule tâche exécutable pour deux CPU et
une pression de 2,39 %. La mémoire aussi : 721 Mio disponibles, aucun échange, aucun OOM.
Le réseau ne transporte presque rien et ne compte aucune erreur. Reste le disque : 76,4 %
d'utilisation, une file de 1,07 requête et surtout une pression E/S `full` à 58 % : plus
de la moitié du temps, toutes les tâches actives attendaient le disque. La ressource à
creuser est trouvée, et les trois autres sont écartées avec preuve.

L'ordre de lecture n'est pas celui des colonnes. Les erreurs se regardent en premier,
parce qu'un seul compteur non nul, un disque qui renvoie des erreurs d'E/S, explique tout.
La saturation vient ensuite, parce qu'elle se lit sans seuil discutable : une file qui
s'allonge est toujours un coût en latence. L'utilisation vient en dernier, car un
pourcentage se juge selon la ressource : 76 % d'un disque qui sert ses requêtes en
parallèle laisse de la marge, voir [[perf-iostat]].

Le tableau force aussi à regarder les ressources qu'on oublie. La saturation du CPU ne se
lit pas dans le load average, qui mélange calcul et attente disque ; elle se lit dans la
colonne `r` de vmstat ou dans `/proc/pressure/cpu`, voir [[perf-attente-cpu]]. Les
compteurs du réseau demandent une lecture prudente : au labo, `ip -s link` compte 992
paquets `dropped` en réception, alors qu'il n'y a ni charge ni panne. Ce compteur inclut
les paquets reçus mais non traités, par exemple d'un protocole que la machine ne gère pas ;
c'est son évolution qui compte, pas sa valeur absolue.

Une limite enfin : USE trouve les ressources saturées, pas une application qui attend un
verrou ou un service distant. Si le tableau est propre, l'enquête passe à l'application,
avec l'analyse hors CPU de [[perf-on-off-cpu]].

## Vérifie-le toi-même

Lance l'écrivain dans un clone, puis remplis toi-même chaque ligne. Prédis la ligne qui
sera anormale.

```bash
sudo systemd-run --unit lr09-use-dd dd if=/dev/zero of=/srv/lr09/u bs=4k count=3000000 oflag=direct
```

- `systemd-run --unit lr09-use-dd` : lance l'écrivain dans une unité transitoire nommée.
- `bs=4k count=3000000 oflag=direct` : trois millions d'écritures de 4 Kio qui contournent le cache.

```bash
nproc; vmstat 1 2 | tail -1; head -1 /proc/pressure/cpu
```

- `vmstat 1 2 | tail -1` : la deuxième ligne de vmstat, la seule qui mesure l'instant.
- `head -1 /proc/pressure/cpu` : la ligne `some` de la pression CPU.

```console
2
 1  0      0 407332  16716 454368    0    0     0 76888 19542 38477  1 11 52 37  0  0
some avg10=2.39 avg60=1.04 avg300=5.89 total=217127207
```

```bash
free -m | head -2; head -1 /proc/pressure/memory; sudo dmesg | grep -c -i "killed process"
```

- `free -m` : la mémoire en Mio ; `head -2` garde l'en-tête et la ligne `Mem`.
- `grep -c -i` : compte (`-c`) les lignes qui contiennent le motif, sans tenir compte de la casse (`-i`).

```console
               total        used        free      shared  buff/cache   available
Mem:             967         245         397           0         460         721
some avg10=0.00 avg60=0.00 avg300=0.00 total=15
0
```

```bash
iostat -xz 1 2 vda | tail -3; cat /proc/pressure/io
```

- `iostat -xz 1 2 vda` : statistiques étendues du disque `vda`, deux rapports ; seul le second décrit l'instant.

```console
vda        […] 19141.00  76564.00     0.00   0.00    0.05     4.00 […]    1.07  76.40
some avg10=58.19 avg60=20.67 avg300=10.10 total=162899195
full avg10=58.19 avg60=20.64 avg300=9.88 total=154924204
```

```bash
ip -s link show enp1s0; nstat -az TcpRetransSegs TcpExtListenDrops
```

- `ip -s link show enp1s0` : l'interface avec ses compteurs (`-s`) d'octets, de paquets, d'erreurs et de pertes.
- `nstat -az` : compteurs SNMP du noyau, tous (`-a`, depuis le démarrage), y compris ceux à zéro (`-z`).

```console
2: enp1s0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP mode DEFAULT group default qlen 1000
[…]
    RX:  bytes packets errors dropped  missed   mcast
        768391    3367      0     992       0       0
    TX:  bytes packets errors dropped carrier collsns
        378010    1740      0       0       0       0
[…]
TcpRetransSegs                  0                  0.0
TcpExtListenDrops               0                  0.0
```

Pour la case erreurs du CPU, `sudo dmesg | grep -c -i -E "mce|machine check|hardware error"`
renvoie 0 au labo : aucune erreur matérielle signalée. Arrête l'écrivain avec `sudo systemctl stop lr09-use-dd` et efface `/srv/lr09/u`.

## Idée reçue

« Une ressource à 100 % d'utilisation est forcément le goulet. » L'utilisation dit
seulement que la ressource est occupée. Un disque peut afficher 100 % en servant toutes
ses requêtes sans attente, et un CPU à 70 % peut faire attendre des threads s'il est
bridé. La saturation et ses effets sur la latence confirment ou infirment le goulet ;
c'est pourquoi USE les mesure séparément.

## Relances probables

- **Pourquoi pas le load average pour la saturation du CPU ?** Parce que Linux y compte
  aussi les tâches bloquées sur le disque, en état D ; il ne sépare pas les deux
  ressources. `r` dans vmstat ou la pression CPU ne comptent que l'attente du CPU.
- **Quelles autres ressources mettre dans la liste ?** Celles qui s'épuisent sans être
  matérielles : descripteurs de fichiers, PID, quota de cgroup, file d'acceptation d'une
  socket. La file d'attente d'un serveur qui déborde se lit dans `TcpExtListenDrops`,
  voir [[tcp-backlog]].
- **Que faire des erreurs du CPU ou de la mémoire physique ?** Elles viennent du matériel :
  messages de correction d'erreurs dans `dmesg`, ou compteurs du processeur lus avec
  perf quand il les expose.

## Sources

- #link https://www.brendangregg.com/usemethod.html — The USE Method : pour chaque ressource, utilisation, saturation et erreurs ; définitions de chaque terme, conseil de vérifier la saturation pour confirmer un goulet, et erreurs à regarder en premier parce qu'elles s'interprètent vite.
- #link https://www.brendangregg.com/Articles/Netflix_Linux_Perf_Analysis_60s.pdf — « Linux Performance Analysis in 60,000 Milliseconds », Netflix Tech Blog, 2015 : chercher d'abord les erreurs et la saturation, faciles à interpréter, puis l'utilisation.
- #link https://www.brendangregg.com/USEmethod/use-linux.html — USE Method: Linux Performance Checklist : la commande de chaque case pour le CPU, la mémoire, les disques et le réseau ; le load average écarté car il inclut l'état D.
- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI : some et full pour le CPU, la mémoire et les E/S.
- #link https://docs.kernel.org/networking/statistics.html#standard-interface-statistics — statistiques d'interface : rx_dropped compte les paquets reçus mais non traités, par manque de ressources ou protocole non pris en charge.
- #link https://man7.org/linux/man-pages/man8/nstat.8.html#DESCRIPTION — nstat(8) : lecture des compteurs SNMP et réseau du noyau.
