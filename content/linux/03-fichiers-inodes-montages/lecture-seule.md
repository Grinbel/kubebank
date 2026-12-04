---
id: fs-lecture-seule
titre: "Le système de fichiers racine passe en lecture seule en pleine journée : que s'est-il passé ?"
niveau: 5
tags: [ext4, errors, journal, fsck]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend une démarche d'incident : lire le journal du noyau avant tout, remonter
à l'erreur d'entrée-sortie, expliquer le rôle de l'option `errors=remount-ro`, puis
réparer sans aggraver. Il veut aussi savoir si tu connais le comportement réel du noyau
actuel, qui ne ressemble plus tout à fait à ce que disent les vieux tutoriels. Relancer
`mount -o remount,rw` sans comprendre la cause est la réponse qui inquiète.

## Réponse en 30 secondes

ext4 a rencontré une erreur qu'il ne peut pas contourner, presque toujours une écriture
refusée par le disque : secteur défectueux, volume cloud détaché ou bloqué, stockage réseau
perdu. Le journal ne peut plus être écrit, ext4 l'abandonne et, comme la racine Debian est
montée avec `errors=remount-ro`, il cesse toute modification pour protéger ce qui est
encore cohérent. Je lis `dmesg` ou `journalctl -k` pour trouver le premier « I/O error »
et le périphérique. Je ne remonte pas en écriture : je corrige la cause matérielle, puis je
redémarre pour qu'`e2fsck` répare le système de fichiers avant le montage. Sur un noyau
récent, la table des montages peut encore afficher `rw`.

## Comprendre

Reproduis la panne dans le clone jetable du labo : un ext4 sur une cible device-mapper
`linear`, monté avec `errors=remount-ro`, dont on remplace la table par la cible `error`,
qui fait échouer toute entrée-sortie. On écrit un fichier pendant la panne, puis on
rétablit le disque. Le noyau raconte la suite.

```console
[  101.016640] EXT4-fs warning (device dm-0): ext4_end_bio:353: I/O error 10 writing to inode 14 starting block 16386)
[  101.018637] Buffer I/O error on device dm-0, logical block 16386
[  101.020258] Aborting journal on device dm-0-8.
[  101.021414] Buffer I/O error on dev dm-0, logical block 114689, lost sync page write
[  101.022695] JBD2: I/O error when updating journal superblock for dm-0-8.
[  101.053766] EXT4-fs error (device dm-0): ext4_journal_check_start:84: comm cat: Detected aborted journal
[  101.057963] EXT4-fs (dm-0): Remounting filesystem read-only
```

L'ordre des lignes est la chaîne causale. Une écriture de données échoue, puis le noyau
abandonne le journal, `Aborting journal`, parce que JBD2, la couche de journalisation
d'ext4, ne peut plus écrire. La prochaine opération qui veut ouvrir une transaction, ici
un `cat` qui met à jour une date d'accès, trouve le journal abandonné. ext4 applique alors
la politique d'erreur du montage et affiche `Remounting filesystem read-only`.

```diagram
type: sequence
caption: L'erreur part du disque ; ext4 abandonne le journal puis bloque toute modification, selon errors=remount-ro.
actors: [application, ext4, JBD2, disque]
steps:
  - application -> ext4: write pendant.txt, sync
  - ext4 -> disque: écriture des blocs
  - disque --> ext4: I/O error
  - ext4 -> JBD2: commit
  - JBD2 --> ext4: Aborting journal
  - "note ext4: errors=remount-ro, arrêt des écritures"
  - application -> ext4: touch apres.txt
  - ext4 --> application: Input/output error
```

Voici le point que la mémoire collective n'a pas suivi. Dans le noyau 6.12 de la VM, le
code d'ext4 n'arme plus le drapeau de lecture seule du superbloc après une erreur : il
pose un drapeau d'arrêt, `EXT4_FLAGS_SHUTDOWN`, qui stoppe toute modification, et le
commentaire du code explique que poser la lecture seule sans vrai remontage provoquait des
interblocages. Conséquences visibles : `/proc/self/mountinfo` affiche toujours `rw`, et
les opérations échouent avec « Input/output error » plutôt qu'avec « Read-only file
system ». Après le retour du disque, même `cat avant.txt` a fini en erreur dans le labo.
Le message du noyau reste « Remounting filesystem read-only » : c'est lui qu'il faut
chercher.

