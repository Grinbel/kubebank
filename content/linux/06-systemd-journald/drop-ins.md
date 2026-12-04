---
id: sysd-drop-ins
titre: "Comment modifies-tu l'unité fournie par un paquet sans la toucher ?"
niveau: 3
tags: [systemd, drop-in, override, systemctl-edit]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne modifies jamais un fichier de `/usr/lib/systemd/system`, écrasé
à la prochaine mise à jour du paquet. Il attend le drop-in, l'ordre de priorité des
répertoires, la règle qui vide une liste avant de la redéfinir, et les outils qui
montrent la configuration fusionnée. Copier toute l'unité dans `/etc` sans savoir ce
qu'on perd inquiète.

## Réponse en 30 secondes

J'écris un drop-in : un fichier `.conf` dans `/etc/systemd/system/<unité>.d/`, qui ne
contient que les lignes à changer. `systemctl edit <unité>` le crée et relance
`daemon-reload` pour moi. systemd lit d'abord le fichier principal, retenu selon la
priorité `/etc`, puis `/run`, puis `/usr/lib`, puis applique tous les drop-ins par ordre
alphabétique de nom de fichier, quel que soit leur répertoire. Pour une option qui
s'accumule, comme `ExecStart=`, il faut d'abord une ligne `ExecStart=` vide pour effacer
la valeur du paquet, sinon le service est refusé. Ensuite, `systemctl cat` montre tous
les morceaux dans l'ordre et `systemd-delta` liste ce qui est surchargé sur la machine.

## Comprendre

Sur la VM de labo, une unité `lr06-paquet.service` joue le rôle d'un fichier livré par
un paquet, dans `/usr/lib/systemd/system`. Elle a déjà deux drop-ins : `20-run.conf`
dans `/run/systemd/system/lr06-paquet.service.d/`, et `90-paquet.conf` dans
`/usr/lib/systemd/system/lr06-paquet.service.d/`. Chacun fixe la variable `NIVEAU`.
Lequel gagne ?

```console
$ systemctl show -p Environment,DropInPaths lr06-paquet
Environment=NIVEAU=usr-lib-90
DropInPaths=/run/systemd/system/lr06-paquet.service.d/20-run.conf /usr/lib/systemd/system/lr06-paquet.service.d/90-paquet.conf
```

C'est `90-paquet.conf`, bien qu'il soit dans `/usr/lib`, le répertoire le moins
prioritaire. La règle des drop-ins n'est pas celle des fichiers principaux. Pour le
fichier principal, le premier trouvé dans l'ordre `/etc`, `/run`, `/usr/lib` gagne seul,
et les autres sont ignorés. Pour les drop-ins, tous sont lus, triés par nom de fichier
quel que soit leur répertoire, et appliqués dans cet ordre : le dernier écrit gagne. Le
répertoire ne départage que deux drop-ins de même nom, et c'est alors `/etc` qui
l'emporte.

```diagram
type: blocks
caption: Le fichier principal est pris dans un seul répertoire ; tous les drop-ins s'appliquent ensuite par ordre de nom, le dernier écrit gagne.
nodes:
  - {id: etc, label: "/etc/systemd/system", sub: "administrateur", at: [1, 1], style: accent}
  - {id: run, label: "/run/systemd/system", sub: "temporaire", at: [1, 2]}
  - {id: usr, label: "/usr/lib/systemd/system", sub: "paquets", at: [1, 3], style: muted}
  - {id: main, label: "fichier principal", sub: "le premier trouvé", at: [2, 3], style: store}
  - {id: d20, label: "20-run.conf", sub: "/run/…/lr06-paquet.service.d", at: [3, 1]}
  - {id: d90, label: "90-paquet.conf", sub: "/usr/lib/…/lr06-paquet.service.d", at: [3, 2]}
  - {id: dov, label: "override.conf", sub: "/etc/…/lr06-paquet.service.d", at: [3, 3]}
  - {id: res, label: "unité fusionnée", sub: "systemctl cat", at: [4, 3], style: ext}
edges:
  - etc --> run: absent
  - run --> usr: absent
  - usr -> main: trouvé ici
  - main --> d20: puis par nom
  - d20 --> d90
  - d90 --> dov
  - dov -> res
```

La deuxième règle concerne les options qui forment une liste. `ExecStart=`,
`Environment=`, `After=` ou `ExecStartPre=` s'accumulent : une nouvelle ligne s'ajoute
aux précédentes au lieu de les remplacer. Pour remplacer, il faut d'abord affecter une
valeur vide, qui vide la liste. Un drop-in qui redéfinit `ExecStart=` sans cette ligne
donne deux commandes, ce qu'un service ordinaire refuse : sur la VM, le message est
`Service has more than one ExecStart= setting, which is only allowed for Type=oneshot
services. Refusing.`

Ce refus a une conséquence en production. L'unité passe à l'état `bad-setting`, mais le
processus déjà lancé continue de tourner avec l'ancienne configuration. Le service
semble sain jusqu'au prochain redémarrage de la machine, où il ne démarre plus.

Copier tout le fichier dans `/etc/systemd/system` reste possible, et ce fichier masque
alors entièrement celui du paquet. Mais les corrections apportées par les mises à jour
du paquet ne seront plus jamais lues. Le drop-in ne fige que ce que tu changes.

## Vérifie-le toi-même

Ajoute une surcharge à l'unité du paquet sans éditeur, par l'entrée standard.

