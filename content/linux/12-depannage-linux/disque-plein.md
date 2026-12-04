---
id: diag-disque-plein
titre: "Disque plein en production : comment trouves-tu ce qui le remplit et comment libères-tu de la place sans rien casser ?"
niveau: 2
tags: [disque, df, du, lsof]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais passer de `df` à `du` sans te perdre, et surtout que tu connais
le piège du fichier supprimé mais encore ouvert. Il attend aussi une libération propre :
tronquer plutôt que supprimer, purger le journal par sa commande, comprendre les blocs
réservés. Le candidat qui supprime le gros fichier de log puis s'étonne que `df` n'ait pas
bougé inquiète, surtout s'il propose ensuite de redémarrer la machine.

## Réponse en 30 secondes

Je commence par `df -h` pour savoir quel système de fichiers est plein, puis par
`du -xh --max-depth=1` sur son point de montage pour descendre vers le répertoire qui grossit.
Si `du` trouve beaucoup moins que `df`, c'est presque toujours un fichier supprimé qu'un
processus garde ouvert : `lsof +L1` le montre, et je le vide en tronquant
`/proc/PID/fd/N`, sans tuer le service. Je ne supprime jamais un log ouvert ; je le tronque,
et je règle logrotate. Le journal systemd se purge avec `journalctl --vacuum-size`. Enfin,
les 5 % de blocs réservés à root expliquent qu'un utilisateur reçoive « No space left »
alors que root écrit encore.

## Comprendre

Dans la VM, un service `lr12-ecrivain` ajoute un mégaoctet par dixième de seconde au fichier
`app/app.log`, sur un petit système de fichiers ext4 de 64 Mo monté en `/srv/lr12/data`.
Au bout de dix secondes, `df` affiche 100 % et le journal du service répète
« No space left on device ». `du` confirme que `app/` pèse 54 Mo. Le réflexe naïf est de
supprimer `app.log` : `du` tombe alors à 14 Ko, mais `df` reste à 100 %.

```diagram
type: blocks
caption: rm retire seulement le nom ; l'inode et ses blocs vivent tant qu'un descripteur ouvert y pointe.
nodes:
  - {id: dir, label: "répertoire app/", sub: "entrée app.log retirée par rm", at: [1, 1], style: muted}
  - {id: proc, label: "sh, PID 1842", sub: "descripteur 1, en écriture", at: [1, 2], style: ext}
  - {id: inode, label: "inode 14", sub: "liens 0, 55 988 224 octets", at: [2, 1], style: accent}
  - {id: blocs, label: blocs de données, sub: "comptés par df", at: [3, 1], style: store}
edges:
  - dir --> inode: lien supprimé
  - proc -> inode: fd 1 ouvert
  - inode -> blocs
```

La raison tient à la structure d'un système de fichiers Unix. Un fichier est un inode, la
fiche qui décrit ses blocs ; un nom dans un répertoire n'est qu'un lien vers cet inode. `rm`
appelle `unlink`, qui retire le nom et décrémente le compteur de liens. Le noyau ne libère
les blocs que lorsque ce compteur vaut zéro et qu'aucun processus ne garde le fichier ouvert.
Ici le shell du service, PID 1842, écrit toujours dans son descripteur 1. `du` parcourt les
noms et ne voit plus rien, tandis que `df` interroge le système de fichiers, qui compte
toujours les blocs.

`lsof +L1` liste justement les fichiers ouverts dont le nombre de liens est inférieur à 1.
Pour libérer sans arrêter le service, tu tronques le fichier par le lien que le noyau expose
dans `/proc/1842/fd/1` : la taille passe à zéro, les blocs reviennent, et le processus
continue d'écrire au bout de son fichier vide. Redémarrer le service marche aussi, mais coupe
le service pour rien.

Les rotations de log produisent ce piège tous les jours. Avec la directive `create`,
logrotate renomme le fichier puis en crée un neuf : le programme doit être prévenu, sinon il
continue d'écrire dans l'ancien. Avec `copytruncate`, logrotate copie puis tronque sur place,
ce qui convient aux programmes qu'on ne sait pas prévenir, au prix de quelques lignes perdues
entre la copie et la troncature.

Dernier détail qui trompe : ext4 réserve par défaut 5 % des blocs aux processus privilégiés,
pour que les démons système survivent à un disque rempli par un utilisateur. Dans la VM,
alice reçoit « No space left » avec 2 Ko disponibles, et root écrit encore 2 Mo derrière elle.
C'est aussi pourquoi `Used` et `Avail` ne s'additionnent pas pour faire `Size`.

