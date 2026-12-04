---
id: fd-qui-tient
titre: "Qui tient ce fichier, ce port ou ce point de montage ?"
niveau: 3
tags: [lsof, fuser, umount, proc]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais répondre à « target is busy » ou à un port occupé sans
redémarrer la machine. Il attend les outils, `fuser`, `lsof`, `ss -p`, et surtout ce
qu'ils lisent : `/proc/PID/fd`, `/proc/PID/cwd`. Il veut aussi que tu saches qu'un
répertoire courant suffit à bloquer un démontage. Proposer `umount -f` ou `umount -l`
d'emblée, sans chercher qui tient le montage, inquiète.

## Réponse en 30 secondes

Un fichier, un port ou un système de fichiers est « tenu » tant qu'un processus a quelque
chose dessus : un descripteur ouvert, son répertoire courant, son répertoire racine, ou un
fichier projeté en mémoire. Pour un montage, `fuser -vm point` liste ces processus avec
le type d'accès, et `lsof point` donne le détail, descripteur par descripteur. Pour un
port, `ss -ltnp` montre le processus et le numéro de descripteur. Tous lisent `/proc`.
Je décide ensuite : arrêter proprement le processus, ou le faire sortir du répertoire.
`umount -l` détache le montage mais ne libère rien tant que les processus restent.

## Comprendre

Dans la VM de labo, monte un petit système de fichiers en mémoire sous `/srv/lr02/mnt`.
Un premier `sleep` y a son répertoire courant, un second y écrit sa sortie standard dans
`journal`. Essaie de démonter.

```console
$ sudo umount /srv/lr02/mnt
umount: /srv/lr02/mnt: target is busy.
```

Le noyau refuse avec `EBUSY`, et `umount` sort avec le code 32. Personne n'a ouvert le
point de montage lui-même ; c'est ce qui se trouve dessous qui est utilisé. Demande à
`fuser` qui l'utilise, et comment.

```console
$ sudo fuser -vm /srv/lr02/mnt
                     USER        PID ACCESS COMMAND
/srv/lr02/mnt:       root     kernel mount /srv/lr02/mnt
                     admin     18153 ..c.. sleep
                     admin     18154 F.... sleep
```

```diagram
type: blocks
caption: Un répertoire courant et un fichier ouvert suffisent à rendre le montage occupé ; fuser et lsof les trouvent en lisant /proc.
nodes:
  - {id: a, label: "sleep 18153", sub: "cwd", at: [1, 1]}
  - {id: b, label: "sleep 18154", sub: "fd 1w journal", at: [1, 2]}
  - {id: mnt, label: "tmpfs /srv/lr02/mnt", sub: "montage occupé", at: [2, 1], style: accent}
  - {id: um, label: "umount", sub: "EBUSY, code 32", at: [3, 1], style: ext}
  - {id: proc, label: "/proc/PID", sub: "cwd, fd/, root, maps", at: [2, 2], style: store}
  - {id: tools, label: "fuser, lsof", at: [3, 2]}
edges:
  - a -> mnt: répertoire courant
  - b -> mnt: fichier ouvert
  - um --> mnt: refusé
  - tools -> proc: lit
```

La colonne ACCESS dit la nature du lien. `c` désigne un répertoire courant : le processus
18153 a fait `cd` dans le montage. `F` désigne un fichier ouvert en écriture : le
processus 18154 écrit dans `journal`. Les autres lettres sont `e` pour un exécutable en
cours, `r` pour un répertoire racine, `m` pour un fichier projeté en mémoire ou une
bibliothèque. La ligne `kernel mount` rappelle seulement que le point est un montage.

`lsof` donne le même résultat avec le numéro du descripteur.

```console
$ sudo lsof /srv/lr02/mnt
COMMAND   PID  USER  FD   TYPE DEVICE SIZE/OFF NODE NAME
sleep   18153 admin cwd    DIR   0,51       60    1 /srv/lr02/mnt
sleep   18154 admin   1w   REG   0,51        0    2 /srv/lr02/mnt/journal
```

`cwd` signale le répertoire courant, `1w` le descripteur 1 ouvert en écriture. Ces outils
n'ont rien de magique : ils lisent ce que le noyau publie dans `/proc` pour chaque
processus, ses descripteurs, son répertoire courant, sa racine et ses projections en
mémoire. `ls -l /proc/18153/cwd` montre directement `-> /srv/lr02/mnt`. Ces entrées ne
sont lisibles que par le propriétaire du processus et par root : `ls /proc/1/fd` lancé par
`admin` répond `Permission denied`, d'où le `sudo`.

Le répertoire courant surprend souvent. Un shell resté ouvert dans `/mnt/data`, un
démon lancé depuis ce répertoire ou un terminal oublié par un collègue bloquent le
démontage sans avoir ouvert le moindre fichier, parce que le noyau doit garder ce
répertoire joignable pour eux.