```bash
printf '[Service]\nEnvironment=OPTIONS=--verbeux\nExecStart=\nExecStart=/bin/sh -c "echo SURCHARGE niveau=$NIVEAU options=$OPTIONS; exec sleep 600"\n' | sudo systemctl edit --stdin lr06-paquet.service
```

- `printf '…\n…'` : écrit le contenu du drop-in, une ligne par `\n` ; le `sh -c` qu'il contient lance la commande donnée en texte.
- `systemctl edit` : crée ou modifie le drop-in `override.conf` de l'unité, puis relance `daemon-reload`.
- `--stdin` : lit le nouveau contenu sur l'entrée standard au lieu d'ouvrir un éditeur.

```console
Successfully installed edited file '/etc/systemd/system/lr06-paquet.service.d/override.conf'.
```

Prédis la ligne que le service écrira au redémarrage.

```bash
sudo systemctl restart lr06-paquet
journalctl -u lr06-paquet -n1 -o cat --no-pager
```

- `restart` : arrête puis relance le service avec la nouvelle configuration.
- `-u lr06-paquet` : entrées de cette unité.
- `-n1` : seulement la dernière entrée.
- `-o cat` : le message seul, sans date ni nom.

```console
SURCHARGE niveau=usr-lib-90 options=--verbeux
```

La nouvelle commande est bien utilisée, et `NIVEAU` vient toujours de `90-paquet.conf`,
puisque `override.conf` ne le redéfinit pas. Affiche la vue fusionnée.

```bash
systemctl cat lr06-paquet --no-pager
```

- `cat` : affiche le fichier principal puis chaque drop-in, avec leur chemin, dans l'ordre d'application.

```console
# /usr/lib/systemd/system/lr06-paquet.service
[Unit]
Description=lr06-paquet : unite livree par un paquet

[Service]
Environment=NIVEAU=paquet
ExecStart=/bin/sh -c "echo niveau=$NIVEAU options=$OPTIONS; exec sleep 600"

# /run/systemd/system/lr06-paquet.service.d/20-run.conf
[Service]
Environment=NIVEAU=run-20

# /usr/lib/systemd/system/lr06-paquet.service.d/90-paquet.conf
[Service]
Environment=NIVEAU=usr-lib-90

# /etc/systemd/system/lr06-paquet.service.d/override.conf
[Service]
Environment=OPTIONS=--verbeux
ExecStart=
ExecStart=/bin/sh -c "echo SURCHARGE niveau=$NIVEAU options=$OPTIONS; exec sleep 600"
```

`systemd-delta` fait la même chose pour toute la machine.

```bash
systemd-delta --no-pager | grep lr06
```

- `systemd-delta` : liste les fichiers de configuration surchargés ou étendus.
- `--no-pager` : écrit directement sans passer par `less`.

```console
[EXTENDED]   /usr/lib/systemd/system/lr06-paquet.service → /etc/systemd/system/lr06-paquet.service.d/override.conf
[EXTENDED]   /usr/lib/systemd/system/lr06-paquet.service → /run/systemd/system/lr06-paquet.service.d/20-run.conf
[EXTENDED]   /usr/lib/systemd/system/lr06-paquet.service → /usr/lib/systemd/system/lr06-paquet.service.d/90-paquet.conf
```

Retire maintenant la ligne `ExecStart=` vide de `override.conf`, relance
`daemon-reload` puis `restart`.

```console
Failed to restart lr06-paquet.service: Unit lr06-paquet.service has a bad unit file setting.
See system logs and 'systemctl status lr06-paquet.service' for details.
```

`systemctl status` montre alors `Loaded: bad-setting` et, plus bas, `Active: active
(running)` : l'ancien processus tourne toujours. Remets la ligne vide, puis supprime tes
fichiers et relance `daemon-reload`.

## Idée reçue

« Le drop-in de `/etc` gagne toujours sur celui de `/usr/lib`. » C'est vrai seulement
pour deux drop-ins de même nom. Entre noms différents, c'est l'ordre alphabétique qui
décide : un `90-vendor.conf` livré par un paquet passe après ton `50-local.conf` et
l'écrase. Nomme tes drop-ins pour qu'ils passent en dernier, ou utilise le même nom.

## Relances probables

- **Où `systemctl set-property` écrit-il ?** Dans un drop-in à lui,
  `/etc/systemd/system.control/` ou, avec `--runtime`, `/run/systemd/system.control/` ;
  voir [[sysd-cgroups-slices]].
- **Comment annuler toutes mes surcharges ?** `systemctl revert <unité>` supprime les
  drop-ins et copies de `/etc` et `/run`, et revient à la version du paquet.
- **Peut-on surcharger toutes les unités d'un type ?** Oui, avec un répertoire
  `service.d/` de premier niveau, moins prioritaire que les drop-ins propres à une unité.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#DESCRIPTION — systemd.unit(5), « Description » : drop-ins `.d/*.conf` dans `/etc`, `/run` et `/usr/lib`, appliqués par ordre lexicographique quel que soit le répertoire, `/etc` prioritaire à nom égal, et répertoire `type.d/`.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#UNIT_FILE_LOAD_PATH — systemd.unit(5), « Unit File Load Path » : ordre de recherche du fichier principal.
- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), `ExecStart=` : une affectation vide remet la liste à zéro, plusieurs commandes seulement pour `Type=oneshot`.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `edit` avec `--stdin`, `cat`, `revert`.
- #link https://man7.org/linux/man-pages/man1/systemd-delta.1.html#DESCRIPTION — systemd-delta(1) : liste les fichiers de configuration surchargés, étendus ou masqués.