## Vérifie-le toi-même

Crée un petit système de fichiers dans un fichier, monte-le, puis lance un service qui le
remplit.

```bash
sudo mkdir -p /srv/lr12 && sudo truncate -s 64M /srv/lr12/disque.img
sudo mkfs.ext4 -q /srv/lr12/disque.img
sudo mkdir -p /srv/lr12/data && sudo mount -o loop /srv/lr12/disque.img /srv/lr12/data
sudo mkdir /srv/lr12/data/app
sudo systemd-run --unit lr12-ecrivain sh -c 'exec >>/srv/lr12/data/app/app.log; while :; do head -c 1M /dev/zero; sleep 0.1; done'
```

- `mkdir -p` : crée le répertoire et ses parents, sans erreur s'il existe.
- `truncate -s 64M` : crée un fichier de 64 Mo, vide et creux.
- `mkfs.ext4 -q` : y écrit un système de fichiers ext4 ; `-q` : sans bavardage.
- `mount -o loop` : monte le fichier à travers un périphérique boucle `/dev/loop0`.
- `systemd-run --unit lr12-ecrivain` : lance la commande comme service transitoire.
- `sh -c` : exécute la chaîne qui suit ; `exec >>` y redirige la sortie du shell, en ajout.
- `head -c 1M` : écrit un mégaoctet de zéros à chaque tour.

Attends une dizaine de secondes. Prédis ce que montreront `df` et `du`.

```bash
df -h /srv/lr12/data
sudo du -xh --max-depth=1 /srv/lr12/data
sudo journalctl -u lr12-ecrivain --no-pager | tail -3
```

- `df -h` : place utilisée et libre du système de fichiers, en unités lisibles.
- `du -xh` : place occupée par les fichiers ; `-x` : reste sur ce système de fichiers.
- `--max-depth=1` : un total par sous-répertoire direct, pas plus profond.
- `journalctl -u lr12-ecrivain` : le journal de ce service ; `--no-pager` : sans pager.
- `tail -3` : les trois dernières lignes.

```console
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0       55M   54M     0 100% /srv/lr12/data
54M	/srv/lr12/data/app
12K	/srv/lr12/data/lost+found
54M	/srv/lr12/data
Dec 04 08:39:53 labo sh[2473]: head: error writing 'standard output': No space left on device
Dec 04 08:39:53 labo sh[2496]: head: error writing 'standard output': No space left on device
Dec 04 08:39:53 labo sh[2510]: head: error writing 'standard output': No space left on device
```

Supprime le log, comme on le fait trop souvent, et compare de nouveau.

```bash
sudo rm /srv/lr12/data/app/app.log
sudo du -sh /srv/lr12/data; df -h /srv/lr12/data
sudo lsof -nP +L1 /srv/lr12/data
```

- `du -sh` : un seul total ; `-s` : résumé.
- `lsof +L1` : fichiers ouverts dont le nombre de liens est inférieur à 1, donc supprimés.
- `-nP` : n'essaie de traduire ni les adresses en noms d'hôtes (`-n`) ni les ports en noms de services (`-P`).

```console
14K	/srv/lr12/data
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0       55M   54M     0 100% /srv/lr12/data
COMMAND  PID USER FD   TYPE DEVICE SIZE/OFF NLINK NODE NAME
sh      1842 root 1w   REG    7,0 55988224     0   14 /srv/lr12/data/app/app.log (deleted)
sleep   2761 root 1w   REG    7,0 55988224     0   14 /srv/lr12/data/app/app.log (deleted)
```

`sleep` apparaît aussi, parce qu'il hérite du descripteur 1 du shell le temps de son
exécution. Tronque le fichier par le descripteur du shell, en remplaçant 1842 par le PID
que `lsof` affiche chez toi.

```bash
sudo ls -l /proc/1842/fd/1
sudo truncate -s 0 /proc/1842/fd/1
df -h /srv/lr12/data
```

- `ls -l /proc/1842/fd/1` : le lien vers le fichier ouvert sur le descripteur 1.
- `truncate -s 0` : ramène la taille du fichier à zéro, ses blocs sont libérés.

```console
l-wx------ 1 root root 64 Dec  4 08:39 /proc/1842/fd/1 -> /srv/lr12/data/app/app.log (deleted)
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0       55M   47K   51M   1% /srv/lr12/data
```

Arrête le service, puis observe les blocs réservés avec alice dans un répertoire ouvert à
tous.

