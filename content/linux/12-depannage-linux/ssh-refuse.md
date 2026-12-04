---
id: diag-ssh-refuse
titre: "Tu ne peux plus te connecter en SSH à un serveur : où cherches-tu, et dans quel ordre ?"
niveau: 2
tags: [ssh, sshd, permissions, pam]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une démarche par étapes, du réseau jusqu'au shell, et la preuve que tu lis le
journal du serveur plutôt que de deviner côté client. Il attend le cas classique des droits
trop larges sur le répertoire personnel, que `sshd` sanctionne en silence côté client. Le
candidat qui régénère ses clés trois fois sans jamais lire `journalctl -u ssh` inquiète.

## Réponse en 30 secondes

Je suis l'ordre de la connexion. D'abord le réseau : le port 22 répond-il, un pare-feu ou un
groupe de sécurité coupe-t-il ? Ensuite `sshd` : est-il actif et écoute-t-il ?
Puis l'authentification, où le client ne dit que « Permission denied » : la vraie raison est
dans le journal du serveur, `journalctl -u ssh`. Le cas fréquent est un répertoire personnel
ou un `~/.ssh` modifiable par d'autres : avec `StrictModes yes`, la valeur par défaut, `sshd`
refuse la clé. Viennent ensuite PAM, le compte expiré, et le shell invalide ou `nologin`. Si
plus rien ne passe, j'utilise la console série ou la console du fournisseur cloud.

## Comprendre

Dans la VM, le compte `lr12-carol` se connecte par clé sans problème. Un `chmod 777` sur son
répertoire personnel suffit pour que la même clé échoue : le client affiche
« Permission denied (publickey) » et rien d'autre. Le journal de `sshd`, lui, dit tout :
« Authentication refused: bad ownership or modes for directory /home/lr12-carol ».

```diagram
type: sequence
caption: Chaque étape a son propre message ; le refus de la clé pour cause de droits n'apparaît que côté serveur.
actors: [client, réseau, sshd, PAM, shell]
steps:
  - "client -> réseau: TCP vers le port 22"
  - "note réseau: timeout ou refused : réseau, port"
  - "réseau -> sshd: échange de clés"
  - "sshd -> sshd: StrictModes, authorized_keys"
  - "sshd --> client: si refus : Permission denied (publickey)"
  - "sshd => PAM: compte valide, non expiré ?"
  - "PAM --> sshd: compte accepté"
  - "sshd -> shell: lance le shell du compte"
  - "shell --> client: nologin : not available"
```

Le client ne reçoit pas la raison exacte d'un refus, par choix de sécurité : dire à un
inconnu que la clé est bonne mais que les droits sont mauvais l'aiderait. L'information
part donc dans le journal du serveur, que tu lis par une autre session, une console ou un
collègue encore connecté.

Deux détails font gagner du temps. Sur Debian, l'unité s'appelle `ssh.service` et non
`sshd.service` : la bonne commande est donc `journalctl -u ssh`. Ensuite, `sshd -T` affiche
la configuration effective, valeurs par défaut comprises, ce qui évite de chercher dans les
fichiers une directive comme `StrictModes` qui n'y figure pas et s'applique quand même.

`StrictModes` vaut `yes` par défaut. Avant d'accepter une clé, `sshd` vérifie que le
répertoire personnel, `~/.ssh` et `authorized_keys` appartiennent à l'utilisateur ou à root,
et que personne d'autre ne peut y écrire. La raison est simple : quiconque peut écrire dans
ton répertoire personnel peut remplacer `~/.ssh` et y déposer sa propre clé. Le refus vient
donc d'une règle de sécurité, pas d'une panne de `sshd`. Le correctif est de rendre les droits
normaux, 755 ou 700 sur le répertoire personnel, 700 sur `~/.ssh`, 600 sur `authorized_keys`,
et non de désactiver `StrictModes`.

