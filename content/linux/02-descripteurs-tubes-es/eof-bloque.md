---
id: fd-eof-bloque
titre: "Un pipeline ne se termine jamais : pourquoi ?"
niveau: 3
tags: [tube, eof, arriere-plan, heritage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies un blocage concret à la règle de la fin de fichier : un
lecteur ne reçoit l'EOF qu'une fois fermées toutes les copies de l'extrémité d'écriture,
dans tous les processus. Il attend la méthode pour trouver le coupable avec
`/proc/PID/fd`. Accuser le lecteur, ou proposer un `timeout` sans chercher qui garde le
tube ouvert, inquiète.

## Réponse en 30 secondes

Le lecteur d'un tube reçoit la fin de fichier seulement quand tous les descripteurs de
l'extrémité d'écriture sont fermés, partout. Or tout processus enfant hérite des
descripteurs de son parent. Si une commande du pipeline lance un démon ou un processus en
arrière-plan sans rediriger sa sortie, cet enfant garde une copie de l'extrémité
d'écriture. La commande peut se terminer, le lecteur attend toujours, parce qu'un
écrivain potentiel existe encore. Pour trouver le coupable, je cherche quel processus a
un lien `pipe:[inode]` vers le même tube dans `/proc/PID/fd`. Le remède est de rediriger
la sortie de l'enfant, par exemple vers `/dev/null`, ou de fermer le descripteur avant
`exec`.

## Comprendre

Dans la VM de labo, mesure la durée d'un pipeline dont la première commande lance un
`sleep 8` en arrière-plan, affiche `fini`, et se termine aussitôt.

```console
$ time (bash -c 'sleep 8 & echo fini' | cat)
fini

real	0m8.003s
user	0m0.000s
sys	0m0.003s
```

`fini` s'affiche tout de suite, et `bash -c` se termine. Pourtant le pipeline dure huit
secondes : `cat` ne rend la main qu'à la fin du `sleep`, qui n'écrit pourtant rien.
Relance le pipeline en arrière-plan et regarde les descripteurs des deux processus
pendant l'attente.

```console
$ ls -l /proc/$(pgrep -n -x sleep -u admin)/fd
total 0
lr-x------ 1 admin admin 64 Dec  4 08:58 0 -> /dev/null
l-wx------ 1 admin admin 64 Dec  4 08:58 1 -> 'pipe:[110578]'
lrwx------ 1 admin admin 64 Dec  4 08:58 2 -> /dev/pts/0
$ ls -l /proc/$(pgrep -n -x cat -u admin)/fd
total 0
lr-x------ 1 admin admin 64 Dec  4 08:58 0 -> 'pipe:[110578]'
lrwx------ 1 admin admin 64 Dec  4 08:58 1 -> /dev/pts/0
lrwx------ 1 admin admin 64 Dec  4 08:58 2 -> /dev/pts/0
```

Le descripteur 1 de `sleep` et le descripteur 0 de `cat` visent le même tube, d'inode
110578. `sleep` en tient l'extrémité d'écriture : c'est lui qui empêche la fin de
fichier.

```diagram
type: blocks
caption: bash -c est terminé, mais son enfant sleep a hérité de l'extrémité d'écriture ; cat attend une fin de fichier qui ne vient qu'à la mort de sleep.
nodes:
  - {id: bc, label: "bash -c", sub: "terminé", at: [1, 1], style: muted}
  - {id: sl, label: "sleep 8", sub: "fd 1 hérité", at: [1, 2], style: accent}
  - {id: tube, label: "pipe:[110578]", sub: "tampon du noyau", at: [2, 1]}
  - {id: cat, label: "cat", sub: "fd 0, read() bloqué", at: [3, 1]}
edges:
  - bc --> tube: fd 1 fermé
  - sl => tube: fd 1 encore ouvert
  - tube -> cat: pas d'EOF
```

Le shell a créé le tube puis branché l'extrémité d'écriture sur le descripteur 1 de
`bash -c`. Quand ce bash lance `sleep 8 &`, l'enfant hérite par `fork` de cette sortie
standard, comme de tout le reste. Le manuel de bash ne remplace que l'entrée standard
d'une commande en arrière-plan, par `/dev/null`, quand le contrôle des tâches est
inactif : c'est le `0 -> /dev/null` de la sortie. La sortie, elle, reste le tube.

Côté lecteur, la règle de `pipe(7)` est stricte : `read()` ne renvoie 0, la fin de
fichier, que lorsque tous les descripteurs de l'extrémité d'écriture sont fermés. Le
noyau ne sait pas que `sleep` n'écrira jamais rien ; il voit un écrivain possible et fait
attendre `cat`. Dès la mort de `sleep`, la dernière copie se ferme et `cat` termine.

Le cas réel est plus coûteux qu'un `sleep`. Un script de démarrage lancé par
`ssh hote 'service start'` ou par un pipeline de CI démarre un démon qui garde la sortie
standard : la session ssh ou l'étape de CI reste bloquée jusqu'à l'arrêt du démon. Un
`$(cmd)` qui lance un processus en arrière-plan se bloque de la même façon, puisque la
substitution de commande lit un tube jusqu'à sa fin : dans la VM,
`time (x=$(sleep 3 & echo a); echo $x)` affiche `a` au bout de 3,002 secondes.

Le remède est de ne pas laisser l'enfant hériter du tube. On redirige sa sortie, et son
erreur si elle vise aussi le tube, vers un fichier ou `/dev/null`. Un démon bien écrit
ferme lui-même ses descripteurs 0, 1 et 2 au démarrage, ou laisse systemd gérer ses
sorties. Dans un programme, on ferme les extrémités inutiles après `fork`, et on crée les
tubes avec `O_CLOEXEC`.

## Vérifie-le toi-même

Prédis la durée de chaque pipeline avant de le lancer : la seule différence est la
redirection de la sortie de `sleep`.

```bash
time (bash -c 'sleep 8 & echo fini' | cat)
time (bash -c 'sleep 8 > /dev/null & echo fini' | cat)
```

- `time ( … )` : mesure la durée de tout ce qui est entre parenthèses.
- `bash -c '…'` : lance un nouveau bash qui exécute la chaîne puis se termine.
- `sleep 8 &` : lance `sleep` en arrière-plan, sans attendre sa fin.
- `> /dev/null` : envoie la sortie standard de `sleep` vers `/dev/null` au lieu du tube.

```console
fini

real	0m8.003s
[…]
fini

real	0m0.003s
```

Avec la redirection, `sleep` ne tient plus le tube : `cat` reçoit la fin de fichier dès
que `bash -c` se termine. Pour voir le coupable, lance le pipeline lent en arrière-plan,
puis liste les descripteurs.

```bash
bash -c 'sleep 8 & echo fini' | cat &
sleep 1; ls -l /proc/$(pgrep -n -x sleep -u admin)/fd
ls -l /proc/$(pgrep -n -x cat -u admin)/fd
```

- `pgrep -n` : rend le PID du processus le plus récent ; `-x sleep` : nom exact ;
  `-u admin` : appartenant au compte `admin`.
- `$( … )` : remplace l'expression par la sortie de la commande, ici le PID.
- `ls -l /proc/PID/fd` : liste les descripteurs du processus et leur cible.

La sortie est celle de la section précédente : les deux processus partagent
`pipe:[110578]`. Sur une machine où d'autres utilisateurs travaillent, vérifie que le PID
trouvé est bien le tien.

## Idée reçue

« Le pipeline se termine quand la première commande se termine. » Il se termine quand le
lecteur reçoit la fin de fichier, donc quand plus aucun processus ne tient l'extrémité
d'écriture. Un petit-enfant oublié suffit à tout bloquer, et il n'apparaît nulle part dans
la ligne de commande.

## Relances probables

- **Pourquoi ssh reste-t-il bloqué après le démarrage d'un démon ?** Pour la même raison :
  la sortie de la commande distante est un tube que ssh lit jusqu'à la fin de fichier.
  En préparant ce chapitre, une commande ssh vers la VM qui laissait deux `sleep 600` en
  arrière-plan est restée bloquée jusqu'à son délai ; rediriger leurs sorties l'évite.
- **Comment un programme évite-t-il ce piège ?** En fermant les extrémités inutiles après
  `fork` et en créant ses tubes avec `O_CLOEXEC`, voir [[fd-cloexec]].
- **Et dans l'autre sens, un lecteur qui disparaît ?** L'écrivain reçoit SIGPIPE à sa
  prochaine écriture, voir [[fd-tubes]].

## Sources

- #link https://man7.org/linux/man-pages/man7/pipe.7.html — pipe(7) : `read()` voit la fin de fichier seulement quand tous les descripteurs de l'extrémité d'écriture sont fermés ; une application doit fermer les copies inutiles pour que l'EOF arrive.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#COMMAND_EXECUTION_ENVIRONMENT — bash(1), COMMAND EXECUTION ENVIRONMENT : une commande lancée avec `&` sans contrôle des tâches reçoit `/dev/null` comme entrée standard, et hérite sinon des descripteurs du shell.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#DESCRIPTION — fork(2) : l'enfant hérite de copies de tous les descripteurs du parent.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html — proc_pid_fd(5) : pour un tube, le lien a la forme `pipe:[inode]`.
