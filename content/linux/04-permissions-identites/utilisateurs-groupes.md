---
id: perm-utilisateurs-groupes
titre: "Où vivent utilisateurs et groupes, et quand un nouveau groupe prend-il effet ?"
niveau: 1
tags: [utilisateurs, groupes, nss, usermod]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues la base des comptes, des fichiers texte lus par la
bibliothèque C, et les identifiants qu'un processus porte dans le noyau. Il pose le cas
classique : « je me suis ajouté au groupe docker et ça ne marche toujours pas ». Répondre
« il faut redémarrer la machine » montre qu'on ne sait pas où vivent les groupes.

## Réponse en 30 secondes

Les comptes sont dans `/etc/passwd`, les empreintes de mots de passe dans `/etc/shadow`,
lisible par root seul, et les groupes dans `/etc/group`. Les programmes ne lisent pas ces
fichiers directement : ils passent par NSS, le Name Service Switch de la glibc, configuré
dans `/etc/nsswitch.conf`, et `getent` interroge la même chaîne. Le noyau, lui, ne connaît
aucun nom : un processus porte des nombres, son UID, son GID et une liste de groupes
supplémentaires. Cette liste est calculée une fois, à l'ouverture de session, puis héritée
par chaque enfant. `usermod -aG` modifie donc le fichier, mais pas les processus déjà
lancés : il faut une nouvelle session.

## Comprendre

Dans la VM, crée le compte `lr04-carol` et le groupe `lr04-prog`, puis lis le compte par
NSS. La ligne de `passwd` porte sept champs séparés par des deux-points : nom, `x` pour
dire que le mot de passe est dans `shadow`, UID, GID principal, commentaire, répertoire
personnel et shell.

```console
lr04-carol:x:1006:1006::/home/lr04-carol:/bin/bash
lr04-carol:!:20791:0:99999:7:::
```

La ligne de `shadow` commence par `!` : le mot de passe est verrouillé, parce que
`useradd` n'en a pas posé, et le compte ne peut pas se connecter par mot de passe. 20791 est
la date du dernier changement, comptée en jours depuis le 1er janvier 1970. Sur Debian 13,
`/etc/nsswitch.conf` indique `files` pour `passwd`, `group` et `shadow` : seuls les fichiers
locaux sont consultés. Dans une entreprise, on y ajoute souvent `sss` ou `ldap`, et c'est
pourquoi on interroge `getent passwd` plutôt que de lire le fichier : il montre ce que verra
réellement un programme.

Lance ensuite un processus sous `lr04-carol`, ajoute le compte au groupe, et compare. La
ligne `Groups` de `/proc/<pid>/status` montre la liste que le noyau utilise pour le
contrôle d'accès.

```console
Groups:	1006 
Groups:	1006 
uid=1006(lr04-carol) gid=1006(lr04-carol) groups=1006(lr04-carol),1008(lr04-prog)
uid=1006(lr04-carol) gid=1006(lr04-carol) groups=1006(lr04-carol),1008(lr04-prog)
```

Avant et après `usermod`, le processus garde le seul groupe 1006. `id lr04-carol`, avec un
nom en argument, interroge NSS et affiche déjà 1008, ce qui trompe souvent. Le nouveau
processus lancé par `sudo -u lr04-carol id` reçoit 1008, parce que `sudo` recalcule la
liste au moment où il change d'identité.

```diagram
type: blocks
caption: Les groupes sont lus dans les fichiers à l'ouverture de session, puis copiés de parent à enfant ; usermod ne touche que les fichiers.
nodes:
  - {id: files, label: "/etc/passwd, group, shadow", at: [1, 1], style: store}
  - {id: nss, label: "NSS (glibc)", sub: "/etc/nsswitch.conf", at: [2, 1]}
  - {id: login, label: "login, sshd, sudo", sub: "initgroups(), donc setgroups()", at: [3, 1], style: accent}
  - {id: shell, label: "shell de session", sub: "Groups: 1006", at: [3, 2]}
  - {id: enf, label: "processus enfants", sub: "héritent la liste", at: [2, 2]}
  - {id: um, label: "usermod -aG", at: [1, 2], style: ext}
edges:
  - files -> nss: lit
  - nss -> login: groupes du compte
  - login -> shell: setgroups
  - shell -> enf: fork, copie
  - um -> files: écrit seulement
```

Le mécanisme explique la règle. À la connexion, `login`, `sshd` ou `sudo` appelle
`initgroups()`, qui lit la base des groupes, calcule la liste et la pose dans le noyau par
l'appel système `setgroups()`, avant de passer à l'UID du compte. Cet appel demande un privilège que
le compte n'a plus ensuite. Un processus enfant reçoit une copie de la liste à `fork()` et
la garde à travers `execve()`. Aucun processus ne relit donc `/etc/group` de lui-même. Pour
qu'un ajout prenne effet, on ouvre une nouvelle session, ssh ou console ; `newgrp lr04-prog`
ou `sg lr04-prog -c commande` lancent un shell ou une commande avec ce groupe, sans fermer
la session. Une session graphique ou un `tmux` déjà ouvert garde l'ancienne liste jusqu'à
sa fermeture.

