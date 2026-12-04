---
id: proc-signaux-bases
titre: "Qu'est-ce qu'un signal, et que fait un processus qui en reçoit un ?"
niveau: 2
tags: [signaux, sigterm, sigkill, trap]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend la notion de disposition : un signal ne fait rien par lui-même, c'est le
réglage du destinataire qui décide. Il veut entendre la différence entre SIGTERM et
SIGKILL, et pourquoi SIGKILL et SIGSTOP échappent à tout réglage. Lire les masques de
`/proc/<pid>/status` montre une pratique réelle. Répondre « `kill` tue un processus »
inquiète.

## Réponse en 30 secondes

Un signal est une notification asynchrone que le noyau remet à un processus, identifiée
par un numéro : 15 pour SIGTERM, 9 pour SIGKILL, 1 pour SIGHUP. Chaque processus a, pour
chaque signal, une disposition : l'action par défaut, l'ignorer, ou exécuter un
gestionnaire écrit par le programme. L'action par défaut est l'une de cinq : terminer,
terminer avec un fichier core, arrêter, reprendre ou ignorer. SIGTERM demande poliment de
s'arrêter et peut être intercepté pour finir proprement. SIGKILL et SIGSTOP ne peuvent être
ni interceptés, ni bloqués, ni ignorés : le noyau agit seul. Les champs `SigIgn`, `SigCgt`
et `SigBlk` de `/proc/<pid>/status` montrent ces réglages.

## Comprendre

Le script `/srv/lr01/piege.sh` règle deux dispositions avant de boucler : un gestionnaire
pour SIGTERM, qui affiche un message et continue, et « ignoré » pour SIGHUP.

```text
#!/bin/bash
trap 'echo "TERM reçu, je continue"' TERM
trap '' HUP
while :; do sleep 1; done
```

Lancé en arrière-plan depuis le terminal d'alice, il montre ces masques dans
`/proc/<pid>/status`.

```console
SigBlk:	0000000000010000
SigIgn:	0000000000000005
SigCgt:	0000000000014002
```

Chaque masque est un nombre hexadécimal où le bit de rang n-1 représente le signal n.
`SigCgt`, pour caught, vaut 0x14002 : les bits 1, 14 et 16 sont posés, donc les signaux 2,
SIGINT, 15, SIGTERM, et 17, SIGCHLD, ont un gestionnaire. SIGTERM vient du `trap`. Les deux
autres viennent de bash lui-même : SIGCHLD pour surveiller la fin de ses enfants, SIGINT
pour décider quoi faire d'un Ctrl+C reçu pendant qu'il attend le `sleep`. `SigIgn` vaut
0x5 : les bits 0 et 2 sont posés, donc les signaux 1 et 3, SIGHUP et SIGQUIT, sont ignorés.
SIGHUP vient du `trap ''`, et SIGQUIT de bash, qui l'ignore dans tous les cas. Lancé depuis
un script ou une tâche cron, sans contrôle de tâches, le même programme ignore aussi SIGINT
et `SigIgn` vaut 0x7, selon une règle de bash expliquée dans [[proc-exec-et-signaux]].
`SigBlk` liste les signaux bloqués, c'est-à-dire mis en attente sans être perdus : bash
bloque SIGCHLD pendant certaines opérations.

```diagram
type: blocks
caption: Le noyau consulte la disposition du destinataire, sauf pour SIGKILL et SIGSTOP, qu'il applique lui-même.
nodes:
  - {id: sig, label: signal remis, sub: "kill, noyau, terminal", at: [1, 1], style: ext}
  - {id: disp, label: disposition, sub: "par signal, par processus", at: [2, 1], style: accent}
  - {id: def, label: défaut, sub: "Term, Core, Stop, Cont, Ign", at: [3, 1]}
  - {id: ign, label: ignoré, sub: "SIG_IGN", at: [3, 2]}
  - {id: hand, label: gestionnaire, sub: "code du programme", at: [2, 2]}
  - {id: kill, label: SIGKILL, sub: "SIGSTOP", at: [1, 3]}
  - {id: noyau, label: noyau seul, sub: "tue ou arrête", at: [2, 3]}
edges:
  - sig -> disp
  - disp -> def
  - disp -> ign
  - disp -> hand
  - kill => noyau: sans disposition
```

`kill -TERM` sur ce script n'a pas tué le processus : le gestionnaire a affiché
« TERM reçu, je continue », et `ps` le montre toujours en `S`. C'est le but de SIGTERM :
laisser au programme une chance de fermer ses fichiers, de finir ses requêtes ou de
refuser. L'action par défaut de SIGTERM est de terminer, mais un programme peut la
remplacer.

