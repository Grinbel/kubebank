---
id: mem-oom-killer
titre: "Que fait l'OOM killer, et comment choisit-il sa victime ?"
niveau: 2
tags: [memoire, oom, oom-score-adj, sigkill]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux prédire la victime au lieu de subir le hasard. Il attend le
déclenchement, quand la récupération échoue, le critère, la mémoire occupée corrigée par
`oom_score_adj`, le signal, SIGKILL, et la trace laissée dans le journal du noyau. Dire que
l'OOM killer tue « le dernier processus qui a alloué » ou « le plus vieux » est la réponse
qui inquiète.

## Réponse en 30 secondes

Quand une allocation ne trouve plus de page et que la récupération n'en libère pas assez,
le noyau appelle l'OOM killer, out of memory killer. Il calcule pour chaque processus une
note de nocivité : ses pages résidentes, plus ses pages au swap, plus ses tables des pages,
auxquelles il ajoute `oom_score_adj`, de -1000 à +1000, converti en fraction de la mémoire
totale. Il tue le processus de plus forte note avec SIGKILL, et écrit dans le journal du
noyau la contrainte, le tableau des tâches et la victime. Un processus à -1000 n'est jamais
choisi. Ce n'est donc ni le plus récent ni le coupable : c'est le plus gros après correction.

## Comprendre

Dans un clone jetable de la VM de labo, 967 Mio de RAM et aucun swap, deux processus
occupent de la mémoire anonyme : le PID 1186 en tient 400 Mio, le PID 1187 en tient 250. On
monte le `oom_score_adj` du second à 300, puis on lit les notes que publie le noyau.

```console
pid 1187's OOM score adjust value changed from 0 to 300
1186 rss=418244 Kio oom_score_adj=0 oom_score=948
1187 rss=264748 Kio oom_score_adj=300 oom_score=1044
```

Un troisième processus réclame alors 300 Mio. La mémoire manque, et le noyau tue le PID 1187,
le plus petit des deux, parce que sa note est la plus haute.

```console
2026-12-04T09:02:30+00:00 labo kernel: python3 invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=0
[…]
2026-12-04T09:02:30+00:00 labo kernel: oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),cpuset=/,mems_allowed=0,global_oom,task_memcg=/user.slice/user-1000.slice/session-22.scope,task=python3,pid=1187,uid=1000
2026-12-04T09:02:30+00:00 labo kernel: Out of memory: Killed process 1187 (python3) total-vm:270564kB, anon-rss:258828kB, file-rss:36kB, shmem-rss:0kB, UID:1000 pgtables:560kB oom_score_adj:300
```

```diagram
type: sequence
caption: L'OOM killer n'intervient qu'après l'échec de la récupération ; il tue le processus de plus forte note, pas celui qui demande.
actors: [python3 1208, noyau, python3 1187, journal]
steps:
  - python3 1208 -> noyau: défaut de page, il faut un cadre
  - noyau -> noyau: récupération, rien à jeter
  - noyau -> noyau: out_of_memory, note de chaque tâche
  - note noyau: 1187 (1044) devant 1186 (948)
  - noyau => python3 1187: SIGKILL
  - noyau -> journal: écrit « Killed process 1187 »
  - noyau --> python3 1208: cadres libérés, l'allocation reprend
```

Le calcul vient du code du noyau 6.12, fonction `oom_badness`. La note brute est le nombre
de pages résidentes, plus les pages au swap, plus les pages occupées par les tables des
pages. On y ajoute `oom_score_adj` multiplié par un millième de la mémoire totale, RAM et
swap : ici, +300 vaut environ 74 000 pages, soit 290 Mio fictifs. Le PID 1187 pèse donc
64 716 pages réelles plus 74 000, contre 103 154 pour le PID 1186. Un processus à -1000 est
écarté d'office ; dans la VM, `sshd` et `systemd-udevd` sont à -1000.

