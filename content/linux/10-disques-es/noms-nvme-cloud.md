---
id: blk-noms-nvme-cloud
titre: "Sur une instance cloud, /dev/sdf est devenu /dev/nvme1n1 : comment t'y retrouves-tu ?"
niveau: 4
tags: [nvme, udev, cloud, by-id]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste un piège réel de production : le nom donné au volume dans la console n'est pas
celui que voit Linux, et l'ordre des disques NVMe peut changer d'un démarrage à l'autre. Il
attend le mécanisme, des noms attribués dans l'ordre de découverte, et la parade, des liens
udev fondés sur le numéro de série ou l'UUID. Un candidat qui écrit `/dev/nvme1n1` dans un
script ou dans `fstab` crée la panne du prochain redémarrage.

## Réponse en 30 secondes

Sur les instances récentes, AWS expose chaque volume EBS comme un périphérique NVMe. Le
pilote NVMe de Linux nomme les disques `nvme0n1`, `nvme1n1` dans l'ordre où les
contrôleurs répondent au démarrage, et ignore le `/dev/sdf` choisi dans la console. Cet ordre
peut changer. En revanche, AWS place l'identifiant du volume dans le numéro de série du
contrôleur, et udev en fait un lien stable dans `/dev/disk/by-id`. Je retrouve donc un volume
par `lsblk -o +SERIAL` ou par ce lien, je le monte par UUID dans `fstab`, et je n'écris jamais
de nom `nvmeXn1` dans une configuration.

## Comprendre

Le mécanisme se reproduit sur la VM de labo, avec des disques virtio au lieu de NVMe. On
attache à un clone le disque de données `vol0lr10donnees`, déjà formaté et inscrit dans
`fstab` par son UUID, mais cette fois après un autre disque, `vol0lr10autre`. Le disque de
données, qui s'appelait `vdb` à son premier attachement, devient `vdc`. Le lien
`/dev/disk/by-id/virtio-vol0lr10donnees` le suit, et `mount /srv/donnees` le monte sans
qu'on touche à `fstab`.

```diagram
type: blocks
caption: Le noyau nomme dans l'ordre de découverte ; udev ajoute des noms tirés du disque lui-même, qui ne changent pas.
nodes:
  - {id: vol, label: volume, sub: "série vol0lr10donnees", at: [1, 1], style: ext}
  - {id: k, label: noyau, sub: "vdb, puis vdc", at: [2, 1]}
  - {id: u, label: udev, sub: "60-persistent-storage", at: [3, 1], style: accent}
  - {id: id, label: by-id, sub: "virtio-vol0lr10donnees", at: [4, 1]}
  - {id: uuid, label: by-uuid, sub: "d1d2e768-…", at: [4, 2]}
  - {id: fstab, label: /etc/fstab, sub: "UUID=d1d2e768-…", at: [3, 2], style: store}
edges:
  - vol -> k: découverte
  - k -> u: événement
  - u -> id
  - u -> uuid
  - fstab -> uuid
```

Pourquoi le nom change-t-il ? Le noyau numérote les disques dans l'ordre où leurs pilotes
les découvrent. Avec NVMe, chaque volume EBS est un contrôleur distinct, et la documentation
d'AWS dit que les contrôleurs répondent dans un ordre qui peut varier d'un démarrage à
l'autre. Le nom de la console, `/dev/sdf`, n'est qu'une étiquette côté AWS : le pilote NVMe ne
la connaît pas. Google Cloud décrit le même phénomène, avec un exemple où le disque de
démarrage d'une instance s'appelle `nvme2n1`.

Ce qui ne change pas se trouve sur le disque lui-même. AWS écrit l'identifiant du volume,
sans tiret, dans le numéro de série du contrôleur NVMe : `vol01234567890abcdef` pour
`vol-01234567890abcdef`. La règle udev `60-persistent-storage.rules` lit ce numéro et le
modèle, `Amazon Elastic Block Store`, et crée un lien `/dev/disk/by-id/nvme-<modèle>_<série>`.
Sur la VM, la même règle fabrique `virtio-<série>` pour un disque virtio. Au-dessus, le
système de fichiers porte son UUID et son étiquette, d'où `by-uuid` et `by-label`.

Chaque identifiant a son usage. Le numéro de série relie un disque Linux à une ressource du
fournisseur : c'est lui qu'on cherche avant de formater ou de détacher. L'UUID désigne un
système de fichiers dans `fstab`. Le nom `nvme1n1` ne sert qu'à taper une commande
ponctuelle, après avoir vérifié qu'il désigne le bon disque.