Les autres étapes ont chacune leur signature. Un délai d'attente pointe vers le réseau, un
« Connection refused » vers un `sshd` arrêté ou un mauvais port. Un
compte dont le shell est `/usr/sbin/nologin` s'authentifie, puis reçoit
« This account is currently not available » et la connexion se ferme. Enfin, quand le réseau
lui-même est en cause, la console série de la VM ou la console du fournisseur cloud reste le
seul accès, d'où l'intérêt de vérifier qu'elle fonctionne avant d'en avoir besoin.

## Vérifie-le toi-même

Crée un compte sous ton préfixe et donne-lui une clé, puis vérifie que la connexion locale
fonctionne.

```bash
sudo useradd -m -s /bin/bash lr12-carol
sudo install -d -o admin /srv/lr12
ssh-keygen -q -t ed25519 -N "" -f /srv/lr12/cle -C lr12
sudo install -d -m 700 -o lr12-carol -g lr12-carol /home/lr12-carol/.ssh
sudo install -m 600 -o lr12-carol -g lr12-carol /srv/lr12/cle.pub /home/lr12-carol/.ssh/authorized_keys
ssh -i /srv/lr12/cle -o BatchMode=yes -o StrictHostKeyChecking=accept-new lr12-carol@localhost id
```

- `useradd -m` : crée le compte et son répertoire personnel ; `-s /bin/bash` : son shell.
- `install -d -o admin` : crée `/srv/lr12` et le donne au compte `admin`, sous lequel tu travailles, pour que `ssh-keygen`, lancé sans `sudo`, puisse y écrire la clé.
- `ssh-keygen -q -t ed25519` : génère une clé Ed25519 sans bavardage ; `-N ""` : sans phrase de passe.
- `-f /srv/lr12/cle` : fichier de la clé ; `-C lr12` : commentaire de la clé.
- `install -d -m 700 -o … -g …` : crée le répertoire avec ces droits, ce propriétaire et ce groupe.
- `install -m 600` : copie la clé publique avec les droits 600.
- `ssh -i` : clé à utiliser ; `-o BatchMode=yes` : ne pose aucune question, échoue à la place.
- `-o StrictHostKeyChecking=accept-new` : accepte la clé d'hôte inconnue au premier contact.

```console
Warning: Permanently added 'localhost' (ED25519) to the list of known hosts.
uid=1003(lr12-carol) gid=1004(lr12-carol) groups=1004(lr12-carol)
```

Ouvre maintenant le répertoire personnel à tous. Prédis ce que verra le client, puis ce que
dira le serveur.

```bash
sudo chmod 777 /home/lr12-carol
ssh -i /srv/lr12/cle -o BatchMode=yes lr12-carol@localhost id; echo "code retour : $?"
sudo journalctl -u ssh --since "-1min" --no-pager -o cat | tail -5
```

- `chmod 777` : lecture, écriture et traversée pour tout le monde.
- `journalctl -u ssh` : journal de l'unité `ssh.service`, le nom Debian de `sshd`.
- `--since "-1min"` : la dernière minute seulement ; `-o cat` : le message sans en-tête.
- `--no-pager` : sans pager.

```console
lr12-carol@localhost: Permission denied (publickey).
code retour : 255
Authentication refused: bad ownership or modes for directory /home/lr12-carol
Connection closed by authenticating user lr12-carol ::1 port 42994 [preauth]
pam_unix(sshd:session): session closed for user admin
[…]
```

Lis la configuration effective de `sshd` pour confirmer la règle.

```bash
sudo sshd -T | grep -iE "^strictmodes|^pubkeyauth|^passwordauth"
```

- `sshd -T` : affiche la configuration effective, valeurs par défaut comprises.
- `grep -iE` : sans tenir compte de la casse, avec une alternative entre motifs.

```console
pubkeyauthentication yes
passwordauthentication no
strictmodes yes
pubkeyauthoptions none
```

