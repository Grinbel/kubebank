---
id: proc-etats
titre: "Que veulent dire R, S, D, T et Z dans la colonne STAT de `ps` ?"
niveau: 1
tags: [processus, ps, etats]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te montre une sortie de `ps` et vérifie que tu lis la première lettre comme un état
de l'ordonnanceur, et les suivantes comme des drapeaux. Il attend surtout la différence
entre S et D, parce que D explique les processus qu'on ne peut pas tuer et la charge
élevée d'une machine qui ne calcule rien. Confondre T et Z, ou ignorer ce que veut dire `+`,
fait mauvaise impression.

## Réponse en 30 secondes

R veut dire en cours d'exécution ou prêt à s'exécuter, dans la file de l'ordonnanceur. S
est un sommeil interruptible : le processus attend un événement, une donnée réseau, une
touche, la fin d'un enfant, et un signal le réveille. D est un sommeil ininterruptible,
une attente dans le noyau, typiquement une entrée-sortie disque, que les signaux ne
réveillent pas. T veut dire arrêté par un signal de contrôle de tâches comme SIGSTOP. Z est
un zombie, un processus mort dont le parent n'a pas encore lu le statut. I marque les
threads noyau inactifs. Après la lettre viennent des drapeaux : `s` chef de session, `+`
groupe de premier plan, `l` multithread, `N` et `<` pour la priorité.

## Comprendre

Dans un terminal de la VM, alice lance un `sleep` en arrière-plan qu'elle arrête avec
`kill -STOP`, et une boucle `yes` avec une priorité basse. Voici ce que montre `ps`.

```console
    PID    PPID STAT  NI WCHAN          COMMAND
   7160    7159 Ss     0 do_wait        bash
   7161    7160 T      0 do_signal_stop sleep
   7162    7160 RN    10 -              yes
   7181    7160 R+     0 -              ps
```

Le shell est en `S`, sommeil interruptible : il attend la fin de `ps` dans la fonction du
noyau `do_wait`, que la colonne WCHAN affiche. Le `s` minuscule dit qu'il est chef de
session, le processus qui a ouvert la session de ce terminal. `sleep` est en `T`, arrêté
dans `do_signal_stop` : il ne recevra plus de temps CPU avant un SIGCONT. `yes` est en `R`,
parce qu'il calcule sans arrêt, et `N` signale sa valeur de nice positive, 10. `ps` est en
`R+` : il tourne pendant qu'il lit son propre état, et `+` dit qu'il appartient au groupe de
processus de premier plan du terminal, celui qui reçoit Ctrl+C.

```diagram
type: blocks
caption: Un processus passe de R au sommeil quand il attend, en est réveillé par l'événement, et reste en Z entre sa mort et le wait de son parent.
nodes:
  - {id: s, label: S, sub: "attente interruptible", at: [1, 1]}
  - {id: r, label: R, sub: "exécution ou file", at: [2, 1], style: accent}
  - {id: z, label: Z, sub: "mort, non récolté", at: [3, 1]}
  - {id: fin, label: disparu, sub: "entrée libérée", at: [4, 1], style: muted}
  - {id: d, label: D, sub: "attente noyau, E/S", at: [1, 2]}
  - {id: t, label: T, sub: "arrêté", at: [2, 2]}
edges:
  - r <-> s: attend, réveillé
  - r <-> d: E/S, fin d'E/S
  - r <-> t: SIGSTOP, SIGCONT
  - r -> z: exit
  - z -> fin: wait du parent
```

La différence entre S et D est la plus utile en production. En S, le processus dort dans
une attente que le noyau accepte d'interrompre : si un signal arrive, l'appel système en
cours est abandonné ou relancé, et le signal est traité. En D, le noyau a jugé que
l'interrompre laisserait une structure incohérente, par exemple au milieu d'une lecture de
page sur disque. Le signal est alors mis en attente et
ne sera traité qu'au réveil. C'est pourquoi un processus en D résiste à `kill -9`, et
pourquoi beaucoup de processus en D font monter la charge moyenne, qui les compte avec ceux
en R.

