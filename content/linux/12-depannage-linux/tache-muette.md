---
id: diag-tache-muette
titre: "Ton script marche quand tu le lances à la main, mais pas en tâche planifiée : pourquoi ?"
niveau: 2
tags: [cron, systemd, timer, environnement]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une tâche planifiée ne part pas de ta session : autre
environnement, autre répertoire courant, pas de terminal, une sortie qui va ailleurs. Il
attend que tu ailles lire cette sortie, dans le journal ou le courrier de cron, avant de
toucher au script. Répondre « ajoute `sleep` » ou « relance-le à la main pour voir » sans
comparer les deux environnements inquiète.

## Réponse en 30 secondes

À la main, le script hérite de mon shell de connexion : mon `PATH` enrichi par `.profile`,
mon répertoire courant, mes variables, un terminal. En tâche planifiée, il part d'un
environnement minimal. Sous systemd, le `PATH` est fixe, le répertoire courant est la racine,
il n'y a pas de terminal, et la sortie part dans le journal. Sous cron, la sortie part par
courrier au propriétaire, souvent vers nulle part. Je lis donc d'abord cette sortie avec
`journalctl -u`, puis j'affiche `env` et `pwd` depuis la tâche. La correction est d'écrire
des chemins absolus ou de fixer `Environment=` et `WorkingDirectory=`, et de faire échouer le
script avec `set -eu` pour que l'échec se voie.

## Comprendre

Dans la VM, le compte `lr12-carol` a un petit outil, `compte-fichiers`, rangé dans
`~/bin`. Son script `rapport.sh` l'appelle par son nom. À la main, tout va bien : le script
affiche 151 fichiers dans `/etc`. Lancé par un timer systemd cinq secondes plus tard, le même
script écrit dans le journal « compte-fichiers: not found », affiche un rapport vide, et
systemd conclut `Result=success`.

```diagram
type: blocks
caption: Le même script, deux environnements ; seul le shell de connexion ajoute ~/bin au PATH.
nodes:
  - {id: main, label: "à la main : sudo -iu", sub: "shell de connexion, terminal", at: [1, 1], style: ext}
  - {id: prof, label: ".profile", sub: "PATH=~/bin:…", at: [2, 1]}
  - {id: ok, label: "rapport.sh", sub: "cwd ~, 151 fichiers", at: [3, 1]}
  - {id: timer, label: "lr12-tache.timer", sub: "systemd, PID 1", at: [1, 2], style: ext}
  - {id: env, label: "environnement fixe", sub: "PATH /usr/…/bin, cwd /", at: [2, 2], style: muted}
  - {id: ko, label: "rapport.sh", sub: "not found, Result=success", at: [3, 2], style: accent}
  - {id: jrn, label: journal, sub: "journalctl -u", at: [3, 3], style: store}
edges:
  - main -> prof: lit
  - prof -> ok
  - timer -> env: lance
  - env -> ko
  - ko -> jrn: sorties
```

La première cause est le `PATH`. Le shell de connexion de Debian lit `~/.profile`, qui ajoute
`~/bin` au `PATH` s'il existe. systemd, lui, ne lit aucun fichier de shell : il donne à
chaque service un `PATH` fixe, `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin`. Toute
commande installée ailleurs devient introuvable. cron, absent de la VM de référence mais
installé pour l'essai dans un clone, se comporte de façon voisine : la tâche y reçoit
`PATH=/usr/bin:/bin`, `SHELL=/bin/sh`, son `HOME` et son `LOGNAME`, part de son répertoire
personnel, et une variable ajoutée à `.profile` n'y apparaît pas, parce que cron ne lance
pas de shell de connexion.

La deuxième cause est le répertoire courant. Le script affiche `cwd=/` sous systemd, alors
qu'à la main il était dans le répertoire personnel. Un chemin relatif comme
`rapport.txt` désigne donc un autre fichier, souvent dans un répertoire où l'utilisateur ne
peut pas écrire.

La troisième est le silence. Le script se termine par un `echo` qui réussit, donc son code de
sortie vaut 0, et systemd ne voit aucun échec. C'est pourquoi un script de tâche planifiée
commence par `set -eu` : il s'arrête à la première commande en échec ou à la première
variable non définie, et le code de retour non nul rend l'échec visible dans
`systemctl --failed` ou dans la supervision. Les commandes qui attendent un terminal, comme
`sudo` avec mot de passe ou un `read`, échouent aussi, puisqu'il n'y en a aucun.

