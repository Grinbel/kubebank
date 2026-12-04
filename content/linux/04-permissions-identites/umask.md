---
id: perm-umask
titre: "Pourquoi tes fichiers naissent-ils en 644 et tes répertoires en 755 ?"
niveau: 2
tags: [umask, permissions, systemd, pam]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais d'où vient le mode d'un fichier neuf : du programme qui le
crée, puis de l'umask du processus. Il attend que l'umask retire des bits sans rien
soustraire, et qu'elle s'hérite d'un processus à l'autre. Dire que « l'umask est un réglage
du système dans `/etc` » montre qu'on ne l'a jamais vue comme une propriété du processus.

## Réponse en 30 secondes

Le mode d'un fichier neuf est le mode demandé par le programme, auquel le noyau retire les
bits présents dans l'umask. `touch` et la plupart des programmes demandent 0666 pour un
fichier et 0777 pour un répertoire ; avec l'umask habituelle 022, on obtient 644 et 755.
L'opération est un ET avec l'inverse de l'umask, pas une soustraction : une umask 033
donne 644, pas 633. L'umask appartient à chaque processus, s'hérite à `fork` et se change
avec la commande `umask`. Pour un service, systemd la fixe avec `UMask=`, 0022 par défaut ;
pour une session, c'est souvent le module PAM `pam_umask` qui la pose.

## Comprendre

Dans la VM, le compte d'administration ouvre une session ssh et regarde son umask. Prédis
la valeur avant de lire : la question parle de 644 et 755.

```console
0002
664 f1
775 d1
```

Ce n'est pas 0022. Sur Debian 13, la session passe par la pile PAM, qui appelle
`pam_umask`. Ce module applique ici la règle dite usergroups : quand le nom du compte est
aussi celui de son groupe principal, il recopie les bits du propriétaire sur ceux du
groupe, et 022 devient 002. Le raisonnement est qu'un groupe personnel ne contient que son
propriétaire, donc lui donner w ne partage rien. Les fichiers naissent alors en 664, les
répertoires en 775, et c'est `sudo -i umask`, la session de root, qui affiche 0022.

`strace` montre la demande du programme : `touch` appelle `openat(…, 0666)` et `mkdir`
appelle `mkdir("d1", 0777)`. Le noyau calcule ensuite `mode & ~umask` : chaque bit posé
dans l'umask est éteint dans le résultat, et rien d'autre ne change.

```diagram
type: blocks
caption: Le noyau garde les bits demandés que l'umask ne mentionne pas ; avec 033, le x à éteindre n'était pas demandé, donc rien ne se soustrait.
nodes:
  - {id: dem, label: "demandé : 0666", sub: "rw- rw- rw-", at: [1, 1]}
  - {id: m1, label: "umask 027", sub: "--- -w- rwx", at: [2, 1], style: muted}
  - {id: r1, label: "résultat 0640", sub: "rw- r-- ---", at: [3, 1], style: accent}
  - {id: dem2, label: "demandé : 0666", sub: "rw- rw- rw-", at: [1, 2]}
  - {id: m2, label: "umask 033", sub: "--- -wx -wx", at: [2, 2], style: muted}
  - {id: r2, label: "résultat 0644", sub: "rw- r-- r--", at: [3, 2]}
edges:
  - dem -> m1: ET NON
  - m1 -> r1
  - dem2 -> m2: ET NON
  - m2 -> r2
```

La différence avec une soustraction se voit sur 033. 666 moins 033 donnerait 633, avec un
x pour le groupe et les autres. Le calcul réel éteint w et x dans le groupe et les autres ;
x n'était pas demandé, w l'était, et le fichier sort en 644. C'est aussi pourquoi aucune
umask ne peut rendre un fichier exécutable à la création : elle ne fait qu'éteindre.