La valeur affichée dans `/proc/PID/oom_score` est une mise à l'échelle de cette note :
`(1000 + note × 1000 / total) × 2 / 3`. Un processus minuscule affiche donc 666, et le
maximum est 1333, alors que la documentation parle encore d'un intervalle de 0 à 2000. On
compare les valeurs entre elles, on ne les lit pas comme des pourcentages.

Le choix n'a qu'un critère, la mémoire. Le processus qui a demandé la page n'est pas visé
en priorité, ici il a survécu ; l'ancienneté, le propriétaire ou la consommation de CPU
n'entrent pas dans le calcul. La victime reçoit SIGKILL, qu'elle ne peut ni intercepter ni
ignorer, donc aucun nettoyage applicatif n'a lieu.

## Vérifie-le toi-même

Les notes se lisent sans risque dans la VM de référence. Prédis d'abord le `oom_score` d'un
`sleep`, qui n'occupe presque rien. Ce script tourne sous le compte `alice`.

```bash
cat > /srv/lr05/choom.sh <<'EOF'
#!/bin/bash
sleep 600 &
p=$!
echo "pid $p"
cat /proc/$p/oom_score /proc/$p/oom_score_adj
choom -p $p -n 500
cat /proc/$p/oom_score
choom -p $p -n 0
choom -p $p -n -100
echo "rc=$?"
kill $p
EOF
chmod 755 /srv/lr05/choom.sh
sudo -u alice -i /srv/lr05/choom.sh
```

- `choom -p PID -n VALEUR` : écrit `VALEUR` dans `/proc/PID/oom_score_adj` ; sans `-n`,
  affiche la valeur.
- `chmod 755` : rend le script exécutable par tous.
- `sudo -u alice -i` : lance le script sous le compte `alice`, avec son environnement de
  connexion.

```console
pid 6745
666
0
pid 6745's OOM score adjust value changed from 0 to 500
1000
pid 6745's OOM score adjust value changed from 500 to 0
choom: failed to set score adjust value: Permission denied
rc=1
```

Un utilisateur ordinaire peut monter sa propre note et la redescendre jusqu'à la dernière
valeur posée par un processus privilégié, ici 0, mais pas en dessous : il lui faudrait
`CAP_SYS_RESOURCE`. Le meurtre lui-même, qui touche toute la machine, se rejoue dans un
clone jetable. Crée le programme qui garde de la mémoire.

```bash
cat > /tmp/garde.py <<'EOF'
import mmap, sys, time
taille = int(sys.argv[1]) * 2**20
m = mmap.mmap(-1, taille, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
for i in range(0, taille, 4096):
    m[i] = 1
print(f"{sys.argv[1]} Mio touchés, j'attends", flush=True)
time.sleep(600)
EOF
```

- `mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS` : une zone anonyme privée ; sans ces drapeaux,
  Python crée une zone partagée, comptée comme `shmem`.

Lance les deux gardiens, ajuste le second, puis lis les notes.

```bash
python3 /tmp/garde.py 400 > /tmp/a.log 2>&1 & a=$!; python3 /tmp/garde.py 250 > /tmp/b.log 2>&1 & b=$!; sleep 3; choom -p $b -n 300; for p in $a $b; do printf "%s rss=%s Kio oom_score_adj=%s oom_score=%s\n" $p $(ps -o rss= -p $p) $(cat /proc/$p/oom_score_adj) $(cat /proc/$p/oom_score); done; echo "$a $b" > /tmp/ab
```

- `$!` : le PID du dernier processus lancé en arrière-plan.
- `ps -o rss= -p PID` : la seule colonne RSS, sans en-tête.

La sortie est la première de « Comprendre ». Prédis la victime, puis déclenche la pénurie
avec un troisième processus de 300 Mio ; `touche.py` est le programme de [[mem-overcommit]].

