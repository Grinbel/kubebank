---
id: proc-ctrl-c-groupes
titre: "Que fait exactement Ctrl+C, et pourquoi arrête-t-il tout un pipeline ?"
niveau: 2
tags: [signaux, terminal, session, groupe-de-processus]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais qui envoie le signal : ni le shell ni le clavier, mais le
pilote du terminal dans le noyau. Il attend les notions de groupe de processus, de session
et de groupe de premier plan, et la raison pour laquelle tous les membres d'un pipeline
reçoivent SIGINT d'un coup. Croire que le shell tue la commande en cours montre un trou.

## Réponse en 30 secondes

Ctrl+C produit l'octet 0x03, que le terminal transmet au noyau. La discipline de ligne du
terminal, la couche qui traite les caractères tapés, reconnaît ce caractère comme VINTR
quand le mode `isig` est actif, et elle envoie SIGINT à tout le groupe de processus de
premier plan, au lieu de transmettre l'octet. Un pipeline lancé par un shell interactif
forme un seul groupe, donc tous ses membres reçoivent SIGINT en même temps. Les groupes
appartiennent à une session, rattachée à un terminal de contrôle ; le shell dit au
terminal quel groupe est au premier plan, et lui-même ne reçoit rien puisqu'il est dans
son propre groupe.

## Comprendre

Dans un terminal de la VM, alice lance `sleep 100 | cat`. Depuis une autre session, on
regarde les processus attachés à son terminal `pts/0`.

```console
    PID    PPID    PGID     SID   TPGID STAT TT       COMMAND
   8151    8149    8151    8151    8153 Ss   pts/0    bash
   8153    8151    8153    8151    8153 S+   pts/0    sleep
   8154    8151    8153    8151    8153 S+   pts/0    cat
```

Quatre identifiants organisent ces trois processus. Le PGID, identifiant de groupe de
processus, vaut 8151 pour bash et 8153 pour `sleep` et `cat` : le shell a placé les deux
membres du pipeline dans un même groupe, nommé d'après le PID du premier. Le SID,
identifiant de session, vaut 8151 pour tous : la session a été créée par ce bash, qui en
est le chef, d'où le `s` de `Ss`. TPGID, le groupe de premier plan du terminal, vaut 8153 :
c'est le groupe du pipeline, et le `+` de `S+` le rappelle.

```diagram
type: blocks
caption: Le pilote du terminal envoie SIGINT au groupe de premier plan, ici les deux membres du pipeline, et pas au shell.
nodes:
  - {id: clavier, label: Ctrl+C, sub: "octet 0x03", at: [1, 1], style: ext}
  - {id: tty, label: pts/0, sub: "VINTR, TPGID 8153", at: [2, 1], style: accent}
  - {id: sleep, label: sleep 8153, sub: "PGID 8153", at: [3, 1]}
  - {id: cat, label: cat 8154, sub: "PGID 8153", at: [3, 2]}
  - {id: bash, label: bash 8151, sub: "PGID 8151, chef de session", at: [1, 2]}
groups:
  - {label: "groupe de premier plan", from: [3, 1], to: [3, 2]}
edges:
  - clavier -> tty
  - tty => sleep: SIGINT
  - tty => cat: SIGINT
  - bash --> tty: fixe le premier plan
```

Quand alice tape Ctrl+C, le caractère n'arrive jamais à `sleep` ni à `cat`. La discipline
de ligne de `pts/0` voit l'octet 0x03, le compare au caractère `intr` configuré, que
`stty -a` affiche `intr = ^C`, constate que le mode `isig` est actif, et envoie SIGINT au
groupe 8153. `sleep` et `cat` meurent tous deux par l'action par défaut. Bash, qui attendait
dans `wait`, voit ses enfants terminés par le signal 2 et affiche son invite avec `$?` à
130, soit 128 + 2.

Le shell n'a envoyé aucun signal. Son seul rôle a été d'organiser les groupes : avant de
lancer le pipeline, il a créé le groupe avec `setpgid` puis l'a désigné au terminal comme
premier plan avec `tcsetpgrp`. Sous `strace`, un pipeline de la VM laisse les lignes
`setpgid(18286, 18286)` puis `ioctl(255, TIOCSPGRP, [18286])`, et le shell reprend le
premier plan à la fin avec `ioctl(255, TIOCSPGRP, [18278])`, son propre PID. Les tâches
lancées avec `&` restent dans des groupes d'arrière-plan : Ctrl+C ne les touche pas, et si
elles essaient de lire le terminal, elles reçoivent SIGTTIN, qui les arrête.

