---
id: proc-orphelin
titre: "Que devient un processus dont le parent meurt ?"
niveau: 2
tags: [processus, orphelin, subreaper, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que l'orphelin continue de tourner, qu'il change de parent et que
son nouveau parent le récoltera. Il attend le mot récupérateur, subreaper en anglais, et
un exemple concret où le nouveau parent n'est pas le PID 1. Croire qu'un processus meurt
avec son parent est l'erreur qui inquiète.

## Réponse en 30 secondes

Un processus dont le parent meurt ne meurt pas avec lui. Le noyau le rattache à un nouveau
parent, et son PPID change aussitôt. Ce nouveau parent est le plus proche ancêtre encore
vivant qui s'est déclaré récupérateur avec `prctl(PR_SET_CHILD_SUBREAPER)`, et à défaut le
PID 1 de son namespace. C'est lui qui recevra SIGCHLD et appellera `wait` à la mort de
l'orphelin, ce qui évite un zombie permanent. Sur une machine systemd, le gestionnaire
utilisateur `systemd --user` est un tel récupérateur pour les processus qu'il a lancés. Le
double fork des anciens démons repose sur ce mécanisme.

## Comprendre

Dans la VM, depuis une session SSH, `bash -c 'sleep 301 &'` crée un `sleep` puis se
termine aussitôt. Le `sleep` a perdu son parent 7595 et continue de tourner.

```console
enfant=7596 parent=7595
    PID    PPID STAT COMMAND
   7596       1 S    sleep
    PID COMMAND
      1 /sbin/init
```

Son PPID est devenu 1, `/sbin/init`, c'est-à-dire systemd. Le noyau a fait ce
rattachement au moment même où le bash 7595 s'est terminé : il a parcouru les ancêtres du
mort à la recherche d'un récupérateur, n'en a trouvé aucun, et a choisi l'init du
namespace. Si le `sleep` meurt ensuite, systemd recevra SIGCHLD et récoltera son statut.

```diagram
type: blocks
caption: L'orphelin remonte vers le plus proche ancêtre récupérateur ; sans lui, il va au PID 1.
nodes:
  - {id: init, label: systemd, sub: "PID 1", at: [1, 1]}
  - {id: sshd, label: session SSH, sub: "sshd, shell 7593", at: [2, 1]}
  - {id: b1, label: bash 7595, sub: "terminé", at: [3, 1], style: muted}
  - {id: s1, label: sleep 7596, sub: "PPID devient 1", at: [4, 1]}
  - {id: user, label: systemd --user, sub: "PID 1058, récupérateur", at: [1, 2], style: accent}
  - {id: b2, label: bash, sub: "terminé", at: [2, 2], style: muted}
  - {id: s2, label: sleep 7842, sub: "PPID devient 1058", at: [3, 2]}
edges:
  - init -> sshd
  - sshd -> b1
  - b1 --> s1: parent mort
  - init -> user
  - user -> b2
  - b2 --> s2: parent mort
```

Le gestionnaire `systemd --user` de l'utilisateur `admin` tourne pourtant dans la VM, avec
le PID 1058. Il n'a pas recueilli le premier `sleep`, parce qu'un récupérateur ne reçoit que
les orphelins de ses propres descendants. La session SSH descend de `sshd`, pas de
`systemd --user`.

La situation change pour un processus lancé par le gestionnaire utilisateur. Avec
`systemd-run --user`, la commande `bash -c 'bash -c "sleep 302 &"; sleep 30'` tourne dans
une unité de `systemd --user`. Le bash intérieur meurt aussitôt, et son `sleep` est rattaché
au PID 1058 : `systemd --user` s'est déclaré récupérateur, et c'est le plus proche ancêtre
vivant qui le soit. Le service suit ainsi tous ses processus, même ceux qui se détachent de
leur parent.

Ce mécanisme sert le double fork des démons classiques. Le programme crée un enfant, qui
appelle `setsid` pour quitter le terminal et ouvrir sa propre session, puis crée à son tour
un petit-enfant avant de se terminer. Le petit-enfant, qui n'est pas chef de session, ne
pourra plus jamais acquérir de terminal ; orphelin, il est rattaché à init et n'a plus de
lien avec le shell qui l'a lancé. La documentation de systemd juge ces étapes inutiles pour
un démon de style moderne, que le gestionnaire lance lui-même dans son propre cgroup.

Le PPID d'un orphelin ne revient jamais à sa valeur d'origine. Un script qui teste
`getppid()` pour savoir si son parent vit encore doit donc comparer avec le PID mémorisé
au démarrage, et non avec 1, puisqu'un récupérateur peut avoir n'importe quel PID.

## Vérifie-le toi-même

Prédis le PPID du `sleep` lancé depuis ta session SSH, puis depuis une unité utilisateur.

```bash
bash -c 'sleep 301 >/dev/null 2>&1 & echo "enfant=$! parent=$$"'
P=$(pgrep -f '^sleep 301$')
ps -o pid,ppid,stat,comm -p $P
ps -o pid,args -p $(ps -o ppid= -p $P)
kill $P
```

- `>/dev/null 2>&1` : détache les sorties du `sleep`, pour que la session ne l'attende pas.
- `pgrep -f '^sleep 301$'` : cherche dans la ligne de commande complète, ancrée au début et
  à la fin, pour ne pas trouver le `bash -c` qui contient aussi ce texte.
- `ps -o ppid= -p $P` : affiche le seul PPID, sans en-tête, pour le réutiliser.

La sortie est celle de la section précédente. Recommence sous le gestionnaire utilisateur.

```bash
systemd-run --user --unit lr01-orphelin bash -c 'bash -c "sleep 302 &"; sleep 30'
sleep 1; P=$(pgrep -f '^sleep 302$')
ps -o pid,ppid,stat,comm -p $P
ps -o pid,ppid,args -p $(ps -o ppid= -p $P)
systemctl --user stop lr01-orphelin
```

- `systemd-run --user` : lance la commande comme service transitoire du gestionnaire
  utilisateur, et non du système.
- `--unit lr01-orphelin` : nomme l'unité, pour l'arrêter ensuite.
- `sleep 1` : laisse à l'unité le temps de démarrer ; sans cette pause, `pgrep` part avant
  que le `sleep 302` existe et ne trouve rien.
- `systemctl --user stop` : arrête l'unité et tous les processus de son cgroup.

```console
Running as unit: lr01-orphelin.service; invocation ID: bfd82e85225c4598ad28af91af63598e
    PID    PPID STAT COMMAND
   7842    1058 S    sleep
    PID    PPID COMMAND
   1058       1 /usr/lib/systemd/systemd --user
```

## Idée reçue

« Quand un processus meurt, ses enfants meurent avec lui. » Le noyau ne tue jamais les
enfants d'un processus terminé ; il les rattache à un nouveau parent. Ce qui tue souvent
les enfants, c'est autre chose : le SIGHUP envoyé à la fermeture d'un terminal, ou systemd
qui arrête tout le cgroup d'un service.

## Relances probables

- **Pourquoi les processus d'une session SSH meurent-ils parfois à la déconnexion, alors ?**
  À cause de SIGHUP, envoyé par le noyau au shell puis relayé à ses tâches, ou de logind ;
  voir [[proc-sighup-nohup]].
- **Et si le parent qui meurt est le PID 1 d'un namespace ?** Le noyau tue alors tous les
  processus de ce namespace avec SIGKILL ; voir [[proc-pid1]].
- **Quel est le lien avec les zombies ?** Le nouveau parent hérite de la charge d'appeler
  `wait` ; un orphelin mort chez un parent qui ne récolte pas reste zombie, voir
  [[proc-zombie]].

## Sources

- #link https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html#DESCRIPTION — PR_SET_CHILD_SUBREAPER(2const) : l'orphelin est rattaché au plus proche ancêtre récupérateur encore vivant, qui reçoit SIGCHLD et peut appeler wait ; l'attribut ne s'hérite pas par fork.
- #link https://man7.org/linux/man-pages/man2/wait.2.html#NOTES — wait(2), NOTES : à la mort du parent, les enfants sont adoptés par init ou par le récupérateur le plus proche.
- #link https://man7.org/linux/man-pages/man7/daemon.7.html#DESCRIPTION — daemon(7) : étapes d'un démon SysV, `fork`, `setsid`, second `fork` pour ne jamais réacquérir de terminal, et ces étapes déclarées inutiles pour un démon de style moderne.
- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html#DESCRIPTION — pid_namespaces(7) : le PID 1 d'un namespace devient le parent des orphelins de ce namespace, et sa mort entraîne un SIGKILL pour tous ses membres.
