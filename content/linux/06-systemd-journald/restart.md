---
id: sysd-restart
titre: "Restart= et ses limites : pourquoi le service ne redémarre-t-il plus ?"
niveau: 2
tags: [systemd, restart, start-limit, reset-failed]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la limite de démarrage, cette protection qui fait
abandonner systemd après quelques échecs rapprochés, et le message qui la trahit. Il
attend les valeurs par défaut, la section où se règlent ces options et la commande qui
remet le compteur à zéro. Dire « `Restart=always` et le service ne tombera jamais »
inquiète.

## Réponse en 30 secondes

`Restart=on-failure` relance le service quand il sort en erreur, sur un signal ou après
un délai dépassé ; `Restart=always` le relance même après une sortie propre. Entre deux
tentatives, systemd attend `RestartSec=`, 100 millisecondes par défaut. Mais chaque
relance compte comme un démarrage, et la limite de démarrage s'applique : par défaut, au
plus cinq démarrages en dix secondes, réglés par `StartLimitBurst=` et
`StartLimitIntervalSec=` dans la section `[Unit]`. Au-delà, le journal affiche « Start
request repeated too quickly » et le service reste en échec, même pour un `start` manuel.
`systemctl reset-failed` efface le compteur. La vraie correction est d'espacer les
relances avec `RestartSec=` pour que la limite ne soit pas atteinte pendant une panne
passagère.

## Comprendre

Sur la VM de labo, `lr06-crash` écrit une ligne et sort aussitôt avec le code 1. Il a
`Restart=on-failure` et aucune autre option. Les valeurs effectives se lisent avec
`systemctl show`.

```console
$ systemctl show -p Restart,RestartUSec,StartLimitIntervalUSec,StartLimitBurst lr06-crash
Restart=on-failure
RestartUSec=100ms
StartLimitIntervalUSec=10s
StartLimitBurst=5
```

Après un seul `systemctl start`, systemd relance le service quatre fois en un peu plus
d'une seconde. À la cinquième relance programmée, il refuse : cinq démarrages ont déjà eu
lieu dans la fenêtre de dix secondes.

```console
Dec 04 08:42:33.222677 labo systemd[1]: Started lr06-crash.service - lr06-crash : sort en erreur aussitot.
Dec 04 08:42:33.251493 labo sh[1913]: je plante
Dec 04 08:42:33.252756 labo systemd[1]: lr06-crash.service: Main process exited, code=exited, status=1/FAILURE
Dec 04 08:42:33.445817 labo systemd[1]: lr06-crash.service: Scheduled restart job, restart counter is at 1.
[…]
Dec 04 08:42:34.445993 labo systemd[1]: lr06-crash.service: Scheduled restart job, restart counter is at 5.
Dec 04 08:42:34.446185 labo systemd[1]: lr06-crash.service: Start request repeated too quickly.
Dec 04 08:42:34.446191 labo systemd[1]: lr06-crash.service: Failed with result 'exit-code'.
Dec 04 08:42:34.446264 labo systemd[1]: Failed to start lr06-crash.service - lr06-crash : sort en erreur aussitot.
```

```diagram
type: sequence
caption: Chaque relance compte comme un démarrage ; au sixième en dix secondes, systemd abandonne et le service reste en échec.
actors: [systemd, lr06-crash]
steps:
  - systemd -> lr06-crash: démarrage 1 (start manuel)
  - lr06-crash --> systemd: exit 1
  - note systemd: attend RestartSec=100ms
  - systemd -> lr06-crash: démarrages 2 à 5 (relances)
  - lr06-crash --> systemd: exit 1, à chaque fois
  - note systemd: 5 démarrages en moins de 10 s
  - systemd => systemd: Start request repeated too quickly
  - note systemd: failed ; repart après 10 s ou reset-failed
```

La protection a une raison simple. Un service qui plante en boucle consomme du CPU,
remplit le journal et peut tirer avec lui ses dépendances à chaque tentative. systemd
préfère donc abandonner et signaler l'échec, pour qu'un humain ou une supervision s'en
occupe. La limite s'applique à tous les démarrages, manuels compris, et pas seulement aux
relances automatiques : un `systemctl start` lancé juste après est refusé avec le même
message dans le journal.

Encore faut-il savoir ce que systemd appelle un échec. Pour `on-failure`, c'est un code de
sortie non nul, un signal autre que `SIGHUP`, `SIGINT`, `SIGTERM` ou `SIGPIPE`, un délai
dépassé ou un chien de garde, le watchdog, qui n'a pas été nourri à temps. Un programme
qui sort avec 0, ou qui meurt de `SIGTERM`, est donc considéré comme arrêté proprement et
n'est pas relancé ; seul `always` le relancerait. Enfin, un arrêt demandé par
`systemctl stop` ne déclenche jamais de relance, quel que soit le réglage, parce que c'est
systemd lui-même qui a tué le processus.

