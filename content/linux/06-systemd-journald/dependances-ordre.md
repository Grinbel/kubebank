---
id: sysd-dependances-ordre
titre: "Wants, Requires, After : pourquoi Requires ne suffit-il pas ?"
niveau: 2
tags: [systemd, dependances, ordre, after]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est la question piège classique de systemd. Le jury veut entendre que dépendance et
ordre sont deux relations indépendantes, et que `Requires=` seul laisse les deux unités
démarrer en même temps. Il attend aussi que tu préfères `Wants=` par défaut et que tu
connaisses `BindsTo=` et `PartOf=`. Penser que `Requires=b` attend que `b` soit prêt est
la réponse qui inquiète.

## Réponse en 30 secondes

systemd sépare deux questions. La dépendance dit quelles unités démarrer ensemble :
`Wants=b` tire `b` sans exiger qu'il réussisse, `Requires=b` le tire et arrête l'unité si
on arrête `b`. L'ordre dit dans quel sens les attendre : `After=b` retarde le démarrage
jusqu'à ce que `b` ait fini de démarrer. Sans `After=`, systemd lance les deux en
parallèle, même avec `Requires=`, et l'application démarre avant sa base. Il faut donc
presque toujours écrire la paire `Requires=b` et `After=b`, ou `Wants=b` et `After=b`. Il
existe des variantes plus fortes : `BindsTo=` suit aussi l'arrêt inattendu de `b`,
`PartOf=` ne propage que les arrêts et redémarrages, `Requisite=` exige que `b` tourne
déjà.

## Comprendre

Sur la VM de labo, `lr06-b` prépare une base en trois secondes : c'est un service
`Type=oneshot` qui n'est considéré comme démarré qu'une fois son script terminé.
`lr06-a` est l'application qui en a besoin et déclare seulement `Requires=lr06-b.service`.
Au `systemctl start lr06-a`, le journal montre ceci.

```console
Dec 04 08:40:57.057417 labo systemd[1]: Started lr06-a.service - lr06-a : application qui a besoin de b.
Dec 04 08:40:57.062122 labo systemd[1]: Starting lr06-b.service - lr06-b : prepare la base (3 s)...
Dec 04 08:40:57.088478 labo sh[1438]: b commence
Dec 04 08:40:57.088744 labo sh[1437]: a demarre
Dec 04 08:41:00.088642 labo sh[1438]: b pret
Dec 04 08:41:00.089120 labo systemd[1]: Finished lr06-b.service - lr06-b : prepare la base (3 s).
```

L'application démarre à 57,088 s, trois secondes avant que la base soit prête. `Requires=`
a bien tiré `lr06-b`, mais n'a imposé aucun ordre. Avec une ligne
`After=lr06-b.service` en plus, le même `start` donne l'ordre voulu : `lr06-b` commence à
06,447 s, finit à 09,449 s, et `lr06-a` démarre à 09,451 s.

```diagram
type: blocks
caption: Les flèches pleines disent quoi démarrer, les pointillées dans quel ordre ; lr06-a a besoin des deux vers lr06-b, comme vers sysinit.target.
nodes:
  - {id: a, label: lr06-a.service, sub: "application", at: [1, 1], style: accent}
  - {id: b, label: lr06-b.service, sub: "base, oneshot 3 s", at: [3, 1]}
  - {id: j, label: sysinit.target, sub: "Requires= et After= implicites", at: [1, 2], style: muted}
edges:
  - a -> b: Requires=
  - b --> a: After= (b d'abord)
  - a -> j
  - j --> a
```

La raison de ce découpage est le parallélisme. systemd démarre en même temps tout ce qui
n'est pas ordonné, ce qui rend le démarrage rapide. Une dépendance sans ordre est donc
parfaitement légitime : deux services qui doivent tourner ensemble mais s'attendent par
une socket n'ont pas besoin d'être sérialisés. Inversement, `After=` seul n'entraîne aucun
démarrage : il ne dit que l'ordre, si les deux unités se trouvent démarrées dans la même
opération.

Les deux relations changent aussi l'effet d'un échec. La documentation le précise : si
`b` échoue et qu'`a` a `After=b`, `a` n'est pas démarré. Sans `After=`, `a` démarre quand
même. Sur la VM, `lr06-x`, qui a `Requires=` vers un service qui échoue mais pas
`After=`, finit `active` à côté de sa dépendance `failed`.

Les autres relations précisent le cycle de vie. `Requires=` propage l'arrêt explicite :
`systemctl stop lr06-b` arrête aussi `lr06-a`, et d'abord `lr06-a`, parce qu'`After=` est
appliqué à l'envers à l'arrêt. En revanche, si `b` meurt seul, `Requires=` ne fait rien ;
c'est `BindsTo=` qui suit cet arrêt inattendu. `PartOf=` ne transmet que les arrêts et
redémarrages, pratique pour un groupe de services qu'on relance d'un coup. `Requisite=`
échoue aussitôt si `b` ne tourne pas déjà, sans le démarrer. `Conflicts=` est l'inverse :
démarrer l'un arrête l'autre.