```bash
sudo systemctl stop lr12-ecrivain
sudo tune2fs -l /dev/loop0 | grep -E "Block count|Reserved block count|Block size"
sudo install -d -m 1777 /srv/lr12/data/pub
```

- `tune2fs -l` : affiche le superbloc ; `grep -E` : garde les trois lignes utiles.
- `install -d -m 1777` : crée le répertoire avec les droits de `/tmp`, écriture pour tous.

```console
Block count:              65536
Reserved block count:     3276
Block size:               1024
```

3 276 blocs sur 65 536, soit 5 %. Remplis en tant qu'alice, puis écris en root.

```bash
sudo -u alice dd if=/dev/zero of=/srv/lr12/data/pub/alice.bin bs=1M status=none; df -h /srv/lr12/data
sudo dd if=/dev/zero of=/srv/lr12/data/root.bin bs=1M count=2 status=none && echo root a encore écrit 2 Mo
```

- `sudo -u alice` : exécute en tant qu'alice.
- `dd if=/dev/zero of=…` : copie des zéros dans le fichier ; `bs=1M` : par blocs d'un mégaoctet.
- `status=none` : sans statistiques ; `count=2` : deux blocs seulement.

```console
dd: error writing '/srv/lr12/data/pub/alice.bin': No space left on device
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0       55M   51M  2.0K 100% /srv/lr12/data
root a encore écrit 2 Mo
```

Range tout.

```bash
sudo umount /srv/lr12/data && sudo rm -rf /srv/lr12/data /srv/lr12/disque.img
```

- `umount` : démonte ; `rm -rf` : supprime le répertoire et l'image, sans confirmation.

## Idée reçue

« Il suffit de supprimer les vieux logs pour libérer de la place. » Supprimer un fichier
qu'un processus tient ouvert ne libère rien, puisque seul le nom disparaît. Pire, le fichier
devient invisible pour `du` et `ls`, ce qui rend le diagnostic suivant plus long. On tronque,
on purge par l'outil prévu, ou on redémarre le processus en connaissance de cause.

## Relances probables

- **Comment purger le journal systemd sans casser journald ?** Avec
  `journalctl --vacuum-size=200M` ou `--vacuum-time=7d`, qui suppriment les fichiers de
  journal archivés les plus anciens. `journalctl --disk-usage` donne d'abord la place prise ;
  la limite durable se pose avec `SystemMaxUse=` dans `journald.conf`.
- **`df` dit 100 % mais `du` trouve autant que `df` : et ensuite ?** Il faut alors descendre
  répertoire par répertoire avec `du -x`. Vérifie aussi `df -i` : un disque peut manquer
  d'inodes, à cause de millions de petits fichiers, bien avant de manquer de blocs.
- **Peut-on récupérer les 5 % réservés ?** `tune2fs -m 1` réduit la réserve à chaud. C'est
  un pansement : la réserve existe pour que les démons système continuent d'écrire, et un
  disque de données non système peut s'en passer, pas la racine.
- **Que fait vraiment `rm` ?** Il retire un nom ; l'inode et ses blocs ne sont libérés qu'au
  dernier lien et au dernier descripteur fermé, voir [[fs-suppression]] et, pour l'écart
  entre les deux commandes, [[fs-df-du]].

## Sources

- #link https://man7.org/linux/man-pages/man1/du.1.html#DESCRIPTION — du(1) de GNU coreutils : `-x` (`--one-file-system`), `--max-depth`, `-s`.
- #link https://man7.org/linux/man-pages/man8/lsof.8.html#OPTIONS — lsof(8), option `+L` : `+L1` sélectionne les fichiers ouverts dont le nombre de liens est inférieur à 1, c'est-à-dire supprimés.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#DESCRIPTION — unlink(2) : le fichier n'est supprimé, et sa place libérée, que lorsque le dernier lien disparaît et qu'aucun processus ne le garde ouvert.
- #link https://man7.org/linux/man-pages/man8/tune2fs.8.html#OPTIONS — tune2fs(8), option `-m` : pourcentage de blocs réservés aux processus privilégiés, 5 % par défaut, pour que les démons système continuent de fonctionner.
- #link https://man7.org/linux/man-pages/man8/logrotate.8.html#CONFIGURATION_FILE_DIRECTIVES — logrotate(8), directives `create` et `copytruncate` : renommer puis recréer, ou copier puis tronquer sur place avec un risque de perte entre les deux.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#COMMANDS — journalctl(1), `--vacuum-size=` et `--disk-usage` : suppression des fichiers de journal archivés les plus anciens jusqu'à la taille donnée.
