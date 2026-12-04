---
id: perm-uid-effectif
titre: "UID réel, effectif, sauvegardé : pourquoi trois ?"
niveau: 3
tags: [uid, setuid, credentials, ps]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un processus porte plusieurs UID, à quoi sert chacun, et
lequel le noyau consulte pour un fichier. Il attend la logique du programme setuid qui
rend ses privilèges puis les reprend, et la différence avec un abandon définitif. Une
réponse qui confond l'utilisateur affiché par `ps` avec celui qui a lancé le programme
montre qu'on ne lit qu'une colonne.

## Réponse en 30 secondes

L'UID réel dit qui a lancé le processus. L'UID effectif dit avec quels droits il agit ;
un binaire setuid le change à l'`execve`. L'UID sauvegardé garde une copie de l'effectif
du lancement, ce qui permet à un programme setuid de redescendre à l'UID réel pour
travailler sans privilège, puis de remonter, puisqu'un processus ordinaire peut reprendre
pour effectif son réel ou son sauvegardé. Quand il veut abandonner pour de bon, il pose
les trois à la même valeur. Linux ajoute un quatrième, le fsuid, utilisé pour les
fichiers, qui suit l'effectif. On les lit dans la ligne `Uid:` de `/proc/<pid>/status` ou
avec `ps -o ruid,euid,suid,fsuid`.

## Comprendre

Dans la VM, une copie de `sleep` appartient à root en mode 4755, donc setuid root. bob
la lance, et `ps` affiche ses identifiants.

```console
    PID  RUID  EUID  SUID FSUID USER     RUSER    CMD
  16123  1002     0     0     0 root     bob      /srv/lr04/sleep-suid 300
Uid:	1002	0	0	0
```

La colonne `USER` de `ps` affiche l'UID effectif, root, et `RUSER` l'UID réel, bob. La
ligne `Uid:` de `/proc` donne les quatre valeurs dans l'ordre réel, effectif, sauvegardé,
système de fichiers. À l'`execve`, le noyau a vu le bit setuid et posé l'effectif à 0,
le propriétaire du fichier. Il a ensuite copié cet effectif dans le sauvegardé. Le réel
est resté 1002, parce que rien ne doit faire oublier qui a lancé le programme.

Pourquoi garder trois valeurs ? Parce qu'un programme setuid sérieux ne garde ses
privilèges que pour les quelques opérations qui en ont besoin. Une copie setuid root de
l'interpréteur Python, lancée par bob, le montre pas à pas.

```console
départ         (1002, 0, 0)
seteuid(1002)  (1002, 1002, 0)
seteuid(0)     (1002, 0, 0)
setresuid      (1002, 1002, 1002)
PermissionError: [Errno 1] Operation not permitted
```

```diagram
type: blocks
caption: Tant que le sauvegardé vaut 0, le programme peut redevenir root ; une fois les trois UID égaux, le chemin du retour n'existe plus.
nodes:
  - {id: exe, label: "execve setuid root", sub: "lancé par bob", at: [1, 1], style: ext}
  - {id: priv, label: "privilégié", sub: "réel 1002, eff. 0, sauv. 0", at: [2, 1], style: accent}
  - {id: rendu, label: "privilèges rendus", sub: "réel 1002, eff. 1002, sauv. 0", at: [3, 1]}
  - {id: fin, label: "abandon définitif", sub: "1002, 1002, 1002", at: [2, 2]}
  - {id: eperm, label: "seteuid(0)", sub: "EPERM", at: [3, 2], style: muted}
edges:
  - exe -> priv
  - priv <-> rendu: seteuid
  - priv -> fin: setresuid(1002 ×3)
  - fin --> eperm: refusé
```

Avec `seteuid(1002)`, le programme passe son effectif à son réel : il agit comme bob, et un
bug à ce moment ne donne rien de plus que les droits de bob. Le sauvegardé reste à 0, donc
`seteuid(0)` est permis : la règle du noyau autorise un processus sans privilège à prendre
pour effectif son réel, son effectif ou son sauvegardé. Après `setresuid(1002, 1002, 1002)`,
plus aucune des trois valeurs ne vaut 0, et le retour échoue avec `EPERM`. C'est ce que
font les démons qui démarrent en root pour ouvrir une ressource, puis abandonnent tout.
Attention à `setuid()` : appelé avec un effectif 0, il pose les trois valeurs d'un coup, ce
qui en fait un abandon définitif.

Le fsuid est un reste de l'époque où un serveur NFS en espace utilisateur devait prendre
l'identité d'un client pour les fichiers sans s'exposer à ses signaux. Il suit
automatiquement l'effectif, et `path_resolution(7)` dit que plus personne ne devrait le
changer. L'UID réel garde aussi un rôle : un processus peut envoyer un signal à un autre si
son réel ou son effectif égale le réel ou le sauvegardé de la cible. bob peut donc tuer le
`sleep-suid` qu'il a lancé, alors que ce processus tourne en root : dans la VM,
`sudo -u bob pkill -x sleep-suid` réussit.

## Vérifie-le toi-même

Lis d'abord les identifiants d'un processus ordinaire d'alice.

```bash
sudo -u alice grep -E '^(Uid|Gid)' /proc/self/status
```

- `sudo -u alice` : lance la commande sous l'identité d'alice.
- `/proc/self/status` : l'état du processus qui lit le fichier, ici `grep` lui-même.
- `grep -E '^(Uid|Gid)'` : ne garde que les lignes qui commencent par `Uid` ou `Gid`.