L'umask est une propriété du processus, visible dans la ligne `Umask` de
`/proc/<pid>/status`. Un enfant reçoit celle de son parent à `fork`, ce qui explique
qu'un `umask 027` tapé dans un shell vaille pour toutes les commandes qu'il lance ensuite,
et pour elles seules. Un service démarré par systemd ne voit jamais l'umask d'une session :
il reçoit la valeur de `UMask=`, 0022 par défaut pour les unités système. Un démon qui écrit
des fichiers sensibles se règle donc dans son unité, avec par exemple `UMask=0077`, plutôt
que dans un profil de shell qu'il ne lira jamais. Dernière exception : si le répertoire
parent porte une ACL par défaut, le noyau ignore l'umask et applique l'ACL, sans jamais
ajouter un bit que le programme n'a pas demandé.

## Vérifie-le toi-même

Lis ton umask, puis observe ce que demandent `touch` et `mkdir`.

```bash
umask
strace -e trace=openat touch f1 2>&1 | grep '"f1"'
strace -e trace=mkdir mkdir d1 2>&1 | grep '"d1"'
stat -c '%a %n' f1 d1
```

- `umask` sans argument : affiche l'umask du shell en octal.
- `strace -e trace=openat` : ne trace que l'appel système `openat` ; `trace=mkdir` de même.
- `2>&1` : strace écrit sur la sortie d'erreur, renvoyée ici dans le tube vers `grep`.
- `stat -c '%a %n'` : le mode en octal, puis le nom.

```console
0002
openat(AT_FDCWD, "f1", O_WRONLY|O_CREAT|O_NOCTTY|O_NONBLOCK, 0666) = 3
mkdir("d1", 0777)                       = 0
664 f1
775 d1
```

Change l'umask dans le shell et prédis les modes, puis refais l'essai avec 033.

```bash
umask 027; touch f2; mkdir d2; stat -c '%a %n' f2 d2
umask 033; touch f3; stat -c '%a %n' f3
```

- `umask 027` : retire w au groupe et tous les droits aux autres, pour ce shell et ses enfants.

```console
640 f2
750 d2
644 f3
```

Enfin, crée un fichier depuis un service transitoire dont l'umask est fixée par systemd.

```bash
sudo systemd-run --unit lr04-umask -p UMask=0077 --wait --quiet touch /srv/lr04/par-systemd
stat -c '%a %U %n' /srv/lr04/par-systemd
```

- `systemd-run --unit lr04-umask` : lance la commande dans un service transitoire de ce nom.
- `-p UMask=0077` : fixe la propriété `UMask=` de l'unité.
- `--wait` : attend la fin du service ; `--quiet` : supprime les messages de systemd-run.
- `%U` : le nom du propriétaire.

```console
600 root /srv/lr04/par-systemd
```

## Idée reçue

« L'umask se soustrait du mode. » Le calcul est un ET logique avec le complément, et il
ne diffère d'une soustraction que lorsque l'umask contient un bit que le programme ne
demandait pas. Le piège apparaît avec une umask impaire comme 033 ou 077 sur un fichier :
le calcul de tête donne un x qui n'existera jamais.

## Relances probables

- **Comment donner un groupe commun aux fichiers d'un répertoire partagé ?** L'umask ne
  touche pas au groupe ; c'est le rôle du setgid sur le répertoire, voir
  [[perm-bits-speciaux]].
- **Comment imposer des droits plus fins qu'une umask, par répertoire ?** Une ACL par
  défaut, qui remplace l'umask pour les fichiers créés dedans ; voir [[perm-acl]].
- **Où se règle l'umask d'une session ssh ?** Dans la pile PAM, avec `pam_umask` ; voir
  [[perm-pam]].

## Sources

- #link https://man7.org/linux/man-pages/man2/umask.2.html#DESCRIPTION — umask(2) : les bits de l'umask sont éteints dans le mode demandé à open ou mkdir (0666 & ~022 = 0644) ; une ACL par défaut du parent remplace l'umask.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5), champ `Umask` : l'umask du processus.
- #link https://man7.org/linux/man-pages/man8/pam_umask.8.html#OPTIONS — pam_umask(8), option `usergroups` : les bits du groupe prennent la valeur de ceux du propriétaire quand le compte a un groupe de même nom (022 devient 002).
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#UMask= — systemd.exec(5), `UMask=` : umask du service, 0022 par défaut pour les unités système.
- #link https://man7.org/linux/man-pages/man1/strace.1.html#OPTIONS — strace(1), option `-e trace=` : restreindre la trace à certains appels système.