Deux pièges reviennent souvent. Le premier est la section : `StartLimitIntervalSec=` et
`StartLimitBurst=` appartiennent à `[Unit]`, car elles valent pour toute unité, et non à
`[Service]` comme `Restart=`. Le second est l'arithmétique : avec `RestartSec=100ms`, cinq
tentatives tiennent largement dans dix secondes, donc une base de données indisponible
pendant trente secondes suffit à faire abandonner le service. Un `RestartSec=5s` étale
les cinq tentatives sur plus de vingt secondes : une fenêtre de dix secondes n'en voit
jamais plus de trois, et la limite n'est jamais atteinte.

Les valeurs par défaut viennent du gestionnaire, `DefaultStartLimitIntervalSec=10s` et
`DefaultStartLimitBurst=5` dans `system.conf`. Une fois la limite atteinte, il existe
deux façons de repartir : attendre que la fenêtre soit passée, ou lancer `systemctl
reset-failed`, qui remet le compteur à zéro.

## Vérifie-le toi-même

Crée l'unité `/etc/systemd/system/lr06-crash.service`.

```text
[Unit]
Description=lr06-crash : sort en erreur aussitot

[Service]
ExecStart=/bin/sh -c "echo je plante; exit 1"
Restart=on-failure
```

Prédis combien de fois la ligne `je plante` apparaîtra avant l'abandon.

```bash
sudo systemctl daemon-reload
sudo systemctl start lr06-crash
systemctl show -p NRestarts,Result lr06-crash
```

- `daemon-reload` : fait relire le nouveau fichier.
- `show -p NRestarts,Result` : nombre de relances automatiques et résultat final.

```console
Result=exit-code
NRestarts=5
```

Cinq relances programmées, dont la dernière refusée : `je plante` apparaît cinq fois.
Tente un démarrage manuel tout de suite.

```bash
sudo systemctl start lr06-crash
```

- `start` : demande un démarrage, soumis lui aussi à la limite.

```console
Job for lr06-crash.service failed because the control process exited with error code.
See "systemctl status lr06-crash.service" and "journalctl -xeu lr06-crash.service" for details.
```

Le journal de ce second essai ne contient aucun `je plante` : systemd n'a même pas lancé
le processus.

```console
Dec 04 08:43:15.155752 labo systemd[1]: lr06-crash.service: Start request repeated too quickly.
Dec 04 08:43:15.155765 labo systemd[1]: lr06-crash.service: Failed with result 'exit-code'.
Dec 04 08:43:15.155810 labo systemd[1]: Failed to start lr06-crash.service - lr06-crash : sort en erreur aussitot.
```

Remets le compteur à zéro, puis vérifie que le démarrage est de nouveau accepté.

```bash
sudo systemctl reset-failed lr06-crash
sudo systemctl start lr06-crash; echo rc=$?
```

- `reset-failed` : efface l'état d'échec et le compteur de la limite.
- `echo rc=$?` : affiche le code de retour de `systemctl start`.

```console
rc=0
```

Le service replantera aussitôt, bien sûr. Termine par `sudo systemctl reset-failed
lr06-crash`, puis supprime le fichier.

## Idée reçue

« Avec `Restart=always`, le service redémarre quoi qu'il arrive. » La limite de démarrage
s'applique aussi à `always`. Si tu veux vraiment des tentatives sans fin, il faut
`StartLimitIntervalSec=0` dans `[Unit]`, et alors un `RestartSec=` raisonnable pour ne pas
boucler à dix tentatives par seconde.

## Relances probables

- **Que mettre pour une dépendance réseau lente ?** Un `RestartSec=` de quelques secondes,
  et éventuellement `RestartSteps=` avec `RestartMaxDelaySec=` pour un délai croissant.
- **Quel lien avec CrashLoopBackOff dans Kubernetes ?** Le kubelet relance aussi le
  conteneur, mais avec un délai qui double à chaque échec (10 s, 20 s, 40 s…) au lieu de
  s'arrêter ; voir [[dbg-crashloopbackoff]].
- **Comment savoir pourquoi le service plante ?** Le code de sortie dans `systemctl
  status` et les premières lignes du journal ; voir [[sysd-panne-service]].

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), « Options » : `Restart=` et sa table des causes, `RestartSec=` à 100 ms par défaut, `RestartSteps=` et `RestartMaxDelaySec=`.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#[UNIT]_SECTION_OPTIONS — systemd.unit(5), « [Unit] Section Options » : `StartLimitIntervalSec=` et `StartLimitBurst=`, valables pour tous les démarrages, manuels compris, remis à zéro par `systemctl reset-failed`, désactivés par 0.
- #link https://man7.org/linux/man-pages/man5/systemd-system.conf.5.html#TIMEOUTS_AND_RATE_LIMITS — systemd-system.conf(5), « Timeouts and Rate Limits » : `DefaultStartLimitIntervalSec=` vaut 10 s et `DefaultStartLimitBurst=` vaut 5.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restarts — Pod Lifecycle, « Container restarts » : le kubelet relance les conteneurs avec un délai exponentiel (10 s, 20 s, 40 s…) plafonné.