`kill -KILL` a mis fin au processus sans que le script puisse réagir. Le shell parent
récupère un statut de 137, qui se lit 128 + 9 : terminé par le signal 9. Le noyau n'a pas
consulté de disposition, parce que SIGKILL n'en a pas d'autre que « terminer ». Le prix est
réel : pas de nettoyage, des fichiers temporaires laissés, une transaction coupée net.

La tentative de régler SIGKILL échoue au niveau du noyau. Sous `strace`, `trap 'echo x'
KILL` déclenche un appel `rt_sigaction(SIGKILL, …)` qui renvoie `EINVAL`. Bash, lui,
n'affiche rien et rend le code 0, alors que Python lève `OSError: [Errno 22] Invalid
argument` pour la même demande. L'absence d'erreur dans le shell ne prouve donc pas que le
réglage a pris.

Les actions par défaut dépendent du signal. SIGTERM, SIGINT et SIGHUP terminent. SIGQUIT
et SIGSEGV terminent avec un fichier core. SIGSTOP et SIGTSTP arrêtent, SIGCONT reprend, et
SIGCHLD est ignoré par défaut, ce qui explique qu'un parent qui ne s'en occupe pas ne soit
pas tué à chaque fin d'enfant.

## Vérifie-le toi-même

Lance le script, puis prédis l'effet de SIGTERM, puis de SIGKILL.

```bash
./piege.sh > /srv/lr01/piege.log 2>&1 &
P=$!; sleep 0.5
grep -E '^Sig(Blk|Ign|Cgt)' /proc/$P/status
```

- `> /srv/lr01/piege.log 2>&1` : écrit la sortie et les erreurs du script dans un fichier.
- `grep -E '^Sig(Blk|Ign|Cgt)'` : garde les trois lignes de masques de signaux.

La sortie est celle de la section précédente. Envoie maintenant SIGTERM.

```bash
kill -TERM $P; sleep 1.5
ps -o pid,stat,comm -p $P
cat /srv/lr01/piege.log
```

- `kill -TERM` : envoie SIGTERM, le signal 15.
- `ps -o pid,stat,comm -p $P` : `-o` choisit les colonnes, `-p` sélectionne le PID.

```console
    PID STAT COMMAND
   7962 S    piege.sh
TERM reçu, je continue
```

```bash
kill -KILL $P; wait $P; echo "statut=$?"
kill -l 137
```

- `kill -KILL` : envoie SIGKILL, le signal 9.
- `wait $P` : attend la fin du processus et rend son statut dans `$?`.
- `kill -l 137` : traduit un statut supérieur à 128 en nom de signal.

```console
statut=137
KILL
```

## Idée reçue

« `kill` sert à tuer un processus. » `kill` envoie un signal, n'importe lequel, et SIGTERM
par défaut. L'effet dépend du destinataire : `sshd` relit sa configuration sur
SIGHUP, `dd` affiche sa progression sur SIGUSR1, et un processus qui intercepte SIGTERM peut
continuer à tourner. Seuls SIGKILL et SIGSTOP ont un effet garanti.

## Relances probables

- **Pourquoi ne pas toujours envoyer SIGKILL directement ?** Parce que le programme ne peut
  rien finir : fichiers temporaires, verrous et transactions restent en l'état. On envoie
  SIGTERM, on attend, puis SIGKILL, comme le fait systemd dans [[proc-arret-propre]].
- **Qui reçoit le signal quand le processus a plusieurs threads ?** Un seul thread qui ne
  le bloque pas, choisi par le noyau ; voir [[proc-threads]].
- **Que fait exactement Ctrl+C ?** Le terminal envoie SIGINT à tout le groupe de premier
  plan ; voir [[proc-ctrl-c-groupes]].

## Sources

- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : dispositions (défaut, ignoré, gestionnaire), actions Term, Ign, Core, Stop, Cont, table des signaux standards ; SIGKILL et SIGSTOP ne peuvent être ni interceptés, ni bloqués, ni ignorés.
- #link https://man7.org/linux/man-pages/man2/sigaction.2.html#ERRORS — sigaction(2), ERRORS : EINVAL pour toute tentative de changer l'action de SIGKILL ou SIGSTOP.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : SigBlk, SigIgn et SigCgt, masques hexadécimaux des signaux bloqués, ignorés et interceptés.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SIGNALS — bash(1), SIGNALS : bash ignore SIGQUIT dans tous les cas, et sans contrôle de tâches les commandes lancées en arrière-plan ignorent aussi SIGINT.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), EXIT STATUS : une commande terminée par le signal N rend le statut 128 + N.
- #link https://man7.org/linux/man-pages/man8/sshd.8.html#DESCRIPTION — sshd(8) : sshd relit son fichier de configuration quand il reçoit SIGHUP.
- #link https://man7.org/linux/man-pages/man1/dd.1.html#DESCRIPTION — dd(1) : un signal USR1 fait afficher à dd ses statistiques d'E/S, puis la copie reprend.
