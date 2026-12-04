---
id: diag-ce-qui-a-change
titre: "On te dit que « rien n'a changé » sur la machine : comment retrouves-tu ce qui a changé ?"
niveau: 4
tags: [apt, dpkg, journal, changements]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne crois pas « rien n'a changé » sur parole, et que tu sais où une
machine Debian garde la trace de ses changements : paquets, fichiers de configuration,
commandes passées par `sudo`, redémarrages. Il attend une recherche bornée dans le temps,
à partir de l'heure où le symptôme est apparu. Le candidat qui part dans le code de
l'application sans regarder les mises à jour automatiques de la nuit inquiète.

## Réponse en 30 secondes

Je pars de l'heure du premier symptôme et je cherche tout ce qui a bougé juste avant. Les
paquets d'abord : `/var/log/apt/history.log` dit quelle commande a installé ou mis à jour
quoi, et par qui ; `/var/log/dpkg.log` donne chaque paquet avec sa version. Puis les
fichiers : `find /etc -mmin` trié par date. Puis les gestes humains : le journal garde chaque
commande passée par `sudo`. Enfin les redémarrages avec `journalctl --list-boots`, les
services en échec avec `systemctl --failed`, et après une mise à jour de bibliothèque, les
démons pas encore redémarrés, que `needrestart` détecte. Je regarde aussi hors de la
machine : déploiement, image, configuration cloud.

## Comprendre

Dans un clone de la VM, un administrateur installe `jq` et dépose une ligne de configuration
dans `/etc/ssh/sshd_config.d/lr12.conf`, puis recharge `sshd`. Il dira ensuite que rien n'a
changé. La machine, elle, a tout noté, à 09:26:12 et 09:26:13, dans quatre endroits
différents.

```diagram
type: blocks
caption: Chaque type de changement laisse sa trace ; on les croise sur une même fenêtre de temps.
nodes:
  - {id: q, label: "symptôme à 09:30", sub: "que s'est-il passé avant ?", at: [1, 2], style: accent}
  - {id: apt, label: "apt history.log", sub: "commande, demandeur", at: [2, 1], style: store}
  - {id: dpkg, label: dpkg.log, sub: "paquet et version", at: [3, 1], style: store}
  - {id: etc, label: "find /etc -mmin", sub: "dates de modification", at: [2, 2], style: store}
  - {id: sudo, label: "journal, _COMM=sudo", sub: "qui a lancé quoi", at: [3, 2], style: store}
  - {id: boot, label: "journalctl --list-boots", sub: "redémarrages", at: [2, 3], style: store}
  - {id: ext, label: hors de la machine, sub: "déploiement, cloud", at: [3, 3], style: ext}
edges:
  - q -> apt
  - q -> etc
  - q -> boot
  - apt -> dpkg: par paquet
  - etc -> sudo: qui l'a fait
  - boot -> ext: et ailleurs
```

`history.log` est écrit par apt à chaque opération : date de début et de fin, ligne de
commande, compte qui l'a demandée, liste des paquets installés ou mis à jour avec leurs
versions. `dpkg.log` est plus bas niveau : une ligne par changement d'état de chaque paquet,
y compris ceux installés sans apt.

`find /etc -mmin -15` liste les fichiers modifiés depuis quinze minutes. Dans le clone, la
liste commence par une quinzaine de fichiers datés de 09:20, le démarrage du clone, que
cloud-init a régénérés : nom d'hôte, clés d'hôte ssh, identifiant de machine. Trier par date
avec `-printf '%TT %p\n'` sépare ce bruit du changement cherché, `lr12.conf` à 09:26:13. Une
date de modification se falsifie, et un fichier hors de `/etc` échappe à la recherche : c'est
un indice rapide, pas une preuve, et la gestion de configuration reste la vraie source.

Le journal de `sudo` est la trace la plus parlante. Chaque commande y est notée avec le
compte, le répertoire courant et la commande exacte, y compris le `tee` qui a écrit le
fichier de configuration et le `systemctl reload ssh`. Un changement fait en root sans
`sudo`, dans un shell ouvert depuis longtemps, n'y apparaît pas : c'est une raison de plus
pour imposer `sudo`.

