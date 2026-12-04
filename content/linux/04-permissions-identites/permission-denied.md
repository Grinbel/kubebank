---
id: perm-permission-denied
titre: "« Permission denied » alors que les bits disent oui, voire en root : quelles causes, et dans quel ordre les chercher ?"
niveau: 5
tags: [depannage, permissions, apparmor, chattr]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu as une méthode, pas une liste : partir du message et de l'errno,
puis remonter les couches du noyau dans un ordre qui élimine vite les causes. Il attend
les causes qui échappent à `ls -l`, et celles qui touchent même root. Répondre `chmod 777`
ou « relance en root » montre qu'on n'a pas compris qu'un refus vient de plusieurs endroits.

## Réponse en 30 secondes

Je commence par l'errno exact, avec `strace` si le message est vague : `EROFS` désigne un
montage en lecture seule, `EPERM` un attribut comme l'immuabilité ou le sticky bit,
`EACCES` les droits, une ACL, un montage `noexec` ou un module de sécurité. Puis je remonte
le chemin avec `namei -l` pour le x des parents, je lis les options du montage avec
`findmnt -T`, les bits et le masque avec `getfacl`, les attributs avec `lsattr`, les
capabilities dans `/proc/<pid>/status`. Restent les couches que root ne contourne pas :
AppArmor ou SELinux, visibles dans le journal du noyau, le bac à sable systemd du service,
et sur NFS le `root_squash` du serveur.

## Comprendre

Dans la VM, quatre refus touchent root lui-même. Un fichier marqué immuable par `chattr +i`
résiste à `rm` ; un script en `-rwxr-xr-x` posé sur un montage `noexec` refuse de
s'exécuter ; le même montage, repassé en lecture seule, refuse toute création ; `tcpdump`,
lancé par sudo, ne peut pas écrire sa capture dans un répertoire de root.

```console
----i---------e------- /srv/lr04/fige
unlinkat(AT_FDCWD, "/srv/lr04/fige", 0) = -1 EPERM (Operation not permitted)
bash: line 1: /srv/lr04/mnt/outil: Permission denied
touch: cannot touch '/srv/lr04/mnt/x': Read-only file system
tcpdump: /srv/lr04/capture.txt: Permission denied
```

Aucun de ces refus ne se lit dans `ls -l`. L'attribut `i` vit dans l'inode d'ext4 et
s'affiche avec `lsattr` ; il bloque l'écriture, la suppression et le renommage, même pour
root, tant qu'un processus doté de `CAP_LINUX_IMMUTABLE` ne l'a pas retiré. Le `noexec` est
une option du montage : `execve` échoue avec `EACCES` alors que les trois bits x sont posés.
Le refus de tcpdump vient d'AppArmor, un module de sécurité du noyau qui confine certains
programmes par profil. Celui de tcpdump, en mode enforce sur Debian 13, n'autorise
l'écriture, hors du répertoire personnel de l'utilisateur, que des fichiers aux extensions
de capture, comme `.pcap`. Le journal du noyau
en garde la trace, avec le profil et l'opération refusée.

```console
audit: type=1400 audit(1796375304.485:108): apparmor="DENIED" operation="mknod" class="file" profile="tcpdump" name="/srv/lr04/capture.txt" pid=20429 comm="tcpdump" requested_mask="c" denied_mask="c" fsuid=0 ouid=0
```

```diagram
type: blocks
caption: L'errno oriente la recherche ; on élimine ensuite les couches dans l'ordre où le noyau les traverse, en finissant par celles que root ne contourne pas.
nodes:
  - {id: err, label: "errno exact", sub: "message ou strace", at: [1, 1], style: accent}
  - {id: rofs, label: "EROFS", sub: "findmnt -T : montage ro", at: [2, 1]}
  - {id: eperm, label: "EPERM", sub: "lsattr : i, a ; sticky", at: [3, 1]}
  - {id: eacc, label: "EACCES", sub: "la plupart des causes", at: [1, 2]}
  - {id: chem, label: "1. chemin", sub: "namei -l : x des parents", at: [2, 2]}
  - {id: mnt, label: "2. montage", sub: "noexec, ro, nosuid", at: [3, 2]}
  - {id: dac, label: "3. bits et ACL", sub: "getfacl : masque", at: [4, 2]}
  - {id: cap, label: "4. capabilities", sub: "CapEff, CapBnd", at: [4, 3]}
  - {id: lsm, label: "5. LSM", sub: "journal : apparmor=DENIED", at: [3, 3]}
  - {id: sbx, label: "6. bac à sable, NFS", sub: "namespace, root_squash", at: [2, 3], style: muted}
edges:
  - err -> rofs
  - rofs -- eperm: ou
  - err -> eacc
  - eacc -> chem
  - chem -> mnt
  - mnt -> dac
  - dac -> cap
  - cap -> lsm
  - lsm -> sbx
```

