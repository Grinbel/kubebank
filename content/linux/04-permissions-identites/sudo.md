---
id: perm-sudo
titre: "Comment fonctionne sudo, et que regarde-t-il dans sudoers ?"
niveau: 2
tags: [sudo, sudoers, pam, journal]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui donne à sudo le pouvoir de changer d'identité, dans
quel ordre il décide, et comment tu écris et contrôles une règle sans te verrouiller hors
de la machine. Il attend le format d'une ligne de sudoers et la traçabilité. Ajouter les
gens au groupe `sudo` pour toute délégation, ou éditer `/etc/sudoers` sans `visudo`, sont
les réponses qui inquiètent.

## Réponse en 30 secondes

sudo est un binaire setuid root : à son lancement, le noyau lui donne l'UID effectif 0,
tandis que l'UID réel reste celui de l'appelant, et c'est ce dernier qu'il cherche dans
sa politique. Il lit `/etc/sudoers` et les fichiers de `/etc/sudoers.d`, où une règle se
lit « qui, sur quel hôte, en tant que qui, quelles commandes ». Si la règle l'exige, il
authentifie l'appelant par PAM avec son propre mot de passe, puis mémorise ce succès un
moment. Il journalise la commande, ouvre une session PAM, prend l'identité cible et lance
la commande par `execve`. On édite toujours avec `visudo`, qui contrôle la syntaxe, et on
lit ses droits avec `sudo -l`.

## Comprendre

Dans la VM, `ls -l /usr/bin/sudo` montre `-rwsr-xr-x root root` : le `s` du propriétaire
est le setuid. Pose pour le compte `lr04-carol` une règle qui l'autorise à lancer
`journalctl` en root, sans mot de passe, puis lis ce que sudo en comprend.

```console
Matching Defaults entries for lr04-carol on labo:
    env_reset, mail_badpass, secure_path=/usr/local/sbin\:/usr/local/bin\:/usr/sbin\:/usr/bin\:/sbin\:/bin, use_pty

User lr04-carol may run the following commands on labo:
    (root) NOPASSWD: /usr/bin/journalctl
```

La règle `lr04-carol ALL=(root) NOPASSWD: /usr/bin/journalctl` se lit de gauche à droite.
`lr04-carol` est l'utilisateur, ou `%groupe` pour un groupe. `ALL` est l'hôte, utile quand
le même fichier sert à tout un parc. `(root)` est l'identité cible que `-u` peut demander.
`NOPASSWD:` est une étiquette qui supprime l'authentification. Le reste est la liste des
commandes, en chemins absolus ; sans arguments précisés, tous les arguments sont permis.
Les lignes `Defaults` au-dessus, `env_reset` et `secure_path`, décident de l'environnement
de la commande, traité dans [[perm-sudo-environnement]].

```diagram
type: sequence
caption: sudo décide avant de demander quoi que ce soit au noyau ; l'identité cible n'est prise qu'au dernier moment, juste avant execve.
actors: [shell, sudo, sudoers, PAM, commande]
steps:
  - shell -> sudo: execve, setuid root, euid 0
  - sudo -> sudoers: règle pour l'UID réel ?
  - sudoers --> sudo: (root) NOPASSWD /usr/bin/journalctl
  - sudo -> PAM: auth, si la règle l'exige
  - note sudo: journalise COMMAND=… ou le refus
  - sudo -> PAM: session pour l'utilisateur cible
  - sudo => commande: setgroups, setuid, execve
```

Quand carol lance `sudo id`, qui n'est pas dans sa règle, le journal montre l'ordre réel.
sudo a d'abord tenté de l'authentifier par PAM, a échoué faute de terminal pour lire un
mot de passe, puis a enregistré `command not allowed`. Chaque commande acceptée laisse
aussi une ligne `COMMAND=` avec le répertoire courant et l'utilisateur cible, et une
ouverture de session `pam_unix(sudo:session)`. sudo écrit ces lignes par syslog, dans la
catégorie `authpriv`, et journald les conserve, ce qui permet de retrouver qui a fait quoi
avec `journalctl _COMM=sudo`.

