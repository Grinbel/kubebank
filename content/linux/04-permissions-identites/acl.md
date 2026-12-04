---
id: perm-acl
titre: "Quand les bits de mode ne suffisent plus : comment marchent les ACL POSIX ?"
niveau: 3
tags: [acl, setfacl, getfacl, masque]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais donner un droit à une personne précise sans toucher au groupe
du fichier, et surtout que tu connais l'entrée `mask`. Il pose le piège du `chmod g-r` qui
coupe un utilisateur nommé dans l'ACL. Ne pas savoir que la colonne du groupe de `ls -l`
affiche le masque dès qu'une ACL existe est l'erreur qui inquiète.

## Réponse en 30 secondes

Une ACL POSIX, Access Control List, ajoute aux trois classes des entrées pour des
utilisateurs et des groupes nommés : `setfacl -m u:bob:r fichier` donne la lecture à bob
seul. `getfacl` les affiche, et `ls -l` signale leur présence par un `+` après le mode. Une
entrée `mask` plafonne tous les droits accordés aux utilisateurs nommés, au groupe
propriétaire et aux groupes nommés. Dès qu'une ACL existe, le triplet du groupe affiché par
`ls` et modifié par `chmod` est ce masque : un `chmod g-r` retire donc la lecture à bob. Une
ACL par défaut, posée sur un répertoire, est héritée par les fichiers créés dedans et
remplace l'umask.

## Comprendre

Dans la VM, le fichier `/srv/lr04/acl/doc` appartient à root et au groupe `dev`, en 640.
bob, hors de `dev`, ne peut pas le lire. Ajoute une entrée pour lui seul.

```console
-rw-r-----+ 1 root dev 8 Dec  4 09:00 /srv/lr04/acl/doc
# file: srv/lr04/acl/doc
# owner: root
# group: dev
user::rw-
user:bob:r--
group::r--
mask::r--
other::---
```

Le `+` dit qu'une ACL étendue existe. `user::`, `group::` et `other::` sont les trois classes
habituelles ; `user:bob:r--` est l'entrée nommée ; `mask::r--` a été calculé par `setfacl`
comme l'union des droits qu'il plafonne. bob lit maintenant le fichier. Retire ensuite la
lecture au groupe avec `chmod g-r`, comme on le ferait sans ACL.

```console
-rw-------+ 1 root dev 8 Dec  4 09:00 /srv/lr04/acl/doc
[…]
user::rw-
user:bob:r--	#effective:---
group::r--	#effective:---
mask::---
other::---
```

`chmod` n'a pas touché à `group::`, il a modifié `mask::`. Les entrées nommées et le groupe
gardent leur valeur écrite, mais `getfacl` affiche leur droit effectif, `---`, et bob reçoit
de nouveau `Permission denied`. C'est voulu par le projet de norme POSIX 1003.1e : les
programmes écrits pour les seuls bits de mode doivent continuer à fonctionner comme prévu.
Un programme qui fait `chmod 600` pour protéger un fichier coupe ainsi tout le monde sauf le
propriétaire, même s'il ignore tout des ACL. Le masque est ce qui permet aux bits de mode de garder leur sens.

```diagram
type: blocks
caption: Le noyau choisit une seule classe, comme pour les bits ; seuls les utilisateurs nommés et les groupes passent par le plafond du masque.
nodes:
  - {id: uo, label: "user:: rw-", sub: "propriétaire, sans masque", at: [1, 1]}
  - {id: ub, label: "user:bob: r--", sub: "utilisateur nommé", at: [1, 2]}
  - {id: g, label: "group:: r--", sub: "groupe propriétaire", at: [1, 3]}
  - {id: m, label: "mask:: ---", sub: "affiché en g par ls", at: [2, 2], style: accent}
  - {id: eff, label: "droit effectif", sub: "entrée ET masque = ---", at: [3, 2]}
  - {id: o, label: "other:: ---", sub: "autres, sans masque", at: [2, 3], style: muted}
edges:
  - ub -> m
  - g -> m
  - m -> eff
```

L'algorithme reprend celui des bits, avec une étape de plus. Si l'UID effectif est le
propriétaire, l'entrée `user::` décide seule. Sinon, si une entrée `user:nom:` correspond,
c'est elle, croisée avec le masque. Sinon, si l'un des groupes du processus correspond au
groupe du fichier ou à une entrée `group:nom:`, il suffit qu'une de ces entrées, croisée
avec le masque, accorde le droit. Sinon, `other::` décide. Comme pour les bits, aucune
classe ne se cumule avec la suivante.

L'ACL par défaut sert aux répertoires partagés. `setfacl -d -m u:bob:rw` sur
`/srv/lr04/acl` ajoute des entrées `default:`. Un fichier créé ensuite par root, même avec
une umask 077, naît en `-rw-rw-r--+` avec `user:bob:rw-` : l'umask a été ignorée, et seul le
mode demandé par le programme, 0666, a limité les droits hérités. Le `group::r-x` hérité du
défaut apparaît avec `#effective:r--`, plafonné par le masque `rw-`.

## Vérifie-le toi-même

Crée le fichier, puis donne la lecture à bob seul.

