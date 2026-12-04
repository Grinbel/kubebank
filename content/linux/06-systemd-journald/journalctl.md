---
id: sysd-journalctl
titre: "Comment retrouves-tu les journaux d'un service depuis le dernier démarrage ?"
niveau: 2
tags: [journald, journalctl, priorite, champs]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les options de tous les jours, `-u`, `-b`, `-p`, `--since` et `-f`, et
surtout qu'un journal systemd est une base de champs, pas un fichier texte. Il vérifie
que tu sais filtrer par priorité et pourquoi certains champs sont dignes de confiance.
Répondre `grep` dans `/var/log/syslog` montre que tu n'as pas suivi : Debian n'installe
plus rsyslog par défaut depuis sa version 12.

## Réponse en 30 secondes

J'utilise `journalctl -u monservice -b` : `-u` filtre sur l'unité et `-b` se limite au
démarrage en cours. J'ajoute `-p err` pour ne garder que les erreurs et plus grave,
`--since "10 min ago"` pour une fenêtre de temps, et `-f` pour suivre en direct. Chaque
entrée est un ensemble de champs : le message, sa priorité, et des champs préfixés d'un
souligné comme `_PID` ou `_SYSTEMD_UNIT`, que journald remplit lui-même à partir du
noyau, donc que le programme ne peut pas falsifier. `-o verbose` les montre tous, et je
peux filtrer sur n'importe lequel. Pour les messages du noyau, `-k`.

## Comprendre

Sur la VM de labo, un petit service sort trois lignes, chacune préfixée d'un niveau à la
manière de syslog, puis échoue. `<6>` veut dire information, `<4>` avertissement et
`<3>` erreur ; journald lit ce préfixe sur la sortie standard et le retire du message.

```console
$ journalctl -u lr06-log -b --no-pager
Dec 04 08:40:43 labo systemd[1]: Started lr06-log.service - [systemd-run] /usr/bin/sh -c "echo \"<6>demarrage normal\"; echo \"<4>cache presque plein\"; echo \"<3>connexion a la base refusee\"; exit 1".
Dec 04 08:40:43 labo sh[1350]: demarrage normal
Dec 04 08:40:43 labo sh[1350]: cache presque plein
Dec 04 08:40:43 labo sh[1350]: connexion a la base refusee
Dec 04 08:40:43 labo systemd[1]: lr06-log.service: Main process exited, code=exited, status=1/FAILURE
Dec 04 08:40:43 labo systemd[1]: lr06-log.service: Failed with result 'exit-code'.
```

La sortie mêle deux sources : les lignes du programme, signées `sh[1350]`, et les
messages de systemd sur cette unité, signés `systemd[1]`. `-u` les réunit, et c'est ce
qu'on veut pour comprendre une panne.

Le mécanisme tient dans les champs. journald ne stocke pas des lignes mais des entrées,
chacune faite de couples `CHAMP=valeur`. `MESSAGE` et `PRIORITY` viennent du programme.
Les champs qui commencent par un souligné, comme `_PID`, `_UID`, `_COMM` ou
`_SYSTEMD_UNIT`, sont ajoutés par journald à partir de ce que le noyau lui dit de
l'émetteur : un programme ne peut pas les écrire lui-même, d'où leur nom de champs de
confiance. Les messages de systemd sur l'unité portent eux `_SYSTEMD_UNIT=init.scope`,
puisqu'ils viennent du PID 1, et un champ `UNIT=lr06-log.service` qui désigne l'unité
concernée. `-u` cherche les deux.

