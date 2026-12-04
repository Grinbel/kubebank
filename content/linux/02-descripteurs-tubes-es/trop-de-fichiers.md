---
id: fd-trop-de-fichiers
titre: "« Too many open files » : quelle limite, et comment la lever proprement ?"
niveau: 2
tags: [rlimit, ulimit, systemd, emfile]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais quelle limite produit `EMFILE`, où la lire et comment la
changer pour un service, pas seulement dans ton shell. Il attend la différence entre
limite souple et limite dure, le rôle de systemd, et une question en retour : fuite ou vrai
besoin ? Répondre « j'ajoute `ulimit -n 65535` dans `.bashrc` » pour un service géré par
systemd inquiète, parce que ce réglage ne l'atteint jamais.

## Réponse en 30 secondes

L'erreur « Too many open files » est `EMFILE` : le processus a atteint sa limite
`RLIMIT_NOFILE`. Cette limite a une valeur souple, appliquée, et une valeur dure, le
plafond jusqu'où le processus peut monter seul. Sur Debian avec systemd, c'est 1024 en
souple et 524288 en dur par défaut. Je la lis dans `/proc/PID/limits` du processus
fautif. Un service n'hérite pas des réglages d'un shell : soit l'application monte sa
limite souple jusqu'à la dure, ce que systemd préfère, soit je règle `LimitNOFILE=` dans
son unité. Au-dessus, `fs.nr_open` plafonne la limite dure et
`fs.file-max` compte tout le système. Mais avant de relever, je vérifie que le nombre ne
grimpe pas sans fin : une fuite reviendra à n'importe quelle limite.

## Comprendre

Dans la VM de labo, lance un petit programme Python qui ouvre `/dev/null` en boucle, avec
une limite abaissée à 64 par `prlimit`.

```console
61 ouverts, dernier numéro 63 : [Errno 24] Too many open files: '/dev/null'
```

Le programme a obtenu 61 descripteurs, du numéro 3 au numéro 63, puisque 0, 1 et 2
étaient déjà pris. La limite ne compte donc pas des fichiers ouverts : elle vaut un de
plus que le plus grand numéro autorisé, et aucun descripteur ne peut porter le numéro 64.
L'erreur 24 est `EMFILE`, la limite du processus, à ne pas confondre avec `ENFILE`, la
limite du système entier.

```diagram
type: blocks
caption: Quatre plafonds empilés ; EMFILE vient de la limite souple du processus, bien avant les limites du système.
nodes:
  - {id: soft, label: "limite souple", sub: "1024 : EMFILE au-delà", at: [1, 1], style: accent}
  - {id: hard, label: "limite dure", sub: "524288", at: [2, 1]}
  - {id: nr, label: "fs.nr_open", sub: "1073741816", at: [3, 1]}
  - {id: max, label: "fs.file-max", sub: "tout le système : ENFILE", at: [4, 1], style: muted}
  - {id: unit, label: "LimitNOFILE=", sub: "unité systemd", at: [1, 2], style: ext}
  - {id: ul, label: "ulimit -n", sub: "shell et ses enfants", at: [2, 2], style: ext}
groups:
  - {label: "par processus : RLIMIT_NOFILE", from: [1, 1], to: [2, 1]}
edges:
  - soft -> hard: montée possible jusqu'ici
  - hard -> nr: plafond de la limite dure
  - unit -> soft: fixe les deux valeurs
  - ul -> soft
```

Les limites de ressources, appelées rlimits, appartiennent à chaque processus et se
transmettent à ses enfants par `fork()` et `execve()`. La limite souple est celle que le
noyau applique. La limite dure est un plafond : un processus ordinaire peut monter sa
limite souple jusqu'à elle, ou baisser la dure, mais pas la relever. Ton shell a reçu
`1024` et `524288` de systemd, qui les donne par défaut à tout ce qu'il lance avec
`DefaultLimitNOFILE=1024:524288`.

Pourquoi garder 1024 en souple alors que la dure est si haute ? Parce que l'ancien appel
`select()` ne sait pas surveiller un descripteur au-delà de 1023 : un programme qui
l'utilise casserait si on lui donnait des numéros plus grands. systemd recommande donc
aux applications modernes, qui utilisent `poll()` ou `epoll`, de monter elles-mêmes leur
limite souple jusqu'à la dure au démarrage.

Le piège classique tient à l'héritage. Un service n'est pas un enfant de ton shell, mais
de systemd. `ulimit -n` dans un terminal ou `/etc/security/limits.conf`, appliqué aux
sessions de connexion par PAM, ne le touchent donc pas. Pour un service, le levier est
`LimitNOFILE=` dans l'unité, ou dans un fichier de surcharge de l'unité. La valeur
seule fixe les deux limites, souple et dure. La documentation de systemd 257 marque
pourtant cette directive « Do not use » : la limite dure de 524288 suffit presque
toujours, et c'est à l'application de monter sa limite souple. `LimitNOFILE=` reste
donc le recours pour une application qui ne le fait pas.

Au-dessus des processus, deux réglages du noyau existent. `fs.nr_open` est le plafond de
toute limite dure ; dans la VM, il vaut 1073741816, bien plus que le 1048576 que la page
de manuel donne comme valeur du noyau. `fs.file-max` limite le nombre total de
descriptions ouvertes du système, et `/proc/sys/fs/file-nr` en donne le compte actuel :
1088 dans la VM, loin de tout plafond. Atteindre `fs.file-max` est rare aujourd'hui.