Rends des droits normaux, puis essaie un shell `nologin`, et rétablis-le.

```bash
sudo chmod 755 /home/lr12-carol
sudo usermod -s /usr/sbin/nologin lr12-carol
ssh -i /srv/lr12/cle -o BatchMode=yes lr12-carol@localhost id; echo "code retour : $?"
sudo usermod -s /bin/bash lr12-carol
ssh -i /srv/lr12/cle -o BatchMode=yes lr12-carol@localhost id
```

- `usermod -s` : change le shell de connexion du compte.

```console
This account is currently not available.
code retour : 1
uid=1003(lr12-carol) gid=1004(lr12-carol) groups=1004(lr12-carol)
```

Supprime le compte, la clé et l'entrée ajoutée aux hôtes connus. Après la dernière
connexion, systemd garde encore dix secondes le gestionnaire de services de l'utilisateur,
`user@UID.service`, et `userdel` refuse alors de supprimer un compte « currently used by
process ». On l'arrête donc d'abord.

```bash
sudo systemctl stop user@$(id -u lr12-carol).service
sudo userdel -r lr12-carol; rm -f /srv/lr12/cle /srv/lr12/cle.pub; ssh-keygen -R localhost
```

- `systemctl stop user@$(id -u lr12-carol).service` : arrête le gestionnaire de services du compte ; `id -u` donne son UID.
- `userdel -r` : supprime le compte et son répertoire personnel.
- `rm -f` : supprime sans erreur si le fichier manque.
- `ssh-keygen -R localhost` : retire `localhost` du fichier des hôtes connus.

## Idée reçue

« Permission denied (publickey) veut dire que la clé est mauvaise. » Le message couvre tous
les refus d'authentification par clé, y compris une clé parfaitement valide refusée à cause
des droits d'un répertoire. Régénérer la clé ne change rien ; lire le journal du serveur
donne la cause en une ligne.

## Relances probables

- **Et si le port ne répond plus du tout ?** Un délai d'attente désigne le réseau, un pare-feu
  ou un groupe de sécurité ; un refus immédiat désigne un `sshd` arrêté ou un autre port.
  La différence entre les deux est détaillée dans [[tcp-refused-timeout]].
- **Comment déboguer côté client ?** `ssh -v` montre les clés proposées et la méthode
  refusée, mais jamais la raison serveur. Pour cela, il faut le journal, ou un `sshd -d`
  lancé sur un autre port depuis une console.
- **Que faire si personne n'a plus d'accès ?** Passer par la console série ou la console du
  fournisseur cloud, ou monter le disque sur une autre VM pour corriger les droits ou
  `authorized_keys`.

## Sources

- #link https://man.openbsd.org/sshd_config.5#StrictModes — sshd_config(5), `StrictModes` : contrôle des droits et du propriétaire des fichiers et du répertoire personnel avant d'accepter la connexion, `yes` par défaut.
- #link https://man.openbsd.org/sshd.8#FILES — sshd(8), section FILES, `~/.ssh/authorized_keys` : si ce fichier, `~/.ssh` ou le répertoire personnel sont modifiables par d'autres, `sshd` refuse de s'en servir tant que `StrictModes` n'est pas à « no ».
- #link https://manpages.debian.org/trixie/login/nologin.8.en.html — nologin(8) du paquet Debian `login`, celui qui fournit `/usr/sbin/nologin` dans Debian 13 : affiche qu'un compte n'est pas disponible et sort avec un code non nul.
- #link https://man7.org/linux/man-pages/man5/logind.conf.5.html#OPTIONS — logind.conf(5), `UserStopDelaySec=` : le service `user@.service` d'un utilisateur reste actif 10 s par défaut après sa dernière déconnexion.
- #link https://man7.org/linux/man-pages/man1/journalctl.1.html#FILTERING_OPTIONS — journalctl(1), options `-u` et `--since` : filtrer par unité et par date.
