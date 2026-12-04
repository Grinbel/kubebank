---
id: iso-user-namespace
titre: "Qu'est-ce qu'un user namespace, et comment un conteneur sans root est-il « root » ?"
niveau: 3
tags: [namespaces, user, uid-map, rootless]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que vaut le root d'un conteneur sans privilège : un UID
traduit par une table, et des capabilities qui ne valent que pour les ressources du
namespace. Il attend `uid_map`, `/etc/subuid` et un exemple de ce qui reste interdit.
Affirmer qu'un conteneur rootless « a root » sur l'hôte, ou à l'inverse qu'il n'a aucune
capability, est la réponse qui inquiète.

## Réponse en 30 secondes

Un user namespace traduit les UID et les GID : la table `/proc/PID/uid_map` dit que l'UID 0
du namespace correspond, par exemple, à l'UID 165536 de l'hôte. Le processus qui crée le
namespace y reçoit toutes les capabilities, mais elles ne valent que pour les ressources
que ce namespace possède : son nom d'hôte s'il a aussi son namespace UTS, ses montages, ses
interfaces. Pour tout le reste, fichiers de l'hôte, horloge, modules du noyau, le noyau
ramène l'identité à l'UID de l'hôte, un utilisateur ordinaire. Un utilisateur sans
privilège ne peut se mapper que lui-même ; pour une plage de 65 536 UID, `newuidmap`
consulte `/etc/subuid` et écrit la table à sa place. C'est le principe des conteneurs
rootless.

## Comprendre

Dans la VM de labo, `alice` est l'UID 1001. Elle lance `unshare --user --map-root-user` et
devient `uid=0(root)` dans le nouveau namespace, avec un masque `CapEff` complet. Pourtant,
`cat /etc/shadow` répond `Permission denied`, `hostname pirate` répond qu'il faut être root,
et le fichier qu'elle crée appartient à `root` vu de l'intérieur, mais à `1001` vu de
l'hôte. La table `uid_map` se résume à une ligne : `0 1001 1`.

Chaque ligne de `uid_map` donne le début de la plage dans le namespace, le début de la
plage dans le namespace parent et la longueur. Le noyau traduit dans les deux sens : un
fichier créé par l'UID 0 interne est écrit sur le disque avec l'UID 1001, et un
fichier de l'hôte dont l'UID n'a pas de correspondance apparaît sous l'UID de débordement,
65534, `nobody`. C'est pourquoi le groupe `dev` d'alice devient `nogroup` à l'intérieur :
le GID 1000 n'est pas dans la table.

```diagram
type: blocks
caption: Une ligne d'uid_map traduit une plage entière ; le root du namespace est l'UID 165536 sur le disque et pour tout contrôle d'accès de l'hôte.
nodes:
  - {id: in0, label: "UID 0, root", sub: "dans le namespace", at: [1, 1], style: accent}
  - {id: out0, label: UID 165536, sub: "sur l'hôte", at: [3, 1]}
  - {id: in1, label: UID 1 à 65535, sub: "dans le namespace", at: [1, 2]}
  - {id: out1, label: UID 165537 à 231071, sub: "sur l'hôte", at: [3, 2]}
  - {id: subuid, label: /etc/subuid, sub: "alice:165536:65536", at: [2, 3], style: store}
groups:
  - {label: "user namespace", from: [1, 1], to: [1, 2]}
  - {label: "hôte", from: [3, 1], to: [3, 2]}
edges:
  - in0 => out0: "uid_map 0 165536 65536"
  - in1 -> out1
  - subuid --> out1: plage autorisée
```

Les capabilities suivent une règle de possession. Le noyau note quel user namespace
possède chaque autre namespace, celui qui l'a créé. Une capability détenue dans un user
namespace n'autorise une opération privilégiée que sur les ressources régies par les
namespaces qu'il possède. Le namespace UTS d'alice appartient au namespace initial, donc
`hostname` échoue ; avec `--uts` en plus, le namespace UTS neuf appartient au user
namespace d'alice, et `hostname pirate` réussit sans changer le nom de la machine. Les
opérations sans namespace, comme régler l'horloge ou charger un module, restent réservées
aux capabilities du namespace initial.

Un utilisateur ordinaire ne peut écrire dans `uid_map` qu'une seule ligne, qui associe son
propre UID. Les runtimes rootless veulent une plage complète, pour que les UID des fichiers
d'une image restent distincts. `/etc/subuid` attribue à chaque utilisateur une plage
réservée, ici 65 536 UID à partir de 165536 pour alice. L'utilitaire `newuidmap` vérifie que
l'appelant possède le processus et que chaque UID demandé figure dans sa plage, puis écrit
la table, ce que seul un processus privilégié peut faire. La VM n'a pas le paquet `uidmap`,
donc l'expérience fait écrire cette table par root.

## Vérifie-le toi-même

Prépare un répertoire qui appartient à alice, puis passe sous son compte.

```bash
sudo mkdir -p /srv/lr08/alice && sudo chown alice: /srv/lr08/alice
```

- `-p` : `mkdir -p` crée aussi les parents et ne se plaint pas si le répertoire existe.
- `chown alice:` : donne le répertoire à alice et à son groupe principal.

Prédis le propriétaire du fichier vu de l'hôte, puis crée-le comme root du namespace.

