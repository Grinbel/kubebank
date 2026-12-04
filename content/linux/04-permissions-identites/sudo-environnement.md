---
id: perm-sudo-environnement
titre: "sudo cmd, sudo -i, sudo -s, su - : quel environnement obtiens-tu ?"
niveau: 2
tags: [sudo, su, environnement, redirection]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que sudo garde et ce qu'il jette de ton environnement, et
pourquoi. Il pose presque toujours le piège de `sudo echo x > /etc/fichier`. Penser que
`sudo` « passe en root pour toute la ligne », redirection comprise, est l'erreur attendue.

## Réponse en 30 secondes

Par défaut, sudo applique `env_reset` : la commande part avec un environnement minimal,
où `HOME`, `USER`, `LOGNAME` et `SHELL` décrivent la cible, root, et où des variables
`SUDO_USER` ou `SUDO_UID` disent qui a lancé la commande. `PATH` est remplacé par
`secure_path`. `sudo -s` lance un shell dans ton répertoire courant ; `sudo -i` lance le
shell de connexion de la cible, qui lit son `.profile` et part de son répertoire
personnel ; `su -` fait de même mais demande le mot de passe de la cible. `sudo -E` garde
tes variables, sauf `PATH`. Enfin, `sudo echo x > /etc/f` échoue parce que la redirection
est ouverte par ton shell, sans privilège, avant même que sudo démarre.

## Comprendre

Dans la VM, le compte d'administration exporte une variable `LR04_VAR=bonjour` et a pour
`PATH` `/usr/local/bin:/usr/bin:/bin:/usr/games`. Il lance `sudo env`.

```console
HOME=/root
LANG=C.UTF-8
LOGNAME=root
MAIL=/var/mail/root
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
SHELL=/bin/bash
SUDO_COMMAND=/usr/bin/env
SUDO_GID=1001
SUDO_HOME=/home/admin
SUDO_UID=1000
SUDO_USER=admin
TERM=unknown
USER=root
```

`LR04_VAR` a disparu, et `PATH` vaut la valeur `secure_path` du fichier sudoers. C'est
voulu. Un programme lancé en root qui lit une variable choisie par l'appelant, comme
`LD_PRELOAD`, `PYTHONPATH` ou un `PATH` qui commence par un répertoire inscriptible, ferait
exécuter du code arbitraire avec les droits de root. sudo repart donc d'une liste courte :
les variables d'identité recalculées pour la cible, quelques variables conservées ou
remises à une valeur par défaut, ici `LANG` et `TERM`, et les `SUDO_*` qui gardent la
trace de l'appelant pour les scripts.

Les variantes changent le shell et le point de départ. `sudo -s pwd` affiche
`/srv/lr04`, le répertoire courant, parce que `-s` lance simplement le shell de
`$SHELL`. `sudo -i pwd` affiche `/root` : `-i` lance le shell de connexion de root, qui
part de son répertoire personnel et lit `.profile`, comme une vraie connexion. `su -`
produit le même genre d'environnement de connexion, mais il authentifie avec le mot de
passe de la cible ; sur cette VM, `passwd -S root` affiche `L`, compte verrouillé,
donc seul sudo y mène. `sudo -E env`
garde `LR04_VAR` et `HOME=/home/admin`, mais `PATH` reste `secure_path`, qui l'emporte.

```diagram
type: sequence
caption: La redirection est ouverte par le shell de l'appelant, avant execve ; sudo ne démarre jamais et ne peut rien y changer.
actors: [shell admin, noyau, sudo, tee root]
steps:
  - shell admin -> noyau: open("protege/f", O_CREAT), uid 1000
  - noyau --> shell admin: EACCES, sudo jamais lancé
  - == avec un tube vers tee ==
  - shell admin -> sudo: echo x | sudo tee protege/f
  - sudo -> tee root: execve, uid 0
  - tee root => noyau: open("protege/f"), uid 0
  - noyau --> tee root: descripteur, écriture faite
```

Le piège de la redirection découle du fonctionnement du shell. Dans `sudo echo x >
/srv/lr04/protege/f`, le shell découpe la ligne, crée un processus enfant, ouvre le fichier
de la redirection dans cet enfant, puis seulement lance `sudo echo x`. L'ouverture se fait
avec ton UID, et le répertoire `protege` appartient à root en 755 : le noyau refuse, et
l'enfant s'arrête avant d'avoir lancé sudo. La solution est de faire ouvrir le fichier par
un processus root : `echo x | sudo tee fichier`, ou `sudo sh -c 'echo y >> fichier'`, où
c'est le shell lancé par sudo qui fait la redirection.

## Vérifie-le toi-même

Exporte une variable témoin, puis compare `sudo env` et `sudo -i env`.

```bash
export LR04_VAR=bonjour
sudo env | sort
sudo -i env | sort
```