Les autres liens d'udev ne valent pas mieux que le nom du noyau pour cet usage. Le lien
`by-path` décrit la position du disque sur le bus PCI, ici `pci-0000:08:00.0` : il désigne un
emplacement, pas un disque, et suit le volume seulement tant qu'on le rattache au même
endroit. Le lien `by-diskseq` porte le numéro de séquence du disque, ici 5, un
compteur qui ne fait que croître à chaque nouveau disque : il distingue deux disques
successifs, mais change d'un démarrage à l'autre et n'a donc rien à faire dans `fstab`.

## Vérifie-le toi-même

Dans ton clone, côté hyperviseur, attache d'abord un disque neuf, puis le disque de données
de [[blk-ajouter-disque]].

```bash
virsh -c qemu:///system attach-disk sb-linux-lr10 /var/lib/libvirt/images/sysbank/sb-linux-lr10-autre.qcow2 vdb \
  --driver qemu --subdriver qcow2 --targetbus virtio --serial vol0lr10autre --live
virsh -c qemu:///system attach-disk sb-linux-lr10 /var/lib/libvirt/images/sysbank/sb-linux-lr10-donnees.qcow2 vdc \
  --driver qemu --subdriver qcow2 --targetbus virtio --serial vol0lr10donnees --live
```

- `virsh -c qemu:///system` : se connecte à l'instance libvirt du système.
- `attach-disk … vdb` puis `… vdc` : attache les images dans cet ordre, à chaud avec `--live`.
- `--serial` : le numéro de série que la VM lira, comme l'identifiant d'un volume cloud.
- `--driver qemu --subdriver qcow2 --targetbus virtio` : format de l'image et type de disque.

Prédis le nom que prendra le disque de données dans la VM.

```bash
lsblk -e 7,11 -o NAME,SIZE,SERIAL,LABEL,MOUNTPOINTS /dev/vdb /dev/vdc
ls -l /dev/disk/by-id/ /dev/disk/by-label/
```

- `-e 7,11` : exclut les disques en boucle et le lecteur de CD.
- `-o NAME,SIZE,SERIAL,LABEL,MOUNTPOINTS` : ajoute le numéro de série et l'étiquette.
- `ls -l` : format long, qui montre la cible de chaque lien.
- `/dev/disk/by-id/`, `/dev/disk/by-label/` : les liens stables créés par udev.

```console
NAME SIZE SERIAL          LABEL   MOUNTPOINTS
vdb    1G vol0lr10autre           
vdc    2G vol0lr10donnees donnees 
/dev/disk/by-id/:
total 0
lrwxrwxrwx 1 root root 9 Dec  4 09:18 ata-QEMU_DVD-ROM_QM00001 -> ../../sr0
lrwxrwxrwx 1 root root 9 Dec  4 09:21 virtio-vol0lr10autre -> ../../vdb
lrwxrwxrwx 1 root root 9 Dec  4 09:21 virtio-vol0lr10donnees -> ../../vdc

/dev/disk/by-label/:
total 0
lrwxrwxrwx 1 root root 9 Dec  4 09:18 cidata -> ../../sr0
lrwxrwxrwx 1 root root 9 Dec  4 09:21 donnees -> ../../vdc
```

Demande à udev tous les noms qu'il connaît pour ce disque, puis monte-le par `fstab`.

```bash
udevadm info -q property /dev/vdc | grep -E "^(ID_SERIAL|DEVLINKS)="
sudo mount /srv/donnees
findmnt /srv/donnees
```

- `udevadm info -q property` : les propriétés qu'udev a calculées pour le périphérique.
- `grep -E "^(ID_SERIAL|DEVLINKS)="` : garde le numéro de série et la liste des liens.
- `mount /srv/donnees` : monte d'après la ligne de `fstab` pour ce point de montage.

```console
ID_SERIAL=vol0lr10donnees
DEVLINKS=/dev/disk/by-id/virtio-vol0lr10donnees /dev/disk/by-uuid/d1d2e768-f256-4398-a1c7-d537d4875d76 /dev/disk/by-diskseq/5 /dev/disk/by-path/pci-0000:08:00.0 /dev/disk/by-path/virtio-pci-0000:08:00.0 /dev/disk/by-label/donnees
TARGET       SOURCE   FSTYPE OPTIONS
/srv/donnees /dev/vdc ext4   rw,relatime
```

Le montage réussit sous le nouveau nom, parce que `fstab` désigne l'UUID. Lis enfin la règle
qui fabrique le lien.

```bash
grep -n "virtio-blk" -A1 /usr/lib/udev/rules.d/60-persistent-storage.rules
```

