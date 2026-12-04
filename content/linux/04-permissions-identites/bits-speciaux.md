---
id: perm-bits-speciaux
titre: "setuid, setgid, sticky : à quoi servent-ils ?"
niveau: 2
tags: [setuid, setgid, sticky, permissions]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les trois bits spéciaux par leur effet concret, et que tu
sais que chacun change de sens selon qu'il est posé sur un fichier ou sur un répertoire.
Il attend les exemples canoniques, `passwd` et `/tmp`, et la limite des scripts. Répondre
qu'un script setuid root est une bonne façon de déléguer une tâche inquiète.

## Réponse en 30 secondes

Le setuid sur un exécutable fait tourner le programme avec l'UID effectif de son
propriétaire : `passwd`, setuid root, peut ainsi écrire `/etc/shadow` pour un utilisateur
ordinaire. Le setgid fait de même avec le groupe ; sur un répertoire, il fait hériter le
groupe du répertoire aux fichiers créés dedans, ce qui sert aux dossiers d'équipe. Le
sticky bit sur un répertoire réserve la suppression et le renommage au propriétaire du
fichier ou du répertoire, d'où `/tmp` en 1777. `ls` les affiche en `s` et `t`, en
majuscule si le x manque. Linux ignore le setuid sur un script.

## Comprendre

Dans la VM, regarde `passwd` et `/tmp`, puis copie `/usr/bin/id` sous `/srv/lr04`, donne
la copie à root en mode 4755 et lance-la en tant que bob.

```console
-rwsr-xr-x 1 root root 118168 Nov 17 10:10 /usr/bin/passwd
drwxrwxrwt 1777 /tmp
-rwsr-xr-x 1 root root 51656 Dec  4 08:51 /srv/lr04/id-suid
uid=1002(bob) gid=1003(bob) euid=0(root) groups=1003(bob)
```

Le `s` à la place du x du propriétaire est le setuid. À l'`execve`, le noyau voit ce bit
et remplace l'UID effectif du processus par le propriétaire du fichier, root. L'UID réel
reste celui de bob, ce qui permet au programme de savoir qui l'a lancé. `passwd` s'en sert
pour n'accepter que le changement du mot de passe de l'appelant, tout en ayant les droits
d'écrire `/etc/shadow`. Le même bit sur un script ne fait rien : Linux ignore le setuid et
le setgid des scripts. Le noyau lance alors l'interpréteur de la ligne `#!`, qui n'est pas
setuid, avec l'identité de l'appelant. Le script de test, setuid root, affiche donc `1002`
pour bob.

```diagram
type: blocks
caption: Chaque bit spécial agit à un moment différent ; le setuid change l'identité à l'execve, les deux autres changent les règles d'un répertoire.
nodes:
  - {id: suid, label: "setuid (4)", sub: "sur un exécutable", at: [1, 1], style: accent}
  - {id: e1, label: "execve()", sub: "euid = propriétaire", at: [2, 1]}
  - {id: sgid, label: "setgid (2)", sub: "sur un répertoire", at: [1, 2]}
  - {id: e2, label: "création", sub: "groupe = celui du répertoire", at: [2, 2]}
  - {id: st, label: "sticky (1)", sub: "sur un répertoire", at: [1, 3]}
  - {id: e3, label: "unlink, rename", sub: "propriétaire (fichier, dossier)", at: [2, 3]}
edges:
  - suid -> e1: au lancement
  - sgid -> e2: fichier ou sous-dossier
  - st -> e3: sinon EPERM
```

Le setgid sur un exécutable change le GID effectif de la même manière ; on le rencontre
sur des outils qui doivent lire un fichier réservé à un groupe. Sur un répertoire, il
change la règle de création : un fichier neuf prend le groupe du répertoire, et non le
groupe principal de son créateur, et un sous-répertoire hérite aussi du bit. Dans
`/srv/lr04/equipe`, en 2775 et au groupe `dev`, alice crée `rapport` et `sous` : les deux
appartiennent à `dev`, et `sous` porte à son tour `drwxrwsr-x`. Combiné à une umask 002,
c'est la recette d'un dossier partagé où chacun peut modifier le travail des autres.

Le sticky bit corrige un effet de la règle des répertoires : quiconque a w et x sur un
répertoire peut supprimer n'importe quelle entrée. Dans un répertoire en 1777, bob ne peut
plus supprimer le fichier d'alice ; l'appel échoue avec `EPERM`, « Operation not
permitted ». Retire le bit avec `chmod -t` et la même commande réussit sans message. Sur un
fichier ordinaire, le sticky bit n'a qu'un sens historique, propre à d'anciens systèmes.

## Vérifie-le toi-même

Commence par les deux exemples canoniques.

```bash
ls -l /usr/bin/passwd
stat -c '%A %a %n' /tmp
```

- `ls -l` : format long, où le setuid apparaît en `s` à la place du x du propriétaire.
- `stat -c '%A %a %n'` : le mode en lettres, en octal, puis le nom.

