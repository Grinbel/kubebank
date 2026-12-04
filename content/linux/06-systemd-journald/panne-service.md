---
id: sysd-panne-service
titre: "Un service ne démarre plus après une mise à jour : quelle est ta démarche ?"
niveau: 5
tags: [systemd, depannage, exit-code, systemctl-status]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une méthode, pas une liste de commandes : lire ce que systemd dit déjà,
remonter à la première erreur, vérifier la configuration réellement chargée, puis
corriger à la bonne couche. Il attend que tu saches lire `status=203/EXEC` ou
`217/USER` sans chercher sur Internet. Masquer le service, le relancer en boucle ou
modifier le fichier du paquet inquiète.

## Réponse en 30 secondes

Je lis d'abord `systemctl status` : la ligne `Active` donne le résultat, et la ligne
`Process` le code de sortie, avec un nom quand il vient de systemd lui-même, comme
`203/EXEC` pour un binaire introuvable ou non exécutable, ou `217/USER` pour un
utilisateur inexistant. Comme `status` ne montre que les dernières lignes, souvent
celles de la limite de démarrage, je remonte au début avec `journalctl -u … -b`. Ensuite
`systemctl cat` montre la configuration réellement chargée, avec les drop-ins qu'une
mise à jour ou un collègue a pu ajouter, et `systemd-analyze verify` signale les erreurs
du fichier. Je corrige la cause, par un drop-in si c'est une unité de paquet, puis
`reset-failed` et `start`, sans masquer ni désactiver.

## Comprendre

Sur un clone de la VM de labo, `lr06-panne.service` lance `/usr/local/bin/lr06-app`
sous l'utilisateur `lr06-app`, avec `Restart=on-failure`. Comme après une mise à jour
ratée, ni l'utilisateur ni le binaire n'existent. Après un `systemctl start`, qui répond
pourtant avec succès puisque le service est `Type=simple`, l'état est le suivant.

```console
× lr06-panne.service - lr06-panne : service apres mise a jour
     Loaded: loaded (/etc/systemd/system/lr06-panne.service; disabled; preset: enabled)
     Active: failed (Result: exit-code) since Fri 2026-12-04 08:52:03 UTC; 764ms ago
   Duration: 6ms
 Invocation: 7614ba2e5d634dd5880d601a21e0e002
    Process: 871 ExecStart=/usr/local/bin/lr06-app --port 8080 (code=exited, status=217/USER)
   Main PID: 871 (code=exited, status=217/USER)

Dec 04 08:52:02 labo systemd[1]: lr06-panne.service: Main process exited, code=exited, status=217/USER
Dec 04 08:52:02 labo systemd[1]: lr06-panne.service: Failed with result 'exit-code'.
Dec 04 08:52:03 labo systemd[1]: lr06-panne.service: Scheduled restart job, restart counter is at 5.
Dec 04 08:52:03 labo systemd[1]: lr06-panne.service: Start request repeated too quickly.
Dec 04 08:52:03 labo systemd[1]: lr06-panne.service: Failed with result 'exit-code'.
Dec 04 08:52:03 labo systemd[1]: Failed to start lr06-panne.service - lr06-panne : service apres mise a jour.
```

Les lignes visibles parlent de la limite de démarrage, pas de la cause : les relances
automatiques ont repoussé le vrai message hors de l'écran. L'indice est le code. Les codes
de 200 à 245 ne viennent pas du programme : c'est systemd qui sort avec eux quand il
échoue à préparer le processus, avant même l'`execve`. 217 signifie `EXIT_USER`,
l'utilisateur n'a pas pu être résolu. Le journal, lu depuis le début, le dit en clair.

```console
Dec 04 08:52:01 labo (lr06-app)[866]: lr06-panne.service: Failed to determine user credentials: No such process
Dec 04 08:52:01 labo (lr06-app)[866]: lr06-panne.service: Failed at step USER spawning /usr/local/bin/lr06-app: No such process
```

