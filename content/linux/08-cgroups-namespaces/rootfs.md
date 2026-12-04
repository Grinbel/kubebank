---
id: iso-rootfs
titre: "Comment un conteneur obtient-il sa propre racine ?"
niveau: 3
tags: [overlayfs, pivot-root, montages, namespaces]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais assembler une racine de conteneur : un namespace mount, un
système de fichiers overlay pour les couches de l'image, puis `pivot_root` pour en faire la
racine. Il attend que tu saches pourquoi `pivot_root` et pas `chroot`, et où vont les
écritures. Répondre que l'image est « copiée » au démarrage est la réponse qui inquiète.

## Réponse en 30 secondes

Le runtime crée d'abord un namespace mount, pour que ses montages restent invisibles de
l'hôte. Il monte ensuite un overlayfs : les couches de l'image en `lowerdir`, en lecture
seule et partagées entre conteneurs, un répertoire vide en `upperdir` qui recevra toutes
les écritures, et un `workdir` technique. Le point de montage `merged` montre l'union des
deux. Puis `pivot_root` fait de `merged` la racine du namespace et range l'ancienne
racine dans un sous-répertoire, que le runtime démonte. Enfin il monte un `/proc` neuf.
`chroot` ne suffit pas, car il ne change que la résolution des chemins et laisse
l'ancienne racine joignable.

## Comprendre

Dans la VM de labo, une image minimale de 6,8 Mo est préparée dans `/srv/lr08/lower` : un
shell, `ls`, `cat`, `mount`, `umount`, `ps`, leurs bibliothèques, et un fichier
`/etc/version` qui contient `image de base`. Un script lancé par
`unshare --mount --pid --fork` monte un overlay sur `/srv/lr08/merged`, y bascule par
`pivot_root`, puis écrit `écrit dans le conteneur` dans `/etc/version`. À l'intérieur,
`ls /` ne montre que l'image et `ps` ne voit que deux processus. Après la sortie, l'hôte
retrouve `image de base` intact dans `lower`, une copie modifiée dans `upper`, et un
`merged` vide.

```diagram
type: blocks
caption: Le conteneur voit l'union des couches ; une écriture copie d'abord le fichier dans upperdir, et lowerdir reste intact et partageable.
nodes:
  - {id: merged, label: merged, sub: "devient / après pivot_root", at: [2, 1], style: accent}
  - {id: upper, label: upperdir, sub: "etc/version modifié", at: [1, 2]}
  - {id: lower, label: lowerdir, sub: "image, lecture seule", at: [3, 2], style: store}
  - {id: work, label: workdir, sub: "interne à overlayfs", at: [1, 3], style: muted}
edges:
  - merged -> upper: écritures
  - merged -> lower: lectures
  - lower --> upper: copy-up
  - upper -- work
```

Overlayfs est un système de fichiers d'union. Pour chaque nom, il cherche d'abord dans
`upperdir`, puis dans `lowerdir`. Quand le conteneur ouvre en écriture un fichier qui
n'existe que dans `lowerdir`, overlayfs le copie d'abord dans `upperdir`, avec ses
métadonnées : c'est le copy-up. Une suppression ne peut pas toucher `lowerdir`, donc
overlayfs pose dans `upperdir` un « whiteout », un fichier spécial de type caractère aux
numéros 0/0 qui masque le nom. C'est ainsi que des dizaines de conteneurs partagent les
mêmes couches d'image sans se gêner : chacun n'écrit que dans son propre `upperdir`.

`pivot_root` déplace le montage racine du namespace dans le répertoire indiqué et installe
le nouveau montage comme racine. La nouvelle racine doit être un point de montage, ce
qu'est le `merged` de l'overlay, et la propagation des montages ne doit pas être partagée,
ce que `unshare --mount` garantit en la rendant privée par défaut. Après
`umount -l /ancienne`, plus aucun chemin ne mène aux fichiers de l'hôte. `chroot`, lui, ne
change qu'un ingrédient de la résolution des chemins. Sa page de manuel dit qu'il n'est
destiné à aucun usage de sécurité, et qu'un processus privilégié en sort par un nouveau
`chroot` dans un sous-répertoire suivi de `cd ..`, puisque son répertoire courant reste
hors de la nouvelle racine.