Les causes en production sont presque toujours sous ext4. Un volume cloud dont l'attache
est perdue ou dont le service de stockage a un incident renvoie des erreurs ou ne répond
plus. Un disque local accumule des secteurs illisibles. Un hôte de virtualisation dont le
stockage sature finit par renvoyer des erreurs à la VM. Plus rarement, ext4 détecte une
incohérence de ses propres structures, et le message `EXT4-fs error` nomme alors la
fonction qui l'a vue sans aucune ligne `I/O error` avant.

La réparation suit un ordre strict. Tant que la cause matérielle est là, toute tentative
d'écriture aggrave les dégâts. Une fois le disque sain, on démonte, ou on redémarre pour la
racine, et `e2fsck` rejoue le journal et corrige les compteurs. Dans le labo, le fichier
écrit pendant la panne n'a jamais été validé dans le journal : il n'existe plus après la
réparation, alors que `avant.txt` est intact.

## Vérifie-le toi-même

Dans un clone jetable seulement, jamais sur une machine partagée. Enregistre ce script et
lance-le en root. Prédis ce que dira la table des montages à la fin.

```bash
cd /srv/lr03
truncate -s 256M disque.img
LOOP=$(losetup -f --show disque.img)
TAILLE=$(blockdev --getsz $LOOP)
echo "0 $TAILLE linear $LOOP 0" | dmsetup create lr03-disque
mkfs.ext4 -q /dev/mapper/lr03-disque
mkdir -p donnees
mount -o errors=remount-ro /dev/mapper/lr03-disque donnees
echo ok > donnees/avant.txt; sync
echo "0 $TAILLE error" | dmsetup load lr03-disque
dmsetup suspend --noflush --nolockfs lr03-disque && dmsetup resume lr03-disque
dmsetup table lr03-disque
echo "ecrit pendant la panne" > donnees/pendant.txt; sync
echo "0 $TAILLE linear $LOOP 0" | dmsetup load lr03-disque
dmsetup suspend --noflush --nolockfs lr03-disque && dmsetup resume lr03-disque
dmsetup table lr03-disque
cat donnees/avant.txt
touch donnees/apres.txt
grep lr03 /proc/self/mountinfo
dmesg | grep -E 'dm-0|JBD2' | tail -8
```

- `truncate -s 256M` : crée un fichier image creux de 256 Mo.
- `mkfs.ext4 -q` : crée l'ext4 sans afficher de détail.
- `losetup -f --show` : attache le fichier au premier périphérique loop libre et affiche
  son nom.
- `blockdev --getsz` : taille du périphérique en secteurs de 512 octets.
- `dmsetup create` : crée un périphérique device-mapper à partir d'une table ; `linear`
  renvoie chaque secteur vers le loop, sans changement.
- `mkdir -p` : crée le point de montage s'il manque.
- `mount -o errors=remount-ro` : la politique d'erreur de la racine Debian.
- `dmsetup load` : prépare une nouvelle table ; `error` fait échouer toute entrée-sortie.
- `dmsetup suspend --noflush --nolockfs` : gèle le périphérique sans vider les écritures en
  attente ni geler le système de fichiers, pour pouvoir changer de table même en panne ;
  `resume` active la nouvelle table.
- `dmsetup table` : affiche la table active.
- `dmesg | grep -E 'dm-0|JBD2'` : messages du noyau sur ce périphérique et sur le journal.

```console
0 524288 error 
0 524288 linear 7:0 0
ok
cat: donnees/avant.txt: Input/output error
touch: cannot touch 'donnees/apres.txt': Input/output error
210 29 253:0 / /srv/lr03/donnees rw,relatime shared:218 - ext4 /dev/mapper/lr03-disque rw,errors=remount-ro
[…]
[  101.020258] Aborting journal on device dm-0-8.
[…]
[  101.057963] EXT4-fs (dm-0): Remounting filesystem read-only
```

Le disque est revenu, `linear` est active, mais le système de fichiers reste arrêté :
`cat` a affiché `ok` puis a échoué en voulant noter la date d'accès, et la ligne de
mountinfo dit toujours `rw`. Démonte et répare.

```bash
cd /srv/lr03; sudo umount donnees; sudo dumpe2fs -h /dev/mapper/lr03-disque 2>/dev/null | grep -E "^Filesystem state|^FS Error count|^Errors behavior"; sudo e2fsck -f -y /dev/mapper/lr03-disque; echo "code=$?"
```