```diagram
type: blocks
caption: Chaque étape de préparation a son code ; si l'une échoue, le programme ne s'exécute jamais et le code vient de systemd.
nodes:
  - {id: f, label: "fork par systemd", sub: "processus (lr06-app)", at: [1, 1], style: ext}
  - {id: u, label: "étape USER", sub: "résoudre User=", at: [2, 1]}
  - {id: x, label: "étape EXEC", sub: "execve(ExecStart)", at: [3, 1]}
  - {id: app, label: "le programme", sub: "son propre code", at: [4, 1], style: accent}
  - {id: e217, label: "217/USER", sub: "utilisateur absent", at: [2, 2], style: muted}
  - {id: e203, label: "203/EXEC", sub: "absent ou pas exécutable", at: [3, 2], style: muted}
  - {id: e1, label: "status=1 ou signal", sub: "lire ses journaux", at: [4, 2], style: muted}
edges:
  - f -> u
  - u -> x: ok
  - x -> app: ok
  - u -> e217: échec
  - x -> e203: échec
  - app -> e1: échec
```

Corriger une couche fait apparaître la suivante. Une fois l'utilisateur créé, le code
devient `203/EXEC` avec `No such file or directory` : le binaire manque. Une fois le
fichier posé sans le droit d'exécution, c'est encore `203/EXEC`, mais avec `Permission
denied`. Le code nomme l'étape, et le message du journal donne la cause précise. Une
fois le droit ajouté, le service démarre et écrit `app demarree sur 8080`.

`systemd-analyze verify` aurait trouvé une partie du problème sans rien démarrer : il
répond `Command /usr/local/bin/lr06-app is not executable: No such file or directory`.
Il n'a rien dit, en revanche, de l'utilisateur absent : la vérification ne remplace pas
le journal.

Après une mise à jour, trois autres causes reviennent. Un drop-in ajouté par le paquet ou
par l'administrateur, invisible dans le fichier principal mais affiché par
`systemctl cat`. Une dépendance qui échoue, visible comme résultat `dependency` et qu'il
faut suivre jusqu'à l'unité requise. Et une option de bac à sable, comme
`ProtectSystem=strict`, qui rend un répertoire en lecture seule pour le service : le
programme échoue alors avec ses propres codes, et c'est son journal qui parle.

## Vérifie-le toi-même

Dans un clone, crée le service sans créer l'utilisateur ni le binaire.

```text
# /etc/systemd/system/lr06-panne.service
[Unit]
Description=lr06-panne : service apres mise a jour

[Service]
ExecStart=/usr/local/bin/lr06-app --port 8080
User=lr06-app
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Prédis ce que dira la vérification statique.

```bash
sudo systemd-analyze verify /etc/systemd/system/lr06-panne.service
```

- `systemd-analyze verify` : charge l'unité sans la démarrer et signale les erreurs de syntaxe, de dépendance et d'exécutable.

```console
lr06-panne.service: Command /usr/local/bin/lr06-app is not executable: No such file or directory
```

Démarre-le, puis cherche la première erreur dans le journal.

```bash
sudo systemctl daemon-reload
sudo systemctl start lr06-panne
journalctl -u lr06-panne -b -p err --no-pager | head -2
```

- `-u lr06-panne` : entrées de cette unité.
- `-b` : démarrage en cours.
- `-p err` : erreurs et plus grave, ce qui écarte les lignes de relance.
- `--no-pager` : écrit directement sans passer par `less`.
- `head -2` : les deux premières lignes, celles de la première tentative.

```console
Dec 04 08:52:01 labo (lr06-app)[866]: lr06-panne.service: Failed to determine user credentials: No such process
Dec 04 08:52:01 labo (lr06-app)[866]: lr06-panne.service: Failed at step USER spawning /usr/local/bin/lr06-app: No such process
```

Crée l'utilisateur, efface l'échec et recommence.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin lr06-app
sudo systemctl reset-failed lr06-panne
sudo systemctl start lr06-panne
```

- `useradd --system` : crée un compte système, avec un UID de la plage réservée.
- `--no-create-home` : sans répertoire personnel.
- `--shell /usr/sbin/nologin` : interdit toute connexion interactive.
- `reset-failed` : efface l'état d'échec et le compteur de la limite de démarrage.

