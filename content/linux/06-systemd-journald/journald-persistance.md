---
id: sysd-journald-persistance
titre: "Où journald garde-t-il les journaux, et pourquoi disparaissent-ils parfois au redémarrage ?"
niveau: 3
tags: [journald, persistance, storage, rate-limit]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux emplacements du journal, en mémoire sous `/run`
et sur disque sous `/var`, et la règle qui choisit entre les deux. Il attend la
limitation de taille, la limitation de débit et le transfert vers syslog. Ne pas savoir
pourquoi `journalctl -b -1` répond qu'il n'y a pas de démarrage précédent, alors que
c'est la première chose dont on a besoin après un plantage, inquiète.

## Réponse en 30 secondes

journald écrit soit en mémoire, dans `/run/log/journal`, perdu à l'arrêt, soit sur
disque, dans `/var/log/journal`. L'option `Storage=` décide. En systemd 257, celui de
Debian 13, elle vaut `auto` par défaut : le journal est persistant seulement si le
répertoire `/var/log/journal` existe. Le paquet systemd de Debian le crée à
l'installation, mais une image minimale, un conteneur ou un système où on l'a supprimé
restent en mémoire, et `journalctl --list-boots` ne montre alors qu'un démarrage. Sur
disque, la taille est bornée par `SystemMaxUse=`, 10 % du système de fichiers et au plus
4 Gio par défaut. journald limite aussi le débit de chaque service, et peut transférer
chaque message à un démon syslog.

## Comprendre

Le clone de la VM de labo a servi de terrain. Le réglage persistant du labo y a été
retiré et le répertoire `/var/log/journal` déplacé ailleurs, puis journald relancé : le
journal actif passe sous `/run`.

```console
$ journalctl --header -n0 | grep "File path"
File path: /run/log/journal/3f982ca4d4444c77b27afdb273c9ea75/system.journal
```

Après un redémarrage, `journalctl --list-boots` ne connaît que le démarrage en cours.
Tout ce qui précède a disparu avec la mémoire. On recrée alors le répertoire, on demande
à journald de basculer sur le disque, et on redémarre encore une fois.

```console
$ journalctl --list-boots --no-pager
IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY
 -1 4c6734f5b9cc4af6a9669edc83895f9f Fri 2026-12-04 08:46:09 UTC Fri 2026-12-04 08:46:53 UTC
  0 61b978fb2cfe44678a2f0961d36754ff Fri 2026-12-04 08:46:57 UTC Fri 2026-12-04 08:47:30 UTC
```

Le démarrage précédent, `-1`, est maintenant lisible avec `journalctl -b -1`, y compris
ses dernières lignes, celles de l'arrêt.

```diagram
type: blocks
caption: journald écrit sous /run tant que /var/log/journal n'existe pas ou n'est pas monté ; seule la copie sous /var survit au redémarrage.
nodes:
  - {id: src, label: "services, noyau", sub: "stdout, /dev/log, kmsg", at: [1, 1], style: ext}
  - {id: jd, label: systemd-journald, sub: "Storage=auto", at: [2, 1], style: accent}
  - {id: run, label: "/run/log/journal", sub: "mémoire, perdu à l'arrêt", at: [3, 1], style: store}
  - {id: var, label: "/var/log/journal", sub: "disque, SystemMaxUse=", at: [3, 2], style: store}
  - {id: sys, label: "démon syslog", sub: "si installé", at: [2, 2], style: muted}
edges:
  - src -> jd
  - jd -> run: au boot, ou sans /var
  - run -> var: flush
  - jd --> sys: ForwardToSyslog=
```

La règle tient dans la documentation de `Storage=`. `volatile` écrit toujours en
mémoire ; `persistent` écrit sur disque, et crée le répertoire si besoin ; `auto` se
comporte comme `persistent` si `/var/log/journal` existe, comme `volatile` sinon ; `none`
ne garde rien. Dans tous les cas, journald commence en mémoire, parce que `/var` n'est pas
encore monté tôt au démarrage ; le service `systemd-journal-flush.service` lui demande
ensuite de recopier vers le disque. La commande `journalctl --flush` fait la même chose à
la main.

Le défaut a changé dans les versions plus récentes de systemd, où `Storage=` vaut
`persistent`. Sur Debian 13, la page de manuel installée, celle de la version 257, dit
bien `auto`. Debian compense en créant `/var/log/journal` dans le script
d'installation du paquet, avec le commentaire « Enable persistent journal, in auto-mode,
by default on new installs ». Une machine mise à jour depuis une ancienne version, ou une
image qui a supprimé ce répertoire, reste volatile sans le dire.

La taille sur disque est bornée par deux règles combinées : `SystemMaxUse=`, au plus
10 % du système de fichiers, et `SystemKeepFree=`, au moins 15 % laissés libres, chacune
plafonnée à 4 Gio. Quand la limite approche, journald supprime les fichiers archivés les
plus anciens. Le labo fixe `SystemMaxUse=200M` dans un drop-in de
`/etc/systemd/journald.conf.d/`.

journald protège aussi le disque contre un service bavard. Par défaut, au plus 10 000
messages par service en 30 secondes ; au-delà, les messages sont jetés jusqu'à la fin de
la fenêtre et un message de journald compte les pertes. La limite effective est
multipliée par un facteur qui croît avec l'espace disque libre.

## Vérifie-le toi-même

Commence par l'état de la VM de référence du labo, pas du clone. Prédis : le répertoire
persistant existe-t-il ?

