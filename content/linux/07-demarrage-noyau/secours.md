---
id: boot-secours
titre: "Le système ne démarre plus : comment entrer en mode secours ?"
niveau: 3
tags: [demarrage, rescue, emergency, grub]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les niveaux de secours, du plus complet au plus nu, et la façon de les
demander : `systemd.unit=rescue.target`, `emergency`, `init=/bin/sh`. Il vérifie surtout
que tu connais l'obstacle des VM cloud : pas d'écran, et un compte root verrouillé qui
rend les modes de systemd inutilisables. Proposer « je redémarre en mode single » sans
savoir comment on y accède sur une instance distante est la réponse qui inquiète.

## Réponse en 30 secondes

On choisit le mode de secours sur la ligne de commande du noyau, en éditant l'entrée au
menu GRUB avec `e`. `systemd.unit=rescue.target` monte les systèmes de fichiers et ouvre
un shell root avec le strict minimum de services. `emergency` ouvre un shell avant même
les montages, la racine encore en lecture seule ; systemd y tombe tout seul quand un
montage obligatoire échoue. Les deux demandent le mot de passe root, et sur une image
cloud où root est verrouillé, ils refusent. `init=/bin/sh` contourne systemd : le noyau
lance directement un shell root, sans mot de passe. Sur une VM cloud, tout cela passe par
la console série du fournisseur.

## Comprendre

Sur un clone de la VM de labo, une ligne de fstab vers un disque absent a fait tomber le
démarrage en mode emergency. La console série affiche alors : `Cannot open access to
console, the root account is locked.`, puis `Press Enter to continue.` Appuyer sur
Entrée relance la suite du démarrage, qui échoue de nouveau sur le même montage et revient
au même message. Sans mot de passe root, le mode emergency est
une impasse, et c'est le cas par défaut des images cloud Debian, où le compte root est
verrouillé.

```diagram
type: blocks
caption: Plus on descend, moins il y a de services ; rescue et emergency demandent le mot de passe root, init=/bin/sh non.
nodes:
  - {id: multi, label: multi-user.target, sub: "fonctionnement normal", at: [1, 1], style: muted}
  - {id: rescue, label: rescue.target, sub: "montages faits, mot de passe", at: [2, 1]}
  - {id: emerg, label: emergency.target, sub: "racine ro, mot de passe", at: [3, 1]}
  - {id: sh, label: "init=/bin/sh", sub: "ni systemd ni mot de passe", at: [3, 2], style: accent}
  - {id: brk, label: "break= (initramfs)", sub: "avant la vraie racine", at: [2, 2]}
edges:
  - multi -> rescue: systemd.unit=rescue.target
  - rescue -> emerg: emergency
  - emerg -> sh: init=/bin/sh
  - sh -> brk: plus bas encore
```

`rescue.target` correspond à l'ancien mode mono-utilisateur. Il tire `sysinit.target`,
donc les montages de fstab, les modules et les sysctls, puis lance un shell sur la
console. Sur le clone, après le mot de passe root, `systemctl is-system-running` répond
`maintenance` et les seules cibles actives sont celles du système de base. Le réseau et
`sshd` ne sont pas démarrés : on ne s'y connecte qu'à la console.

`emergency.target` va plus loin. La page systemd.special(7) précise qu'il ne tire aucun
autre service ni montage, et qu'il est utilisé quand le contrôle d'un système de fichiers
requis échoue. Les deux modes passent par `sulogin`, qui demande le mot de passe root et refuse
si le compte est verrouillé.

`init=/bin/sh` agit un étage plus bas. L'initramfs monte la racine en lecture seule, puis
exécute `/bin/sh` à la place de `/sbin/init`. Le shell devient le PID 1, sans systemd,
sans journal et sans mot de passe. On remonte la racine en écriture, on corrige le
fichier fautif, on force l'écriture sur disque avec `sync`, puis on redémarre par
`echo b > /proc/sysrq-trigger`, car `reboot` passe par systemd, absent ici. C'est ainsi
que le clone a été réparé.

Pour une VM cloud, l'accès à la console série est la condition de tout cela. Le labo a
dû faire apparaître le menu GRUB, masqué par `GRUB_TIMEOUT=0` dans l'image cloud, et
l'activer sur le port série. Chez un fournisseur, l'alternative est de détacher le disque
pour le monter sur une autre instance et le corriger.

## Vérifie-le toi-même

Dans un clone, au menu GRUB sur la console série, la touche `e` édite l'entrée. Ajoute
`systemd.unit=rescue.target` en fin de ligne `linux`, puis démarre avec `Ctrl-x`. Le
clone avait reçu un mot de passe root pour l'essai. Prédis si `sshd` répondra.