Le `/proc` neuf monté après la bascule est celui du namespace PID, d'où les deux seuls
processus visibles. Sans ce montage, le conteneur n'aurait aucun `/proc`, puisque l'image
n'en contient qu'un répertoire vide.

## Vérifie-le toi-même

Prépare une image minimale : chaque binaire et chacune des bibliothèques que `ldd`
lui trouve.

```bash
sudo mkdir -p /srv/lr08
sudo tee /srv/lr08/rootfs-prep.sh >/dev/null <<'EOF'
#!/bin/bash
set -eu
cd /srv/lr08
mkdir -p lower upper work merged
for b in /bin/sh /bin/ls /bin/cat /bin/mount /bin/umount /bin/ps; do
  for f in "$b" $(ldd "$b" | grep -o '/[^ ]*'); do
    cp --parents -L "$f" lower/
  done
done
mkdir -p lower/proc lower/ancienne lower/etc
echo "image de base" > lower/etc/version
EOF
sudo bash /srv/lr08/rootfs-prep.sh && sudo du -sh /srv/lr08/lower
```

- `-p` : `mkdir -p` crée aussi les parents et ne se plaint pas si le répertoire existe.
- `set -eu` : arrête le script à la première erreur ou à la première variable non définie.
- `ldd` : affiche les bibliothèques partagées dont dépend un binaire.
- `grep -o '/[^ ]*'` : extrait les chemins absolus de cette sortie.
- `cp --parents` : recrée sous `lower/` le chemin complet du fichier.
- `-L` : copie la cible des liens symboliques plutôt que le lien.
- `du -sh` : taille totale du répertoire, lisible par un humain.

```console
6.8M	/srv/lr08/lower
```

Écris le script du conteneur : overlay, bascule de la racine, `/proc` neuf, puis une
écriture.

```bash
sudo tee /srv/lr08/conteneur.sh >/dev/null <<'EOF'
#!/bin/sh
set -eu
mount -t overlay overlay \
  -o lowerdir=/srv/lr08/lower,upperdir=/srv/lr08/upper,workdir=/srv/lr08/work \
  /srv/lr08/merged
cd /srv/lr08/merged
pivot_root . ancienne
cd /
mount -t proc proc /proc
umount -l /ancienne
echo "écrit dans le conteneur" > /etc/version
ls /
cat /etc/version
ls /ancienne
ps -e -o pid,cmd
EOF
```

- `mount -t overlay overlay -o lowerdir=…,upperdir=…,workdir=…` : monte l'union des deux couches sur `merged`.
- `pivot_root . ancienne` : fait du répertoire courant la racine et range l'ancienne racine dans `ancienne`.
- `mount -t proc proc /proc` : monte un `/proc` qui reflète le namespace PID courant.
- `umount -l` : démontage paresseux, qui détache l'ancienne racine même si elle est encore utilisée.

Prédis ce qu'affiche `ls /ancienne` après le démontage, puis lance le script dans des
namespaces mount et PID neufs.

```bash
sudo unshare --mount --pid --fork sh /srv/lr08/conteneur.sh; echo "code $?"
```

- `--mount` : namespace mount neuf, avec une propagation privée par défaut.
- `--pid --fork` : namespace PID neuf, dont le script est le PID 1.

```console
ancienne
bin
etc
lib
lib64
proc
écrit dans le conteneur
    PID CMD
      1 sh /srv/lr08/conteneur.sh
      9 ps -e -o pid,cmd
code 0
```

`ls /ancienne` n'a rien affiché : l'ancienne racine n'est plus joignable. Regarde les
couches depuis l'hôte.

```bash
cd /srv/lr08; cat lower/etc/version; sudo find upper; sudo cat upper/etc/version; ls merged | wc -l; findmnt -t overlay
```

- `find upper` : liste tout ce que contient la couche d'écriture.
- `ls merged | wc -l` : compte les entrées visibles dans `merged` depuis l'hôte.
- `findmnt -t overlay` : liste les montages overlay visibles dans le namespace de l'hôte.