Enfin, la sortie : sous systemd, elle arrive dans le journal, avec l'unité comme clé ; sous
cron, elle est envoyée par courrier au propriétaire, ce qui la perd sur une machine sans
messagerie. La correction tient en deux lignes de l'unité, `Environment=PATH=…` et
`WorkingDirectory=`, ou mieux, en chemins absolus dans le script.

## Vérifie-le toi-même

Crée le compte, son outil et son script.

```bash
sudo useradd -m -s /bin/bash lr12-carol
sudo -u lr12-carol mkdir /home/lr12-carol/bin
sudo -u lr12-carol tee /home/lr12-carol/bin/compte-fichiers >/dev/null <<'X'
#!/bin/sh
ls /etc | wc -l
X
sudo -u lr12-carol tee /home/lr12-carol/rapport.sh >/dev/null <<'X'
#!/bin/sh
echo "PATH=$PATH"
echo "cwd=$(pwd)"
echo "fichiers dans /etc : $(compte-fichiers)"
X
sudo chmod 755 /home/lr12-carol/bin/compte-fichiers /home/lr12-carol/rapport.sh
```

- `useradd -m -s /bin/bash` : crée le compte, son répertoire personnel et son shell.
- `sudo -u lr12-carol` : exécute la commande en tant que ce compte.
- `tee … >/dev/null <<'X'` : écrit dans le fichier le texte placé entre les deux `X`.
- `ls /etc | wc -l` : compte les entrées de `/etc`.
- `chmod 755` : rend les deux scripts exécutables.

Lance le script à la main, dans un shell de connexion du compte.

```bash
sudo -iu lr12-carol ./rapport.sh
```

- `-iu lr12-carol` : shell de connexion (`-i`), qui lit `.profile`, en tant que ce compte (`-u`).

```console
PATH=/home/lr12-carol/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games
cwd=/home/lr12-carol
fichiers dans /etc : 151
```

Planifie-le maintenant dans cinq secondes, par un timer transitoire. Prédis ce que contiendra
le journal.

```bash
sudo systemd-run --on-active=5 --unit lr12-tache -p User=lr12-carol /home/lr12-carol/rapport.sh
systemctl list-timers lr12-tache.timer --no-pager
```

- `systemd-run --on-active=5` : crée un timer qui lance le service cinq secondes plus tard.
- `--unit lr12-tache` : nom du timer et du service créés.
- `-p User=lr12-carol` : le service s'exécute sous ce compte.
- `list-timers` : liste les timers, avec leur prochain déclenchement.

```console
Running timer as unit: lr12-tache.timer
Will run service as unit: lr12-tache.service
NEXT                        LEFT LAST PASSED UNIT             ACTIVATES
Fri 2026-12-04 08:48:19 UTC   4s -         - lr12-tache.timer lr12-tache.service

1 timers listed.
[…]
```

```bash
sudo journalctl -u lr12-tache.service --no-pager -o short
systemctl show lr12-tache.service -p Result -p ExecMainStatus
```

- `journalctl -u` : journal du service ; `-o short` : format classique avec date et machine.
- `--no-pager` : sans pager.
- `systemctl show -p` : affiche seulement les propriétés nommées.

```console
[…]
Dec 04 08:48:21 labo systemd[1]: Started lr12-tache.service - [systemd-run] /home/lr12-carol/rapport.sh.
Dec 04 08:48:21 labo rapport.sh[10875]: PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
Dec 04 08:48:21 labo rapport.sh[10875]: cwd=/
Dec 04 08:48:21 labo systemd[1]: lr12-tache.service: Deactivated successfully.
Dec 04 08:48:21 labo rapport.sh[10877]: /home/lr12-carol/rapport.sh: 4: compte-fichiers: not found
Dec 04 08:48:21 labo rapport.sh[10875]: fichiers dans /etc :
Result=success
ExecMainStatus=0
```

Le `PATH` n'a plus `~/bin`, le répertoire courant est la racine, et l'échec passe pour un
succès. Relance avec l'environnement fixé dans l'unité.