Cette organisation n'existe qu'avec le contrôle de tâches, actif dans un shell
interactif. Un shell non interactif ne crée pas de groupes : lancé avec
`bash -c 'sleep 3 | cat' &`, son `sleep` et son `cat` restent dans le groupe 18289 du bash
qui les porte. Un script lancé au premier plan forme donc un seul groupe avec tous ses
enfants, et Ctrl+C les atteint tous, script compris.
Ctrl+Z suit le même chemin avec le caractère `susp` et le signal SIGTSTP, et Ctrl+\ avec
`quit` et SIGQUIT.

## Vérifie-le toi-même

Il faut un vrai terminal : ouvre une session `ssh` interactive dans la VM. Prédis le
TPGID et les PGID avant de lancer le pipeline.

```bash
stty -a | grep -o "intr = [^;]*"
sleep 100 | cat
```

- `stty -a` : affiche tous les réglages du terminal, dont les caractères spéciaux.
- `grep -o "intr = [^;]*"` : n'affiche que le réglage du caractère d'interruption.

```console
intr = ^C
```

Depuis une seconde session, pendant que le pipeline tourne, liste les processus du
terminal d'alice.

```bash
ps -t pts/0 -o pid,ppid,pgid,sid,tpgid,stat,tty,comm
```

- `-t pts/0` : sélectionne les processus attachés au terminal `pts/0`.
- `pgid`, `sid`, `tpgid` : le groupe du processus, sa session et le groupe de premier plan
  du terminal.

La sortie est celle de la section précédente. Tape Ctrl+C dans la première session.

```bash
echo "statut=$?"
```

- `$?` : le statut de la dernière commande, ici celui du dernier membre du pipeline.

```console
$ sleep 100 | cat
^C
$ echo "statut=$?"
statut=130
```

## Idée reçue

« Ctrl+C, c'est le shell qui tue la commande en cours. » Le shell ne voit même pas la
touche, puisque c'est le programme au premier plan qui possède le terminal. Le signal vient
du noyau, dans le pilote du terminal, et il vise un groupe entier. C'est pourquoi un
programme qui passe le terminal en mode brut, comme un éditeur, reçoit l'octet 0x03 au lieu
d'un signal.

## Relances probables

- **Pourquoi un processus lancé avec `&` ne meurt-il pas sur Ctrl+C ?** Il est dans un
  groupe d'arrière-plan, que le terminal ne vise pas ; en plus, sans contrôle de tâches,
  bash le lance avec SIGINT ignoré, voir [[proc-exec-et-signaux]].
- **Que se passe-t-il pour ces groupes quand la session SSH se ferme ?** Le noyau envoie
  SIGHUP au chef de session, qui le relaie ; voir [[proc-sighup-nohup]].
- **Comment envoyer un signal à tout un groupe soi-même ?** `kill -TERM -8153`, avec un
  PID négatif, vise le groupe 8153 entier.

## Sources

- #link https://man7.org/linux/man-pages/man3/termios.3.html#DESCRIPTION — termios(3) : VINTR (Ctrl-C) envoie SIGINT, reconnu quand ISIG est actif, et n'est alors pas transmis comme donnée.
- #link https://man7.org/linux/man-pages/man7/credentials.7.html#DESCRIPTION — credentials(7), « Process group ID and session ID » : sessions, groupes, terminal de contrôle, tâche de premier plan, SIGTTIN, et signaux du clavier envoyés aux processus de la tâche de premier plan.
- #link https://man7.org/linux/man-pages/man2/kill.2.html#DESCRIPTION — kill(2) : un PID négatif envoie le signal à tous les processus du groupe correspondant.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1) : colonnes `pgid`, `sid`, `tpgid` (groupe de premier plan du terminal, -1 sans terminal).
- #link https://man7.org/linux/man-pages/man1/bash.1.html#JOB_CONTROL — bash(1), JOB CONTROL : le shell place chaque pipeline dans un groupe de processus et désigne au terminal le groupe de premier plan, qui seul reçoit les signaux du clavier.
