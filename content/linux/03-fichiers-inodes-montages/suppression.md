---
id: fs-suppression
titre: "Que fait vraiment `rm`, et quand l'espace revient-il ?"
niveau: 2
tags: [rm, unlink, inode, sticky-bit]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend que tu dises que `rm` retire un nom, pas un fichier. Il veut ensuite les
deux conséquences : l'espace ne revient qu'au dernier nom et au dernier descripteur
fermé, et le droit de supprimer se lit sur le répertoire, pas sur le fichier. Croire qu'un
fichier en lecture seule est protégé contre la suppression inquiète.

## Réponse en 30 secondes

`rm` appelle `unlink`, qui retire une entrée du répertoire et décrémente le compteur de
liens de l'inode. Le noyau ne libère l'inode et ses blocs que lorsque ce compteur est à
zéro et qu'aucun processus ne garde le fichier ouvert. Tant qu'un descripteur reste
ouvert, le processus continue à lire et écrire un fichier qui n'a plus de nom. Supprimer
modifie le répertoire, donc il faut le droit d'écriture sur le répertoire ; les droits du
fichier lui-même ne comptent pas. Le sticky bit, celui de `/tmp`, ajoute une règle : seul
le propriétaire du fichier, du répertoire ou root peut alors supprimer.

## Comprendre

Dans un répertoire partagé en mode 777, bob dépose une note et la passe en lecture seule.

```console
total 4
-r--r--r-- 1 bob bob 12 Dec  4 08:40 note
drwxrwxrwx 2 root root 4096 Dec  4 08:40 /srv/lr03/partage
```

alice ne peut pas modifier la note : `echo ajout >> note` échoue avec « Permission
denied ». Pourtant `rm -f note` réussit, et `strace` montre que le noyau a accepté l'appel
`unlinkat` sans discuter. Ce n'est pas une faille. Supprimer un nom, c'est écrire dans les
données du répertoire, puisque le répertoire est la table des noms ; le noyau vérifie donc
le droit d'écriture et de traversée sur `partage`, que tout le monde possède ici. Le fichier
n'est pas ouvert, ni lu, ni modifié par l'opération.

Le droit d'écriture ne suffit pas seul : le noyau exige aussi le droit de traversée,
le bit `x`, sur le répertoire et sur chaque répertoire du chemin. Sans lui, `unlink`
échoue avec `EACCES` avant même de chercher le nom. Un répertoire en `rw-` pour un
utilisateur ne lui permet donc ni de supprimer ni de créer.

Le sticky bit, le `t` à la fin de `drwxrwxrwt`, existe pour ce cas. Sur un répertoire, il
réserve la suppression et le renommage d'une entrée au propriétaire de l'entrée, au
propriétaire du répertoire et à root. Après `chmod +t partage`, la même commande d'alice
échoue avec « Operation not permitted ». C'est ce qui protège les fichiers de chacun dans
`/tmp` ; les autres bits spéciaux sont dans [[perm-bits-speciaux]].

```diagram
type: blocks
caption: unlink retire le nom ; l'inode n'est libéré qu'à zéro nom et zéro descripteur ouvert.
nodes:
  - {id: rm, label: "rm journal.txt", sub: "unlinkat()", at: [1, 1], style: ext}
  - {id: dir, label: "répertoire", sub: "entrée retirée", at: [2, 1]}
  - {id: ino, label: "inode 131144", sub: "liens : 1 → 0", at: [2, 2], style: accent}
  - {id: fd, label: "processus", sub: "fd 3 encore ouvert", at: [1, 2]}
  - {id: blk, label: "blocs", sub: "libérés au dernier close", at: [3, 2], style: store}
edges:
  - rm -> dir: écrit le répertoire
  - dir --> ino: ne pointe plus
  - fd -> ino: le garde en vie
  - ino -> blk
```

Le second effet tient à la vie de l'inode. Le noyau compte deux choses : les noms, dans le
champ « liens » de l'inode, et les références des fichiers ouverts. Un processus qui a
ouvert `journal.txt` avant le `rm` garde son descripteur valide. `/proc/PID/fd/3` affiche
alors le chemin suivi de « (deleted) », le compteur de liens vaut 0, et la lecture rend
toujours le contenu. L'espace ne revient qu'à la fermeture du dernier descripteur, à la fin
du processus au plus tard.