`Wants=` reste le bon choix par défaut. La documentation le recommande, parce qu'un
système où un service optionnel en panne n'emporte pas les autres est plus robuste.

## Vérifie-le toi-même

Crée les deux unités dans `/etc/systemd/system`, d'abord sans `After=`.

```text
# lr06-b.service
[Unit]
Description=lr06-b : prepare la base (3 s)

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c "echo b commence; sleep 3; echo b pret"

# lr06-a.service
[Unit]
Description=lr06-a : application qui a besoin de b
Requires=lr06-b.service

[Service]
ExecStart=/bin/sh -c "echo a demarre; sleep 600"
```

Prédis lequel écrit en premier, `a demarre` ou `b pret`.

```bash
sudo systemctl daemon-reload
sudo systemctl start lr06-a.service
journalctl -b -o short-precise -u lr06-a -u lr06-b --no-pager
```

- `daemon-reload` : fait relire les nouveaux fichiers à systemd.
- `-o short-precise` : horodatage à la microseconde, pour comparer les instants.
- `-b` : démarrage en cours seulement.
- `-u lr06-a -u lr06-b` : entrées des deux unités, mêlées dans l'ordre du temps.
- `--no-pager` : écrit directement sans passer par `less`.

La sortie est celle de la section précédente. Ajoute maintenant la ligne
`After=lr06-b.service` dans `[Unit]` de `lr06-a`, arrête les deux, relis et redémarre.

```bash
sudo systemctl stop lr06-a lr06-b
sudo systemctl daemon-reload
sudo systemctl start lr06-a.service
systemctl show -p Requires,Wants,After lr06-a
```

- `systemctl show -p` : affiche les propriétés nommées, telles que systemd les a calculées.

```console
Requires=system.slice lr06-b.service sysinit.target
Wants=
After=system.slice basic.target lr06-b.service systemd-journald.socket sysinit.target
```

Les dépendances implicites apparaissent : un service reçoit par défaut `Requires=` et
`After=` vers `sysinit.target`, et `After=` vers `basic.target`. Vérifie enfin la
propagation de l'arrêt.

```bash
sudo systemctl stop lr06-b
systemctl is-active lr06-a lr06-b
```

- `is-active` : affiche l'état courant de chaque unité nommée.

```console
inactive
inactive
```

```console
Dec 04 08:41:15.751880 labo systemd[1]: Stopping lr06-a.service - lr06-a : application qui a besoin de b...
Dec 04 08:41:15.753307 labo systemd[1]: Stopped lr06-a.service - lr06-a : application qui a besoin de b.
Dec 04 08:41:15.754413 labo systemd[1]: Stopped lr06-b.service - lr06-b : prepare la base (3 s).
```

## Idée reçue

« `After=b` démarre `b` avant moi. » `After=` ne démarre rien. Si personne d'autre ne tire
`b`, il reste arrêté et ton service démarre sans lui. Il faut une dépendance, `Wants=` ou
`Requires=`, pour que `b` fasse partie de la même transaction.

## Relances probables

- **Que se passe-t-il si `b` échoue ?** Avec `After=`, `a` échoue avec le résultat
  `dependency` ; le détail de la transaction est dans [[sysd-transaction]].
- **Pourquoi `After=network.target` ne garantit-il pas le réseau ?** Cette cible dit que
  la pile réseau est lancée, pas qu'une adresse est configurée ; c'est le rôle de
  `network-online.target`, voir [[sysd-demarrage-lent]].
- **Comment voir les dépendances d'une unité ?** `systemctl list-dependencies lr06-a`
  affiche l'arbre des `Wants=` et `Requires=` ; l'option `--after` montre l'ordre.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#[UNIT]_SECTION_OPTIONS — systemd.unit(5), « [Unit] Section Options » : `Requires=` sans `After=` ne retarde pas, l'unité n'est pas démarrée si la dépendance échoue seulement avec `After=`, `BindsTo=`, `PartOf=`, `Requisite=`, `Conflicts=`, ordre inversé à l'arrêt, et `Wants=` recommandé.
- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#AUTOMATIC_DEPENDENCIES — systemd.service(5), « Automatic Dependencies » : `Requires=` et `After=` vers `sysinit.target`, `After=` vers `basic.target`.
- #link https://man7.org/linux/man-pages/man5/systemd.target.5.html#AUTOMATIC_DEPENDENCIES — systemd.target(5), « Automatic Dependencies » : une cible ajoute `After=` vers les unités qu'elle tire par `Wants=`.
