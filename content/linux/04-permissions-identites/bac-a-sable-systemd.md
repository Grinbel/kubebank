---
id: perm-bac-a-sable-systemd
titre: "Que peut-on retirer à un service avec le bac à sable de systemd ?"
niveau: 4
tags: [systemd, sandbox, protectsystem, dynamicuser]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais durcir un service sans réécrire son code, avec les directives
de `systemd.exec`, et que tu sais ce que chacune fait réellement : un montage, un namespace,
un compte. Il attend une démarche, pas une liste apprise, et l'outil qui mesure le
résultat. Répondre « on le met dans un conteneur » sans savoir que systemd offre la même
isolation de fichiers montre qu'on ne connaît qu'un outil.

## Réponse en 30 secondes

systemd peut lancer chaque service dans son propre namespace de montage, une vue privée de
l'arborescence, et y retirer ce dont le service n'a pas besoin. `ProtectSystem=strict` monte
toute l'arborescence en lecture seule, sauf `/dev`, `/proc` et `/sys` ; `ReadWritePaths=`
rouvre en écriture les seuls répertoires utiles. `ProtectHome=yes` rend `/home`, `/root` et
`/run/user` vides et inaccessibles. `PrivateTmp=yes` donne un `/tmp` privé. `DynamicUser=yes`
crée un compte éphémère et active d'office la plupart de ces protections. `systemd-analyze
security` note chaque service et liste ce qui manque. Rien de cela ne change le code du
service.

## Comprendre

Dans la VM, un service transitoire lancé avec `ProtectSystem=strict` tente d'écrire dans
`/etc`, puis un second, avec `ReadWritePaths=/srv/lr04` en plus, écrit sous `/srv/lr04`.

```console
touch: cannot touch '/etc/lr04-x': Read-only file system
-rw-r--r-- 1 root root 0 Dec  4 09:05 /srv/lr04/ecrit-par-service
```

Le service tourne en root, avec toutes ses capabilities, et reçoit pourtant `Read-only file
system`, l'erreur `EROFS`. Ce n'est pas un contrôle de droits : avant de lancer le service,
systemd lui a créé un namespace de montage où la racine est remontée en lecture seule.
`findmnt -T /etc` lancé dans un tel service affiche `/ ro,relatime…`, alors que le même
appel sur l'hôte affiche `rw`. Le mode des fichiers et l'identité n'entrent pas en jeu, donc
même root ne passe pas. `ReadWritePaths=` ajoute dans ce namespace un montage en écriture
pour le seul chemin donné.

```diagram
type: blocks
caption: Le service voit la même arborescence que l'hôte, mais à travers ses propres montages ; chaque directive ajoute ou retire un montage dans cette vue privée.
nodes:
  - {id: svc, label: "service", sub: "namespace de montage privé", at: [1, 2], style: accent}
  - {id: root, label: "/ , /usr, /etc", sub: "ProtectSystem=strict : ro", at: [2, 1]}
  - {id: rw, label: "/srv/lr04", sub: "ReadWritePaths= : rw", at: [3, 1]}
  - {id: home, label: "/home, /root", sub: "ProtectHome=yes : vide, 000", at: [2, 2]}
  - {id: tmp, label: "/tmp", sub: "PrivateTmp=yes : privé", at: [2, 3]}
  - {id: api, label: "/dev, /proc, /sys", sub: "non touchés par strict", at: [1, 3], style: muted}
edges:
  - svc -> root
  - root -> rw: exception
  - svc -> home
  - svc -> tmp
  - svc -> api