Ce comportement est voulu. Il permet de mettre à jour une bibliothèque ou un binaire
pendant que des programmes l'utilisent : ils gardent l'ancienne version jusqu'à leur
redémarrage. Il cause aussi la panne classique du disque plein après suppression d'un
journal, traitée dans [[fs-df-du]].

## Vérifie-le toi-même

Ouvre un fichier sur le descripteur 3 de ton shell, supprime-le, puis regarde ce qu'il
devient. Prédis la valeur du compteur de liens après le `rm`.

```bash
cd /srv/lr03 && echo "toujours lisible" > journal.txt && exec 3< journal.txt
stat -c 'inode=%i liens=%h' journal.txt
```

- `exec 3< journal.txt` : ouvre le fichier en lecture sur le descripteur 3 du shell
  lui-même, sans lancer de commande.
- `stat -c` : n'affiche que les champs demandés ; `%i` le numéro d'inode, `%h` le nombre
  de liens durs.

```console
inode=131144 liens=1
```

```bash
rm journal.txt
ls -l /proc/$$/fd/3
stat -L -c 'inode=%i liens=%h' /proc/$$/fd/3
cat <&3
```

- `$$` : le PID du shell courant.
- `ls -l /proc/PID/fd/3` : montre vers quoi pointe le descripteur 3 de ce processus.
- `stat -L` : suit le lien de `/proc` jusqu'à l'inode réellement ouvert.
- `cat <&3` : lit depuis le descripteur 3 déjà ouvert.

```console
lr-x------ 1 admin admin 64 Dec  4 08:40 /proc/3410/fd/3 -> /srv/lr03/journal.txt (deleted)
inode=131144 liens=0
toujours lisible
```

Le même inode 131144 n'a plus aucun nom et se lit encore. Ferme le descripteur avec
`exec 3<&-` pour que le noyau le libère.

## Idée reçue

« Un fichier en `chmod 444` ne peut pas être supprimé par un autre utilisateur. » Les
droits du fichier protègent son contenu, pas son nom. Dans un répertoire où l'autre
utilisateur peut écrire, et sans sticky bit, il le supprime. Le seul signe visible est la
question que pose `rm` sur un terminal, « remove write-protected regular empty file 'p'? »
pour un fichier vide, une politesse de l'outil que `-f` fait taire.

## Relances probables

- **Comment protéger un fichier même contre root ?** L'attribut immuable, posé par
  `chattr +i`, fait échouer `unlink` avec `EPERM`, root compris dans le labo, tant qu'on ne l'a pas
  retiré.
- **Pourquoi `shred` ne garantit-il pas l'effacement ?** `rm` ne fait que libérer des
  blocs, et `shred` réécrit les blocs actuels en supposant que le système de fichiers et le
  matériel écrivent sur place. Sa page de manuel prévient que beaucoup de plateformes font
  autrement, et que les sauvegardes gardent des copies.
- **Comment retrouver les fichiers supprimés mais encore ouverts ?** `lsof +L1` liste les
  fichiers ouverts dont le compteur de liens est inférieur à 1, voir [[fs-df-du]].

## Sources

- #link https://man7.org/linux/man-pages/man2/unlink.2.html#DESCRIPTION — unlink(2) : supprime un nom ; si c'était le dernier lien et qu'aucun processus n'a le fichier ouvert, le fichier est supprimé, sinon il reste jusqu'à la fermeture du dernier descripteur.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#ERRORS — unlink(2), « ERRORS » : `EACCES` sans droit d'écriture sur le répertoire parent, `EPERM` quand le répertoire a le sticky bit et que l'appelant n'est propriétaire ni du fichier ni du répertoire, ou quand le fichier est immuable.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html#DESCRIPTION — proc_pid_fd(5) : chaque entrée de `/proc/PID/fd` est un lien vers le fichier ouvert par ce descripteur.
- #link https://man7.org/linux/man-pages/man1/shred.1.html#DESCRIPTION — shred(1), « CAUTION » : `shred` suppose une réécriture sur place, ce que beaucoup de plateformes ne font pas, et les sauvegardes peuvent garder des copies.
