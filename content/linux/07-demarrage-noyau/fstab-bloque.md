---
id: boot-fstab-bloque
titre: "Une ligne de fstab empêche le démarrage : pourquoi, et comment l'éviter ?"
niveau: 3
tags: [fstab, systemd, demarrage, emergency]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre le mécanisme : systemd transforme chaque ligne de `/etc/fstab` en
unité de montage requise par `local-fs.target`, et un disque absent fait échouer cette
cible au bout de 90 secondes. Il attend `nofail` pour les disques non essentiels, un
délai plus court avec `x-systemd.device-timeout=`, et des UUID plutôt que des noms
`/dev/sdX`. Ajouter un volume cloud dans fstab sans `nofail`, puis le détacher, est
l'incident classique qu'il cherche à faire raconter.

## Réponse en 30 secondes

Au démarrage, systemd-fstab-generator lit `/etc/fstab` et crée une unité `.mount` par
ligne. Par défaut, chaque montage local est requis par `local-fs.target`, que
`sysinit.target` attend. Si le périphérique n'apparaît pas, systemd l'attend 90 secondes,
puis le montage échoue, `local-fs.target` échoue avec lui, et la machine tombe en mode
emergency, sans réseau ni `sshd`. L'option `nofail` change la dépendance requise en
simple souhait : le démarrage continue sans attendre ce montage.
`x-systemd.device-timeout=` raccourcit l'attente. Désigner le disque par son UUID évite de
monter le mauvais disque quand les noms changent d'ordre.

## Comprendre

Sur un clone de la VM, la ligne
`UUID=0bad0000-0000-4000-8000-000000000000 /srv/lr07/data ext4 defaults 0 2` vise un
disque qui n'existe pas. Après `systemctl daemon-reload`, le générateur a écrit
`/run/systemd/generator/srv-lr07-data.mount`, et un lien vers cette unité est apparu dans
`local-fs.target.requires/`. Au redémarrage, la console série montre l'attente, puis
`Timed out waiting for device`, les deux `Dependency failed` en cascade, et l'arrivée en
mode emergency à 93 secondes.

Le générateur ne crée pas que le montage. Parce que le dernier champ de la ligne vaut 2,
il ajoute une dépendance vers `systemd-fsck@…`, le contrôle du système de fichiers avant
montage. C'est pourquoi la console affiche trois échecs de dépendance : le montage, la
cible, et ce contrôle qui n'avait plus de périphérique à vérifier.

```diagram
type: blocks
caption: Sans nofail, le montage est requis par local-fs.target et son échec entraîne la cible ; avec nofail, il n'est que souhaité.
nodes:
  - {id: dev, label: périphérique absent, sub: "by-uuid/0bad…", at: [1, 1], style: ext}
  - {id: mnt, label: srv-lr07-data.mount, sub: "généré depuis fstab", at: [2, 1], style: accent}
  - {id: lfs, label: local-fs.target, sub: "Requires= ou Wants=", at: [3, 1]}
  - {id: emerg, label: emergency.target, sub: "sans nofail", at: [3, 2]}
  - {id: multi, label: multi-user.target, sub: "avec nofail", at: [4, 1]}
edges:
  - dev --> mnt: 90 s puis échec
  - mnt -> lfs
  - lfs -> emerg: dépendance requise
  - lfs -> multi: dépendance souhaitée
```

Le délai vient de `DefaultDeviceTimeoutSec=`, qui vaut 90 secondes dans systemd 257 :
l'unité du périphérique attendu porte `JobRunningTimeoutUSec=1min 30s`. Pendant ce temps,
le reste du démarrage avance, mais `sysinit.target` attend `local-fs.target`, donc aucun
service ordinaire, et en particulier pas `sshd`, ne démarre. À l'échec, systemd applique la
propriété `OnFailure=emergency.target` de `local-fs.target`, avec le mode
`replace-irreversibly` : la cible emergency remplace le démarrage en cours. La page systemd.special(7) cite
le cas voisin : ce mode sert quand le contrôle d'un système de fichiers requis échoue.

Avec `nofail`, le générateur a déplacé le lien dans `local-fs.target.wants/`. systemd.mount(5)
précise que le montage n'est alors que souhaité par la cible et n'est plus ordonné avant
elle. Sur le clone, `graphical.target` a été atteint à 3,5 s et `sshd` répondait aussitôt.
Le disque restait pourtant attendu en arrière-plan : `systemctl list-jobs` montrait le
périphérique `running` et le montage `waiting`, et `systemd-analyze` annonçait
`Bootup is not yet finished` jusqu'à l'expiration des 90 secondes. Le démarrage s'est
alors déclaré fini en 1 min 30 s, avec un montage simplement inactif, sans unité en échec.

Deux options complètent `nofail`. `x-systemd.device-timeout=10s` réduit l'attente du
périphérique pour cette seule ligne. Le champ de gauche doit désigner un identifiant
stable : `UUID=` ou `PARTUUID=`, comme le fait la racine du labo, parce qu'un nom comme
`/dev/sdb` dépend de l'ordre de détection, qui change avec l'ajout d'un disque.

## Vérifie-le toi-même

Dans un clone, ajoute la ligne fautive et regarde ce que le générateur en fait.

```bash
sudo mkdir -p /srv/lr07/data
echo "UUID=0bad0000-0000-4000-8000-000000000000 /srv/lr07/data ext4 defaults 0 2" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
ls /run/systemd/generator/local-fs.target.requires/
```