```console
Uid:	1001	1001	1001	1001
Gid:	1002	1002	1002	1002
```

Crée une copie setuid root de `sleep`, lance-la en tant que bob et prédis les colonnes.

```bash
sudo cp /usr/bin/sleep /srv/lr04/sleep-suid
sudo chmod 4755 /srv/lr04/sleep-suid
sudo -u bob /srv/lr04/sleep-suid 300 >/dev/null 2>&1 &
ps -C sleep-suid -o pid,ruid,euid,suid,fsuid,user,ruser,cmd
grep -E '^(Uid|Gid)' /proc/$(pgrep -x sleep-suid)/status
sudo pkill -x sleep-suid
```

- `chmod 4755` : setuid devant `rwxr-xr-x`.
- `&` : en arrière-plan ; `>/dev/null 2>&1` : sorties détachées de la session.
- `ps -C sleep-suid` : sélectionne les processus de ce nom ; `-o` : choisit les colonnes,
  dont `ruid`, `euid`, `suid` et `fsuid`.
- `pgrep -x` : PID du processus dont le nom est exactement celui donné.
- `pkill -x` : envoie SIGTERM aux processus de ce nom exact.

```console
    PID  RUID  EUID  SUID FSUID USER     RUSER    CMD
  16123  1002     0     0     0 root     bob      /srv/lr04/sleep-suid 300
Uid:	1002	0	0	0
Gid:	1003	1003	1003	1003
```

Le GID n'a pas bougé : seul le setuid est posé. Rejoue maintenant la descente et la
remontée avec une copie setuid root de Python, puis supprime les deux copies.

```bash
sudo cp "$(readlink -f /usr/bin/python3)" /srv/lr04/py-suid
sudo chmod 4755 /srv/lr04/py-suid
sudo -u bob /srv/lr04/py-suid -c '
import os
print("départ        ", os.getresuid())
os.seteuid(os.getuid()); print("seteuid(1002) ", os.getresuid())
os.seteuid(0);           print("seteuid(0)    ", os.getresuid())
os.setresuid(1002, 1002, 1002); print("setresuid     ", os.getresuid())
os.seteuid(0)'
sudo rm -f /srv/lr04/sleep-suid /srv/lr04/py-suid
```

- `readlink -f` : suit le lien `/usr/bin/python3` jusqu'au vrai binaire, pour copier un
  exécutable et non un lien.
- `py-suid -c '…'` : exécute le programme Python donné en argument.
- `os.getresuid()` : renvoie le triplet réel, effectif, sauvegardé.
- `rm -f` : supprime les copies ; un interpréteur setuid root est une porte ouverte.

```console
Traceback (most recent call last):
  File "<string>", line 7, in <module>
    os.seteuid(0)
    ~~~~~~~~~~^^^
PermissionError: [Errno 1] Operation not permitted
départ         (1002, 0, 0)
seteuid(1002)  (1002, 1002, 0)
seteuid(0)     (1002, 0, 0)
setresuid      (1002, 1002, 1002)
```

L'erreur s'affiche en premier parce qu'elle sort sur la sortie d'erreur, écrite tout de
suite, alors que les `print` vers un tube sont gardés en mémoire jusqu'à la fin du
programme.

## Idée reçue

« La colonne `USER` de `ps` dit qui a lancé le processus. » Elle affiche l'UID effectif.
Pour un binaire setuid, elle montre root alors que bob est derrière ; `RUSER`, l'UID réel,
donne la bonne réponse. Pour un service qui a abandonné root, c'est l'inverse qui compte :
les trois colonnes doivent montrer le compte du service, sinon il peut encore remonter.

## Relances probables

- **Lequel des UID le noyau utilise-t-il pour ouvrir un fichier ?** Le fsuid, qui suit
  l'effectif ; voir [[perm-rwx]].
- **Comment un programme obtient-il un seul privilège sans devenir root ?** Par une
  capability de fichier plutôt qu'un setuid root ; voir [[perm-capabilities]].
- **Peut-on empêcher un processus et ses enfants de gagner un UID effectif par un
  setuid ?** Oui, avec l'attribut no_new_privs ; voir [[perm-no-new-privs]].

## Sources

- #link https://man7.org/linux/man-pages/man7/credentials.7.html#DESCRIPTION — credentials(7) : rôles de l'UID réel, effectif, sauvegardé et du fsuid ; un programme setuid bascule entre réel et sauvegardé ; règles d'envoi des signaux.
- #link https://man7.org/linux/man-pages/man2/seteuid.2.html#DESCRIPTION — seteuid(2) : un processus sans privilège ne peut prendre pour effectif que son réel, son effectif ou son sauvegardé.
- #link https://man7.org/linux/man-pages/man2/setuid.2.html#DESCRIPTION — setuid(2) : avec un effectif root, setuid pose tous les UID, et le retour à root devient impossible.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : le bit setuid pose l'UID effectif, puis l'effectif est copié dans le sauvegardé.
- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7), « Permissions » : le fsuid remplace l'UID effectif pour les fichiers, et plus personne ne devrait utiliser setfsuid.
- #link https://man7.org/linux/man-pages/man2/kill.2.html#DESCRIPTION — kill(2) : l'UID réel ou effectif de l'émetteur doit égaler l'UID réel ou sauvegardé de la cible.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1), « Standard format specifiers » : `ruid`, `euid`, `suid`, `fsuid`, `user` (effectif) et `ruser` (réel).