L'ordre suit le trajet du noyau. La résolution du chemin vient d'abord : un parent sans x
arrête tout, et `namei -l` le montre en une ligne. Le montage s'applique ensuite à toute
l'arborescence qu'il porte. Puis viennent les bits, l'ACL et son masque, et enfin les
capabilities qui permettent à root de passer outre ; un service privé de
`CAP_DAC_OVERRIDE` par son ensemble bornant redevient un compte comme un autre. Les modules
de sécurité, AppArmor ou SELinux, décident après tout cela et refusent même ce que les bits
accordent ; leur refus porte le plus souvent `EACCES`, d'où l'intérêt de lire le journal du
noyau plutôt que de deviner.

Deux causes vivent hors de la machine qu'on inspecte. Un service systemd peut voir une
autre arborescence que ton shell : un `ProtectSystem=strict` produit `EROFS` dans le service
seulement, et se lit dans `systemctl show -p ProtectSystem`. Sur NFS, l'option `root_squash`
du serveur, active par défaut, transforme root en utilisateur anonyme : un root local se
voit refuser un fichier en 600 qu'un compte ordinaire propriétaire lit sans peine.

## Vérifie-le toi-même

Rends un fichier immuable, puis prédis l'issue de `rm` lancé en root.

```bash
echo v1 | sudo tee /srv/lr04/fige >/dev/null
sudo chattr +i /srv/lr04/fige
lsattr /srv/lr04/fige
sudo strace -e trace=unlinkat,openat rm -f /srv/lr04/fige 2>&1 | grep fige
sudo chattr -i /srv/lr04/fige
sudo rm -f /srv/lr04/fige
```

- `chattr +i` : pose l'attribut immuable ; `chattr -i` : le retire.
- `lsattr` : affiche les attributs d'inode, dont `i`.
- `strace -e trace=unlinkat,openat` : ne trace que ces deux appels, pour lire l'errno exact.
- `2>&1` : strace écrit sur la sortie d'erreur, renvoyée ici vers `grep`.
- `rm -f` : supprime sans confirmation.

```console
----i---------e------- /srv/lr04/fige
unlinkat(AT_FDCWD, "/srv/lr04/fige", 0) = -1 EPERM (Operation not permitted)
rm: cannot remove '/srv/lr04/fige': Operation not permitted
```

Monte un tmpfs `noexec`, puis repasse-le en lecture seule.

```bash
sudo mkdir -p /srv/lr04/mnt
sudo mount -t tmpfs -o noexec,size=16m lr04 /srv/lr04/mnt
printf '#!/bin/sh\necho ok\n' | sudo tee /srv/lr04/mnt/outil >/dev/null
sudo chmod 755 /srv/lr04/mnt/outil
sudo bash -c /srv/lr04/mnt/outil
sudo sh /srv/lr04/mnt/outil
sudo mount -o remount,ro /srv/lr04/mnt
sudo touch /srv/lr04/mnt/x
findmnt -no OPTIONS /srv/lr04/mnt
sudo umount /srv/lr04/mnt
```

- `mkdir -p` : crée le point de montage, sans erreur s'il existe.
- `mount -t tmpfs -o noexec,size=16m` : un tmpfs où l'exécution directe est interdite,
  de 16 Mio au plus ; `lr04` est le nom de la source.
- `bash -c /srv/lr04/mnt/outil` : demande l'exécution directe du fichier.
- `sh /srv/lr04/mnt/outil` : fait lire le script par l'interpréteur, sans exécuter le fichier.
- `mount -o remount,ro` : change les options du montage existant, ici en lecture seule.
- `findmnt -no OPTIONS` : `-n` sans en-tête, `-o OPTIONS` seulement les options.

```console
bash: line 1: /srv/lr04/mnt/outil: Permission denied
ok
touch: cannot touch '/srv/lr04/mnt/x': Read-only file system
ro,noexec,relatime,size=16384k,inode64
```