- `mkdir -p` : crée le point de montage et ses parents.
- `tee -a` : ajoute la ligne en fin de fichier avec les droits de `sudo`.
- `daemon-reload` : relance les générateurs et relit les unités.
- `local-fs.target.requires/` : les liens de dépendance requise créés par le générateur.

```console
UUID=0bad0000-0000-4000-8000-000000000000 /srv/lr07/data ext4 defaults 0 2
-.mount
boot-efi.mount
srv-lr07-data.mount
```

Prédis ce que fera le redémarrage, puis regarde la console série.

```bash
sudo systemctl reboot
```

- `systemctl reboot` : redémarre proprement.

```console
[ TIME ] Timed out waiting for device dev-d…ad0000-0000-4000-8000-000000000000.
[DEPEND] Dependency failed for srv-lr07-data.mount - /srv/lr07/data.
[DEPEND] Dependency failed for local-fs.target - Local File Systems.
[DEPEND] Dependency failed for systemd-fsck…ad0000-0000-4000-8000-000000000000.
[…]
[  OK  ] Started emergency.service - Emergency Shell.
[  OK  ] Reached target emergency.target - Emergency Mode.
[…]
You are in emergency mode. After logging in, type "journalctl -xb" to view
system logs, "systemctl reboot" to reboot, or "exit"
to continue bootup.

Cannot open access to console, the root account is locked.
See sulogin(8) man page for more details.

Press Enter to continue.
```

Une fois la ligne réparée par `init=/bin/sh`, comme le montre [[boot-secours]],
remets-la avec `nofail`.

```bash
sudo sed -i "s|^#UUID=0bad.*|UUID=0bad0000-0000-4000-8000-000000000000 /srv/lr07/data ext4 defaults,nofail 0 2|" /etc/fstab
sudo systemctl daemon-reload
ls /run/systemd/generator/local-fs.target.wants/
sudo systemctl reboot
```

- `sed -i "s|…|…|"` : remplace sur place la ligne commentée par la version avec `nofail`.
- `local-fs.target.wants/` : les liens de dépendance souhaitée.

```console
srv-lr07-data.mount
systemd-fsck-root.service
systemd-remount-fs.service
```

Dès que `sshd` répond, interroge systemd, puis recommence une fois les jobs terminés.

```bash
systemctl is-system-running
systemctl list-jobs --no-pager
```

- `is-system-running` : `starting` tant que des jobs du démarrage restent en cours.
- `list-jobs` : les jobs en attente ou en cours ; `--no-pager` : écrit sans `less`.

```console
starting
JOB UNIT                                                                                      TYPE  STATE
110 srv-lr07-data.mount                                                                       start waiting
112 systemd-fsck@dev-disk-by\x2duuid-0bad0000\x2d0000\x2d4000\x2d8000\x2d000000000000.service start waiting
111 dev-disk-by\x2duuid-0bad0000\x2d0000\x2d4000\x2d8000\x2d000000000000.device               start running

3 jobs listed.
```

```bash
systemd-analyze
systemctl is-system-running
```

- `systemd-analyze` : durée du démarrage, une fois celui-ci terminé.

```console
Startup finished in 2.216s (kernel) + 1min 30.723s (userspace) = 1min 32.940s 
graphical.target reached after 3.455s in userspace.
running
```

Nettoie avec `sudo sed -i "/0bad0000/d" /etc/fstab` et `sudo rmdir /srv/lr07/data /srv/lr07`.

## Idée reçue

« Avec `nofail`, le disque absent ne coûte rien. » La machine est accessible tout de
suite, mais systemd attend toujours le périphérique jusqu'au délai, et le démarrage reste
« starting » pendant ce temps, ce qui trompe un outil qui attend sa fin. Il faut `nofail`
et un `x-systemd.device-timeout=` court pour un disque qui peut manquer.

## Relances probables

- **Pourquoi la VM n'a-t-elle pas de mot de passe root pour l'emergency ?** Les images
  cloud verrouillent root ; la réparation passe par `init=/bin/sh` ou par un disque de
  secours, voir [[boot-secours]].
- **Comment vérifier une ligne de fstab sans redémarrer ?** `sudo findmnt --verify` contrôle
  le fichier, puis `systemctl daemon-reload` et `sudo mount /point` testent le montage.
- **Et un partage NFS ?** Il dépend de `remote-fs.target` et du réseau ; l'option
  `_netdev` le signale quand le type ne suffit pas à le deviner.

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#nofail — systemd.mount(5), `nofail` : le montage n'est que souhaité par `local-fs.target` et n'est plus ordonné avant elle ; le démarrage continue sans l'attendre.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#x-systemd.device-timeout= — systemd.mount(5), `x-systemd.device-timeout=` : délai d'attente du périphérique pour une ligne de fstab.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-system.conf.html#DefaultDeviceTimeoutSec= — systemd-system.conf(5), `DefaultDeviceTimeoutSec=` : 90 s par défaut dans le gestionnaire système.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-fstab-generator.html#Description — systemd-fstab-generator(8) : traduit `/etc/fstab` en unités natives au démarrage et à chaque `daemon-reload`.
- #link https://man7.org/linux/man-pages/man8/findmnt.8.html#OPTIONS — findmnt(8), `--verify` : contrôle le contenu de la table des montages, fstab par défaut.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-fsck@.service.html#Description — systemd-fsck@.service(8) : le contrôle d'un système de fichiers est lancé au démarrage si son champ passno dans `/etc/fstab` est supérieur à zéro.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.special.html#emergency.target — systemd.special(7), `emergency.target` : utilisé quand le contrôle d'un système de fichiers requis échoue et que le démarrage ne peut continuer.
