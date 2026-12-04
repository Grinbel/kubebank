---
id: sysd-unite-service
titre: "Comment écris-tu un service systemd minimal, et que fait chaque ligne ?"
niveau: 1
tags: [systemd, unite, service, daemon-reload]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir les trois sections d'une unité et savoir à quoi sert chacune, en
particulier que `[Install]` ne joue aucun rôle au démarrage immédiat. Il vérifie que tu
connais l'emplacement du fichier et le `daemon-reload`. Écrire un script qui lance le
démon en arrière-plan avec `&` ou `nohup` inquiète : c'est le travail de systemd.

## Réponse en 30 secondes

Un service tient en trois sections. `[Unit]` décrit l'unité et ses relations avec les
autres, par exemple `Description=` et `After=`. `[Service]` dit comment lancer le
processus : `ExecStart=` avec un chemin absolu, `User=` pour ne pas tourner en root, et
`Restart=on-failure` pour qu'il soit relancé s'il plante. `[Install]` ne sert qu'à
`systemctl enable` : `WantedBy=multi-user.target` crée le lien qui le démarre à chaque
démarrage de la machine. Je pose le fichier dans `/etc/systemd/system`, je lance
`systemctl daemon-reload` pour que systemd relise ses fichiers, puis
`systemctl enable --now` pour l'activer et le démarrer en une commande. Le programme
reste au premier plan et écrit sur sa sortie standard : systemd s'occupe du reste.

## Comprendre

Voici le service écrit sur la VM de labo. Il lance une boucle qui écrit un battement
toutes les cinq secondes, sous l'identité de l'utilisatrice `alice`.

```text
[Unit]
Description=Demo sysbank : un battement par 5 secondes

[Service]
ExecStart=/bin/sh -c "while true; do echo battement; sleep 5; done"
User=alice
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

La section `[Unit]` contient ce qui vaut pour toute unité, quel que soit son type. Ici
seule la description est donnée : c'est elle qu'affichent `systemctl status` et le
journal au démarrage. Les dépendances comme `Wants=`, `Requires=` et `After=` iraient
aussi dans cette section.

La section `[Service]` est propre aux unités de service. `ExecStart=` donne la commande,
de préférence avec un chemin absolu, parce que systemd ne lit pas le `PATH` de ton shell :
il cherche un nom nu dans une liste fixe de répertoires choisie à la compilation. Le
processus doit rester au premier plan : systemd le surveille directement, et un
programme qui se détacherait seul ferait croire à sa fin. `User=alice` fait lancer le
processus sous cet utilisateur après le fork, ce qui évite de faire tourner une
application en root. `Restart=on-failure` relance le service quand il sort avec un code
d'erreur ou sur un signal, mais pas quand il s'arrête proprement.

La section `[Install]` n'est lue que par `systemctl enable` et `disable`.
`WantedBy=multi-user.target` signifie : quand on active ce service, crée un lien dans
`multi-user.target.wants/`. Au démarrage suivant, la cible `multi-user.target`, atteinte
sur tout serveur, tirera ce service avec elle.

```diagram
type: blocks
caption: Le fichier est lu par daemon-reload ; enable crée le lien décrit par [Install] ; start lance le processus dans son cgroup.
nodes:
  - {id: f, label: lr06-demo.service, sub: "/etc/systemd/system", at: [1, 1], style: store}
  - {id: pid1, label: systemd PID 1, sub: "daemon-reload", at: [2, 1], style: accent}
  - {id: lien, label: "multi-user.target.wants/", sub: "lien créé par enable", at: [1, 2]}
  - {id: proc, label: "sh, PID 971", sub: "user alice", at: [3, 1]}
  - {id: cg, label: "cgroup", sub: "system.slice/lr06-demo.service", at: [3, 2]}
edges:
  - f -> pid1: lit
  - pid1 -> lien: enable
  - pid1 -> proc: start
  - proc -- cg
```

Pourquoi `daemon-reload` ? systemd garde en mémoire les unités qu'il utilise : celles qui
sont actives ou en échec, et celles dont dépend une autre unité chargée, comme un service
activé, que sa cible `multi-user.target` référence. Pour elles, il travaille sur la copie
chargée : une modification sur le disque est ignorée, même par `restart`, jusqu'au
`daemon-reload`, et `systemctl status` prévient par un avertissement explicite. Une unité
inactive que rien ne référence est déchargée aussitôt ; systemd relit alors son fichier à
la commande suivante. Comme on ne sait pas toujours dans quel cas on est, on lance
`daemon-reload` après chaque modification. Le fichier se
place dans `/etc/systemd/system`, le répertoire de l'administrateur, qui a priorité sur
`/usr/lib/systemd/system`, celui des paquets.

Enfin, la sortie standard du programme part dans le journal, avec le nom de l'unité
attaché à chaque ligne. Il n'y a donc ni fichier de log à gérer, ni redirection à écrire
dans `ExecStart=`.

## Vérifie-le toi-même

Écris le fichier ci-dessus dans `/etc/systemd/system/lr06-demo.service`, puis fais-le
relire par systemd et active-le.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lr06-demo.service
```