Après une authentification réussie, sudo crée un ticket et ne redemande pas le mot de passe
pendant un délai. La valeur amont est de 5 minutes, mais Debian compile sudo avec 15 :
`sudo -V`, lancé en root, affiche la valeur effective et précise que le ticket est lié au
terminal, de sorte qu'un autre onglet doit s'authentifier à nouveau. `sudo -k` invalide le
ticket.

Deux règles d'écriture évitent les incidents. `visudo` ouvre une copie, contrôle la syntaxe
et refuse d'enregistrer un fichier invalide ; un sudoers cassé bloque sinon tout sudo sur la
machine. Dans `/etc/sudoers.d`, inclus par la ligne `@includedir`, un fichier dont le nom
contient un point ou finit par `~` est ignoré : `lr04.conf` ne serait jamais lu.

## Vérifie-le toi-même

Crée le compte, écris la règle et fais-la contrôler par `visudo`.

```bash
sudo useradd -m -s /bin/bash lr04-carol
echo 'lr04-carol ALL=(root) NOPASSWD: /usr/bin/journalctl' | sudo tee /etc/sudoers.d/lr04 >/dev/null
sudo chmod 440 /etc/sudoers.d/lr04
sudo visudo -c -f /etc/sudoers.d/lr04
```

- `useradd -m -s /bin/bash` : crée le compte, son répertoire personnel et son shell.
- `chmod 440` : lecture seule pour root et son groupe, comme `/etc/sudoers` lui-même.
- `visudo -c` : contrôle la syntaxe sans éditer ; `-f` : désigne le fichier à contrôler.

```console
/etc/sudoers.d/lr04: parsed OK
```

Lis les droits de carol tels que sudo les évalue.

```bash
sudo -l -U lr04-carol
```

- `-l` : liste les droits ; `-U lr04-carol` : ceux de cet utilisateur plutôt que les tiens.

```console
Matching Defaults entries for lr04-carol on labo:
    env_reset, mail_badpass, secure_path=/usr/local/sbin\:/usr/local/bin\:/usr/sbin\:/usr/bin\:/sbin\:/bin, use_pty

User lr04-carol may run the following commands on labo:
    (root) NOPASSWD: /usr/bin/journalctl
```

Prédis lequel des deux appels réussit, puis lis le journal de sudo.

```bash
sudo -u lr04-carol sudo journalctl -n 1 --no-pager -q
sudo -u lr04-carol sudo id
sudo journalctl _COMM=sudo --since "-2min" --no-pager -o cat | grep lr04-carol
```

- `sudo -u lr04-carol` : lance le second `sudo` en tant que carol, qui l'appelle à son tour.
- `journalctl -n 1` : la dernière ligne du journal ; `--no-pager` : sans pagineur ; `-q` :
  sans message d'en-tête.
- `_COMM=sudo` : ne garde que les entrées écrites par un processus nommé `sudo`.
- `--since "-2min"` : depuis deux minutes ; `-o cat` : le message seul, sans date ni hôte.

```console
Dec 04 08:53:12 labo sudo[14608]: pam_unix(sudo:session): session opened for user root(uid=0) by admin(uid=1006)
sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper
sudo: a password is required
   admin : PWD=/home/admin ; USER=lr04-carol ; COMMAND=/usr/bin/sudo journalctl -n 1 --no-pager -q
pam_unix(sudo:session): session opened for user lr04-carol(uid=1006) by admin(uid=1000)
lr04-carol : PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/journalctl -n 1 --no-pager -q
pam_unix(sudo:session): session closed for user lr04-carol
   admin : PWD=/home/admin ; USER=lr04-carol ; COMMAND=/usr/bin/sudo id
pam_unix(sudo:session): session opened for user lr04-carol(uid=1006) by admin(uid=1000)
pam_unix(sudo:auth): auth could not identify password for [lr04-carol]
lr04-carol : command not allowed ; PWD=/home/admin ; USER=root ; COMMAND=/usr/bin/id
pam_unix(sudo:session): session closed for user lr04-carol
```

