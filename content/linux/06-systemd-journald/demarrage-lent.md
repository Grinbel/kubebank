---
id: sysd-demarrage-lent
titre: "Le démarrage prend deux minutes : comment trouves-tu le coupable ?"
niveau: 4
tags: [systemd, systemd-analyze, demarrage, critical-chain]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend `systemd-analyze` et ses sous-commandes, mais surtout que tu saches les
lire : `blame` trie des durées sans dire qui a retardé qui, `critical-chain` suit l'ordre
mais a ses angles morts. Il vérifie que tu connais les suspects habituels, l'attente du
réseau et un disque de fstab absent. Désactiver au hasard le premier service de `blame`
inquiète.

## Réponse en 30 secondes

Je commence par `systemd-analyze`, qui coupe le temps entre noyau et espace utilisateur
et dit quand la cible par défaut a été atteinte. Ensuite `systemd-analyze blame` classe
les unités par durée de démarrage, mais elles démarrent en parallèle : la plus longue
n'a peut-être retardé personne. `systemd-analyze critical-chain` suit au contraire la
chaîne d'ordre qui a mené à la cible, avec l'instant où chaque unité est devenue active.
Je croise les deux, et `systemd-analyze plot` dessine le tout en SVG. Les coupables
habituels sont `systemd-networkd-wait-online` ou `NetworkManager-wait-online`, tirés par
`network-online.target`, et un périphérique de fstab absent, attendu 90 secondes par
défaut.

## Comprendre

Sur un clone de la VM de labo, deux services ont été ajoutés exprès. `lr06-lent` est un
`oneshot` de quinze secondes tiré par `multi-user.target`, donc ordonné avant elle.
`lr06-annexe` est un `oneshot` de trente secondes, lui aussi tiré par `multi-user.target`,
mais avec `DefaultDependencies=no`, ce qui supprime l'ordre automatique vers la cible :
il tourne en parallèle sans retarder personne. Après redémarrage :

```console
$ systemd-analyze
Startup finished in 2.217s (kernel) + 30.698s (userspace) = 32.916s 
graphical.target reached after 18.867s in userspace.
$ systemd-analyze blame --no-pager | head -3
30.011s lr06-annexe.service
15.018s lr06-lent.service
 2.010s systemd-networkd-wait-online.service
```

Deux durées différentes apparaissent. La machine était utilisable, cible atteinte, au
bout de 18,9 secondes. Le démarrage n'était « fini », tous jobs terminés, qu'à 30,7
secondes, parce que `lr06-annexe` tournait encore. `blame` met `lr06-annexe` en tête,
alors qu'il n'a rien retardé : c'est `lr06-lent` qui coûte quinze secondes à la cible.

```diagram
type: blocks
caption: blame classe les durées ; seul lr06-lent est sur le chemin de multi-user.target, lr06-annexe tourne à côté.
nodes:
  - {id: sys, label: sysinit.target, sub: "@3.8 s", at: [1, 1], style: muted}
  - {id: lent, label: lr06-lent.service, sub: "15 s, ordonné avant la cible", at: [2, 1], style: accent}
  - {id: mu, label: multi-user.target, sub: "@18.9 s", at: [3, 1]}
  - {id: gr, label: graphical.target, sub: "@18.9 s", at: [4, 1]}
  - {id: ann, label: lr06-annexe.service, sub: "30 s, DefaultDependencies=no", at: [2, 2], style: muted}
edges:
  - sys --> lent: After=
  - lent --> mu: Before= implicite
  - mu --> gr
  - ann -- mu: Wants= sans ordre
```

`critical-chain` devrait montrer `lr06-lent` sous `multi-user.target`. Sur ce premier
essai, il ne le montre pas : il affiche `ssh.service @3.859s +112ms` comme dernier
maillon. La documentation prévient seulement que `critical-chain` ne mesure que
l'état `activating` ; le reste se constate. Un `oneshot` sans `RemainAfterExit=yes`
passe directement de `activating` à `inactive`, donc sa propriété
`ActiveEnterTimestamp` reste vide, et `critical-chain`, qui classe les unités par
instant d'activation, le saute. Avec `RemainAfterExit=yes`, le même démarrage donne le
bon coupable :

```console
graphical.target @18.547s
└─multi-user.target @18.547s
  └─lr06-lent.service @3.488s +15.057s
    └─basic.target @3.453s
      └─sockets.target @3.451s
```

`@3.488s` dit quand l'unité a commencé, `+15.057s` combien de temps elle a mis. Elle a
retenu la cible jusqu'à 18,5 secondes.

En production, deux coupables reviennent. Le premier est l'attente du réseau. La cible
`network-online.target` n'est atteinte que quand un service d'attente, comme
`systemd-networkd-wait-online.service` sur la VM, juge le réseau configuré ; tout service
qui la demande avec `Wants=` et `After=` attend avec elle, parfois jusqu'au délai si une
interface ne vient jamais. Le second est un périphérique de fstab absent. Pour chaque
ligne, systemd attend le périphérique, 90 secondes par défaut, avant d'abandonner le
montage ; l'option `x-systemd.device-timeout=` raccourcit ce délai, et `nofail` évite que
l'échec bloque `local-fs.target`.

## Vérifie-le toi-même

Commence sur une machine saine. Prédis le premier maillon après `multi-user.target`.

```bash
systemd-analyze critical-chain --no-pager
```

