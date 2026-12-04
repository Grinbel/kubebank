---
id: perm-no-new-privs
titre: "Comment empêcher un processus de gagner des privilèges, même par un binaire setuid ?"
niveau: 4
tags: [no-new-privs, nosuid, capabilities, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les verrous qui ferment la seule porte d'élévation du noyau,
l'`execve` d'un binaire setuid ou doté de capabilities. Il attend no_new_privs, le montage
`nosuid` et l'ensemble bornant, avec le niveau où chacun agit. Proposer de « supprimer
sudo » ou de « surveiller les logs » sans verrou technique est la réponse qui inquiète.

## Réponse en 30 secondes

Un processus ne gagne des privilèges qu'à l'`execve` d'un fichier setuid, setgid ou doté
de capabilities. Trois verrous ferment cette porte. L'attribut no_new_privs, posé par
`prctl(PR_SET_NO_NEW_PRIVS)`, `setpriv --no-new-privs` ou `NoNewPrivileges=yes` dans
systemd, s'hérite à chaque `fork` et `execve` et ne s'enlève jamais : les bits setuid et les
capabilities de fichier deviennent sans effet. Le montage `nosuid` fait de même pour tous
les fichiers d'un système de fichiers. L'ensemble bornant, `CapabilityBoundingSet=`, plafonne
les capabilities même d'un processus root. Kubernetes expose le premier sous le nom
`allowPrivilegeEscalation: false`.

## Comprendre

Dans la VM, le compte d'administration a le droit de tout lancer avec sudo. Il pose
no_new_privs sur sa propre commande, puis demande `sudo id`.

```console
NoNewPrivs:	0
NoNewPrivs:	1
sudo: The "no new privileges" flag is set, which prevents sudo from running as root.
sudo: If sudo is running in a container, you may need to adjust the container configuration to disable the flag.
```

La ligne `NoNewPrivs` de `/proc/self/status` passe de 0 à 1 sous `setpriv`. Ensuite, le
noyau exécute bien `/usr/bin/sudo`, mais sans appliquer son bit setuid : sudo démarre avec
l'UID effectif de l'appelant, s'en aperçoit et abandonne. La règle sudoers, pourtant
favorable, n'est jamais lue. Le même refus apparaît dans un service lancé avec
`NoNewPrivileges=yes`, et chez chacun de ses descendants, parce que l'attribut se transmet à
travers `fork` et `execve` et qu'aucun appel ne permet de le retirer.

```diagram
type: blocks
caption: Trois verrous agissent à trois niveaux ; chacun rend inopérant le gain de privilèges de l'execve, pour un processus, un système de fichiers ou un plafond de capabilities.
nodes:
  - {id: exe, label: "execve d'un binaire", sub: "setuid ou capabilities", at: [2, 1], style: accent}
  - {id: nnp, label: "no_new_privs", sub: "attribut du processus, hérité", at: [1, 2]}
  - {id: ns, label: "montage nosuid", sub: "attribut du système de fichiers", at: [2, 2]}
  - {id: bnd, label: "ensemble bornant", sub: "plafond des capabilities", at: [3, 2]}
  - {id: r1, label: "setuid ignoré", sub: "euid inchangé", at: [1, 3], style: muted}
  - {id: r2, label: "setuid ignoré", sub: "sur ce montage", at: [2, 3], style: muted}
  - {id: r3, label: "capabilities retirées", sub: "même pour root", at: [3, 3], style: muted}
edges:
  - exe -> nnp
  - exe -> ns
  - exe -> bnd
  - nnp -> r1
  - ns -> r2
  - bnd -> r3
```

Le montage `nosuid` agit sur les fichiers plutôt que sur les processus. Sur un tmpfs monté
avec cette option sous `/srv/lr04/mnt`, une copie de `id` en `-rwsr-xr-x` lancée par bob
affiche `uid=1002(bob)` sans `euid=0` : le noyau ignore le bit. On monte ainsi `/tmp`,
`/home` ou un volume de données, où personne n'a de raison légitime de déposer un
exécutable setuid.

L'ensemble bornant traite le cas de root lui-même. Un service lancé en root avec
`CapabilityBoundingSet=CAP_NET_BIND_SERVICE` garde l'UID 0, mais ses capabilities effectives
se réduisent à ce seul masque, `0000000000000400`. Il ne peut plus lire un fichier en mode
000, puisque `CAP_DAC_OVERRIDE` a disparu, et il reçoit `Permission denied` comme
n'importe quel compte. Aucun `execve` ne peut ensuite rendre ce qui a quitté le bornant,
pas même celui d'un binaire setuid root, parce que le permis du fichier est lui aussi
croisé avec le bornant.

Ces verrous se combinent avec les autres défenses. no_new_privs est d'ailleurs la condition
qui permet à un processus sans privilège de poser un filtre seccomp. Un tel filtre survit à
l'`execve` et change le comportement du programme lancé ensuite ; sans no_new_privs, il
pourrait tromper un programme setuid et lui faire prendre une mauvaise décision en root.

## Vérifie-le toi-même

Prédis la valeur de `NoNewPrivs` dans chacun des deux cas, puis l'issue de `sudo id`.

```bash
grep NoNewPrivs /proc/self/status
setpriv --no-new-privs grep NoNewPrivs /proc/self/status
setpriv --no-new-privs sudo id
sudo systemd-run --unit lr04-nnp -p User=admin -p NoNewPrivileges=yes --wait --pipe --quiet sudo id
```

- `setpriv --no-new-privs` : pose l'attribut no_new_privs, puis exécute la commande.
- `systemd-run --unit lr04-nnp` : service transitoire de ce nom ; `-p User=admin` : sous le
  compte d'administration ; `-p NoNewPrivileges=yes` : avec l'attribut.
- `--wait` : attend la fin ; `--pipe` : relie les sorties au terminal ; `--quiet` : sans
  messages de systemd-run.

```console
NoNewPrivs:	0
NoNewPrivs:	1
sudo: The "no new privileges" flag is set, which prevents sudo from running as root.
sudo: If sudo is running in a container, you may need to adjust the container configuration to disable the flag.
sudo: The "no new privileges" flag is set, which prevents sudo from running as root.
sudo: If sudo is running in a container, you may need to adjust the container configuration to disable the flag.
```

Monte un petit tmpfs `nosuid` et lances-y une copie setuid de `id` en tant que bob.

```bash
sudo mkdir -p /srv/lr04/mnt
sudo mount -t tmpfs -o nosuid,size=16m lr04 /srv/lr04/mnt
sudo cp /usr/bin/id /srv/lr04/mnt/id-suid
sudo chmod 4755 /srv/lr04/mnt/id-suid
findmnt -no OPTIONS /srv/lr04/mnt
sudo -u bob /srv/lr04/mnt/id-suid
sudo umount /srv/lr04/mnt
```

- `mount -t tmpfs` : un système de fichiers en mémoire ; `-o nosuid,size=16m` : bits setuid
  ignorés, 16 Mio au plus ; `lr04` : nom de la source, libre pour un tmpfs.
- `chmod 4755` : setuid devant `rwxr-xr-x` ; `sudo -u bob` : lance la copie sous bob.
- `findmnt -no OPTIONS` : affiche seulement (`-o`) la colonne des options, sans en-tête (`-n`).
- `umount` : démonte le tmpfs, ce qui efface son contenu.

```console
rw,nosuid,relatime,size=16384k,inode64
uid=1002(bob) gid=1003(bob) groups=1003(bob)
```

Enfin, réduis l'ensemble bornant d'un service root et prédis s'il lit un fichier en 000.

```bash
echo secret | sudo tee /srv/lr04/secret000 >/dev/null
sudo chmod 000 /srv/lr04/secret000
sudo systemd-run --unit lr04-bnd -p CapabilityBoundingSet=CAP_NET_BIND_SERVICE --wait --pipe --quiet cat /srv/lr04/secret000
sudo systemd-run --unit lr04-bnd2 -p CapabilityBoundingSet=CAP_NET_BIND_SERVICE --wait --pipe --quiet grep -E 'Cap(Eff|Bnd)|^Uid' /proc/self/status
```

- `chmod 000` : aucun droit pour personne ; seul `CAP_DAC_OVERRIDE` permet encore de lire.
- `-p CapabilityBoundingSet=CAP_NET_BIND_SERVICE` : ne garde que cette capability dans le bornant.
- `grep -E 'Cap(Eff|Bnd)|^Uid'` : expression étendue qui garde les lignes `CapEff`, `CapBnd` et `Uid`.

```console
cat: /srv/lr04/secret000: Permission denied
Uid:	0	0	0	0
CapEff:	0000000000000400
CapBnd:	0000000000000400
```

## Idée reçue

« Un processus qui tourne sous un compte ordinaire ne peut pas devenir root, donc
no_new_privs ne sert à rien pour lui. » C'est précisément pour lui qu'il sert : un compte
ordinaire devient root par un binaire setuid, `sudo`, `su`, `passwd` ou un programme
vulnérable. no_new_privs ferme ce chemin pour tout l'arbre de processus, ce qu'aucun réglage
de sudoers ne fait.

## Relances probables

- **Comment exprime-t-on cela dans un Pod ?** `allowPrivilegeEscalation: false` pose
  no_new_privs sur le processus du conteneur ; voir [[sec-securitycontext]].
- **no_new_privs empêche-t-il un service de demander quelque chose à un autre processus
  privilégié ?** Non : systemd précise que `NoNewPrivileges=` n'agit pas sur ce qu'un service
  obtient par `systemd-run`, `at`, `crontab` ou un autre service joint par IPC.
- **Que retirer d'autre à un service ?** Des pans entiers du système de fichiers, avec le
  bac à sable de systemd ; voir [[perm-bac-a-sable-systemd]].

## Ce qui distingue une réponse senior

Un senior situe chaque verrou et sa limite. no_new_privs bloque l'élévation par `execve`,
pas une faille du noyau ni un service privilégié joint par une socket : il se combine avec
un ensemble bornant réduit et un filtre seccomp. `nosuid` protège un montage, pas un
binaire setuid resté sur `/usr`. Il sait aussi que no_new_privs casse ce qui dépend d'un
setuid, comme `sudo`, `su` ou `newgrp`, tous trois setuid root sur Debian 13 : on le teste
avant de le poser partout. Enfin, il vérifie les trois colonnes `NoNewPrivs`, `CapBnd` et
`CapEff` dans `/proc/<pid>/status` du service réel, plutôt que de faire confiance à l'unité.

## Sources

- #link https://docs.kernel.org/userspace-api/no_new_privs.html — No New Privileges Flag : bit hérité à travers fork, clone et execve, impossible à retirer ; setuid, setgid et capabilities de fichier sans effet ; condition pour seccomp sans privilège.
- #link https://man7.org/linux/man-pages/man2/PR_SET_NO_NEW_PRIVS.2const.html#DESCRIPTION — PR_SET_NO_NEW_PRIVS(2const) : l'appel prctl qui pose l'attribut, hérité et définitif.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : bits setuid et capabilities ignorés sous no_new_privs ou sur un montage nosuid.
- #link https://man7.org/linux/man-pages/man1/setpriv.1.html#OPTIONS — setpriv(1), `--no-new-privs` : pose le bit avant d'exécuter la commande.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#NoNewPrivileges= — systemd.exec(5), `NoNewPrivileges=` : le service et ses enfants ne gagnent plus de privilèges par execve ; sans effet sur ce qui est obtenu par systemd-run, at, crontab ou IPC.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#CapabilityBoundingSet= — systemd.exec(5), `CapabilityBoundingSet=` : ensemble bornant du service, qui réduit aussi les ensembles effectif, permis et héritable.
- #link https://man7.org/linux/man-pages/man8/mount.8.html#FILESYSTEM-INDEPENDENT_MOUNT_OPTIONS — mount(8), option `nosuid` : bits set-user-ID et set-group-ID sans effet sur ce montage.
