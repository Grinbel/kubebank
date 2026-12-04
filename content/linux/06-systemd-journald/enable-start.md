---
id: sysd-enable-start
titre: "start, enable, mask : quelle différence ?"
niveau: 1
tags: [systemd, systemctl, enable, mask]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares l'état courant d'une unité, actif ou non, de sa
configuration de démarrage, activée ou non. Il attend que tu saches ce que `enable` écrit
réellement sur le disque, et que `mask` est plus fort que `disable`. Croire qu'`enable`
démarre le service, ou que `disable` l'arrête, est l'erreur qui inquiète.

## Réponse en 30 secondes

Ce sont trois actions sur trois choses différentes. `start` agit maintenant : il lance
l'unité, sans rien écrire sur le disque, et elle ne reviendra pas après un redémarrage.
`enable` ne lance rien : il lit la section `[Install]` et crée des liens symboliques,
typiquement dans `multi-user.target.wants/`, pour que l'unité soit tirée aux démarrages
suivants ; `--now` ajoute le démarrage immédiat. `mask` lie le nom de l'unité à
`/dev/null` dans `/etc/systemd/system`, ce qui empêche tout démarrage, manuel ou par
dépendance. Les états `static` et `indirect` désignent des unités sans `WantedBy=`
à elles, démarrées par une autre unité.

## Comprendre

Une unité porte deux états indépendants. L'état d'activité, que donne `systemctl
is-active`, dit si elle tourne en ce moment. L'état d'activation, que donne `systemctl
is-enabled`, dit si des liens la feront démarrer au prochain démarrage de la machine. Sur
la VM de labo, juste après `systemctl disable lr06-demo`, le service est `disabled` et
pourtant toujours `active` : désactiver n'arrête rien.

```diagram
type: blocks
caption: start et stop changent l'état courant ; enable, disable et mask ne touchent que des liens sur le disque.
nodes:
  - {id: run, label: "état courant", sub: "is-active", at: [1, 1], style: accent}
  - {id: disk, label: "liens sur le disque", sub: "is-enabled", at: [3, 1], style: store, w: 2}
  - {id: start, label: "start / stop", sub: "maintenant", at: [1, 2]}
  - {id: en, label: "enable / disable", sub: "lien dans .wants/", at: [3, 2]}
  - {id: mask, label: "mask", sub: "lien vers /dev/null", at: [4, 2]}
  - {id: boot, label: "prochain démarrage", sub: "multi-user.target", at: [2, 1], style: ext}
edges:
  - start -> run
  - en -> disk
  - mask -> disk
  - disk -> boot: tire l'unité
  - boot -> run
```

Ce qu'`enable` écrit dépend de la section `[Install]` de l'unité. Avec
`WantedBy=multi-user.target`, il crée un lien dans
`/etc/systemd/system/multi-user.target.wants/`. Au démarrage, systemd voit ce lien comme
une dépendance `Wants=` de la cible vers le service, et le démarre avec elle. `enable`
affiche d'ailleurs le lien créé, ce qui rend la chose vérifiable sans deviner.

Une unité sans `[Install]` ne peut pas être activée : elle est `static`. Ce n'est pas un
défaut, c'est qu'une autre unité la démarre. Sur la VM, `systemd-journald.service` est
`static`, parce que sa socket et `sysinit.target` le tirent. L'état `indirect` désigne
une unité dont l'`[Install]` ne fait qu'activer une autre unité : `uuidd.service` a pour
seule ligne `Also=uuidd.socket`, il démarre quand la socket reçoit une demande.

