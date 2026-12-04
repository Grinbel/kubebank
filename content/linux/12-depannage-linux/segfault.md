---
id: diag-segfault
titre: "Un programme plante en segfault : comment récupères-tu un core dump, et comment le lis-tu ?"
niveau: 3
tags: [segfault, core, gdb, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais d'où vient un segfault, où le noyau le signale et pourquoi il n'y
a souvent aucun fichier core à lire. Il attend la chaîne complète : la limite `ulimit -c`,
`kernel.core_pattern`, systemd-coredump quand il est présent, puis `gdb` et `bt`. Le candidat
qui propose de relancer le programme en boucle « pour voir » sans rien collecter inquiète.

## Réponse en 30 secondes

Un segfault, c'est le noyau qui envoie le signal SIGSEGV à un processus qui a lu ou écrit une
adresse qu'il n'a pas le droit de toucher, souvent un pointeur nul. Le noyau l'écrit dans son
journal, avec l'adresse fautive et la bibliothèque où était le code. Pour avoir un core dump,
il faut que la limite `RLIMIT_CORE` ne soit pas nulle, alors qu'elle vaut 0 par défaut, et regarder
`kernel.core_pattern` : un nom de fichier, ou un tube vers systemd-coredump, lisible alors avec
`coredumpctl`. J'ouvre ensuite le core avec `gdb` et la commande `bt`, qui donne la pile
d'appels au moment du crash. Sans symboles de débogage, les fonctions apparaissent en `??`.

## Comprendre

Dans la VM, une ligne de Python lit l'adresse 0 par `ctypes`. Le shell affiche
« Segmentation fault » et le code de retour 139, c'est-à-dire 128 plus 11, le numéro de
SIGSEGV. Le journal du noyau, lui, donne la fiche du crash :
`python3[12007]: segfault at 0 ip 00007fd750de6a98 … error 4 in libc.so.6`.

```diagram
type: sequence
caption: Le noyau transforme la faute de page en SIGSEGV, puis core_pattern et RLIMIT_CORE décident s'il reste une trace.
actors: [python3, noyau, journal, core_pattern]
steps:
  - "python3 -> noyau: lit l'adresse 0"
  - "note noyau: aucune page à cette adresse"
  - "noyau -> journal: segfault at 0 … error 4"
  - "noyau => python3: SIGSEGV, action par défaut"
  - "noyau -> core_pattern: core, ou tube"
  - "note core_pattern: rien si RLIMIT_CORE vaut 0"
  - "core_pattern -> core_pattern: sinon core.12069 dans le cwd"
```

Chaque champ de la ligne du noyau se lit. `segfault at 0` est l'adresse demandée, ici un
pointeur nul. `ip` est l'adresse de l'instruction fautive, et `in libc.so.6[175a98,…]` dit
dans quel fichier elle se trouve et à quel décalage. `error 4` est le code de faute de page de
x86 : le bit 2 à 1 indique un accès depuis l'espace utilisateur, les bits 0 et 1 à 0 indiquent
une lecture d'une page absente. Le noyau limite ces messages, d'où les lignes
« callbacks suppressed » quand plusieurs programmes plantent à la suite.

Le core dump n'est pas produit par défaut. L'action par défaut de SIGSEGV est bien de
terminer le processus avec un core, mais le noyau ne l'écrit pas si la limite douce
`RLIMIT_CORE` vaut 0, et `ulimit -c` affiche justement 0 dans la VM. systemd applique la même
règle à ses services : `DefaultLimitCORESoft=0`, avec une limite dure illimitée, qu'un service
relève par `LimitCORE=`.

Le fichier `/proc/sys/kernel/core_pattern` décide ensuite où va le core. Il vaut `core` dans
la VM, la valeur du noyau : un fichier `core` dans le répertoire courant du processus,
suffixé par le PID parce que `core_uses_pid` vaut 1. Sur les distributions qui installent
systemd-coredump, il commence par une barre verticale : le noyau envoie le core sur l'entrée
standard de ce programme, qui le range compressé dans `/var/lib/systemd/coredump/`, et
`coredumpctl list` puis `coredumpctl gdb` les retrouvent. Dans ce cas, `RLIMIT_CORE` n'est
plus consultée. La VM n'a pas ce paquet, et `coredumpctl` y est absent.

`gdb` ouvre le core avec le binaire qui l'a produit, et `bt` affiche la pile : le crash est
dans la libc, appelée par le module `_ctypes`, lui-même appelé par l'interpréteur. Les `??`
viennent de l'absence de symboles de débogage : sans eux, `gdb` ne sait nommer que les
fonctions exportées, comme `ffi_call` ou `Py_RunMain`.

## Vérifie-le toi-même

Provoque le crash et lis le code de retour. Prédis sa valeur.

```bash
python3 -c "import ctypes; ctypes.string_at(0)"; echo "code retour : $?"
```

- `python3 -c` : exécute le programme passé en argument.
- `ctypes.string_at(0)` : lit une chaîne C à l'adresse 0, ce qui déréférence un pointeur nul.
- `$?` : code de retour de la dernière commande.

```console
bash: line 1: 12007 Segmentation fault      python3 -c "import ctypes; ctypes.string_at(0)"
code retour : 139
```

Lis la fiche du noyau.

```bash
sudo dmesg | grep python3 | tail -1
```

- `dmesg` : affiche le tampon du journal du noyau ; `grep python3` : garde les lignes de ce programme.

```console
[  837.650013] python3[12007]: segfault at 0 ip 00007fd750de6a98 sp 00007ffc72709128 error 4 in libc.so.6[175a98,7fd750c99000+163000] likely on CPU 0 (core 0, socket 0)
```

Regarde pourquoi aucun core n'a été écrit.

```bash
cat /proc/sys/kernel/core_pattern; ulimit -c; command -v coredumpctl || echo "coredumpctl absent"
```

- `core_pattern` : modèle du nom du core, ou tube vers un programme.
- `ulimit -c` : limite douce de taille du core, en unités de 1 024 octets ; 0 interdit le core.
- `command -v` : affiche le chemin de la commande si elle existe.

```console
core
0
coredumpctl absent
```

Lève la limite pour ce shell seulement, dans un répertoire où tu peux écrire, et relance.
Le noyau écrit le core avec les droits du processus : dans un dossier qui appartient à
root, il n'écrirait rien, et le shell n'afficherait pas « (core dumped) ».

```bash
sudo install -d -o admin /srv/lr12
cd /srv/lr12 && ulimit -c unlimited && python3 -c "import ctypes; ctypes.string_at(0)"; ls -l /srv/lr12/core.*
```

- `install -d -o admin` : crée `/srv/lr12` et le donne au compte `admin`, sous lequel tu travailles.
- `ulimit -c unlimited` : lève la limite du core pour ce shell et ses enfants.
- `ls -l` : liste le fichier produit avec sa taille.

```console
bash: line 1: 12069 Segmentation fault      (core dumped) python3 -c "import ctypes; ctypes.string_at(0)"
-rw------- 1 admin admin 4927488 Dec  4 08:49 /srv/lr12/core.12069
```

Ouvre le core et affiche la pile.

```bash
cd /srv/lr12 && gdb -q -batch -ex bt /usr/bin/python3 core.12069 2>&1 | head -12
```

- `gdb -q` : sans bannière ; `-batch` : exécute puis quitte.
- `-ex bt` : lance la commande `bt`, la pile d'appels du thread fautif.
- `2>&1` : mêle les erreurs à la sortie ; `head -12` : les douze premières lignes.

```console
[New LWP 12069]
[…]
Core was generated by `/usr/bin/python3 -c import\ ctypes\;\ ctypes.string_at\(0\)'.
Program terminated with signal SIGSEGV, Segmentation fault.
#0  0x00007f13f6045a98 in ?? () from /lib/x86_64-linux-gnu/libc.so.6
#0  0x00007f13f6045a98 in ?? () from /lib/x86_64-linux-gnu/libc.so.6
#1  0x00007f13f5bed111 in ?? () from /usr/lib/python3.13/lib-dynload/_ctypes.cpython-313-x86_64-linux-gnu.so
#2  0x00007f13f5bd46ce in ?? () from /lib/x86_64-linux-gnu/libffi.so.8
#3  0x00007f13f5bd397e in ?? () from /lib/x86_64-linux-gnu/libffi.so.8
#4  0x00007f13f5bd41ab in ffi_call () from /lib/x86_64-linux-gnu/libffi.so.8
#5  0x00007f13f5bf54eb in ?? () from /usr/lib/python3.13/lib-dynload/_ctypes.cpython-313-x86_64-linux-gnu.so
```

Vérifie la limite que systemd donne à ses services, puis supprime le core.

```bash
systemctl show -p DefaultLimitCORE -p DefaultLimitCORESoft; rm /srv/lr12/core.12069
```

- `systemctl show -p` : affiche les propriétés nommées du gestionnaire.

```console
DefaultLimitCORE=infinity
DefaultLimitCORESoft=0
```

## Idée reçue

« Un segfault laisse toujours un fichier core quelque part. » Par défaut, la limite douce vaut
0 et rien n'est écrit. Quand `core_pattern` est un tube, le core part dans un programme comme
systemd-coredump, et il ne faut pas chercher de fichier `core` dans le répertoire courant. Il
faut donc lire ces deux réglages avant de conclure qu'il n'y a pas de trace.

## Relances probables

- **Pourquoi 139 comme code de retour ?** Le shell rend 128 plus le numéro du signal qui a tué
  le processus, et SIGSEGV porte le numéro 11.
- **Un core peut-il contenir des secrets ?** Oui : c'est une copie de la mémoire du processus,
  avec ses clés, ses jetons et ses données. C'est pourquoi le fichier est créé en mode 600 et
  qu'un programme setuid n'en produit pas par défaut.
- **Comment avoir les noms de fonctions ?** Il faut installer les symboles de débogage du
  binaire et de ses bibliothèques, de la même version exacte que celle qui a planté. Un core
  ouvert avec un autre binaire donne une pile fausse.

## Sources

- #link https://man7.org/linux/man-pages/man5/core.5.html#DESCRIPTION — core(5) : conditions d'écriture du core (`RLIMIT_CORE`), nom par défaut `core` ou `core.PID`, `core_pattern` en tube vers systemd-coredump, `RLIMIT_CORE` ignorée dans ce cas, pas de core pour un programme setuid.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#core-pattern — Documentation for /proc/sys/kernel/, `core_pattern` : valeur par défaut `core`, et `core_uses_pid` qui ajoute le PID.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/arch/x86/include/asm/trap_pf.h — trap_pf.h du noyau : bits du code d'erreur de faute de page x86, bit 0 protection, bit 1 écriture, bit 2 accès utilisateur.
- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : SIGSEGV, référence mémoire invalide, action par défaut « Core ».
- #link https://manpages.debian.org/trixie/bash/bash.1.en.html#SHELL_GRAMMAR — bash(1), section SHELL GRAMMAR, commandes simples : le code de retour vaut 128+n quand la commande est tuée par le signal n.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#PROCESS_PROPERTIES — systemd.exec(5), `LimitCORE=` : limite de taille du core d'un service.