## Vérifie-le toi-même

Crée le compte et le groupe, puis lis-les par NSS.

```bash
sudo useradd -m -s /bin/bash lr04-carol
sudo groupadd lr04-prog
getent passwd lr04-carol
sudo getent shadow lr04-carol
```

- `useradd -m` : crée aussi le répertoire personnel ; `-s /bin/bash` : fixe le shell de connexion.
- `getent passwd` : interroge la base `passwd` par NSS ; `getent shadow` demande root.

```console
lr04-carol:x:1006:1006::/home/lr04-carol:/bin/bash
lr04-carol:!:20791:0:99999:7:::
```

Lance un processus durable sous ce compte, en arrière-plan, et relève son PID.

```bash
sudo -u lr04-carol sleep 600 >/dev/null 2>&1 &
pgrep -u lr04-carol -x sleep
```

- `sudo -u lr04-carol` : lance `sleep` sous ce compte ; `&` : en arrière-plan.
- `>/dev/null 2>&1` : détache les sorties, pour que la session ssh n'attende pas le processus.
- `pgrep -u lr04-carol -x sleep` : PID des processus de ce compte nommés exactement `sleep`.

```console
10922
```

Prédis la ligne `Groups` avant et après l'ajout au groupe.

```bash
grep Groups /proc/10922/status
sudo usermod -aG lr04-prog lr04-carol
grep Groups /proc/10922/status
id lr04-carol
sudo -u lr04-carol id
```

- `usermod -aG lr04-prog` : ajoute le groupe supplémentaire ; sans `-a`, `-G` remplace la
  liste entière et retire les autres groupes.
- `id lr04-carol` : identifiants du compte, lus dans la base ; `id` seul lit ceux du processus.

```console
Groups:	1006 
Groups:	1006 
uid=1006(lr04-carol) gid=1006(lr04-carol) groups=1006(lr04-carol),1008(lr04-prog)
uid=1006(lr04-carol) gid=1006(lr04-carol) groups=1006(lr04-carol),1008(lr04-prog)
```

Arrête le processus avec `sudo pkill -u lr04-carol`, puis supprime le compte et le groupe
avec `sudo userdel -r lr04-carol` et `sudo groupdel lr04-prog`.

## Idée reçue

« Après `usermod -aG docker`, il faut redémarrer la machine. » Un redémarrage marche, mais
par accident : il ferme toutes les sessions. Il suffit d'en ouvrir une nouvelle, ou de
lancer `newgrp docker`. À l'inverse, retirer quelqu'un d'un groupe ne coupe pas ses
sessions ouvertes, qui gardent le droit jusqu'à leur fin : une révocation sérieuse tue
aussi les processus du compte.

## Relances probables

- **Où le mot de passe est-il vérifié ?** Par le module `pam_unix`, appelé par PAM, qui lit
  `/etc/shadow` ; voir [[perm-pam]].
- **Pourquoi le groupe change-t-il tout de suite avec `sudo` ?** sudo appelle lui-même
  `initgroups()` en changeant d'identité ; voir [[perm-sudo]].
- **Comment le noyau utilise-t-il la liste ?** Il la compare au groupe du fichier pour
  choisir le triplet du groupe ; voir [[perm-rwx]].

## Sources

- #link https://man7.org/linux/man-pages/man5/passwd.5.html#DESCRIPTION — passwd(5) : les sept champs d'une ligne et le `x` qui renvoie au fichier shadow.
- #link https://man7.org/linux/man-pages/man5/shadow.5.html#DESCRIPTION — shadow(5) : neuf champs, mot de passe verrouillé quand il commence par `!`, date du dernier changement en jours depuis le 1er janvier 1970.
- #link https://man7.org/linux/man-pages/man5/nsswitch.conf.5.html#DESCRIPTION — nsswitch.conf(5) : les bases `passwd`, `group`, `initgroups` et l'ordre des sources consultées.
- #link https://man7.org/linux/man-pages/man3/initgroups.3.html#DESCRIPTION — initgroups(3) : la liste des groupes supplémentaires est calculée en lisant la base des groupes.
- #link https://man7.org/linux/man-pages/man7/credentials.7.html#DESCRIPTION — credentials(7), « Supplementary group IDs » : un enfant de fork hérite des groupes, conservés à travers execve.
- #link https://man7.org/linux/man-pages/man2/getgroups.2.html#ERRORS — getgroups(2), erreurs de setgroups : `EPERM` sans la capability CAP_SETGID, d'où un appel fait avant de quitter root.
- #link https://man7.org/linux/man-pages/man8/usermod.8.html#OPTIONS — usermod(8), options `-a` et `-G` : ajouter un groupe supplémentaire au lieu de remplacer la liste.
- #link https://man7.org/linux/man-pages/man1/newgrp.1.html#DESCRIPTION — newgrp(1) : changer le groupe courant pendant une session de connexion.