Reste la question que le jury attend : faut-il relever ? Un serveur qui tient 20 000
connexions a besoin de 20 000 descripteurs, et relever la limite est légitime. Un service
dont le nombre de descripteurs croît sans jamais redescendre a une fuite, et une limite
plus haute ne fait que retarder la panne, comme le montre [[fd-fuite-prod]].

## Vérifie-le toi-même

Lis les deux limites de ton shell, puis prédis combien de descripteurs le programme
obtiendra avec une limite de 64.

```bash
ulimit -Sn
ulimit -Hn
```

- `ulimit -Sn` : affiche la limite souple du nombre de descripteurs ; `-S` pour souple,
  `-n` pour les descripteurs.
- `ulimit -Hn` : affiche la limite dure ; `-H` pour dure.

```console
1024
524288
```

```bash
prlimit --nofile=64 python3 -c '
import os
fds = []
try:
    while True:
        fds.append(os.open("/dev/null", os.O_RDONLY))
except OSError as e:
    print(len(fds), "ouverts, dernier numéro", fds[-1], ":", e)'
```

- `python3 -c` : exécute le programme Python donné entre apostrophes.
- `prlimit --nofile=64` : lance la commande avec `RLIMIT_NOFILE` à 64, en souple et en
  dur.
- `os.open("/dev/null", os.O_RDONLY)` : ouvre `/dev/null` en lecture et rend un nouveau
  descripteur ; la boucle s'arrête à la première erreur.

La sortie est celle du début de la section. Compare ensuite la limite d'un service
lancé par systemd, sans puis avec `LimitNOFILE=`.

```bash
sudo systemd-run --unit lr02-lim -P -q grep "open files" /proc/self/limits
sudo systemd-run --unit lr02-lim2 -p LimitNOFILE=65536 -P -q grep "open files" /proc/self/limits
```

- `systemd-run --unit lr02-lim` : lance la commande comme service transitoire de ce nom.
- `-P` : relie la sortie du service au terminal et attend sa fin.
- `-q` : n'affiche pas les messages de `systemd-run` lui-même.
- `-p LimitNOFILE=65536` : fixe les limites souple et dure du service.
- `/proc/self/limits` : les limites du processus qui lit le fichier, ici `grep`.

```console
Max open files            1024                 524288               files     
Max open files            65536                65536                files     
```

Le premier service reçoit les valeurs par défaut de systemd, le second celles de son
unité. Termine par les compteurs du système.

```bash
sudo sysctl fs.file-max fs.nr_open
cat /proc/sys/fs/file-nr
```

- `sysctl fs.file-max fs.nr_open` : affiche ces deux réglages du noyau.
- `/proc/sys/fs/file-nr` : descriptions allouées, libres, et maximum.

```console
fs.file-max = 9223372036854775807
fs.nr_open = 1073741816
1088	0	9223372036854775807
```

## Idée reçue

« Il suffit de mettre `ulimit -n` dans `/etc/profile` ou `limits.conf`. » Ces réglages
s'appliquent aux shells et aux sessions de connexion. Un service démarré par systemd ne
passe par aucun des deux et garde 1024 en souple tant que son unité ne dit pas
`LimitNOFILE=`.

## Relances probables

- **Comment lire la limite d'un processus déjà lancé ?** `cat /proc/PID/limits`, ligne
  « Max open files », et `ls /proc/PID/fd | wc -l` pour le nombre ouvert. `prlimit
  --pid PID --nofile=…` change la limite à chaud.
- **Pourquoi pas 1 million partout ?** systemd déconseille de monter la souple par défaut,
  parce que `select()` casse au-delà de 1023 ; chaque application qui n'utilise pas
  `select()` monte la sienne elle-même. Le passage à `epoll` est décrit dans [[fd-epoll]].
- **Quelle différence entre `EMFILE` et `ENFILE` ?** `EMFILE`, la limite du processus ;
  `ENFILE`, la limite du système, `fs.file-max`.

## Sources

- #link https://man7.org/linux/man-pages/man2/getrlimit.2.html#DESCRIPTION — getrlimit(2), `RLIMIT_NOFILE` : un de plus que le plus grand numéro de descripteur autorisé ; les dépassements échouent avec `EMFILE` ; limite souple et dure ; la dure ne peut dépasser `fs.nr_open`.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-system.conf.html#DefaultLimitCPU= — systemd-system.conf(5) : `DefaultLimitNOFILE=` vaut par défaut 1024:524288 pour les processus lancés par les unités.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#LimitCPU= — systemd.exec(5), `LimitNOFILE=` : directive marquée « Do not use », prudence au-delà de 1024 en souple à cause de `select()` ; les applications qui n'utilisent pas `select()` montent leur limite souple elles-mêmes ; une valeur seule fixe les deux limites.
- #link https://man7.org/linux/man-pages/man5/proc_sys_fs.5.html — proc_sys_fs(5) : `file-max` (limite du système, erreur `ENFILE`), `file-nr` (descriptions allouées), `nr_open` (plafond de `RLIMIT_NOFILE`, 1048576 par défaut).
- #link https://man7.org/linux/man-pages/man2/select.2.html#DESCRIPTION — select(2) : ne surveille que des descripteurs inférieurs à `FD_SETSIZE`, 1024.
- #link https://man7.org/linux/man-pages/man1/prlimit.1.html — prlimit(1) : lancer une commande ou modifier un processus avec d'autres limites, `--nofile`, `--pid`.
- #link https://man7.org/linux/man-pages/man5/limits.conf.5.html — limits.conf(5) : le module `pam_limits` applique ces limites aux sessions de connexion des utilisateurs.