Le reste de la machine se lit de la même façon. Sur la VM au repos, la première lettre de
tous les processus se répartit en 99 S, 77 I et un seul R, le `ps` lui-même. Les 77 `I`
sont des threads noyau, comme les `kworker` et les threads `rcu`, qui attendent du travail
sans rien faire. `polkitd` et `systemd-timesyncd` montrent `Ssl` : chefs de
session et multithreads. `<` marque une priorité élevée, que portent des threads noyau
comme `kworker/R-rcu_gp` en `I<`.

T a un cousin, `t` minuscule, pour un processus arrêté par un débogueur qui le trace. Les
lettres `W` et `X` existent dans le manuel mais ne se voient plus sur un noyau moderne.

## Vérifie-le toi-même

Prédis l'état de `sleep` juste après `kill -STOP`, puis après `kill -CONT`.

```bash
sleep 300 &
nice -n 10 yes > /dev/null &
sleep 0.3; kill -STOP %1
ps -o pid,ppid,stat,ni,wchan:14,comm
```

- `&` : lance la commande en arrière-plan, comme tâche numéro 1 puis 2 du shell.
- `nice -n 10` : lance `yes` avec la valeur de nice 10, donc une priorité plus basse.
- `kill -STOP %1` : envoie SIGSTOP à la tâche 1, le `sleep`.
- `ps -o` : choisit les colonnes ; `stat` donne l'état et ses drapeaux, `ni` la valeur de
  nice, `wchan:14` la fonction du noyau où le processus dort, sur 14 caractères.

La sortie est celle de la section précédente. Relance le `sleep`, puis nettoie.

```bash
kill -CONT %1
ps -o pid,stat,comm
kill %1 %2
```

- `kill -CONT %1` : envoie SIGCONT, qui fait repartir une tâche arrêtée.
- `kill %1 %2` : envoie SIGTERM, le signal par défaut, aux deux tâches.

```console
    PID STAT COMMAND
   7160 Ss   bash
   7161 S    sleep
   7162 RN   yes
   7184 R+   ps
```

`sleep` est revenu en S : il dort de nouveau dans son minuteur. Compte enfin les états de
toute la machine.

```bash
ps -eo stat= | cut -c1 | sort | uniq -c
```

- `-e` : tous les processus du système.
- `-eo` : forme groupée de `-e` et `-o`.
- `-o stat=` : la seule colonne STAT, sans ligne d'en-tête grâce au `=` final.
- `cut -c1` : ne garde que le premier caractère, l'état sans les drapeaux.
- `uniq -c` : compte les lignes identiques consécutives, après le tri.

```console
     77 I
      1 R
     99 S
```

## Idée reçue

« Un processus en D est bloqué ou planté. » D est un état normal et bref pour toute lecture
sur disque ; tu le vois rarement parce qu'il dure quelques millisecondes. Il ne devient un
symptôme que lorsqu'il dure, ce qui désigne alors le périphérique ou le serveur de fichiers
attendu, pas le processus.

## Relances probables

- **Comment savoir ce qu'attend un processus en D ?** Lis `/proc/<pid>/wchan` ou la colonne
  `wchan` de `ps`, puis `/proc/<pid>/stack` en root ; [[proc-kill-ne-tue-pas]] le fait sur
  un disque suspendu.
- **Pourquoi un zombie ne disparaît-il pas avec `kill -9` ?** Il est déjà mort ; seul le
  `wait` de son parent le retire, voir [[proc-zombie]].
- **Que veut dire exactement `+` ?** Le processus appartient au groupe de premier plan de
  son terminal, celui qui reçoit les signaux du clavier ; voir [[proc-ctrl-c-groupes]].

## Sources

- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1), « PROCESS STATE CODES » : D, I, R, S, T, t, W, X, Z, et les drapeaux `<`, `N`, `L`, `s`, `l`, `+`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html#DESCRIPTION — proc_pid_stat(5) : le champ d'état d'un processus et la liste de ses valeurs, dont D « waiting in uninterruptible disk sleep ».
- #link https://man7.org/linux/man-pages/man5/proc_loadavg.5.html#DESCRIPTION — proc_loadavg(5) : la charge moyenne compte les tâches dans la file d'exécution (R) et celles qui attendent une E/S disque (D).
- #link https://man7.org/linux/man-pages/man5/proc_pid_wchan.5.html#DESCRIPTION — proc_pid_wchan(5) : le nom symbolique de l'endroit du noyau où le processus dort.