- `daemon-reload` : relit tous les fichiers d'unité et reconstruit l'arbre des dépendances.
- `enable` : crée les liens décrits par `[Install]`.
- `--now` : démarre aussi l'unité, en plus de l'activer.

```console
Created symlink '/etc/systemd/system/multi-user.target.wants/lr06-demo.service' → '/etc/systemd/system/lr06-demo.service'.
```

Prédis sous quel utilisateur tourne la boucle, puis regarde l'état.

```bash
systemctl status lr06-demo.service --no-pager
```

- `status` : état de l'unité, ses processus et ses dernières lignes de journal.
- `--no-pager` : écrit directement sans passer par `less`.

```console
● lr06-demo.service - Demo sysbank : un battement par 5 secondes
     Loaded: loaded (/etc/systemd/system/lr06-demo.service; enabled; preset: enabled)
     Active: active (running) since Fri 2026-12-04 08:39:52 UTC; 10s ago
 Invocation: 03d711acc2924274b80d2380667b69f6
   Main PID: 971 (sh)
      Tasks: 2 (limit: 1126)
     Memory: 464K (peak: 1.7M)
        CPU: 12ms
     CGroup: /system.slice/lr06-demo.service
             ├─971 /bin/sh -c "while true; do echo battement; sleep 5; done"
             └─985 sleep 5

Dec 04 08:39:52 labo systemd[1]: Started lr06-demo.service - Demo sysbank : un battement par 5 secondes.
Dec 04 08:39:52 labo sh[971]: battement
Dec 04 08:39:58 labo sh[971]: battement
```

```bash
ps -o pid,user,cmd -C sh
```

- `-o pid,user,cmd` : choisit les colonnes affichées.
- `-C sh` : ne garde que les processus dont la commande s'appelle `sh`.

```console
    PID USER     CMD
    971 alice    /bin/sh -c while true; do echo battement; sleep 5; done
```

Modifie maintenant le fichier sans relancer `daemon-reload`, et redemande l'état.

```console
Warning: The unit file, source configuration file or drop-ins of lr06-demo.service changed on disk. Run 'systemctl daemon-reload' to reload units.
```

Pour nettoyer, `sudo systemctl disable --now lr06-demo.service` retire le lien et arrête
le service ; supprime ensuite le fichier et relance `daemon-reload`.

## Idée reçue

« Pour qu'un démon tourne en tâche de fond, il faut le lancer avec `&` ou le faire se
détacher. » Sous systemd, c'est l'inverse : le programme reste au premier plan, et
systemd le garde dans son cgroup, recueille sa sortie et le relance au besoin. Un
programme qui se détache seul exige `Type=forking`, et c'est une source classique de
pannes ; voir [[sysd-types]].

## Relances probables

- **Quelle différence entre `start` et `enable` ?** `start` lance maintenant, `enable`
  crée un lien pour les démarrages suivants ; les deux sont indépendants, voir
  [[sysd-enable-start]].
- **Où vont les messages du programme ?** Dans le journal, filtrables par unité avec
  `journalctl -u lr06-demo` ; voir [[sysd-journalctl]].
- **Oublier `daemon-reload` laisse-t-il toujours l'ancienne configuration ?** Non, seulement
  pour une unité chargée. Dans la VM, un service actif modifié puis relancé par `restart`
  garde sa description et son `Environment=` d'avant, `NeedDaemonReload=yes`, et
  `systemctl` affiche « changed on disk. Run 'systemctl daemon-reload' to reload units. »
  Un service arrêté, que rien ne référence, repart avec le nouveau fichier par un simple
  `start`, sans avertissement. `systemctl list-units --all <unité>` dit s'il est chargé.
- **Comment modifier une unité fournie par un paquet ?** Jamais dans `/usr/lib` : par un
  drop-in dans `/etc/systemd/system/<unité>.d/`, voir [[sysd-drop-ins]].

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), « Options » : `ExecStart=`, `Restart=` et la table des cas où `on-failure` relance.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#[INSTALL]_SECTION_OPTIONS — systemd.unit(5), « [Install] Section Options » : section lue seulement par `systemctl enable` et `disable`, `WantedBy=` crée un lien dans `.wants/`.
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#UNIT_FILE_LOAD_PATH — systemd.unit(5), « Unit File Load Path » : `/etc/systemd/system` passe avant `/run/systemd/system` et `/usr/lib/systemd/system`.
- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#USER/GROUP_IDENTITY — systemd.exec(5), « User/Group Identity » : `User=` fixe l'utilisateur sous lequel le processus est lancé.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `daemon-reload`, `enable --now`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.html#Units — systemd(1), « Units » : seules restent en mémoire les unités actives, en échec, avec un job, ou dépendances d'une unité chargée ; les autres sont déchargées et relues du disque à la demande.