```bash
sudo mkdir -p /srv/lr04/acl
echo rapport | sudo tee /srv/lr04/acl/doc >/dev/null
sudo chown root:dev /srv/lr04/acl/doc
sudo chmod 640 /srv/lr04/acl/doc
sudo -u bob cat /srv/lr04/acl/doc
sudo setfacl -m u:bob:r /srv/lr04/acl/doc
ls -l /srv/lr04/acl/doc
getfacl /srv/lr04/acl/doc
sudo -u bob cat /srv/lr04/acl/doc
```

- `mkdir -p` : crée le répertoire sans erreur s'il existe déjà.
- `sudo -u bob` : lance la commande sous l'identité de bob ; `ls -l` : format long, avec le mode.
- `setfacl -m u:bob:r` : modifie l'ACL en ajoutant une entrée de lecture pour l'utilisateur bob.
- `getfacl` : affiche l'ACL complète ; il retire le `/` initial des chemins et le signale.

```console
cat: /srv/lr04/acl/doc: Permission denied
-rw-r-----+ 1 root dev 8 Dec  4 09:00 /srv/lr04/acl/doc
getfacl: Removing leading '/' from absolute path names
# file: srv/lr04/acl/doc
[…]
user:bob:r--
group::r--
mask::r--
other::---

rapport
```

Prédis l'effet d'un `chmod g-r` sur la lecture de bob.

```bash
sudo chmod g-r /srv/lr04/acl/doc
getfacl /srv/lr04/acl/doc
sudo -u bob cat /srv/lr04/acl/doc
```

- `chmod g-r` : retire r du triplet du groupe, qui est ici le masque de l'ACL.

```console
getfacl: Removing leading '/' from absolute path names
# file: srv/lr04/acl/doc
# owner: root
# group: dev
user::rw-
user:bob:r--	#effective:---
group::r--	#effective:---
mask::---
other::---

cat: /srv/lr04/acl/doc: Permission denied
```

Pose une ACL par défaut sur le répertoire, puis crée un fichier avec une umask stricte.

```bash
sudo setfacl -d -m u:bob:rw /srv/lr04/acl
sudo bash -c 'umask 077; touch /srv/lr04/acl/neuf'
getfacl /srv/lr04/acl/neuf
ls -l /srv/lr04/acl/neuf
```

- `setfacl -d` : agit sur l'ACL par défaut du répertoire, héritée par les fichiers créés dedans.
- `bash -c 'umask 077; …'` : un shell root avec une umask qui retirerait tout au groupe et aux autres.

```console
getfacl: Removing leading '/' from absolute path names
# file: srv/lr04/acl/neuf
# owner: root
# group: root
user::rw-
user:bob:rw-
group::r-x	#effective:r--
mask::rw-
other::r--

-rw-rw-r--+ 1 root root 0 Dec  4 09:01 /srv/lr04/acl/neuf
```

## Idée reçue

« Avec une ACL, le groupe affiché par `ls -l` donne les droits du groupe propriétaire. » Il
donne le masque. Le droit réel du groupe propriétaire est l'entrée `group::` croisée avec
ce masque, et seul `getfacl` le montre. Un audit fondé sur `ls -l` seul passe à côté des
utilisateurs nommés, que rien d'autre que le `+` ne signale.

## Relances probables

- **Comment retirer toutes les ACL d'un fichier ?** `setfacl -b` supprime les entrées
  étendues et ne laisse que les trois classes.
- **Une ACL par défaut remplace-t-elle l'umask partout ?** Seulement pour les fichiers créés
  dans le répertoire qui la porte ; ailleurs l'umask s'applique, voir [[perm-umask]].
- **Et si bob est dans l'ACL et que l'accès échoue quand même ?** Le masque, un parent sans
  x, ou une autre couche ; la méthode est dans [[perm-permission-denied]].

## Sources

- #link https://man7.org/linux/man-pages/man5/acl.5.html#ACCESS_CHECK_ALGORITHM — acl(5), « Access check algorithm » : propriétaire, utilisateurs nommés croisés avec le masque, groupes croisés avec le masque, puis autres.
- #link https://man7.org/linux/man-pages/man5/acl.5.html#CORRESPONDENCE_BETWEEN_ACL_ENTRIES_AND_FILE_PERMISSION_BITS — acl(5), « Correspondence » : avec un masque, les bits du groupe correspondent à l'entrée `mask`, et modifier l'un modifie l'autre.
- #link https://man7.org/linux/man-pages/man5/acl.5.html#OBJECT_CREATION_AND_DEFAULT_ACLs — acl(5), « Object creation and default ACLs » : l'ACL par défaut est héritée, limitée par le mode demandé, sans umask.
- #link https://man7.org/linux/man-pages/man5/acl.5.html#RATIONALE — acl(5), « Rationale » : l'entrée de masque existe pour que les applications conformes à POSIX.1 fonctionnent comme prévu sur un système à ACL.
- #link https://man7.org/linux/man-pages/man1/setfacl.1.html#OPTIONS — setfacl(1) : options `-m`, `-d` et `-b`, et recalcul du masque.
- #link https://man7.org/linux/man-pages/man1/getfacl.1.html#DESCRIPTION — getfacl(1) : format de sortie et commentaire `#effective:` quand le masque limite une entrée.