```

Les autres directives suivent le même principe. Avec `ProtectHome=yes`, `ls -la /home`
dans le service montre un répertoire vide en mode `d---------` : systemd y a monté un
répertoire inaccessible. Avec `PrivateTmp=yes`, le fichier `/tmp/lr04-prive` créé par le
service existe pour lui, mais `ls /tmp/lr04-prive` sur l'hôte répond qu'il n'existe pas ;
il disparaît à l'arrêt du service. Ces protections visent les fuites courantes : un service
web compromis qui lit les clés ssh d'un répertoire personnel, ou qui dépose un fichier dans
un `/tmp` partagé pour piéger un autre programme.

`DynamicUser=yes` va plus loin. Il alloue un UID libre dans la plage 61184 à 65519 pour la
durée du service : le service lancé dans la VM affiche `uid=61780`, sans nom, parce que le
fichier `nsswitch.conf` de Debian 13 ne consulte que `files` et pas le module
`nss-systemd`. Il implique aussi `ProtectSystem=strict`, `ProtectHome=read-only`,
`NoNewPrivileges=` et un `/tmp` privé : un `touch /srv/lr04/dyn` y échoue avec `Read-only
file system` tant que le chemin n'est pas listé dans `ReadWritePaths=`.

Pour savoir où en est un service, `systemd-analyze security` attribue une note
d'exposition de 0 à 10. Dans la VM, `ssh.service` obtient 9,6, `UNSAFE`, avec une ligne par
directive absente. Le chiffre n'est pas un verdict : sshd doit lire les répertoires
personnels et lancer des shells, donc certaines protections lui sont interdites par
construction.

## Vérifie-le toi-même

Prédis l'issue de chaque essai avant de le lancer.

```bash
sudo mkdir -p /srv/lr04
sudo systemd-run --wait --pipe --quiet --unit lr04-sb1 -p ProtectSystem=strict touch /etc/lr04-x
sudo systemd-run --wait --pipe --quiet --unit lr04-sb2 -p ProtectSystem=strict -p ReadWritePaths=/srv/lr04 touch /srv/lr04/ecrit-par-service
ls -l /srv/lr04/ecrit-par-service
```

- `mkdir -p` : crée le répertoire s'il manque ; `ReadWritePaths=` exige qu'il existe, sinon
  le service échoue avant de démarrer.
- `systemd-run --unit lr04-sb1` : service transitoire de ce nom ; `--wait` : attend sa fin ;
  `--pipe` : relie ses sorties au terminal ; `--quiet` : sans message de systemd-run.
- `-p ProtectSystem=strict` : toute l'arborescence en lecture seule pour le service.
- `-p ReadWritePaths=/srv/lr04` : rouvre ce seul chemin en écriture.

```console
touch: cannot touch '/etc/lr04-x': Read-only file system
-rw-r--r-- 1 root root 0 Dec  4 09:05 /srv/lr04/ecrit-par-service
```

Compare la vue des montages depuis le service et depuis l'hôte.

```bash
sudo systemd-run --wait --pipe --quiet --unit lr04-sb6 -p ProtectSystem=strict findmnt -no TARGET,OPTIONS -T /etc
findmnt -no TARGET,OPTIONS -T /etc
```

- `findmnt -T /etc` : le montage qui contient `/etc`.
- `-no` : `-n` supprime l'en-tête, `-o TARGET,OPTIONS` choisit le point de montage et les options.

```console
/ ro,relatime,discard,errors=remount-ro
/ rw,relatime,discard,errors=remount-ro
```

Teste `ProtectHome=`, `PrivateTmp=` et `DynamicUser=`.

```bash
sudo systemd-run --wait --pipe --quiet --unit lr04-sb3 -p ProtectHome=yes ls -la /home
sudo systemd-run --wait --pipe --quiet --unit lr04-sb4 -p PrivateTmp=yes sh -c 'touch /tmp/lr04-prive; ls /tmp'
ls /tmp/lr04-prive
sudo systemd-run --wait --pipe --quiet --unit lr04-sb7 -p DynamicUser=yes sh -c "id; touch /srv/lr04/dyn"
```

- `-p ProtectHome=yes` : `/home`, `/root` et `/run/user` vides et inaccessibles.
- `-p PrivateTmp=yes` : un `/tmp` propre au service ; `sh -c` : exécute la chaîne donnée.
- `-p DynamicUser=yes` : un compte éphémère, avec les protections qu'il implique.
- `ls -la` : `-l` pour le format long, `-a` pour les entrées cachées.

```console
total 4
d---------  2 root root   40 Dec  4 08:35 .
drwxr-xr-x 18 root root 4096 Dec  4 08:42 ..
lr04-prive
ls: cannot access '/tmp/lr04-prive': No such file or directory
uid=61958 gid=61958 groups=61958
touch: cannot touch '/srv/lr04/dyn': Read-only file system
```

L'UID dynamique change à chaque lancement : 61780 au premier essai, 61958 ici. Mesure enfin
l'exposition de `ssh.service`, puis efface les unités en échec.

```bash
systemd-analyze security --no-pager ssh.service | tail -1
sudo systemctl reset-failed 'lr04-*'
```

- `systemd-analyze security` : note l'exposition d'un service et détaille chaque directive.
- `--no-pager` : sans pagineur ; `tail -1` : la dernière ligne, la note globale.
- `systemctl reset-failed 'lr04-*'` : efface l'état d'échec des unités de ce motif.

```console
→ Overall exposure level for ssh.service: 9.6 UNSAFE :-{
```

## Idée reçue

« Un service qui tourne en root peut écrire partout. » Dans un namespace de montage en
lecture seule, root reçoit `EROFS` comme tout le monde, parce que le refus vient du montage
et non des droits. C'est pourquoi `ProtectSystem=strict` reste utile même pour un service
qui doit démarrer en root : il retire l'écriture sans retirer l'identité.

## Relances probables

- **Comment empêcher le service de gagner des privilèges par un binaire setuid ?**
  `NoNewPrivileges=yes`, et l'ensemble bornant ; voir [[perm-no-new-privs]].
- **Comment le service écoute-t-il sur le port 80 sous un compte dynamique ?**
  `AmbientCapabilities=CAP_NET_BIND_SERVICE` ; voir [[perm-capabilities]].
- **Où le service écrit-il son état avec `DynamicUser=` ?** Dans `StateDirectory=`, un
  répertoire sous `/var/lib` que systemd crée pour lui et exclut de `ProtectSystem=`.

## Ce qui distingue une réponse senior

Un senior procède par itération mesurée : il active `ProtectSystem=strict`, `ProtectHome=`,
`PrivateTmp=` et `NoNewPrivileges=`, relance, lit le journal du service pour chaque
`EROFS` ou `EACCES`, puis rouvre le strict nécessaire avec `ReadWritePaths=` ou
`StateDirectory=`. Il garde un drop-in séparé pour ce durcissement, pour qu'une mise à jour
du paquet ne l'écrase pas. Il connaît aussi les limites : `ProtectHome=` ne protège rien si
les données sont hors de `/home`, ces directives ne filtrent ni le réseau ni les appels
système, et un UID dynamique recyclé peut retrouver des fichiers laissés par un service
précédent si on lui ouvre un chemin persistant. La note de `systemd-analyze security` sert
à suivre une progression, pas à comparer deux services aux besoins différents.

## Sources

- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#ProtectSystem= — systemd.exec(5), `ProtectSystem=` : `strict` monte toute l'arborescence en lecture seule sauf /dev, /proc et /sys ; impliqué par DynamicUser=.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#ReadWritePaths= — systemd.exec(5), `ReadWritePaths=` : chemins rendus accessibles en écriture dans le namespace du service.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#ProtectHome= — systemd.exec(5), `ProtectHome=` : /home, /root et /run/user rendus vides et inaccessibles ; aucune protection pour des données hors de ces chemins.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#PrivateTmp= — systemd.exec(5), `PrivateTmp=` : /tmp et /var/tmp privés, effacés à l'arrêt du service.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#DynamicUser= — systemd.exec(5), `DynamicUser=` : UID éphémère de la plage 61184 à 65519, nommé par nss-systemd ; implique ProtectSystem=strict, ProtectHome=read-only, NoNewPrivileges= et un /tmp privé.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-analyze.html#systemd-analyze%20security%20%5BUNIT...%5D — systemd-analyze(1), `security` : note d'exposition d'un service et détail par directive.
- #link https://man7.org/linux/man-pages/man7/mount_namespaces.7.html#DESCRIPTION — mount_namespaces(7) : chaque namespace de montage a sa propre liste de montages, invisible des autres.