```diagram
type: blocks
caption: journald complète chaque message avec des champs de confiance ; -u réunit les lignes du service et les messages de systemd à son sujet.
nodes:
  - {id: sh, label: "sh, PID 1350", sub: "stdout : <3>connexion…", at: [1, 1], style: ext}
  - {id: pid1, label: "systemd, PID 1", sub: "Failed with result…", at: [1, 2], style: ext}
  - {id: jd, label: systemd-journald, sub: "ajoute _PID, _SYSTEMD_UNIT", at: [2, 1], style: accent}
  - {id: e1, label: "PRIORITY=3", sub: "_SYSTEMD_UNIT=lr06-log.service", at: [3, 1], style: store}
  - {id: e2, label: "UNIT=lr06-log.service", sub: "_SYSTEMD_UNIT=init.scope", at: [3, 2], style: store}
  - {id: q, label: "journalctl -u lr06-log", sub: "cherche les deux champs", at: [4, 1]}
edges:
  - sh -> jd
  - pid1 -> jd
  - jd -> e1
  - jd -> e2
  - e1 -> q
  - e2 -> q
```

La priorité suit les huit niveaux de syslog, de 0 `emerg` à 7 `debug`. `-p warning`
garde le niveau donné et tous les plus graves : ici l'avertissement, l'erreur, et la
ligne `Failed with result` que systemd émet lui-même en avertissement.

Ce modèle rend le filtrage précis. `journalctl _SYSTEMD_UNIT=lr06-log.service` ne montre
que les trois lignes du programme. `journalctl _PID=1350` suit un processus. Et l'option
`-b` s'appuie sur le champ `_BOOT_ID`, l'identifiant tiré à chaque démarrage, ce qui
permet `-b -1` pour le démarrage précédent si le journal est persistant.

Enfin, le droit de lire tout le journal est réservé à root et au groupe
`systemd-journal`, que Debian étend au groupe `adm` par une liste de contrôle d'accès sur
les fichiers. Le compte `admin` de la VM est membre des deux ; un utilisateur ordinaire ne
voit que ses propres entrées.

## Vérifie-le toi-même

Lance le service de démonstration, qui échoue exprès.

```bash
sudo systemd-run --unit lr06-log --wait sh -c 'echo "<6>demarrage normal"; echo "<4>cache presque plein"; echo "<3>connexion a la base refusee"; exit 1'
```

- `systemd-run --unit lr06-log` : lance la commande dans un service transitoire nommé `lr06-log.service`.
- `--wait` : attend la fin du service et affiche son résultat.
- `sh -c '…'` : fait exécuter par le shell la commande donnée en texte.

Prédis combien de lignes restent avec `-p warning`.

```bash
journalctl -u lr06-log -b -p warning --no-pager
```

- `-u lr06-log` : entrées de cette unité.
- `-b` : démarrage en cours seulement.
- `-p warning` : priorité 4 et plus grave.
- `--no-pager` : écrit directement sans passer par `less`.

```console
Dec 04 08:40:43 labo sh[1350]: cache presque plein
Dec 04 08:40:43 labo sh[1350]: connexion a la base refusee
Dec 04 08:40:43 labo systemd[1]: lr06-log.service: Failed with result 'exit-code'.
```

Regarde tous les champs de l'erreur.

```bash
journalctl -u lr06-log -b -p err -o verbose --no-pager
```

- `-p err` : priorité 3 et plus grave.
- `-o verbose` : affiche chaque entrée avec tous ses champs.

```console
Fri 2026-12-04 08:40:43.279386 UTC [s=98931784a7dd4845abbccfc446687e1f;i=567;b=ff8ae8dd020c42119e183cabf5c9130d;m=5169639;t=661cad4e43c1a;x=d9dfc7f9fe7830ad]
    _BOOT_ID=ff8ae8dd020c42119e183cabf5c9130d
    _HOSTNAME=labo
    SYSLOG_FACILITY=3
    PRIORITY=3
    _UID=0
    _TRANSPORT=stdout
    SYSLOG_IDENTIFIER=sh
    _COMM=sh
    _EXE=/usr/bin/dash
    _PID=1350
[…]
    _SYSTEMD_CGROUP=/system.slice/lr06-log.service
    _SYSTEMD_UNIT=lr06-log.service
    _SYSTEMD_INVOCATION_ID=493f5c429cfc4851b734218b854c342f
    MESSAGE=connexion a la base refusee
```

