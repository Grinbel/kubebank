---
id: perm-repertoires
titre: "Que veulent dire r, w et x sur un répertoire ?"
niveau: 1
tags: [permissions, repertoire, chemin, namei]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un répertoire est une liste de noms, et que ses trois bits
portent sur cette liste, pas sur les fichiers. Il attend la règle du chemin : il faut x
sur chaque répertoire traversé. Croire que le droit de supprimer un fichier dépend des
bits du fichier lui-même est l'erreur qui inquiète.

## Réponse en 30 secondes

Un répertoire est une table qui associe des noms à des inodes. Le bit r permet de lire
cette table, donc de lister les noms. Le bit x, appelé droit de recherche, permet de la
traverser : utiliser un nom pour atteindre l'inode, puis le fichier. Le bit w permet de
modifier la table, donc de créer, renommer ou supprimer une entrée, et il ne sert qu'avec
x. Supprimer un fichier dépend ainsi du répertoire, pas du fichier. Pour ouvrir
`/a/b/c`, le noyau exige x sur `/`, sur `a` et sur `b`, puis les droits voulus sur `c`.
`namei -l` affiche ces contrôles composant par composant.

## Comprendre

Dans la VM, le répertoire `/srv/lr04/coffre` appartient à root, en mode 744, et contient
`plan.txt` en 644. bob tombe dans la classe des autres : il a `r--` sur le répertoire.
Prédis ce que donnent `ls -l` et `cat`.

```console
ls: cannot access '/srv/lr04/coffre/plan.txt': Permission denied
total 0
-????????? ? ? ? ?            ? plan.txt
cat: /srv/lr04/coffre/plan.txt: Permission denied
```

bob voit le nom `plan.txt`, parce que r lui permet de lire la table. Il ne voit ni le
mode, ni le propriétaire, ni la taille, parce que ces informations sont dans l'inode, et
qu'atteindre l'inode exige x. `ls` affiche donc des points d'interrogation, et `cat`
échoue alors que le fichier lui-même est lisible par tous. Passe le répertoire en 711 :
`ls` est refusé, faute de r, mais `cat /srv/lr04/coffre/plan.txt` affiche le contenu,
parce que bob connaît déjà le nom et que x suffit à le suivre. C'est le principe des
répertoires personnels en 711 : on atteint `~/public_html` sans pouvoir lister le reste.

```diagram
type: blocks
caption: Le noyau résout le chemin composant par composant et contrôle x sur chaque répertoire ; ici bob s'arrête à lr04.
nodes:
  - {id: root, label: "/", sub: "drwxr-xr-x root", at: [1, 1]}
  - {id: srv, label: "srv", sub: "drwxr-xr-x root", at: [2, 1]}
  - {id: lr, label: "lr04", sub: "drwx------ root", at: [3, 1], style: accent}
  - {id: cof, label: "coffre", sub: "drwxr-xr-x root", at: [3, 2], style: muted}
  - {id: plan, label: "plan.txt", sub: "-rw-r--r-- root", at: [2, 2], style: muted}
  - {id: bob, label: "bob", sub: "classe autres", at: [1, 2], style: ext}
edges:
  - root -> srv: x ok
  - srv -> lr: x ok
  - lr --> cof: EACCES
  - cof --> plan: jamais atteint
  - bob -> root: open()
```

La règle du chemin découle de la même logique. Pour ouvrir un fichier, le noyau part de la
racine, ou du répertoire courant pour un chemin relatif, et cherche chaque nom dans le
répertoire précédent. Chaque recherche est un accès au répertoire qui exige x. Si un seul
parent refuse, l'appel échoue avec `EACCES`, quels que soient les bits du fichier final.
En passant `/srv/lr04` en 700, bob ne peut plus lire `plan.txt`, même revenu en 644 dans
un `coffre` en 755.

Le bit w concerne la table des noms. Supprimer un fichier, c'est retirer son entrée du
répertoire, donc `rm` demande w et x sur le répertoire, et rien sur le fichier. bob
supprime ainsi un `plan.txt` de root en 644 dès que le répertoire lui donne `rwx`. Le même
répertoire en `rw-` pour les autres, c'est-à-dire w sans x, refuse la suppression, parce
que le noyau doit d'abord chercher le nom avant de le retirer. Le sticky bit de `/tmp`
existe précisément pour corriger cet effet sur un répertoire où tout le monde écrit.

## Vérifie-le toi-même

Crée le répertoire et son fichier, puis prédis la vue de bob en mode 744.

```bash
sudo mkdir -p /srv/lr04/coffre
echo contenu | sudo tee /srv/lr04/coffre/plan.txt >/dev/null
sudo chmod 644 /srv/lr04/coffre/plan.txt
sudo chmod 744 /srv/lr04/coffre
sudo -u bob ls -l /srv/lr04/coffre
sudo -u bob cat /srv/lr04/coffre/plan.txt
```