- `dumpe2fs -h` : affiche seulement le superbloc ; le `grep` garde l'état, le compteur
  d'erreurs et la politique d'erreur enregistrée.
- `e2fsck -f -y` : force la vérification complète et répond oui à chaque correction.
- `echo "code=$?"` : affiche le code de retour d'`e2fsck`.

```console
Filesystem state:         clean with errors
Errors behavior:          Continue
FS Error count:           1
e2fsck 1.47.2 (1-Jan-2025)
/dev/mapper/lr03-disque: recovering journal
[…]
Free blocks count wrong (235353, counted=235352).
Fix? yes
[…]
/dev/mapper/lr03-disque: ***** FILE SYSTEM WAS MODIFIED *****
/dev/mapper/lr03-disque: 13/65536 files (0.0% non-contiguous), 26792/262144 blocks
code=1
```

Le superbloc a gardé la trace de l'erreur. `Errors behavior: Continue` est la valeur par
défaut enregistrée par `mkfs`, remplacée ici par l'option de montage. Le code 1 signifie
« erreurs corrigées ». Remonté, le volume contient `avant.txt`, pas `pendant.txt`.

## Idée reçue

« Il suffit de `mount -o remount,rw /`. » Dans le clone, `mount -o remount,rw donnees`
rend le code 0 et le noyau note « re-mounted », mais le `touch` suivant échoue encore avec
« Input/output error » : le remontage ne lève pas l'arrêt posé par l'erreur. Là où il
réussirait, il ferait écrire un système de fichiers au journal abandonné, sur un disque
peut-être encore défaillant. La bonne suite est le journal du noyau, la cause matérielle,
puis `e2fsck` sur un volume démonté.

## Relances probables

- **Quelles sont les autres politiques d'erreur ?** `errors=continue` laisse le système
  de fichiers continuer en marquant l'erreur, et `errors=panic` arrête la machine. Ce dernier choix convient
  quand une machine qui tombe vaut mieux qu'une machine qui sert des données douteuses.
- **Comment lire ces messages après un redémarrage ?** Avec un journal persistant,
  `journalctl -k -b -1` affiche les messages du noyau du démarrage précédent.
- **Que voit un Pod quand cela arrive sur le nœud ?** Ses écritures échouent en « Input/output
  error » et le nœud se dégrade ; la démarche côté Kubernetes est dans
  [[dbg-noeud-notready]].

## Ce qui distingue une réponse senior

Le senior lit la première ligne d'erreur, pas la dernière : la ligne « Remounting
filesystem read-only » n'est qu'une conséquence. Il distingue une erreur d'entrée-sortie,
qui accuse le stockage, d'une incohérence détectée par ext4, qui accuse le système de
fichiers. Il sait que le noyau 6.12 arrête ext4 sans passer le montage en `ro`, donc qu'une
supervision qui cherche « ro » dans `/proc/mounts` ne voit rien, et il surveille plutôt le
message du noyau ou le compteur d'erreurs du superbloc. Enfin, il prévoit la perte des
écritures non validées : ce qui n'était pas dans le journal est perdu, comme `pendant.txt`.

## Sources

- #link https://docs.kernel.org/admin-guide/ext4.html#options — ext4 General Information, options `errors=remount-ro`, `errors=continue` et `errors=panic`, qui remplacent la politique enregistrée dans le superbloc et réglable par `tune2fs`.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/fs/ext4/super.c?h=v6.12.118 — Code d'ext4 en 6.12, `ext4_handle_error` : en cas d'erreur, pose `EXT4_FLAGS_SHUTDOWN` et abandonne le journal, affiche « Remounting filesystem read-only » sans poser `SB_RDONLY`, pour éviter des interblocages.
- #link https://man7.org/linux/man-pages/man8/e2fsck.8.html#EXIT_CODE — e2fsck(8), « EXIT CODE » : 1 signifie que des erreurs ont été corrigées.
- #link https://man7.org/linux/man-pages/man8/dmsetup.8.html#DESCRIPTION — dmsetup(8) : `create`, `load`, `suspend` avec `--noflush` et `--nolockfs`, `resume` et `table`.
- #link https://docs.kernel.org/admin-guide/device-mapper/index.html — Device Mapper, documentation du noyau : les cibles, dont `linear` et `error`.
- #link https://man7.org/linux/man-pages/man5/fstab.5.html#DESCRIPTION — fstab(5) : le quatrième champ porte les options de montage, comme `errors=remount-ro` sur la racine Debian.