```bash
sudo systemd-run --unit lr12-tache-ok --wait -p User=lr12-carol -p WorkingDirectory=/home/lr12-carol -p Environment=PATH=/home/lr12-carol/bin:/usr/bin:/bin /home/lr12-carol/rapport.sh
sudo journalctl -u lr12-tache-ok --no-pager -o cat | grep -E "^(PATH|cwd|fichiers)"
```

- `--wait` : attend la fin du service et affiche son résultat.
- `-p WorkingDirectory=` : répertoire courant du service.
- `-p Environment=PATH=…` : fixe la variable `PATH` du service.
- `-o cat` : le message seul ; `grep -E` : garde les trois lignes du rapport.

```console
Running as unit: lr12-tache-ok.service; invocation ID: b99bf1f73680467f930026f4a84fec7d
Finished with result: success
Main processes terminated with: code=exited, status=0/SUCCESS
[…]
PATH=/home/lr12-carol/bin:/usr/bin:/bin
cwd=/home/lr12-carol
fichiers dans /etc : 151
```

Supprime le compte et oublie les unités.

```bash
sudo userdel -r lr12-carol; sudo systemctl reset-failed 'lr12-tache*'
```

- `userdel -r` : supprime le compte et son répertoire personnel.
- `reset-failed` : efface l'état des unités terminées qui portent ce nom.

## Idée reçue

« Si systemd affiche success, la tâche a marché. » systemd ne juge que le code de sortie du
processus principal. Un script sans `set -e` qui finit par un `echo` réussit toujours, même si
toutes les commandes précédentes ont échoué. Le succès d'une tâche se juge sur ce qu'elle a
produit, ou sur un script qui sait échouer.

## Relances probables

- **Pourquoi un timer systemd plutôt que cron ?** Le timer donne un journal par unité, un
  état d'échec visible dans `systemctl --failed`, des limites de ressources, et
  `Persistent=true` rattrape une exécution manquée pendant un arrêt. cron est plus simple et
  plus universel, mais sa sortie part par courrier.
- **Comment reproduire exactement l'environnement de la tâche ?** Avec `systemd-run --wait`
  et les mêmes propriétés, ou en faisant écrire `env` et `pwd` par la tâche elle-même ; pour
  cron, `env -i` lance une commande dans un environnement vidé.
- **Et les tâches qui se chevauchent ?** Un service systemd déjà actif n'est pas relancé par
  son timer ; avec cron, il faut un verrou, par exemple `flock`, sinon deux exécutions
  tournent en même temps.
- **Que protège exactement `set -euo pipefail` ?** Chaque option et ses pièges sont détaillés
  dans [[sh-set-euo]] ; la recherche d'une commande dans le `PATH`, dans
  [[sh-commande-trouvee]].

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.exec.5.html#ENVIRONMENT_VARIABLES_IN_SPAWNED_PROCESSES — systemd.exec(5), `$PATH` : valeur fixe `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin` dans le gestionnaire système ; `WorkingDirectory=` et `Environment=` dans les sections voisines.
- #link https://man7.org/linux/man-pages/man1/systemd-run.1.html#OPTIONS — systemd-run(1), `--on-active=`, `--unit=`, `-p` et `--wait` : timer transitoire, propriétés et attente du résultat.
- #link https://manpages.debian.org/trixie/cron/crontab.5.en.html#DESCRIPTION — crontab(5) de Debian : cron fixe `SHELL`, `LOGNAME` et `HOME` ; la sortie est envoyée par courrier au propriétaire ou à `MAILTO`.
- #link https://manpages.debian.org/trixie/bash/bash.1.en.html#SHELL_BUILTIN_COMMANDS — bash(1), commande interne `set` : `-e` arrête le shell à la première commande en échec, `-u` traite une variable non définie comme une erreur.
- #link https://man7.org/linux/man-pages/man5/systemd.timer.5.html#DESCRIPTION — systemd.timer(5) : si le service est encore actif quand le timer expire, il n'est pas relancé, aucune seconde instance n'est créée.
- #link https://man7.org/linux/man-pages/man5/systemd.timer.5.html#OPTIONS — systemd.timer(5), `Persistent=` : rattrape au démarrage une exécution manquée pendant que la machine était arrêtée.