```console
-rwsr-xr-x 1 root root 118168 Nov 17 10:10 /usr/bin/passwd
drwxrwxrwt 1777 /tmp
```

Prédis ensuite l'UID effectif affiché par la copie setuid de `id`, puis par un script setuid.

```bash
sudo cp /usr/bin/id /srv/lr04/id-suid
sudo chmod 4755 /srv/lr04/id-suid
ls -l /srv/lr04/id-suid
sudo -u bob /srv/lr04/id-suid
```

- `chmod 4755` : setuid (4) devant `rwxr-xr-x`.
- `sudo -u bob` : lance la copie sous l'identité de bob.

```console
-rwsr-xr-x 1 root root 51656 Dec  4 08:51 /srv/lr04/id-suid
uid=1002(bob) gid=1003(bob) euid=0(root) groups=1003(bob)
```

```bash
printf '#!/bin/sh\nid -u\n' | sudo tee /srv/lr04/script-suid >/dev/null
sudo chmod 4755 /srv/lr04/script-suid
sudo -u bob /srv/lr04/script-suid
sudo rm -f /srv/lr04/id-suid /srv/lr04/script-suid
```

- `id -u` : affiche l'UID effectif seul.
- `rm -f` : supprime les deux copies sans confirmation ; un binaire setuid root ne doit
  jamais traîner.

```console
1002
```

Pose le setgid sur un répertoire d'équipe et regarde ce que crée alice.

```bash
sudo mkdir /srv/lr04/equipe
sudo chown root:dev /srv/lr04/equipe
sudo chmod 2775 /srv/lr04/equipe
sudo -u alice touch /srv/lr04/equipe/rapport
sudo -u alice mkdir /srv/lr04/equipe/sous
ls -l /srv/lr04/equipe
```

- `chmod 2775` : setgid (2) devant `rwxrwxr-x`.

```console
total 4
-rw-rw-r-- 1 alice dev    0 Dec  4 08:51 rapport
drwxrwsr-x 2 alice dev 4096 Dec  4 08:51 sous
```

Teste enfin le sticky bit : bob tente de supprimer un fichier d'alice, avec puis sans le bit.

```bash
sudo mkdir /srv/lr04/depot
sudo chmod 1777 /srv/lr04/depot
sudo -u alice touch /srv/lr04/depot/a.txt
sudo -u bob rm -f /srv/lr04/depot/a.txt
sudo chmod -t /srv/lr04/depot
sudo -u bob rm -f /srv/lr04/depot/a.txt
ls /srv/lr04/depot
```

- `chmod 1777` : sticky (1) devant `rwxrwxrwx`, comme `/tmp`.
- `chmod -t` : retire le sticky bit sans toucher aux autres bits.

```console
rm: cannot remove '/srv/lr04/depot/a.txt': Operation not permitted
```

Seule la première suppression échoue ; la seconde passe et `ls` n'affiche plus rien.

## Idée reçue

« Pour laisser un utilisateur lancer une tâche d'administration, un script setuid root
suffit. » Le noyau ignore ce bit sur les scripts : le script tourne avec l'identité de
l'appelant, et la tâche échoue faute de droits. La délégation propre passe par une règle
`sudo` limitée à une commande, ou par un service systemd que l'utilisateur déclenche.

## Relances probables

- **Comment trouver tous les binaires setuid d'une machine ?** `find / -perm -4000 -xdev`
  les liste ; chacun est une porte vers root à surveiller, et un montage `nosuid` les
  neutralise. Voir [[perm-no-new-privs]].
- **Quel UID le programme setuid voit-il ?** Trois : réel, effectif et sauvegardé, qui lui
  permettent de rendre puis de reprendre ses privilèges ; voir [[perm-uid-effectif]].
- **Pourquoi `ping` n'est-il pas setuid root sur cette VM ?** Il n'a ni setuid ni
  capability : `net.ipv4.ping_group_range` vaut `0 2147483647`, ce qui permet à tout groupe
  d'ouvrir une socket ICMP sans privilège. Le découpage des privilèges de root est traité
  dans [[perm-capabilities]].

## Sources

- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : le bit set-user-ID donne au processus l'UID effectif du propriétaire du fichier ; bits ignorés sous no_new_privs, sur un montage nosuid ou sous ptrace.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#NOTES — execve(2), « Interpreter scripts » : Linux ignore les bits set-user-ID et set-group-ID des scripts.
- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7) : le setgid d'un répertoire fait hériter son groupe et son bit ; le sticky d'un répertoire réserve renommage et suppression au propriétaire du fichier, du répertoire ou à un processus privilégié.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#ERRORS — unlink(2), `EPERM or EACCES` : le répertoire porte le sticky bit et l'appelant ne possède ni le fichier ni le répertoire.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `ping_group_range` : plage des groupes autorisés à créer des sockets ICMP echo sans privilège.
- #link https://man7.org/linux/man-pages/man1/chmod.1.html#RESTRICTED_DELETION_FLAG_OR_STICKY_BIT — chmod(1), « Restricted deletion flag or sticky bit » : sens du bit sur un répertoire, et ancien sens sur un fichier.
