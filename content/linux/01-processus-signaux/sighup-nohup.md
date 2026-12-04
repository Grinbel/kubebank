---
id: proc-sighup-nohup
titre: "Pourquoi un processus meurt-il quand tu fermes ta session SSH, et que changent nohup, setsid et tmux ?"
niveau: 2
tags: [signaux, sighup, session, logind]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut la chaîne exacte : le terminal disparaît, le noyau prévient le chef de
session par SIGHUP, et le shell relaie le signal à ses tâches. Il attend que tu saches ce
que chaque outil change : `nohup` ignore le signal, `setsid` sort de la session, `tmux`
garde un terminal vivant. Mentionner logind et `KillUserProcesses=` montre que tu connais
les systèmes récents.

## Réponse en 30 secondes

Quand la connexion SSH se ferme, le pseudo-terminal perd son côté maître. Le noyau envoie
alors SIGHUP au processus de contrôle, le shell chef de session. Un bash interactif qui
reçoit SIGHUP le renvoie à toutes ses tâches avant de mourir, et l'action par défaut de
SIGHUP est de terminer. `nohup` lance la commande avec SIGHUP ignoré, une disposition qui
survit à `execve`. `setsid` place la commande dans une nouvelle session sans terminal, que
ce SIGHUP ne concerne pas. `tmux` ou `screen` gardent un serveur qui possède son propre
terminal et ne voit pas la déconnexion. Enfin, systemd-logind peut tuer tout le scope de la
session si `KillUserProcesses=yes` ; Debian le livre à `no`.

## Comprendre

Dans un terminal de la VM, alice lance trois `sleep` en arrière-plan : un simple, un
sous `nohup` et un sous `setsid`. Puis on tue brutalement le processus qui tient le côté
maître du pseudo-terminal, comme le ferait une coupure réseau qui termine `sshd`.

```console
$ ps -o pid,pgid,sid,tty,stat,comm
    PID    PGID     SID TT       STAT COMMAND
   8376    8376    8376 pts/1    Ss   bash
   8377    8377    8376 pts/1    S    sleep
   8378    8378    8376 pts/1    S    sleep
   8384    8384    8376 pts/1    R+   ps
```

Le `sleep 613` lancé par `setsid` n'apparaît pas : il n'appartient plus à cette session ni à
ce terminal. Après la fermeture, il ne reste que deux des trois.

```console
    PID    PPID     SID TT       STAT COMMAND
   8378       1    8376 ?        S    sleep 612
   8380       1    8380 ?        Ss   sleep 613
8378 SigIgn:	0000000000000001
8380 SigIgn:	0000000000000000
```

Le `sleep 611` simple est mort. Le `sleep 612` lancé par `nohup` a survécu parce que son
masque `SigIgn` vaut 0x1 : le signal 1, SIGHUP, est ignoré. Le `sleep 613` a survécu sans
rien ignorer, parce qu'il vit dans sa propre session 8380, sans terminal de contrôle.

Pour savoir qui a envoyé quoi, on refait l'expérience en traçant le shell avec `strace`.

```diagram
type: sequence
caption: Le noyau prévient le shell chef de session ; c'est le shell qui relaie SIGHUP au groupe de chaque tâche, puis meurt de ce même signal.
actors: [pseudo-terminal, noyau, bash 8522, tâche 8523]
steps:
  - pseudo-terminal -> noyau: côté maître fermé
  - noyau => bash 8522: SIGHUP, si_code=SI_KERNEL
  - bash 8522 -> tâche 8523: kill(-8523, SIGHUP)
  - note tâche 8523: action par défaut, terminé
  - bash 8522 -> bash 8522: kill(8522, SIGHUP), meurt
```

Le premier SIGHUP porte `si_code=SI_KERNEL` : il vient du noyau, qui prévient le processus
de contrôle de la disparition du terminal. Bash appelle ensuite `kill(-8523, SIGHUP)`, avec
un PID négatif qui vise tout le groupe de la tâche. C'est le comportement décrit dans son
manuel : un shell interactif renvoie SIGHUP à toutes ses tâches, en cours ou arrêtées,
avant de sortir. Enfin, bash rétablit l'action par défaut et se renvoie le signal pour
mourir avec le bon statut.

Chaque parade coupe un maillon de cette chaîne. `disown -h` retire la tâche de la liste du
shell, qui ne la prévient plus. `nohup` règle SIGHUP sur « ignoré » puis appelle `execve` ;
or une disposition « ignoré » est conservée par `execve`, d'où le masque à 1. `setsid` crée
une session ; s'il est lui-même chef de groupe, comme une tâche lancée avec `&`, il doit
d'abord créer un enfant, ce qui explique que bash ait vu `setsid sleep 613` se terminer
aussitôt et que le `sleep` porte le PID 8380 et non 8379. `tmux` lance un serveur détaché
qui garde ses propres pseudo-terminaux ; ta session SSH n'est qu'un client.