`sh outil` affiche `ok` : `noexec` interdit l'exécution directe, pas la lecture par un
interpréteur, ce qui en fait un frein et non une barrière. Regarde enfin AppArmor.

```bash
sudo aa-status | head -3
sudo tcpdump -i lo -c 1 -w /srv/lr04/capture.txt
sudo journalctl -k --since "-1min" --no-pager -o cat | grep -i "apparmor=" | tail -1
```

- `aa-status` : état d'AppArmor et liste des profils chargés ; `head -3` : les trois
  premières lignes.
- `tcpdump -i lo -c 1 -w fichier` : capture un paquet sur l'interface de bouclage et
  l'écrit dans le fichier.
- `journalctl -k` : le journal du noyau seul ; `--since "-1min"` : de la dernière minute ;
  `--no-pager` : sans pagineur ; `-o cat` : le message seul.

```console
apparmor module is loaded.
106 profiles are loaded.
7 profiles are in enforce mode.
tcpdump: /srv/lr04/capture.txt: Permission denied
audit: type=1400 audit(1796375379.426:109): apparmor="DENIED" operation="mknod" class="file" profile="tcpdump" name="/srv/lr04/capture.txt" pid=20687 comm="tcpdump" requested_mask="c" denied_mask="c" fsuid=0 ouid=0
```

## Idée reçue

« Root a tous les droits, donc un refus en root est un bug. » Root n'est qu'un UID qui
porte des capabilities. Un attribut immuable, un montage `ro` ou `noexec`, un profil
AppArmor, un namespace de montage ou un serveur NFS en `root_squash` le refusent sans
contradiction, chacun à sa couche. Le message reste le même, d'où la méthode.

## Relances probables

- **Quel outil montre toutes les couches d'un chemin d'un coup ?** `namei -l` pour le
  chemin, puis `findmnt -T` pour le montage du dernier composant ; voir
  [[perm-repertoires]].
- **Pourquoi un utilisateur nommé dans une ACL est-il refusé ?** Parce que le masque le
  plafonne ; voir [[perm-acl]].
- **Comment savoir si un service tourne dans un bac à sable ?** `systemctl show` sur ses
  directives, ou `findmnt` lancé dans son namespace ; voir [[perm-bac-a-sable-systemd]].

## Ce qui distingue une réponse senior

Un senior lit l'errno avant d'agir, parce qu'il départage d'emblée trois familles de
causes, et il cherche dans le journal du noyau les refus d'AppArmor ou de SELinux, que rien
d'autre n'affiche. Il sait que certaines protections ne sont que des freins : `noexec` se
contourne avec `sh script`, un attribut immuable se retire avec `CAP_LINUX_IMMUTABLE`. Il
pense aux causes distantes, comme `root_squash` sur NFS, et au cas du service qui voit un autre système de fichiers que son shell de dépannage. Surtout, il
corrige à la couche fautive, une règle de profil ou une option de montage, au lieu
d'ouvrir les bits de mode, ce qui laisse la vraie cause en place et ajoute une faille.

## Sources

- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7) : contrôle du droit de recherche sur chaque répertoire du chemin, puis des bits, puis des capabilities.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#ERRORS — unlink(2) : `EPERM` pour un fichier immuable ou en ajout seul, `EROFS` sur un système de fichiers en lecture seule.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#ERRORS — execve(2) : `EACCES` quand le système de fichiers est monté noexec.
- #link https://man7.org/linux/man-pages/man1/chattr.1.html#ATTRIBUTES — chattr(1), attribut `i` : ni écriture, ni suppression, ni renommage ; seul un processus doté de CAP_LINUX_IMMUTABLE le pose ou le retire.
- #link https://man7.org/linux/man-pages/man8/mount.8.html#FILESYSTEM-INDEPENDENT_MOUNT_OPTIONS — mount(8), options `noexec` et `ro` : pas d'exécution directe, pas d'écriture.
- #link https://docs.kernel.org/admin-guide/LSM/apparmor.html — AppArmor, documentation du noyau : contrôle d'accès obligatoire par profils attachés à des programmes.
- #link https://man7.org/linux/man-pages/man5/exports.5.html#DESCRIPTION — exports(5), `root_squash` : les requêtes de l'UID 0 sont associées à l'utilisateur anonyme.
- #link https://man7.org/linux/man-pages/man1/namei.1.html#OPTIONS — namei(1), option `-l` : modes, propriétaires et groupes de chaque composant du chemin.