`_TRANSPORT=stdout` dit que la ligne est arrivée par la sortie standard du service.
`_EXE=/usr/bin/dash` montre que `/bin/sh` est en fait dash sur Debian. Ce champ n'apparaît
pas à chaque essai : sur la VM, il manque dans la plupart des essais pour ce processus très
bref, alors que `_PID`, `_UID` et `_SYSTEMD_UNIT` sont toujours là. Filtre maintenant sur
le seul champ de confiance.

```bash
journalctl _SYSTEMD_UNIT=lr06-log.service --no-pager
```

- `_SYSTEMD_UNIT=lr06-log.service` : ne garde que les entrées dont ce champ a cette valeur.

```console
Dec 04 08:40:43 labo sh[1350]: demarrage normal
Dec 04 08:40:43 labo sh[1350]: cache presque plein
Dec 04 08:40:43 labo sh[1350]: connexion a la base refusee
```

Les messages de systemd ont disparu, parce qu'ils viennent de `init.scope`. Termine par
`sudo systemctl reset-failed lr06-log` pour effacer l'état d'échec.

## Idée reçue

« `journalctl -u` ne montre que ce que le programme a écrit. » Il montre aussi ce que
systemd a dit de l'unité : démarrage, code de sortie, relances, limites atteintes. Ce
sont souvent ces lignes qui expliquent la panne, alors que le programme est mort avant
d'écrire quoi que ce soit.

## Relances probables

- **Pourquoi mes journaux d'hier ont-ils disparu ?** Le journal était peut-être en mémoire,
  sous `/run/log/journal` ; voir [[sysd-journald-persistance]].
- **Comment suivre un service en direct ?** `journalctl -u lr06-log -f`, l'équivalent de
  `tail -f`, qui affiche les nouvelles entrées à mesure.
- **Et les journaux d'un conteneur dans Kubernetes ?** Ils passent par le runtime et le
  kubelet, pas par journald ; voir [[dbg-logs-conteneur]].

## Sources

- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#FILTERING_OPTIONS — journalctl(1), « Filtering Options » : `-b`, `-u`, `-p` avec les niveaux de 0 à 7, `--since`, `-k`.
- #link https://www.debian.org/releases/bookworm/amd64/release-notes/ch-information.en.html#changes-to-system-logging — Notes de publication de Debian 12, « Changes to system logging » : rsyslog n'est plus installé par défaut, le journal se lit avec journalctl.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#OUTPUT_OPTIONS — journalctl(1), « Output Options » : `-o verbose` affiche tous les champs.
- #link https://man7.org/linux/man-pages/man7/systemd.journal-fields.7.html#TRUSTED_JOURNAL_FIELDS — systemd.journal-fields(7), « Trusted Journal Fields » : champs préfixés d'un souligné, ajoutés par journald et que le client ne peut pas modifier.
- #link https://man7.org/linux/man-pages/man7/systemd.journal-fields.7.html#USER_JOURNAL_FIELDS — systemd.journal-fields(7), « User Journal Fields » : `UNIT=` est posé par le gestionnaire sur ses messages à propos d'une unité, et `journalctl --unit` le cherche aussi.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#LOGGING_AND_STANDARD_INPUT/OUTPUT — systemd.exec(5), « Logging and Standard Input/Output », `SyslogLevelPrefix=` : un préfixe de style `<4>` sur la sortie standard fixe la priorité de la ligne, actif par défaut.
- #link https://man7.org/linux/man-pages/man8/systemd-journald.service.8.html#ACCESS_CONTROL — systemd-journald.service(8), « Access Control » : fichiers lisibles par le groupe `systemd-journal`, accès possible pour `adm` et `wheel` par ACL.