Systemd ajoute une seconde menace. Chaque connexion SSH est placée par logind dans un
scope, `session-N.scope`. Avec `KillUserProcesses=yes`, la déconnexion termine tout ce
scope, `nohup`, `setsid` et même `tmux` compris, et seul `systemd-run --user` avec le maintien de
session activé, `loginctl enable-linger`, en protège. La page de manuel de systemd 257
annonce `yes` par défaut, mais Debian compile logind avec `no` : la VM répond `false`.

## Vérifie-le toi-même

Dans une session SSH interactive de la VM, prédis lesquels des trois `sleep` survivront
à la déconnexion.

```bash
sleep 611 &
nohup sleep 612 > /dev/null 2>&1 &
setsid sleep 613 &
```

- `nohup` : lance la commande avec SIGHUP ignoré ; `> /dev/null 2>&1` évite qu'il crée
  un fichier `nohup.out`.
- `setsid` : lance la commande dans une nouvelle session, sans terminal de contrôle.

Coupe la connexion sans taper `exit` : ferme la fenêtre du terminal, ce qui termine le
client ssh comme une coupure réseau. Un `exit` propre ne prévient pas les tâches, parce que
bash ne relaie SIGHUP que s'il le reçoit lui-même, ou à la sortie d'un shell de connexion
réglé avec `shopt -s huponexit` ; dans la VM, le `sleep 611` survit alors lui aussi.
Reconnecte-toi, puis cherche les survivants et lis leurs masques.

```bash
ps -o pid,ppid,sid,tty,stat,args -C sleep | grep -E 'PID|61[1-3]$'
for p in $(pgrep -f "^sleep 61[1-3]$"); do echo "$p $(grep SigIgn /proc/$p/status)"; done
```

- `-C sleep` : sélectionne les processus dont le nom de commande est `sleep`.
- `-o pid,ppid,sid,tty,stat,args` : choisit les colonnes, dont la session et le terminal.
- `grep -E 'PID|61[1-3]$'` : garde l'en-tête et les trois `sleep` de l'expérience.
- `pgrep -f` : cherche le motif dans la ligne de commande complète.

La sortie est celle de la section précédente. Lis enfin le réglage de logind.

```bash
busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager KillUserProcesses
```

- `busctl get-property` : lit une propriété d'un objet D-Bus, ici le gestionnaire de
  logind, qui expose la valeur réellement appliquée.

```console
b false
```

`b` désigne un booléen. Le fichier `/etc/systemd/logind.conf` ne contient qu'une ligne en
commentaire, `#KillUserProcesses=no`, qui rappelle la valeur compilée.

## Idée reçue

« `nohup` détache le processus de la session. » `nohup` ne change ni la session, ni le
groupe, ni le terminal : il ignore SIGHUP et redirige les sorties si elles visent un
terminal. Le processus reste dans le scope de la session, et logind le tuera si
`KillUserProcesses=yes`.

## Relances probables

- **Pourquoi la disposition de `nohup` survit-elle à `execve` ?** Parce que `execve`
  remet au défaut les gestionnaires, mais garde les signaux ignorés ; voir
  [[proc-exec-et-signaux]].
- **Que deviennent les survivants, côté parent ?** Leur shell est mort, donc ils sont
  rattachés au PID 1, d'où le PPID à 1 ; voir [[proc-orphelin]].
- **Comment lancer proprement un traitement long sur un serveur ?** Comme service
  transitoire avec `systemd-run`, qui lui donne un cgroup, un journal et un arrêt
  contrôlé, plutôt que `nohup` ; voir [[proc-arret-propre]].

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#SIGNALS — bash(1), SIGNALS : le shell sort sur SIGHUP, et un shell interactif renvoie d'abord SIGHUP à toutes ses tâches ; `disown -h` empêche cet envoi.
- #link https://man7.org/linux/man-pages/man3/exit.3.html#DESCRIPTION — exit(3) : la mort d'un chef de session qui possède un terminal de contrôle envoie SIGHUP au groupe de premier plan et libère le terminal.
- #link https://man7.org/linux/man-pages/man1/nohup.1.html#DESCRIPTION — nohup(1) : lance la commande en ignorant SIGHUP et redirige les sorties qui visent un terminal.
- #link https://man7.org/linux/man-pages/man1/setsid.1.html#DESCRIPTION — setsid(1) : la commande appelle fork si elle est déjà chef de groupe de processus.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : les dispositions ignorées sont conservées, les gestionnaires remis au défaut.
- #link https://www.freedesktop.org/software/systemd/man/257/logind.conf.html#KillUserProcesses= — logind.conf(5), v257, `KillUserProcesses=` : la déconnexion termine le scope de la session, ce qui casse aussi screen et tmux ; « yes » par défaut dans la version amont ; le maintien de session (linger) permet de garder des processus sous user@.service.