```console
    Process: 925 ExecStart=/usr/local/bin/lr06-app --port 8080 (code=exited, status=203/EXEC)
Dec 04 08:52:17 labo (lr06-app)[916]: lr06-panne.service: Failed at step EXEC spawning /usr/local/bin/lr06-app: No such file or directory
```

Pose un script sans droit d'exécution, recommence, puis ajoute le droit.

```console
-rw-r--r-- 1 root root 50 Dec  4 08:52 /usr/local/bin/lr06-app
    Process: 952 ExecStart=/usr/local/bin/lr06-app --port 8080 (code=exited, status=203/EXEC)
Dec 04 08:52:19 labo (lr06-app)[943]: lr06-panne.service: Failed at step EXEC spawning /usr/local/bin/lr06-app: Permission denied
```

```bash
sudo chmod 755 /usr/local/bin/lr06-app
sudo systemctl reset-failed lr06-panne
sudo systemctl start lr06-panne
```

- `chmod 755` : lecture et exécution pour tous, écriture pour le propriétaire.

```console
     Active: active (running) since Fri 2026-12-04 08:52:21 UTC; 1s ago
app demarree sur 8080
```

Nettoie avec `sudo systemctl stop lr06-panne`, `sudo userdel lr06-app`, puis supprime le
script, l'unité et le clone.

## Idée reçue

« Le code de sortie affiché est celui de mon programme. » Les codes de 200 à 245
appartiennent à systemd : ton programme n'a jamais été exécuté. Chercher un bug dans
l'application quand `status=203/EXEC` s'affiche fait perdre du temps ; la cause est un
chemin, un droit, un utilisateur ou une option de l'unité.

## Relances probables

- **Pourquoi `systemctl start` a-t-il répondu sans erreur ?** Parce que le service est
  `Type=simple`, démarré dès le fork ; avec `Type=exec`, l'échec remonte à la commande,
  voir [[sysd-types]].
- **Pourquoi le journal visible ne parle-t-il que de « repeated too quickly » ?** Les
  relances de `Restart=on-failure` ont atteint la limite et noyé le premier message ; voir
  [[sysd-restart]].
- **Et si l'erreur est `226/NAMESPACE` ?** C'est l'étape de mise en place du bac à sable,
  par exemple un chemin de `ReadWritePaths=` qui n'existe pas : sur la VM, le journal dit
  `Failed to set up mount namespacing: /srv/lr06-absent: No such file or directory` ; voir
  [[perm-bac-a-sable-systemd]].

## Ce qui distingue une réponse senior

Un senior lit le code avant le message, parce qu'il situe l'échec : avant l'exécution,
c'est la configuration ou le système ; après, c'est l'application. Il sait que `status`
montre la fin de l'histoire et va chercher le début avec `-p err` ou `--since`. Il
vérifie la configuration réellement chargée par `systemctl cat` et `systemd-delta`
avant d'accuser le paquet. Et il corrige sans dégrader : pas de `mask` pour faire taire
une alerte, pas de modification dans `/usr/lib`, pas de `Restart=always` pour masquer un
plantage, mais un drop-in documenté et un `reset-failed` une fois la cause traitée.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#PROCESS_EXIT_CODES — systemd.exec(5), « Process Exit Codes » : codes propres à systemd, dont 203 `EXIT_EXEC`, 217 `EXIT_USER` et 226 `EXIT_NAMESPACE`.
- #link https://man7.org/linux/man-pages/man1/systemd-analyze.1.html#DESCRIPTION — systemd-analyze(1), `verify` : charge les unités et signale les erreurs, dont une commande non exécutable.
- #link https://man7.org/linux/man-pages/man5/systemd.service.5.html#OPTIONS — systemd.service(5), `Type=simple` : `systemctl start` réussit même si l'utilisateur ou le binaire manque.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `status`, `cat`, `reset-failed`.
- #link https://man7.org/linux/man-pages/man8/useradd.8.html#OPTIONS — useradd(8) : `--system`, `--no-create-home`, `--shell`.