La première ligne est la sortie de `journalctl` lancé par carol ; la ligne `auth could not
identify password` précède le refus. Lis enfin la durée du ticket compilée par Debian.

```bash
sudo sudo -V | grep -E 'timestamp timeout|timestamp record'
```

- `sudo -V` : affiche la version et, lancé en root, les valeurs par défaut compilées.
- `grep -E` : expression régulière étendue, ici deux motifs séparés par `|`.

```console
Authentication timestamp timeout: 15.0 minutes
Type of authentication timestamp record: tty
```

Supprime ensuite `/etc/sudoers.d/lr04` et le compte avec `sudo userdel -r lr04-carol`.

## Idée reçue

« Avec sudo, on tape le mot de passe de root. » sudo valide les identifiants de
l'appelant, pas ceux de la cible : c'est ce qui permet de garder le compte root verrouillé
et de savoir qui a lancé chaque commande. `su`, lui, demande le mot de passe du compte
visé ; les options `rootpw` et `targetpw` de sudoers changent ce comportement, rarement à
raison.

## Relances probables

- **Pourquoi `sudo echo x > /etc/f` échoue-t-il ?** La redirection est faite par ton shell,
  avant sudo et sans privilège ; voir [[perm-sudo-environnement]].
- **Que se passe-t-il entre le mot de passe et le shell ?** La pile PAM du service `sudo`
  enchaîne les modules d'authentification et de session ; voir [[perm-pam]].
- **Une règle limitée à une commande est-elle sans risque ?** Pas forcément : un pagineur
  ou un éditeur sait lancer un shell, qui serait déjà root. `journalctl` s'en protège lui-même,
  parce que sous sudo il lance `less` en mode sécurisé : dans la VM, `!id` y répond
  « Command not available ». Une règle se juge sur tout ce que la commande permet ; sudoers
  propose `NOEXEC:` pour bloquer ces échappées dans de nombreux cas.

## Sources

- #link https://www.sudo.ws/docs/man/sudo.man/#DESCRIPTION — sudo(8), « Description » : l'UID réel sert à interroger la politique ; ticket par terminal de 5 minutes par défaut ; `visudo` pour éviter les erreurs de syntaxe.
- #link https://www.sudo.ws/docs/man/sudoers.man/#User_Authentication — sudoers(5), « User Authentication » : sudoers valide les identifiants de l'appelant, pas ceux de la cible.
- #link https://www.sudo.ws/docs/man/sudoers.man/#User_specification — sudoers(5), « User specification » : utilisateur, hôte, identité cible et liste de commandes.
- #link https://www.sudo.ws/docs/man/sudoers.man/#Including_other_files_from_within_sudoers — sudoers(5), « Including other files » : `@includedir` ignore les fichiers dont le nom finit par `~` ou contient un point.
- #link https://www.sudo.ws/docs/man/sudoers.man/#Denied_command_log_entries — sudoers(5), « Denied command log entries » : `user NOT in sudoers`, `command not allowed` et les autres motifs de refus.
- #link https://www.sudo.ws/docs/man/sudoers.man/#Preventing_shell_escapes — sudoers(5), « Preventing shell escapes » : un programme autorisé peut lancer un shell, et `NOEXEC` limite ce risque.
- #link https://www.freedesktop.org/software/systemd/man/latest/journalctl.html#$SYSTEMD_PAGERSECURE — journalctl(1), `$SYSTEMD_PAGERSECURE` : sous sudo, le pagineur est lancé en mode sécurisé (`LESSSECURE=1`), sans commande qui lance un sous-processus.
- #link https://www.sudo.ws/docs/man/visudo.man/#DESCRIPTION — visudo(8) : édition verrouillée et contrôle de syntaxe ; `-c` contrôle sans éditer, `-f` désigne le fichier.