Les redémarrages comptent aussi, parce qu'une configuration modifiée sans être appliquée ne
prend effet qu'au démarrage suivant. `journalctl --list-boots` les liste quand le journal est
persistant. À l'inverse, une bibliothèque mise à jour n'est pas utilisée par les démons
déjà lancés avant leur redémarrage : `needrestart`, absent de la VM, liste ces démons. Enfin,
beaucoup de changements viennent de l'extérieur : un nouveau déploiement, une modification de
groupe de sécurité, un changement de type d'instance. Ils se lisent dans les outils de
déploiement et les journaux d'audit du fournisseur cloud.

## Vérifie-le toi-même

Dans un clone, fais les deux changements.

```bash
sudo apt-get update -qq; sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq jq
echo "MaxSessions 2" | sudo tee /etc/ssh/sshd_config.d/lr12.conf; sudo systemctl reload ssh
```

- `apt-get update -qq` : met à jour la liste des paquets, très silencieusement.
- `DEBIAN_FRONTEND=noninteractive` : aucune question pendant l'installation.
- `install -y` : répond oui d'avance ; `-qq` : sortie réduite.
- `tee` : écrit son entrée dans le fichier, ici avec les droits de root.
- `systemctl reload ssh` : demande à `sshd` de relire sa configuration.

Cherche maintenant comme un enquêteur. Les paquets d'abord.

```bash
sudo tail -n 5 /var/log/apt/history.log | cut -c1-150
grep -E " (install|upgrade) " /var/log/dpkg.log | tail -3
```

- `tail -n 5` : les cinq dernières lignes ; `cut -c1-150` : tronque les lignes longues.
- `grep -E` : garde les lignes d'installation ou de mise à jour.

```console
Start-Date: 2026-12-04  09:26:12
Commandline: apt-get install -y -qq jq
Requested-By: admin (1000)
Install: libonig5:amd64 (6.9.9-1+b1, automatic), jq:amd64 (1.7.1-6+deb13u4), libjq1:amd64 (1.7.1-6+deb13u4, automatic)
End-Date: 2026-12-04  09:26:13
2026-12-04 09:26:12 install libonig5:amd64 <none> 6.9.9-1+b1
2026-12-04 09:26:12 install libjq1:amd64 <none> 1.7.1-6+deb13u4
2026-12-04 09:26:12 install jq:amd64 <none> 1.7.1-6+deb13u4
```

Puis les fichiers de configuration. Prédis combien de fichiers sortiront.

```bash
sudo find /etc -type f -mmin -15 -printf '%TT %p\n' | sort
```

- `-type f` : fichiers ordinaires ; `-mmin -15` : modifiés il y a moins de quinze minutes.
- `-printf '%TT %p\n'` : heure de modification puis chemin ; `sort` : trie par heure.

```console
09:20:50.9600000000 /etc/hostname
09:20:50.9640000000 /etc/netplan/50-cloud-init.yaml
09:20:51.3880000000 /etc/machine-id
[…]
09:20:54.3720000000 /etc/ssh/ssh_host_ed25519_key.pub
09:20:54.5440000000 /etc/apt/mirrors/debian.list
09:20:54.5520000000 /etc/apt/mirrors/debian-security.list
09:20:54.5560000000 /etc/timezone
09:26:13.2979748380 /etc/ld.so.cache
09:26:13.5299788310 /etc/ssh/sshd_config.d/lr12.conf
```

Puis les gestes humains, les services en échec et les démarrages.

```bash
sudo journalctl --since 09:25 _COMM=sudo -o short --no-pager | grep COMMAND | cut -c1-150
systemctl --failed --no-pager; journalctl --list-boots --no-pager
```

- `journalctl --since 09:25` : à partir de cette heure ; `_COMM=sudo` : messages de `sudo`.
- `-o short` : format classique ; `--no-pager` : sans pager.
- `systemctl --failed` : unités en échec ; `--list-boots` : démarrages connus du journal.