- `mkdir -p` : crée le répertoire et ses parents manquants.
- `sudo tee` : écrit le fichier avec les droits de root ; `>/dev/null` jette l'écho.
- `chmod 744` : `rwx` pour root, `r--` pour le groupe et les autres.
- `sudo -u bob` : lance la commande sous l'identité de bob.
- `ls -l` : format long, qui oblige `ls` à lire l'inode de chaque entrée.

```console
ls: cannot access '/srv/lr04/coffre/plan.txt': Permission denied
total 0
-????????? ? ? ? ?            ? plan.txt
cat: /srv/lr04/coffre/plan.txt: Permission denied
```

Inverse les droits : x sans r.

```bash
sudo chmod 711 /srv/lr04/coffre
sudo -u bob ls /srv/lr04/coffre
sudo -u bob cat /srv/lr04/coffre/plan.txt
```

- `chmod 711` : `rwx` pour root, seulement x pour le groupe et les autres.

```console
ls: cannot open directory '/srv/lr04/coffre': Permission denied
contenu
```

Teste la suppression, d'abord avec `rwx` pour les autres, puis avec `rw-`.

```bash
sudo chmod 757 /srv/lr04/coffre
sudo -u bob rm -f /srv/lr04/coffre/plan.txt
ls /srv/lr04/coffre
echo contenu | sudo tee /srv/lr04/coffre/plan.txt >/dev/null
sudo chmod 756 /srv/lr04/coffre
sudo -u bob rm -f /srv/lr04/coffre/plan.txt
```

- `rm -f` : supprime sans demander de confirmation sur un fichier protégé en écriture.
- `chmod 757` puis `chmod 756` : les autres passent de `rwx` à `rw-`.

```console
rm: cannot remove '/srv/lr04/coffre/plan.txt': Permission denied
```

La première suppression passe sans message et `ls` n'affiche plus rien ; seule la seconde
échoue. Ferme enfin un parent et regarde le chemin avec `namei`.

```bash
sudo chmod 755 /srv/lr04/coffre
sudo chmod 700 /srv/lr04
sudo -u bob cat /srv/lr04/coffre/plan.txt
namei -l /srv/lr04/coffre/plan.txt
sudo chmod 755 /srv/lr04
```

- `namei -l` : suit le chemin composant par composant et affiche le mode, le propriétaire
  et le groupe de chacun, comme `ls -l`.

```console
cat: /srv/lr04/coffre/plan.txt: Permission denied
f: /srv/lr04/coffre/plan.txt
drwxr-xr-x root root /
drwxr-xr-x root root srv
drwx------ root root lr04
                      coffre - Permission denied
```

`namei` tourne ici sous le compte d'administration, qui n'a pas plus que bob le droit de
traverser `lr04` : il s'arrête au même composant et montre où le chemin casse.

## Idée reçue

« Pour empêcher la suppression d'un fichier, il suffit de le passer en lecture seule. »
Le mode du fichier ne protège que son contenu. Son nom appartient au répertoire, et
quiconque a w et x sur le répertoire peut le supprimer ou le renommer ; `rm` demande
seulement une confirmation, que `-f` supprime. Seuls le sticky bit du répertoire ou un
attribut comme `chattr +i` protègent l'entrée elle-même.

## Relances probables

- **Comment protéger les fichiers de chacun dans `/tmp` ?** Le sticky bit réserve la
  suppression au propriétaire du fichier ou du répertoire ; voir [[perm-bits-speciaux]].
- **Et si les bits disent oui mais que l'accès échoue encore ?** D'autres couches
  décident après les bits : ACL, montage, attributs, AppArmor ; voir
  [[perm-permission-denied]].
- **Pourquoi root traverse-t-il un répertoire en 000 ?** Sa capability
  `CAP_DAC_READ_SEARCH` accorde la lecture et la recherche sur tout répertoire ; voir
  [[perm-rwx]].

## Sources

- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7), « Step 2: walk along the path » et « Permissions » : chaque composant doit être un répertoire avec le droit de recherche, et le dernier bit d'un triplet est le droit de recherche pour un répertoire.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#ERRORS — unlink(2), erreurs : `EACCES` quand le répertoire parent refuse l'écriture, ou qu'un répertoire du chemin refuse la recherche.
- #link https://man7.org/linux/man-pages/man1/namei.1.html#OPTIONS — namei(1), option `-l` : affiche les modes, propriétaires et groupes de chaque composant du chemin.
- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7), « The file type and mode » : le sticky bit d'un répertoire réserve le renommage et la suppression au propriétaire du fichier, du répertoire ou à un processus privilégié.