- `critical-chain` : la chaîne d'unités ordonnées qui a mené à la cible par défaut, avec `@` l'instant d'activation et `+` la durée.
- `--no-pager` : écrit directement sans passer par `less`.

```console
graphical.target @3.260s
└─multi-user.target @3.258s
  └─unattended-upgrades.service @3.244s
    └─systemd-logind.service @3.118s +111ms
      └─basic.target @3.073s
        └─sockets.target @3.072s
          └─uuidd.socket @3.071s
            └─sysinit.target @3.043s
              └─cloud-init-network.service @2.894s +143ms
                └─systemd-networkd-wait-online.service @1.594s +1.296s
                  └─systemd-networkd.service @1.516s +65ms
[…]
```

Sur la VM saine, le maillon le plus long est déjà l'attente du réseau, 1,3 seconde.
Dans un clone, ajoute les deux services de démonstration.

```text
# /etc/systemd/system/lr06-lent.service
[Unit]
Description=lr06-lent : initialisation de 15 s

[Service]
Type=oneshot
ExecStart=/bin/sleep 15

[Install]
WantedBy=multi-user.target

# /etc/systemd/system/lr06-annexe.service : idem, avec sleep 30 et DefaultDependencies=no dans [Unit]
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable lr06-lent lr06-annexe
sudo reboot
```

- `enable` : crée les liens dans `multi-user.target.wants/` pour le prochain démarrage.
- `reboot` : redémarre le clone.

Après le redémarrage, compare `systemd-analyze`, `blame` et `critical-chain`, puis
regarde la propriété qui explique l'angle mort.

```bash
systemctl show -p ActiveEnterTimestamp,InactiveEnterTimestamp lr06-lent
```

- `-p ActiveEnterTimestamp,InactiveEnterTimestamp` : instants d'entrée dans les états actif et inactif.

```console
ActiveEnterTimestamp=
InactiveEnterTimestamp=Fri 2026-12-04 08:49:35 UTC
```

Ajoute `RemainAfterExit=yes` dans `[Service]` de `lr06-lent`, redémarre, et
`critical-chain` le désigne. Termine par `sudo systemctl disable lr06-lent lr06-annexe`
et supprime le clone.

## Idée reçue

« Le premier service de `systemd-analyze blame` est celui qui ralentit le démarrage. »
`blame` mesure la durée de chaque unité, pas son effet sur les autres. Une unité longue
qui démarre en parallèle, ou après la cible, ne coûte rien à l'utilisateur. Seule la
chaîne d'ordre vers la cible compte, et il faut la vérifier avec `critical-chain`, en
gardant en tête ses angles morts.

## Relances probables

- **Pourquoi un service ordonné `After=network.target` démarre-t-il sans adresse IP ?**
  `network.target` dit seulement que la gestion du réseau a démarré. Il faut `Wants=` et
  `After=network-online.target`, au prix d'un démarrage plus lent.
- **Comment voir tout le démarrage d'un coup d'œil ?** `systemd-analyze plot > boot.svg`
  dessine chaque unité sur une frise, avec sa phase d'activation.
- **Pourquoi mon service `Type=simple` n'apparaît-il pas dans `blame` ?** systemd le
  considère démarré dès le fork, il n'y a donc aucune durée à mesurer ; son temps
  d'initialisation réel est invisible pour ces outils.

## Ce qui distingue une réponse senior

Un senior sait que ces outils mesurent le gestionnaire, pas l'application. Il distingue
le moment où la cible est atteinte, celui où le démarrage est « fini » et celui où le
service est réellement prêt, ce que seul `Type=notify` rapproche. Il connaît les angles
morts de `critical-chain`, les `oneshot` sans `RemainAfterExit=` et les jobs expirés, et
recoupe avec `journalctl -b -o short-monotonic`, qui horodate chaque ligne depuis le
démarrage. Enfin, il questionne `network-online.target` : la plupart des services n'en
ont pas besoin, et la retirer d'une unité qui se contente d'écouter supprime souvent le
plus long maillon.

## Sources

- #link https://man7.org/linux/man-pages/man1/systemd-analyze.1.html#DESCRIPTION — systemd-analyze(1), « Description » : `blame` trie des durées qui peuvent venir de l'attente d'une autre unité et ignore les `Type=simple`, `critical-chain` ne prend en compte que les unités passées par l'état activating, `plot`.
- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), `Type=oneshot` : sans `RemainAfterExit=`, l'unité n'entre jamais dans l'état actif.
- #link https://man7.org/linux/man-pages/man5/systemd.target.5.html#AUTOMATIC_DEPENDENCIES — systemd.target(5), « Automatic Dependencies » : `After=` ajouté vers les unités tirées par `Wants=`, sauf si elles ont `DefaultDependencies=no`.
- #link https://man7.org/linux/man-pages/man7/systemd.special.7.html#UNITS_MANAGED_BY_THE_SYSTEM_SERVICE_MANAGER — systemd.special(7) : `network-online.target` attend un réseau configuré, contrairement à `network.target`.
- #link https://man7.org/linux/man-pages/man5/systemd-system.conf.5.html#TIMEOUTS_AND_RATE_LIMITS — systemd-system.conf(5), `DefaultDeviceTimeoutSec=` : attente d'un périphérique, 90 s par défaut, modifiable par `x-systemd.device-timeout=`.
- #link https://man7.org/linux/man-pages/man5/systemd.mount.5.html#FSTAB — systemd.mount(5), « fstab » : `x-systemd.device-timeout=` et `nofail`.