```bash
read a b < /tmp/ab; ps -o pid,rss,cmd -p $a,$b; python3 /tmp/touche.py 300; echo "code de sortie : $?"; ps -o pid,rss,cmd -p $a,$b; sudo journalctl -k --since "-1min" --no-pager -o short-iso | grep -E "invoked oom-killer|oom-kill:|Killed process"
```

- `read a b < /tmp/ab` : relit les deux PID notés plus tôt.
- `journalctl -k` : seulement les messages du noyau ; `--since "-1min"` : de la dernière
  minute.
- `--no-pager` : écrit tout sans pager ; `-o short-iso` : horodatage au format ISO.
- `grep -E` : expressions étendues, pour l'alternative `|` entre les trois motifs.

```console
    PID   RSS CMD
   1186 418244 python3 /tmp/garde.py 400
   1187 264748 python3 /tmp/garde.py 250
300 Mio réservés
0 Mio touchés
100 Mio touchés
200 Mio touchés
fini
code de sortie : 0
    PID   RSS CMD
   1186 412428 python3 /tmp/garde.py 400
```

Le demandeur a fini son travail ; le PID 1187 a disparu, et les lignes du journal sont
celles de « Comprendre ».

## Idée reçue

« L'OOM killer tue le processus qui a fait déborder la mémoire. » Il tue celui qui a la plus
forte note, qui est souvent le plus gros consommateur, mais pas forcément le demandeur. Ici,
le processus qui réclamait 300 Mio a terminé normalement, et c'est un voisin qui attendait
sans rien faire qui est mort.

## Relances probables

- **Comment protéger une base de données ?** Avec `OOMScoreAdjust=` dans son unité
  systemd, qui fixe `oom_score_adj` au démarrage. Une valeur de -1000 l'exclut tout à fait,
  au risque de faire tuer tout le reste à sa place.
- **Et dans un conteneur ?** La limite du cgroup déclenche un OOM limité à ce cgroup, avec
  la contrainte `CONSTRAINT_MEMCG`, voir [[mem-oom-cgroup]] et [[dbg-oomkilled-codes-sortie]].
- **Comment lire le dump complet ?** Le tableau des tâches donne `rss`, `swapents` et
  `oom_score_adj` en pages pour chaque candidat ; l'enquête complète est dans
  [[mem-incident-oom]].

## Sources

- #link https://docs.kernel.org/filesystems/proc.html#proc-pid-oom-adj-proc-pid-oom-score-adj-adjust-the-oom-killer-score — The /proc Filesystem, 3.1 : note de nocivité proportionnelle à la mémoire autorisée, `oom_score_adj` de -1000 à +1000 ajouté avant le choix, -1000 exclut la tâche, baisse sous la dernière valeur privilégiée réservée à `CAP_SYS_RESOURCE`.
- #link https://docs.kernel.org/filesystems/proc.html#proc-pid-oom-score-display-current-oom-killer-score — The /proc Filesystem, 3.2 : `oom_score`, la note courante, annoncée de 0 à 2000.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/oom_kill.c?h=linux-6.12.y — Code du noyau 6.12, mm/oom_kill.c, `oom_badness` : pages résidentes plus pages au swap plus tables des pages, plus `oom_score_adj` fois un millième du total.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/fs/proc/base.c?h=linux-6.12.y — Code du noyau 6.12, fs/proc/base.c, `proc_oom_score` : valeur affichée `(1000 + note × 1000 / total) × 2 / 3`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_oom_score_adj.5.html#DESCRIPTION — proc_pid_oom_score_adj(5) : intervalle de -1000 à +1000 et sens de -1000.
- #link https://man7.org/linux/man-pages/man1/choom.1.html#DESCRIPTION — choom(1) : affiche et règle `oom_score_adj` d'un processus.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#OOMScoreAdjust= — systemd.exec(5), `OOMScoreAdjust=` : fixe `oom_score_adj` des processus de l'unité, de -1000 à 1000.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#oom-killer — Concepts overview, « OOM killer » : appelé quand le noyau ne parvient plus à récupérer assez de mémoire, il sacrifie une tâche.