- `-n` : affiche les numéros de ligne ; `-A1` : ajoute la ligne qui suit.

```console
57:# virtio-blk
58-KERNEL=="vd*", ATTRS{serial}=="?*", ENV{ID_SERIAL}="$attr{serial}", SYMLINK+="disk/by-id/virtio-$env{ID_SERIAL}$env{.PART_SUFFIX}"
```

La section NVMe du même fichier construit `nvme-$env{ID_MODEL}_$env{ID_SERIAL_SHORT}` à partir
des attributs `model` et `serial` du contrôleur.

## Idée reçue

« Le disque de démarrage est toujours `nvme0n1`, les volumes suivent dans l'ordre
d'attachement. » Ni AWS ni Google Cloud ne le garantissent : l'exemple de Google Cloud montre
un disque de démarrage en `nvme2n1`, après deux SSD locaux. Seuls l'identifiant du volume
et l'UUID sont des repères.

## Relances probables

- **Le nom `/dev/sdf` de la console sert-il encore à quelque chose ?** AWS l'écrit dans une
  zone propre au fabricant de l'identification NVMe ; Amazon Linux en tire un lien `/dev/sdf`
  par une règle udev, et `nvme id-ctrl -V` le montre ailleurs.
- **Que se passe-t-il au redémarrage si `fstab` désigne `/dev/nvme1n1` ?** Si l'ordre change,
  le mauvais disque est monté au mauvais endroit, ou le montage échoue et le démarrage
  s'arrête sans `nofail`, voir [[blk-fstab]].
- **Quel est l'équivalent chez Google Cloud ?** Des liens `/dev/disk/by-id/google-<nom>`, tirés
  du nom de périphérique ou du nom du disque, créés pour chaque disque attaché.

## Ce qui distingue une réponse senior

Un senior a déjà vécu le changement de génération d'instance, où des volumes vus en
`/dev/xvdf` sous Xen réapparaissent en `nvme1n1` sous Nitro, et sait que le risque n'est pas
le montage mais les scripts : sauvegarde, `mkfs` d'automatisation, agents qui ciblent un
nom de périphérique. Il impose les UUID dans `fstab`, les liens `by-id` dans
l'automatisation, et `nofail` sur tout volume de données, parce qu'une instance qui ne
démarre plus coûte une console série ou un détachement du volume racine vers une instance
de secours. Il sait enfin que le numéro de série n'existe que si le fournisseur ou
l'hyperviseur le renseigne : sur une VM virtio sans `serial`, comme la référence du labo,
`by-id` ne contient aucun lien pour le disque.

## Sources

- #link https://docs.aws.amazon.com/ebs/latest/userguide/nvme-ebs-volumes.html — Amazon EBS volumes and NVMe : volumes exposés en NVMe sur les instances Nitro, noms `/dev/nvme[0-26]n1` attribués dans un ordre qui peut différer du mappage.
- #link https://docs.aws.amazon.com/ebs/latest/userguide/identify-nvme-ebs-device.html#ebs-nvme-linux — Map EBS volumes to NVMe device names : ordre de réponse variable d'un démarrage à l'autre, identifiant du volume dans le numéro de série, `lsblk -o +SERIAL`, nom du mappage dans la zone propre au fabricant, lu par `nvme id-ctrl -V`.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/device_naming.html#device-names-linux — Device names for volumes : le pilote peut attribuer un autre nom que celui du mappage, `xvd` sous Xen, `nvme` sous Nitro.
- #link https://cloud.google.com/compute/docs/disks/disk-symlinks — Google Cloud, symbolic links to disks : liens `google-<nom>` dans `/dev/disk/by-id`, exemple d'un disque de démarrage en `nvme2n1`.
- #link https://github.com/systemd/systemd/blob/v257/rules.d/60-persistent-storage.rules.in — systemd 257, règles udev de stockage : liens `virtio-<série>` et `nvme-<modèle>_<série>` dans `/dev/disk/by-id`.
- #link https://docs.kernel.org/admin-guide/abi-stable.html#abi-sys-block-disk-diskseq — ABI stable, `/sys/block/<disk>/diskseq` : numéro de séquence croissant attribué à chaque disque.
- #link https://www.freedesktop.org/software/systemd/man/257/udevadm.html — udevadm(8), `info -q property` : propriétés et liens connus d'udev pour un périphérique.
- #link https://man7.org/linux/man-pages/man5/fstab.5.html#DESCRIPTION — fstab(5) : UUID ou LABEL recommandés, les noms de périphérique dépendant de l'ordre de détection.
