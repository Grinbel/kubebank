---
id: perf-top
titre: "Que lis-tu dans l'en-tête de top et sur la ligne du processus qui consomme ?"
niveau: 1
tags: [top, cpu, memoire]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire `top` champ par champ, et non seulement trier par %CPU.
Il attend le sens de `us`, `sy`, `wa` et `st`, le fait qu'un %CPU de 190 est normal pour un
programme à plusieurs threads, et la différence entre `free` et `avail`. Conclure « la
machine n'a plus que 400 Mo de libre, il faut de la RAM » sans regarder `avail` inquiète.

## Réponse en 30 secondes

La ligne `%Cpu(s)` découpe le temps de tous les CPU : `us` et `ni` pour le code des
programmes, `sy` pour le noyau, `hi` et `si` pour les interruptions, `id` pour le repos,
`wa` pour un repos pendant lequel une entrée-sortie est en cours, et `st` pour le temps
que l'hyperviseur a donné à d'autres VM. Les lignes mémoire se lisent avec `avail`, ce
qui peut être alloué sans échange, pas avec `free`. Dans la liste, `RES` est la mémoire
physique occupée, `SHR` la partie partageable, et `%CPU` se compte par cœur, donc un
processus à deux threads actifs affiche près de 200.

## Comprendre

Dans un clone du labo à deux vCPU, un `xz -T2` compresse des données aléatoires avec deux
threads. Voici le haut de `top` relevé pendant le calcul.

```console
top - 08:46:32 up 7 min,  1 user,  load average: 0.87, 1.44, 0.83
Tasks: 127 total,   1 running, 126 sleeping,   0 stopped,   0 zombie
%Cpu(s):100.0 us,  0.0 sy,  0.0 ni,  0.0 id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st 
MiB Mem :    967.7 total,    412.4 free,    561.4 used,    125.4 buff/cache     
MiB Swap:      0.0 total,      0.0 free,      0.0 used.    406.2 avail Mem 

    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND
   1063 root      20   0  488720 340048   2172 S 190.9  34.3   0:43.43 xz
```

La ligne `%Cpu(s)` additionne les deux CPU et ramène le total à 100 % : ici tout le temps
part en code utilisateur. Chaque catégorie répond à une question différente, et le
schéma les regroupe par sens.

```diagram
type: blocks
caption: Les huit champs de la ligne %Cpu(s) se partagent 100 % du temps des CPU ; wa est du repos, st du temps qui n'a pas été donné à la VM.
nodes:
  - {id: us, label: "us + ni", sub: code des programmes, at: [1, 1], style: accent}
  - {id: sy, label: sy, sub: code du noyau, at: [2, 1]}
  - {id: irq, label: "hi + si", sub: interruptions, at: [3, 1]}
  - {id: id, label: id, sub: rien à faire, at: [1, 2], style: muted}
  - {id: wa, label: wa, sub: "repos, une E/S en cours", at: [2, 2], style: muted}
  - {id: st, label: st, sub: pris par l'hyperviseur, at: [3, 2], style: ext}
groups:
  - {label: "le CPU travaille", from: [1, 1], to: [3, 1]}
  - {label: "le CPU ne travaille pas pour la VM", from: [1, 2], to: [3, 2]}
```

Le piège le plus fréquent est `wa`. Ce n'est pas du travail : c'est du temps de repos
pendant lequel au moins une tâche attend une entrée-sortie. Un `wa` élevé signale un
disque lent, mais il baisse dès qu'un autre programme occupe le CPU, sans que le disque
aille mieux. `st`, le temps volé, n'apparaît que dans une VM et se traite dans
[[perf-steal]]. `ni` compte le code des processus dont la priorité a été baissée avec
`nice`.

Les lignes mémoire viennent de `/proc/meminfo`. `used` n'est pas « ce qui n'est pas
libre » : top le calcule comme `MemTotal - MemAvailable`, soit ici 967,7 moins 406,2.
C'est pourquoi `free`, `used` et `buff/cache` dépassent ensemble le total. `avail Mem`
estime ce qu'un nouveau programme peut obtenir sans échange, en comptant le cache de
pages que le noyau peut reprendre ; c'est le chiffre qui dit si la mémoire manque.

Dans la liste, `VIRT` est l'espace d'adressage réservé, souvent sans rapport avec la
consommation réelle. `RES` est la mémoire physique effectivement occupée : 340 048 Kio,
presque tout en mémoire anonyme, les tampons de compression de xz. `SHR` est la part de
`RES` partageable avec d'autres processus, bibliothèques et fichiers projetés.