- `export` : place la variable dans l'environnement des commandes lancées par ce shell.
- `env` : affiche l'environnement reçu ; `sort` : le trie pour comparer.
- `sudo -i` : lance la commande par le shell de connexion de la cible.

```console
HOME=/root
LANG=C.UTF-8
LOGNAME=root
MAIL=/var/mail/root
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
PWD=/root
SHELL=/bin/bash
SHLVL=0
SUDO_COMMAND=/bin/bash -c env
[…]
USER=root
_=/usr/bin/env
```

C'est la sortie de `sudo -i env` : le shell de connexion ajoute `PWD=/root`, et
`SUDO_COMMAND` montre que la commande lui a été passée par `-c`. Compare les répertoires
de départ, puis l'effet de `-E`.

```bash
cd /srv/lr04
sudo -s pwd
sudo -i pwd
sudo -E env | grep -E '^(LR04_VAR|HOME|PATH)='
```

- `sudo -s` : lance la commande par le shell de `$SHELL`, sans changer de répertoire.
- `sudo -E` : demande à garder l'environnement de l'appelant, si la politique le permet.
- `grep -E '^(…)='` : ne garde que les lignes qui commencent par l'un des trois noms.

```console
/srv/lr04
/root
HOME=/home/admin
LR04_VAR=bonjour
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
```

Prédis enfin lequel des trois essais d'écriture dans un répertoire de root réussit.

```bash
sudo mkdir -p /srv/lr04/protege
sudo echo x > /srv/lr04/protege/f
echo x | sudo tee /srv/lr04/protege/f
sudo sh -c 'echo y >> /srv/lr04/protege/f'
cat /srv/lr04/protege/f
```

- `mkdir -p` : crée le répertoire, à root et en 755, sans erreur s'il existe.
- `sudo tee` : `tee` tourne en root et ouvre lui-même le fichier, puis recopie son entrée.
- `sh -c '…'` : le shell lancé par sudo, donc root, fait la redirection `>>`.

```console
bash: line 10: /srv/lr04/protege/f: Permission denied
x
x
y
```

Le premier essai échoue, le deuxième affiche `x` en l'écrivant, et le fichier contient
`x` puis `y`. Le numéro `line 10` vient du script qui a enchaîné ces commandes dans la VM.

## Idée reçue

« `sudo -E` permet de garder tout son environnement, `PATH` compris. » Dans la VM,
`sudo -E env` garde bien `LR04_VAR` et le `HOME` de l'appelant, mais `PATH` vaut toujours
`secure_path`. Pour lancer un outil installé hors de ce chemin, on donne son chemin
absolu, ce qui évite aussi qu'un `PATH` piégé choisisse le programme exécuté en root.

## Relances probables

- **Pourquoi `sudo` ne trouve-t-il pas une commande que mon shell trouve ?** Parce que
  `PATH` est remplacé par `secure_path` ; un outil dans `~/.local/bin` n'y est pas.
- **Qu'est-ce qui décide du droit d'utiliser `-E` ?** La politique sudoers, avec
  l'étiquette `SETENV` ou une commande `ALL` ; voir [[perm-sudo]].
- **`sudo -i` ouvre-t-il une vraie session ?** sudo utilise un service PAM à part pour les
  shells de connexion, `sudo-i` sur Debian ; voir [[perm-pam]].

## Sources

- #link https://www.sudo.ws/docs/man/sudoers.man/#Command_environment — sudoers(5), « Command environment » : `env_reset` part d'un environnement minimal, initialise HOME, MAIL, SHELL, LOGNAME et USER pour la cible et les SUDO_* pour l'appelant.
- #link https://www.sudo.ws/docs/man/sudoers.man/#SUDOERS_OPTIONS — sudoers(5), option `secure_path` : valeur imposée à la place du PATH de l'appelant.
- #link https://www.sudo.ws/docs/man/sudo.man/#i — sudo(8), `-i` : shell de connexion de la cible, qui lit `.profile` et part de son répertoire personnel.
- #link https://www.sudo.ws/docs/man/sudo.man/#s — sudo(8), `-s` : le shell de `$SHELL`, ou celui de l'appelant.
- #link https://www.sudo.ws/docs/man/sudo.man/#E — sudo(8), `-E` : demande de garder l'environnement, que la politique peut refuser.
- #link https://man7.org/linux/man-pages/man1/su.1.html#OPTIONS — su(1), `-l` : vide l'environnement sauf TERM, initialise HOME, SHELL, USER, LOGNAME et PATH, passe au répertoire de la cible.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION — bash(1), « Redirection » : avant l'exécution d'une commande, ses entrées et sorties sont redirigées par le shell.
- #link https://www.sudo.ws/docs/man/sudoers.man/#Tag_Spec — sudoers(5), « Tag_Spec » : `SETENV` autorise `-E`, et il est implicite quand la commande autorisée est `ALL`.