`mask` va plus loin que `disable`. `disable` retire les liens de `[Install]`, mais
l'unité peut encore démarrer à la main ou parce qu'une autre la demande. `mask` crée dans
`/etc/systemd/system` un lien du même nom vers `/dev/null`. Comme ce répertoire passe
avant celui des paquets, systemd y trouve un fichier vide et refuse tout démarrage. Il
en découle une limite : on ne masque pas une unité dont le fichier est déjà dans
`/etc/systemd/system`, puisque le lien prendrait sa place. Sur la VM, `systemctl mask
lr06-demo` répond `Failed to mask unit: File '/etc/systemd/system/lr06-demo.service'
already exists`. Debian masque ainsi elle-même certaines unités : `sudo.service` est un
lien vers `/dev/null` livré par le paquet sudo lui-même dans `/usr/lib/systemd/system`.

## Vérifie-le toi-même

Prends un service livré par un paquet, ici `systemd-timesyncd`, la synchronisation de
l'horloge. Prédis : après `mask --now`, un `start` manuel réussira-t-il ?

```bash
sudo systemctl mask --now systemd-timesyncd.service
```

- `mask` : lie le nom de l'unité à `/dev/null` dans `/etc/systemd/system`.
- `--now` : arrête aussi l'unité tout de suite.

```console
Created symlink '/etc/systemd/system/systemd-timesyncd.service' → '/dev/null'.
```

```bash
sudo systemctl start systemd-timesyncd
```

- `start` : demande le démarrage immédiat de l'unité.

```console
Failed to start systemd-timesyncd.service: Unit systemd-timesyncd.service is masked.
```

Rétablis-le, puis relis ses deux états.

```bash
sudo systemctl unmask systemd-timesyncd.service
sudo systemctl start systemd-timesyncd
systemctl is-enabled systemd-timesyncd
systemctl is-active systemd-timesyncd
```

- `unmask` : retire le lien vers `/dev/null`.
- `is-enabled` : affiche l'état d'activation lu sur le disque.
- `is-active` : affiche l'état courant.

```console
Removed '/etc/systemd/system/systemd-timesyncd.service'.
enabled
active
```

Compare enfin quelques unités livrées avec la VM.

```bash
for u in systemd-journald.service ssh.service ssh.socket sshd.service; do printf "%s " $u; systemctl is-enabled $u; done
```

- `for u in … ; do … ; done` : répète la commande pour chaque nom d'unité.
- `printf "%s "` : écrit le nom sans retour à la ligne, devant l'état.

```console
systemd-journald.service static
ssh.service enabled
ssh.socket disabled
sshd.service alias
```

`sshd.service` est un alias : un second nom de `ssh.service`, créé par la ligne `Alias=`
de son `[Install]`.

## Idée reçue

« `systemctl disable` arrête le service. » Il ne fait que retirer les liens : le service
tourne jusqu'au prochain `stop` ou redémarrage. La forme `disable --now` fait les deux.
Symétriquement, un `enable` sans `--now` laisse le service arrêté jusqu'au prochain
démarrage, ce qui surprend juste après une installation.

## Relances probables

- **Pourquoi masquer plutôt que désactiver ?** Pour qu'aucune dépendance ni aucune
  activation par socket ne puisse relancer l'unité, par exemple un service en conflit
  avec un autre.
- **Où sont les liens d'un service activé ?** Dans `/etc/systemd/system/<cible>.wants/`,
  lus comme des `Wants=` ; la différence avec `Requires=` est dans
  [[sysd-dependances-ordre]].
- **Qu'est-ce que `preset: enabled` dans `systemctl status` ?** La politique de la
  distribution pour une nouvelle installation, appliquée par `systemctl preset` ; elle ne
  dit rien de l'état actuel.

## Sources

- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `enable` crée les liens de `[Install]`, `mask` lie l'unité à `/dev/null`, et la table des états de `is-enabled` (`static`, `indirect`, `alias`, `masked`).
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#[INSTALL]_SECTION_OPTIONS — systemd.unit(5), « [Install] Section Options » : `WantedBy=`, `Alias=` et `Also=`.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#UNIT_FILE_LOAD_PATH — systemd.unit(5), « Unit File Load Path » : priorité de `/etc/systemd/system` sur `/usr/lib/systemd/system`.