```console
image de base
upper
upper/etc
upper/etc/version
écrit dans le conteneur
0
```

La couche basse est intacte, l'écriture est dans `upper`, et aucun overlay n'est visible
de l'hôte : il n'existait que dans le namespace mount, disparu avec le script. Supprime
enfin le fichier de l'image à travers un nouvel overlay.

```bash
sudo mkdir -p m2; sudo unshare --mount sh -c "mount -t overlay overlay -o lowerdir=lower,upperdir=upper,workdir=work m2 && rm m2/etc/version && ls -A m2/etc"; sudo ls -l upper/etc
```

- `-c` : `sh -c` exécute la chaîne qui suit comme une commande du shell.
- `ls -A` : liste aussi les fichiers cachés, sauf `.` et `..`.

```console
total 0
c--------- 2 root root 0, 0 Dec  4 08:46 version
```

`version` a disparu de la vue, et `upper` contient à sa place un fichier spécial de type
caractère, de numéros 0, 0 : le whiteout.

## Idée reçue

« `chroot` suffit à enfermer un processus. » La page chroot(2) le dément : l'appel ne
change que la résolution des chemins commençant par `/`, ne change pas le répertoire
courant et ne ferme pas les descripteurs ouverts. Root s'en échappe avec un `mkdir`, un
`chroot` et un `cd ..`. `pivot_root` dans un namespace mount, suivi du démontage de
l'ancienne racine, ne laisse au contraire aucun chemin vers l'hôte.

## Relances probables

- **Où vont les écritures d'un conteneur, et que deviennent-elles à sa suppression ?**
  Dans son `upperdir`, propre au conteneur. Quand on supprime le conteneur avec sa couche
  d'écriture, ces données partent avec elle, d'où les volumes, montés hors de l'overlay.
- **Pourquoi un `rm` dans le conteneur ne libère-t-il pas de place ?** Parce que le fichier
  reste dans `lowerdir` ; overlayfs ne fait que le masquer par un whiteout.
- **Comment lire les fichiers d'un conteneur depuis l'hôte ?** Par `/proc/PID/root`, qui
  ouvre sa racine telle qu'il la voit ; voir [[iso-nsenter]].
- **Qui fait ces montages dans la vraie vie ?** Le runtime OCI, à partir de `config.json`
  et du rootfs préparé par containerd ; voir [[iso-runtime-oci]].

## Sources

- #link https://man7.org/linux/man-pages/man2/pivot_root.2.html#DESCRIPTION — pivot_root(2), « DESCRIPTION » : déplace le montage racine vers `put_old`, la nouvelle racine doit être un point de montage et la propagation ne doit pas être partagée.
- #link https://man7.org/linux/man-pages/man2/chroot.2.html#DESCRIPTION — chroot(2), « DESCRIPTION » : ne change qu'un ingrédient de la résolution des chemins, n'est destiné à aucun usage de sécurité, et root en sort par `mkdir`, `chroot`, `cd ..`.
- #link https://docs.kernel.org/filesystems/overlayfs.html#upper-and-lower — Overlay Filesystem, « Upper and Lower » : quand un nom existe dans les deux couches, l'objet de la couche haute est visible et celui de la couche basse masqué, ou fusionné pour un répertoire ; la couche basse n'a pas à être inscriptible.
- #link https://docs.kernel.org/filesystems/overlayfs.html#directories — « Directories » : les options `lowerdir`, `upperdir` et `workdir` du montage, le `workdir` sur le même système de fichiers que `upperdir`.
- #link https://docs.kernel.org/filesystems/overlayfs.html#whiteouts-and-opaque-directories — « whiteouts and opaque directories » : un whiteout est un périphérique caractère de numéros 0/0 qui masque le nom de la couche basse.
- #link https://docs.kernel.org/filesystems/overlayfs.html#non-directories — « Non-directories » : le copy-up copie le fichier de la couche basse vers la couche haute avant toute écriture.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), `--propagation` : propagation privée par défaut dans le nouveau namespace mount.