Enfin, `%CPU` vaut 190,9 parce que top compte le temps de toutes les threads du
processus, par rapport à un seul CPU. L'état `S` de la ligne est celui du thread
principal, qui attend ses deux threads de travail. La touche `H`, ou l'option `-H`, montre
chaque thread : deux lignes à 99,9 % en état `R`.

## Vérifie-le toi-même

Lance un compresseur à deux threads dans une unité transitoire. Prédis le %CPU de `xz`
sur deux vCPU.

```bash
sudo systemd-run --unit lr09-xz sh -c "head -c 3G /dev/urandom | xz -T2 -6 > /dev/null"
```

- `systemd-run --unit lr09-xz` : lance la commande dans une unité transitoire nommée.
- `head -c 3G /dev/urandom` : produit 3 Gio d'octets aléatoires, difficiles à compresser.
- `xz -T2` : compresse avec deux threads ; `-6` : niveau de compression par défaut.

```bash
top -b -n 1 | head -9
```

- `-b` : mode lot, une sortie texte sans écran interactif.
- `-n 1` : une seule mesure, puis top s'arrête.

La sortie est celle de la section précédente. Affiche maintenant les threads de `xz`.

```bash
top -b -n 1 -H -p $(pgrep -x xz) | tail -4
```

- `-H` : une ligne par thread au lieu d'une par processus.
- `-p` : limite l'affichage au PID donné.
- `pgrep -x xz` : renvoie le PID du processus nommé exactement `xz`.

```console
    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND
   1064 root      20   0  488720 340048   2172 R  99.9  34.3   0:21.89 xz
   1065 root      20   0  488720 340048   2172 R  99.9  34.3   0:21.78 xz
   1063 root      20   0  488720 340048   2172 S   0.0  34.3   0:00.15 xz
```

Vérifie d'où vient `RES` dans le noyau.

```bash
grep -E "^(VmRSS|RssAnon|RssFile|RssShmem|Threads)" /proc/$(pgrep -x xz)/status
```

- `grep -E` : expressions régulières étendues, pour l'alternative `|` entre parenthèses.

```console
VmRSS:	  340048 kB
RssAnon:	  337876 kB
RssFile:	    2172 kB
RssShmem:	       0 kB
Threads:	3
```

`RES` vaut `VmRSS`, et `SHR` vaut ici `RssFile + RssShmem`. Arrête le calcul avec
`sudo systemctl stop lr09-xz`.

## Idée reçue

« `wa` à 30 %, c'est 30 % du CPU gaspillé à attendre le disque. » `wa` est du temps de
repos : le CPU n'avait rien d'autre à faire pendant qu'une E/S était en cours, et il
reste disponible pour tout programme prêt. Le chiffre ne mesure ni la saturation du
disque ni le nombre de tâches bloquées ; pour cela, regarde la colonne `b` de `vmstat` et
`iostat -x`, détaillés dans [[perf-vmstat]] et [[perf-iostat]].

## Relances probables

- **Pourquoi `%CPU` diffère-t-il entre top et ps ?** top mesure sur l'intervalle entre
  deux rafraîchissements, ps divise le temps CPU total par la durée de vie du processus.
  Un processus qui calcule depuis peu paraît faible dans ps.
- **Comment avoir le %CPU divisé par le nombre de CPU ?** La touche `I` bascule top en mode
  « Solaris », où le pourcentage d'une tâche est divisé par le nombre de CPU.
- **Que veut dire l'état `I` ?** Un thread du noyau inactif, comme un `kworker` au repos.
  Le noyau le met dans l'état `TASK_IDLE`, un sommeil ininterruptible marqué
  `TASK_NOLOAD`, donc il n'entre pas dans le load average malgré son état D technique.

## Sources

- #link https://man7.org/linux/man-pages/man1/top.1.html#2._SUMMARY_Display — top(1), « SUMMARY Display » : sens de us, sy, ni, id, wa, hi, si, st ; used vaut MemTotal - MemAvailable ; avail estime la mémoire disponible sans échange.
- #link https://man7.org/linux/man-pages/man1/top.1.html#3._FIELDS_/_Columns — top(1), « FIELDS / Columns » : %CPU peut dépasser 100 % pour un processus à plusieurs threads hors mode Threads, la touche I bascule en mode Solaris ; définitions de RES, SHR et de l'état S.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1), colonne %cpu : temps CPU consommé divisé par la durée de vie du processus.
- #link https://github.com/torvalds/linux/blob/v6.12/include/linux/sched.h — include/linux/sched.h : TASK_IDLE vaut TASK_UNINTERRUPTIBLE plus TASK_NOLOAD, l'état des threads du noyau inactifs.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : VmRSS est la somme de RssAnon, RssFile et RssShmem.
