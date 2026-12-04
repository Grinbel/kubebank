---
id: blk-fstab
titre: "Lis une ligne de /etc/fstab : que veut dire chaque champ, et pourquoi un UUID ?"
niveau: 2
tags: [fstab, montage, uuid, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre les six champs dans l'ordre, la raison d'un identifiant stable plutôt
que `/dev/sdb1`, et surtout la conséquence d'une ligne fausse : une machine qui ne démarre
plus. Un candidat mid-level connaît `nofail` et sait vérifier le fichier avant de
redémarrer. Celui qui modifie `fstab` sur un serveur distant et redémarre pour voir
inquiète.

## Réponse en 30 secondes

Une ligne de `fstab` a six champs : ce qu'on monte, où, le type de système de fichiers, les
options, un champ de sauvegarde que plus personne n'utilise, et l'ordre de vérification par
`fsck`, 1 pour la racine, 2 pour les autres, 0 pour aucun. On désigne la source par UUID,
LABEL ou PARTUUID, parce que les noms comme `sdb` suivent l'ordre de découverte et peuvent
changer au démarrage suivant. Au démarrage, systemd transforme chaque ligne en unité de
montage, requise par `local-fs.target` : une source absente bloque donc le démarrage, sauf
avec `nofail`. Avant de redémarrer, je lance `findmnt --verify` puis `mount -a`.

## Comprendre

Voici le `fstab` de la VM de labo, tel que l'image cloud Debian l'a écrit.

```console
PARTUUID=1593293c-a732-44cd-acdb-651f97532215 / ext4 rw,discard,errors=remount-ro,x-systemd.growfs 0 1
PARTUUID=86992d33-3347-4108-9e0b-42b69e7113c9 /boot/efi vfat defaults,umask=077 0 2
```

Lis la première ligne champ par champ. La source est `PARTUUID=…`, l'identifiant de
l'entrée dans la table de partitions GPT. Le point de montage est `/`, le type `ext4`. Les
options suivent : `rw` monte en lecture et écriture, `discard` signale au disque les blocs
libérés, `errors=remount-ro` repasse en lecture seule à la première erreur ext4, et
`x-systemd.growfs` demande à systemd d'agrandir le système de fichiers jusqu'à la taille de
la partition. Le cinquième champ, 0, désactive l'ancien outil de sauvegarde `dump`. Le
sixième, 1, fait vérifier la racine en premier.

La source n'est jamais `/dev/vda1`. Le noyau nomme les disques dans l'ordre où il les
découvre, et un disque ajouté ou un contrôleur plus rapide suffit à intervertir deux noms.
Un UUID, identifiant unique écrit dans le système de fichiers à sa création, ou un PARTUUID,
écrit dans la table de partitions, suivent le contenu et non l'ordre. Les liens
`/dev/disk/by-uuid` et `/dev/disk/by-partuuid` créés par udev permettent de les retrouver.

Le point qui compte le plus en production est ce que systemd fait du fichier. Au démarrage
et à chaque `systemctl daemon-reload`, le générateur `systemd-fstab-generator` écrit une
unité `.mount` par ligne dans `/run/systemd/generator/`. Sans option particulière, cette
unité est requise par `local-fs.target`, la cible qui marque « systèmes de fichiers locaux
montés », et ordonnée avant elle. Si la source n'apparaît pas, systemd attend le périphérique
1 min 30 s, puis le montage échoue, `local-fs.target` échoue, et comme cette cible porte
`OnFailure=emergency.target` dans la VM, le démarrage bascule en mode d'urgence. Avec `nofail`, l'unité est seulement souhaitée par la cible et n'est plus ordonnée
avant elle : le démarrage continue sans ce disque.

```diagram
type: blocks
caption: Le générateur fait d'une ligne sans nofail une dépendance obligatoire de local-fs.target ; avec nofail, un simple souhait.
nodes:
  - {id: fstab, label: /etc/fstab, sub: "une ligne par montage", at: [1, 1], style: store}
  - {id: gen, label: systemd-fstab-generator, sub: "au boot, daemon-reload", at: [2, 1]}
  - {id: m1, label: srv-lr10-data1.mount, sub: "defaults", at: [3, 1]}
  - {id: m2, label: srv-lr10-data2.mount, sub: "defaults,nofail", at: [3, 2]}
  - {id: tgt, label: local-fs.target, sub: "fichiers locaux montés", at: [4, 1], style: accent}
edges:
  - fstab -> gen
  - gen -> m1
  - gen -> m2
  - tgt => m1: "Requires ; monté avant"
  - tgt --> m2: Wants
```

Un disque de données, un volume réseau ou une clé facultative portent donc `nofail`. La
racine ne le porte jamais : sans elle, rien ne démarre de toute façon.

## Vérifie-le toi-même

Contrôle d'abord le vrai fichier. Lancé sans `sudo`, `findmnt` ne peut pas lire les
partitions et n'émet que des avertissements ; en root, il va jusqu'au type.

```bash
sudo findmnt --verify --verbose
```

- `--verify` : contrôle la syntaxe de `/etc/fstab` et que chaque source et chaque point de
  montage existent.
- `--verbose` : détaille chaque vérification au lieu du seul bilan.

```console
/
   [ ] target exists
   [ ] VFS options: rw
   [ ] FS options: discard,errors=remount-ro
   [ ] userspace options: x-systemd.growfs
   [ ] PARTUUID=1593293c-a732-44cd-acdb-651f97532215 translated to /dev/vda1
   [ ] source /dev/vda1 exists
   [ ] FS type is ext4
/boot/efi
   [ ] target exists
   [ ] FS options: umask=077
   [ ] PARTUUID=86992d33-3347-4108-9e0b-42b69e7113c9 translated to /dev/vda15
   [ ] source /dev/vda15 exists
   [ ] FS type is vfat
Success, no errors or warnings detected
```

Fabrique maintenant un `fstab` d'essai à deux lignes, deux disques absents, l'un sans et
l'autre avec `nofail`. Prédis ce que le générateur en fera.

```bash
sudo mkdir -p /srv/lr10/data1 /srv/lr10/data2 /srv/lr10/gen
printf "%s\n" \
  "UUID=0000aaaa-0000-4000-8000-000000000000 /srv/lr10/data1 ext4 defaults 0 2" \
  "UUID=0000bbbb-0000-4000-8000-000000000000 /srv/lr10/data2 ext4 defaults,nofail 0 2" \
  | sudo tee /srv/lr10/fstab-essai >/dev/null
```

- `mkdir -p` : crée les répertoires et leurs parents, sans erreur s'ils existent.
- `printf "%s\n"` : écrit chaque argument suivi d'un saut de ligne.
- `tee` : écrit l'entrée standard dans le fichier, en root grâce à `sudo` ; `>/dev/null`
  jette la copie affichée.

```bash
sudo SYSTEMD_FSTAB=/srv/lr10/fstab-essai \
  /usr/lib/systemd/system-generators/systemd-fstab-generator /srv/lr10/gen /srv/lr10/gen /srv/lr10/gen
sudo find /srv/lr10/gen | sort
```

- `SYSTEMD_FSTAB=…` : variable de débogage qui fait lire ce fichier au générateur à la place
  de `/etc/fstab`.
- les trois `/srv/lr10/gen` : les trois répertoires de sortie qu'un générateur reçoit de
  systemd, ici le même, loin de `/run/systemd`.
- `find … | sort` : liste tout ce qui a été écrit, trié.

```console
/srv/lr10/gen
/srv/lr10/gen/local-fs.target.requires
/srv/lr10/gen/local-fs.target.requires/srv-lr10-data1.mount
/srv/lr10/gen/local-fs.target.wants
/srv/lr10/gen/local-fs.target.wants/srv-lr10-data2.mount
/srv/lr10/gen/local-fs.target.wants/systemd-remount-fs.service
/srv/lr10/gen/srv-lr10-data1.mount
/srv/lr10/gen/srv-lr10-data2.mount
```

`data1` est rangé dans `local-fs.target.requires`, `data2` dans `local-fs.target.wants`.
Dans les unités elles-mêmes, seule celle de `data1` porte `Before=local-fs.target`. Essaie
enfin le montage, comme au démarrage.

```bash
sudo mount -a -T /srv/lr10/fstab-essai; echo rc=$?
```

- `-a` : monte toutes les lignes du fichier qui ne portent pas `noauto`.
- `-T /srv/lr10/fstab-essai` : lit ce fichier au lieu de `/etc/fstab`.
- `echo rc=$?` : affiche le code de retour de `mount`.

```console
mount: /srv/lr10/data1: can't find UUID=0000aaaa-0000-4000-8000-000000000000.
rc=64
```

Seule la ligne sans `nofail` se plaint. Le code 64 veut dire, selon `mount(8)`, que certains
montages ont échoué et d'autres non. Range ton essai.

```bash
sudo rm -rf /srv/lr10/gen /srv/lr10/data1 /srv/lr10/data2 /srv/lr10/fstab-essai
```

- `rm -rf` : supprime récursivement, sans demander de confirmation.

## Idée reçue

« `findmnt --verify` connaît `nofail` et ne signale que ce qui bloquerait le démarrage. »
Sur le fichier d'essai, il signale en erreur les deux sources introuvables, `nofail` compris :
il contrôle que chaque ligne est utilisable, pas ce que systemd en tolérera. Le comportement
au démarrage se lit dans les unités générées.

## Relances probables

- **Tu as modifié `fstab` : faut-il faire autre chose que `mount -a` ?** Oui, `systemctl
  daemon-reload`, pour que le générateur réécrive les unités ; sinon systemd garde
  l'ancienne version du fichier, et `findmnt --verify` le signale par un avertissement.
- **UUID ou PARTUUID, lequel choisir ?** L'UUID suit le système de fichiers et change si tu
  le recrées ; le PARTUUID suit l'entrée de partition GPT et survit à un reformatage. Pour un
  disque de données ajouté, l'UUID est l'usage, comme dans [[blk-ajouter-disque]].
- **Que se passe-t-il si un disque sans `nofail` disparaît ?** Après 1 min 30 s d'attente,
  la valeur `DefaultDeviceTimeoutUSec` relevée dans la VM, le démarrage passe en mode
  d'urgence ; il faut alors une console, ce que [[blk-noms-nvme-cloud]] rappelle pour les
  instances cloud.

## Sources

- #link https://man7.org/linux/man-pages/man5/fstab.5.html#DESCRIPTION — fstab(5) : les six champs, LABEL, UUID, PARTUUID recommandés parce que les noms de périphérique dépendent de l'ordre de détection, `defaults`, et l'ordre `fs_passno` 1 pour la racine, 2 pour les autres.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#nofail — systemd.mount(5), systemd 257, `nofail` : montage seulement souhaité par `local-fs.target`, non ordonné avant elle, le démarrage continue.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#x-systemd.device-timeout= — systemd.mount(5), `x-systemd.device-timeout=` : temps d'attente du périphérique d'une ligne de `fstab`.
- #link https://docs.kernel.org/admin-guide/ext4.html#options — ext4, options de montage : `discard` signale au périphérique les blocs libérés, `errors=remount-ro` repasse en lecture seule sur erreur.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-fstab-generator.html — systemd-fstab-generator(8) : traduit `/etc/fstab` en unités natives au démarrage et au rechargement.
- #link https://systemd.io/ENVIRONMENT/ — Known Environment Variables, `$SYSTEMD_FSTAB` : chemin lu à la place de `/etc/fstab`, pour le débogage.
- #link https://man7.org/linux/man-pages/man8/mount.8.html#EXIT_STATUS — mount(8) : `mount -a` rend 0, 32 si tout a échoué, 64 si certains montages ont échoué et d'autres réussi ; option `nofail` (ne pas signaler un périphérique absent) et `-T`.
- #link https://man7.org/linux/man-pages/man8/findmnt.8.html#OPTIONS — findmnt(8) : `--verify` contrôle `/etc/fstab`, `--verbose` détaille.
- #link https://github.com/util-linux/util-linux/blob/master/misc-utils/findmnt-verify.c — code de `findmnt --verify` : une source ou une cible introuvable est une erreur pour toute ligne sans `noauto`, sans examen de `nofail`.