```console
Dec 04 09:26:01 labo sudo[1683]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/journalctl -u lr12-lot.service --no-pager -o short --since 
Dec 04 09:26:11 labo sudo[1702]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/apt-get update -qq
Dec 04 09:26:11 labo sudo[1721]:    admin : PWD=/home/admin ; USER=root ; ENV=DEBIAN_FRONTEND=noninteractive ; COMMAND=/usr/bin/apt-get install -y -qq
Dec 04 09:26:13 labo sudo[1788]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/tee /etc/ssh/sshd_config.d/lr12.conf
Dec 04 09:26:13 labo sudo[1791]:    admin : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/systemctl reload ssh
[…]
  UNIT LOAD ACTIVE SUB DESCRIPTION

0 loaded units listed.
IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY
  0 049cbe1b5d114974a0db31addd6c22a3 Fri 2026-12-04 09:20:50 UTC Fri 2026-12-04 09:26:34 UTC
```

Le clone se supprime entier à la fin, ce qui efface ces changements.

## Idée reçue

« Si personne n'a touché la machine, rien n'a changé. » Les mises à jour automatiques, un
certificat qui expire, un disque qui se remplit, un voisin bruyant sur l'hyperviseur ou un
déploiement d'une autre équipe changent la machine sans geste humain. La question utile
n'est pas « qui a touché ? » mais « qu'est-ce qui est différent d'hier ? ».

## Relances probables

- **Comment savoir si un démon utilise encore une ancienne bibliothèque ?** `needrestart`
  liste les démons à redémarrer après une mise à jour de bibliothèque. À la main, les
  bibliothèques supprimées encore chargées apparaissent marquées « (deleted) » dans
  `/proc/PID/maps`.
- **Et si le journal n'est pas persistant ?** Sans `Storage=persistent` ou sans
  `/var/log/journal`, le journal vit en mémoire et disparaît au redémarrage : on perd la
  trace des démarrages précédents. C'est un réglage à poser avant l'incident.
- **Qu'est-ce qui a changé côté réseau ?** Une règle de pare-feu, une route ou un DNS ; la
  démarche réseau est décrite dans [[dep-methode]].

## Ce qui distingue une réponse senior

Un senior part de l'heure du premier symptôme mesurée par la supervision, pas de celle du
premier ticket, et borne sa recherche sur cette fenêtre. Il sait que les traces locales sont
incomplètes : un shell root ouvert échappe au journal de `sudo`, une date de modification se
change, un `history.log` tourne. Il cherche donc aussi la source de vérité, gestion de
configuration ou dépôt Git, et propose d'en faire l'unique chemin de changement. Il pense
enfin aux changements qui ne sont pas sur la machine, côté hyperviseur, réseau ou
dépendance externe.

## Sources

- #link https://manpages.debian.org/trixie/dpkg/dpkg.1.en.html#FILES — dpkg(1), `/var/log/dpkg.log` : journal par défaut des changements d'état des paquets.
- #link https://manpages.debian.org/trixie/needrestart/needrestart.1.en.html#DESCRIPTION — needrestart(1) : vérifie quels démons doivent être redémarrés après une mise à jour de bibliothèque.
- #link https://man7.org/linux/man-pages/man1/find.1.html#EXPRESSION — find(1), `-mmin`, `-type` et `-printf` avec `%T` : sélection par date de modification et affichage de cette date.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#COMMANDS — journalctl(1), `--list-boots` : liste des démarrages enregistrés dans le journal.
- #link https://man7.org/linux/man-pages/man5/journald.conf.5.html#OPTIONS — journald.conf(5), `Storage=` : journal en mémoire ou persistant sur disque dans `/var/log/journal`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_maps.5.html#DESCRIPTION — proc_pid_maps(5) : régions mappées d'un processus, avec le chemin du fichier, marqué « (deleted) » si le fichier a été supprimé.