```console
[  OK  ] Started rescue.service - Rescue Shell.
[  OK  ] Reached target rescue.target - Rescue Mode.
You are in rescue mode. After logging in, type "journalctl -xb" to view
system logs, "systemctl reboot" to reboot, or "exit"
to continue bootup.
Enter root password for system maintenance
(or press Control-D to continue): 
```

```bash
systemctl is-system-running
systemctl list-units --type=target --state=active --no-pager --no-legend
```

- `is-system-running` : état global du gestionnaire de services.
- `list-units --type=target --state=active` : les cibles atteintes.
- `--no-pager` : sans `less` ; `--no-legend` : sans en-tête ni bas de tableau.

```console
maintenance
  local-fs-pre.target loaded active active Preparation for Local File Systems
  local-fs.target     loaded active active Local File Systems
  network-pre.target  loaded active active Preparation for Network
  nss-lookup.target   loaded active active Host and Network Name Lookups
  rescue.target       loaded active active Rescue Mode
  swap.target         loaded active active Swaps
  sysinit.target      loaded active active System Initialization
  time-set.target     loaded active active System Time Set
```

Ni `network.target` ni `multi-user.target` : `sshd` ne répondra pas. Avec un compte root
verrouillé, le même mode affiche à la place `Cannot open access to console, the root
account is locked.`

Démarre maintenant avec `init=/bin/sh` ajouté à la ligne `linux`, de la même façon.

```console
Begin: Running /scripts/init-bottom ... done.
/bin/sh: 0: can't access tty; job control turned off
# echo $$
1
# mount | grep -E ' / | /proc '
proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)
/dev/vda1 on / type ext4 (ro,relatime)
```

Le shell est le PID 1 et la racine est en lecture seule. Répare, puis redémarre.

```bash
mount -o remount,rw /
sed -i 's|^UUID=0bad.*|#&|' /etc/fstab
sync
echo b > /proc/sysrq-trigger
```

- `mount -o remount,rw /` : remonte la racine en écriture, sans la démonter.
- `sed -i 's|^UUID=0bad.*|#&|'` : commente la ligne fautive ; `&` reprend la ligne
  trouvée.
- `sync` : écrit sur le disque les données encore en mémoire.
- `echo b > /proc/sysrq-trigger` : redémarre aussitôt, sans démonter.

```console
[   77.296607] EXT4-fs (vda1): re-mounted 1754ee4a-7ecc-4d3a-97dd-b20eea74dce8 r/w.
[   83.470241] sysrq: Resetting
```

## Idée reçue

« En cas de pépin, je passerai en mode single-user. » Ce mode est `rescue.target`, qui
demande le mot de passe root. Sur une image cloud, ce mot de passe n'existe pas : il faut
prévoir `init=/bin/sh` par la console série, ou un disque de secours, avant le jour de la
panne.

## Relances probables

- **Pourquoi la racine est-elle en lecture seule dans `init=/bin/sh` ?** L'initramfs l'a
  montée avec `ro`, comme toujours, et c'est systemd qui la remonte normalement en
  écriture ; voir [[boot-sequence]].
- **Et si même l'initramfs échoue ?** `break=premount` ouvre un shell dans l'initramfs
  avant la recherche de la racine ; voir [[boot-initramfs]].
- **Comment éviter d'en arriver là pour une ligne de fstab ?** Avec `nofail` sur les
  disques non essentiels ; voir [[boot-fstab-bloque]].

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/systemd.special.html#rescue.target — systemd.special(7), `rescue.target` : système de base et montages, shell de secours, demandé par `systemd.unit=rescue.target`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.special.html#emergency.target — systemd.special(7), `emergency.target` : aucun autre service ni montage, utilisé quand le contrôle d'un système de fichiers requis échoue.
- #link https://www.freedesktop.org/software/systemd/man/257/kernel-command-line.html#systemd.unit= — kernel-command-line(7), `systemd.unit=` : l'unité à démarrer au lieu de `default.target`.
- #link https://docs.kernel.org/admin-guide/kernel-parameters.html#the-kernel-s-command-line-parameters — The kernel's command-line parameters, `init=` : exécute ce programme à la place de `/sbin/init`.
- #link https://docs.kernel.org/admin-guide/sysrq.html#what-are-the-command-keys — Linux Magic System Request Key Hacks, touche `b` : redémarrage immédiat sans synchroniser ni démonter les disques.
- #link https://man7.org/linux/man-pages/man8/sulogin.8.html — sulogin(8) : la connexion mono-utilisateur demande le mot de passe root ; seule l'option `--force` ouvre un shell sans mot de passe quand le compte root est verrouillé.