Le cas du port suit la même logique avec un autre outil. `ss -ltnp` affiche, pour chaque
socket en écoute, `users:(("nom",pid=…,fd=…))`, ce qui désigne aussi un processus
enfant qui aurait hérité de la socket, comme dans [[fd-cloexec]].

Une fois le coupable trouvé, arrête-le proprement ou fais-le sortir du répertoire. Les
options de force ne règlent rien : `umount -l` détache le montage de l'arborescence tout
de suite, mais le nettoie seulement quand il n'est plus occupé. Les processus continuent
d'écrire dans un système de fichiers devenu invisible.

## Vérifie-le toi-même

Prépare le montage et les deux processus. Avant `umount`, prédis les lettres que `fuser`
affichera pour chacun.

```bash
sudo mkdir -p /srv/lr02/mnt
sudo mount -t tmpfs -o size=8m lr02-tmp /srv/lr02/mnt
sudo chown admin: /srv/lr02/mnt
```

- `mkdir -p` : crée le répertoire, sans erreur s'il existe déjà.
- `mount -t tmpfs` : monte un système de fichiers en mémoire ; `-o size=8m` le limite à
  8 Mio ; `lr02-tmp` est le nom affiché comme source.
- `chown admin:` : donne le répertoire au compte `admin` et à son groupe principal.

```bash
(cd /srv/lr02/mnt && exec sleep 300) > /dev/null 2>&1 &
sleep 300 > /srv/lr02/mnt/journal 2>/dev/null < /dev/null &
```

- `(cd … && exec sleep 300)` : un sous-shell entre dans le montage puis devient `sleep`,
  qui garde ce répertoire courant.
- `> /dev/null 2>&1` et `< /dev/null` : détachent les processus du terminal, pour qu'ils
  ne tiennent rien d'autre.

```bash
sudo umount /srv/lr02/mnt
sudo fuser -vm /srv/lr02/mnt
sudo lsof /srv/lr02/mnt
```

- `fuser -vm` : combine les deux options suivantes.
- `fuser -v` : affichage détaillé, avec utilisateur, PID et type d'accès.
- `fuser -m` : vise tous les fichiers du système de fichiers monté sur ce chemin.
- `lsof chemin` : liste les fichiers ouverts sur ce chemin ; pour un point de montage,
  sur tout le système de fichiers.

Les trois sorties sont celles de la section précédente. Arrête les deux processus par
leur PID, puis démonte.

```bash
kill 18153 18154
sudo umount /srv/lr02/mnt; echo "umount code $?"
findmnt /srv/lr02/mnt; echo "findmnt $?"
```

- `kill 18153 18154` : envoie SIGTERM aux deux processus désignés par leur PID.
- `findmnt` : affiche le montage s'il existe ; ne rien afficher et sortir avec le code 1
  signifie qu'il a disparu.
- `echo "… $?"` : affiche le code de retour de la commande précédente.

```console
umount code 0
findmnt 1
```

## Idée reçue

« Si personne n'a de fichier ouvert dessus, je peux démonter. » Un répertoire courant
suffit à occuper un montage, sans aucun fichier ouvert : `fuser` l'affiche avec la lettre
`c`, et `lsof` avec `cwd`.

## Relances probables

- **Que fait `umount -l` exactement ?** Il détache le montage de l'arborescence tout de
  suite et ne le nettoie qu'une fois inoccupé ; les processus gardent leur accès, et le
  périphérique reste utilisé.
- **Comment trouver un fichier supprimé qui occupe encore de l'espace ?** C'est le même
  mécanisme : un descripteur ouvert garde l'inode vivant, et `ls -l /proc/PID/fd` le
  montre suivi de `(deleted)`, par exemple `0 -> /srv/lr02/supp (deleted)` dans la VM.
- **Et si `lsof` est absent ?** `ls -l /proc/*/fd 2>/dev/null | grep chemin` et
  `ls -l /proc/*/cwd` donnent la même information, puisque c'est ce que `lsof` lit.

## Sources

- #link https://man7.org/linux/man-pages/man1/fuser.1.html#DESCRIPTION — fuser(1) : types d'accès `c` répertoire courant, `e` exécutable, `f`/`F` fichier ouvert et ouvert en écriture, `r` racine, `m` fichier projeté ; options `-m` et `-v`.
- #link https://man7.org/linux/man-pages/man8/lsof.8.html#OUTPUT — lsof(8), OUTPUT : colonne FD, dont `cwd` pour le répertoire courant et le mode `w` pour l'écriture.
- #link https://man7.org/linux/man-pages/man2/umount.2.html#ERRORS — umount(2) : `EBUSY`, la cible est occupée et ne peut être démontée.
- #link https://man7.org/linux/man-pages/man8/umount.8.html#OPTIONS — umount(8), `--lazy` : détache tout de suite, nettoie les références quand le montage n'est plus occupé.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html — proc_pid_fd(5) : un lien par descripteur ouvert vers le fichier réel.
- #link https://man7.org/linux/man-pages/man8/ss.8.html#OPTIONS — ss(8), `-p` : affiche le processus qui utilise la socket.