```bash
id; unshare --user --map-root-user sh -c "id; cat /proc/self/uid_map /proc/self/gid_map; touch /srv/lr08/alice/cree-par-root; ls -l /srv/lr08/alice; grep CapEff /proc/self/status; cat /etc/shadow 2>&1 | head -1; hostname pirate 2>&1"; ls -ln /srv/lr08/alice
```

- `--user` : crée un user namespace.
- `--map-root-user` : associe l'UID et le GID courants à 0 dans le namespace.
- `-c` : `sh -c` exécute la chaîne qui suit comme une commande du shell.
- `-l` : `ls -l` affiche le détail de chaque entrée, dont le propriétaire.
- `2>&1` : envoie les erreurs dans la sortie normale, pour les voir.
- `ls -ln` : affiche les UID et GID en nombres, sans les traduire en noms.

```console
uid=1001(alice) gid=1002(alice) groups=1002(alice),1000(dev)
uid=0(root) gid=0(root) groups=0(root),65534(nogroup)
         0       1001          1
         0       1002          1
total 0
-rw-rw-r-- 1 root root 0 Dec  4 08:46 cree-par-root
CapEff:	000001ffffffffff
cat: /etc/shadow: Permission denied
hostname: you must be root to change the host name
total 0
-rw-rw-r-- 1 1001 1002 0 Dec  4 08:46 cree-par-root
```

Le fichier appartient à `root` dedans et à `1001` dehors. Ajoute un namespace UTS, possédé
cette fois par le user namespace d'alice.

```bash
unshare --user --map-root-user --uts sh -c "hostname pirate; hostname"; hostname
```

- `--uts` : crée un namespace UTS, dont le propriétaire est le user namespace créé dans le même appel.

```console
pirate
labo
```

Reviens au compte d'administration, lis les plages réservées et reproduis ce que ferait
`newuidmap` pour alice : sa plage entière, avec le root interne sur l'UID 165536.

```bash
grep alice /etc/subuid; which newuidmap
```

- `which newuidmap` : cherche le programme dans le `PATH` ; ici il ne trouve rien.

```console
alice:165536:65536
```

```bash
sudo mkdir -p /srv/lr08/plage; sudo chown 165536:165536 /srv/lr08/plage
sudo unshare --user --map-users=0:165536:65536 --map-groups=0:165536:65536 --setuid 0 --setgid 0 sh -c "id; cat /proc/self/uid_map; cd /srv/lr08/plage; touch par-root; ls -ln"; ls -ln /srv/lr08/plage
```

- `--map-users=0:165536:65536` : associe les UID 0 à 65535 du namespace aux UID 165536 à 231071 de l'hôte.
- `--map-groups=0:165536:65536` : la même plage pour les GID.
- `--setuid 0 --setgid 0` : prend l'UID et le GID 0 du namespace avant de lancer la commande.

```console
uid=0(root) gid=0(root) groups=0(root)
         0     165536      65536
total 0
-rw-r--r-- 1 0 0 0 Dec  4 08:47 par-root
total 0
-rw-r--r-- 1 165536 165536 0 Dec  4 08:47 par-root
```

Le root du namespace écrit sur le disque avec l'UID 165536, celui de la plage d'alice.

## Idée reçue

« Dans un conteneur rootless, root a toutes les capabilities, donc il peut tout faire. »
L'expérience montre un `CapEff` complet et un `Permission denied` sur `/etc/shadow`. Les
capabilities d'un user namespace ne s'appliquent qu'aux ressources de ses namespaces, et
l'accès aux fichiers se juge avec les identités ramenées au namespace initial.

## Relances probables

- **Pourquoi Kubernetes s'intéresse-t-il aux user namespaces ?** Pour que le root d'un
  conteneur évadé ne soit qu'un UID sans droit sur le nœud ; voir [[sec-user-namespaces]].
- **Que voit-on d'un fichier dont l'UID n'est pas dans la table ?** L'UID de débordement,
  65534, affiché `nobody` ; le noyau n'invente jamais de correspondance.
- **Peut-on réécrire `uid_map` après coup ?** Non, la table s'écrit une seule fois par
  namespace ; une seconde écriture échoue avec `EPERM`.
- **Que reste-t-il interdit même au root d'un user namespace ?** Tout ce qui n'appartient à
  aucun namespace : horloge, modules, création de périphériques ; voir
  [[iso-ce-qui-n-est-pas-isole]].

## Sources

- #link https://man7.org/linux/man-pages/man7/user_namespaces.7.html#DESCRIPTION — user_namespaces(7) : capabilities du créateur, effet limité aux ressources des namespaces possédés, règles d'écriture de `uid_map` pour un processus sans privilège, écriture unique, UID de débordement 65534 et accès aux fichiers jugé dans le namespace initial.
- #link https://man7.org/linux/man-pages/man5/subuid.5.html#DESCRIPTION — subuid(5) : chaque ligne attribue à un utilisateur une plage d'UID subordonnés.
- #link https://man7.org/linux/man-pages/man1/newuidmap.1.html#DESCRIPTION — newuidmap(1) : vérifie que l'appelant possède le processus et que chaque UID est autorisé par `/etc/subuid`, puis écrit `uid_map`.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), « OPTIONS » : `--map-root-user`, `--map-users`, `--map-groups`, `--setuid`, `--setgid`.