```bash
ls -ld /var/log/journal
journalctl --disk-usage
```

- `ls -ld` : affiche le répertoire lui-même, pas son contenu.
- `--disk-usage` : place occupée par tous les fichiers du journal, archivés et actifs.

```console
drwxr-sr-x+ 3 root systemd-journal 4096 Dec  4 08:35 /var/log/journal
Archived and active journals take up 56M in the file system.
```

Le `+` en fin de droits signale une ACL : Debian y donne la lecture au groupe `adm`.
Affiche la configuration effective, fichier principal et drop-ins réunis.

```bash
systemd-analyze cat-config systemd/journald.conf --no-pager | grep -v "^#"
```

- `cat-config` : affiche le fichier de configuration et tous ses drop-ins, dans l'ordre d'application.
- `--no-pager` : écrit directement sans passer par `less`.
- `grep -v "^#"` : retire les lignes de commentaire.

```console

[Journal]

[Journal]
Storage=persistent
SystemMaxUse=200M


[Journal]
ForwardToSyslog=yes
```

Le premier `[Journal]` est le fichier principal, entièrement commenté. Le deuxième est le
drop-in du labo. Le troisième vient de Debian, dans `/usr/lib/systemd/journald.conf.d/`,
et active le transfert vers syslog, sans effet ici puisque rsyslog n'est pas installé.
Teste enfin la limitation de débit sur un service qui écrit cinquante lignes d'un coup,
avec une limite de cinq lignes par dix secondes.

```bash
sudo systemd-run --unit lr06-bavard2 -p LogRateLimitIntervalSec=10s -p LogRateLimitBurst=5 --wait -q sh -c 'for i in $(seq 1 50); do echo ligne $i; done; sleep 11; echo apres la fenetre'
journalctl -u lr06-bavard2 -b --no-pager -o short-precise | tail -5
```

- `systemd-run --unit lr06-bavard2` : lance la commande dans un service transitoire de ce nom.
- `-p LogRateLimitIntervalSec=10s -p LogRateLimitBurst=5` : limite propre à ce service, cinq messages par fenêtre de dix secondes.
- `--wait -q` : attend la fin du service, sans afficher les messages de `systemd-run`.
- `sh -c '…'` : la boucle qui écrit cinquante lignes, puis une dernière après la fenêtre.
- `-u lr06-bavard2 -b` : entrées de ce service pendant le démarrage en cours.
- `-o short-precise` : horodatage à la microseconde ; `tail -5` garde les cinq dernières lignes.

```console
Dec 04 08:47:48.959742 labo sh[845]: ligne 15
Dec 04 08:47:48.959742 labo sh[845]: ligne 16
Dec 04 08:47:59.960679 labo systemd-journald[320]: Suppressed 34 messages from lr06-bavard2.service
Dec 04 08:47:59.960679 labo sh[845]: apres la fenetre
Dec 04 08:47:59.961545 labo systemd[1]: lr06-bavard2.service: Deactivated successfully.
```

Seize lignes sont passées et non cinq, à cause du facteur lié à l'espace libre ; les
trente-quatre autres sont perdues, et journald ne le dit qu'au message suivant, onze
secondes plus tard.

## Idée reçue

« Les journaux de systemd sont toujours en mémoire, il faut rsyslog pour les garder. » Le
journal est persistant dès que `/var/log/journal` existe, ce qui est le cas d'une
installation Debian récente. rsyslog n'est utile que pour des fichiers texte ou un envoi
vers un serveur central, et Debian ne l'installe plus par défaut.

## Relances probables

- **Comment rendre le journal persistant sur une machine qui ne l'est pas ?**
  `mkdir -p /var/log/journal`, puis `journalctl --flush`, ou `Storage=persistent` dans un
  drop-in de `/etc/systemd/journald.conf.d/`.
- **Comment récupérer de la place tout de suite ?** `journalctl --vacuum-size=100M` ou
  `--vacuum-time=7d` suppriment les fichiers archivés les plus anciens.
- **Comment lire les journaux d'un démarrage qui a planté ?** `journalctl -b -1 -e` si le
  journal est persistant ; les messages du noyau seuls avec `-k` ; voir
  [[sysd-journalctl]].

## Sources

- #link https://github.com/systemd/systemd/blob/v257/man/journald.conf.xml — journald.conf(5) de la version 257, `Storage=` : « auto » par défaut dans l'espace de noms par défaut, persistant seulement si `/var/log/journal` existe.
- #link https://man7.org/linux/man-pages/man5/journald.conf.5.html#OPTIONS — journald.conf(5), version actuelle, « Options » : `Storage=` vaut désormais `persistent` par défaut, bascule par `journalctl --flush`, `SystemMaxUse=` à 10 % et `SystemKeepFree=` à 15 % plafonnés à 4 Gio, `RateLimitBurst=` à 10 000 messages en 30 s multiplié selon l'espace libre, `ForwardToSyslog=`.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#COMMANDS — journalctl(1), « Commands » : `--list-boots`, `--disk-usage`, `--flush`, `--vacuum-size=`, `--vacuum-time=`.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#LOGGING_AND_STANDARD_INPUT/OUTPUT — systemd.exec(5), `LogRateLimitIntervalSec=` et `LogRateLimitBurst=` : limite de débit propre à une unité.
- #link https://www.debian.org/releases/bookworm/amd64/release-notes/ch-information.en.html#changes-to-system-logging — Notes de publication de Debian 12, « Changes to system logging » : rsyslog n'est plus installé par défaut.
