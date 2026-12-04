---
id: fs-bind-propagation
titre: "Montage bind et propagation : pourquoi un montage n'apparaît-il pas dans un conteneur ?"
niveau: 3
tags: [bind, propagation, mount-namespace, conteneur]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste une panne réelle : un volume monté sur l'hôte après le démarrage d'un
conteneur reste invisible dedans. Il attend le mount namespace, les trois types de
propagation et le lien avec `mountPropagation` de Kubernetes. Répondre « il faut
redémarrer le conteneur » sans savoir pourquoi est la réponse qui inquiète.

## Réponse en 30 secondes

Un montage bind rend un arbre, ou un sous-arbre, visible à un second endroit, avec ses
propres options. Un mount namespace donne à un groupe de processus sa propre copie de la
table des montages : c'est ce qu'a chaque conteneur. La propagation décide si un montage
fait après coup traverse d'une copie à l'autre. En `shared`, les montages passent dans
les deux sens ; en `slave`, ils descendent de l'hôte vers le namespace seulement ; en
`private`, rien ne passe. systemd rend la racine `shared` au démarrage, mais `unshare -m`
crée des montages `private`, et Kubernetes monte par défaut les volumes en `rprivate`. Un montage fait
sur l'hôte après le démarrage n'apparaît donc pas dans le conteneur.

## Comprendre

Pars de la racine de la VM : `findmnt -o TARGET,PROPAGATION /` répond `shared`, parce que
systemd remonte tous les montages en partagé au démarrage. Crée ensuite un namespace avec
`unshare`, monte un tmpfs `dehors` côté hôte et un tmpfs `dedans` côté namespace, puis
compare ce que chacun voit. Avec la valeur par défaut d'`unshare`, `private` :

```console
== private, hôte :
/srv/lr03/prop/b                              dehors        shared
== private, namespace :
/srv/lr03/prop/a                              dedans        private
```

Chacun ne voit que son propre montage. Au moment du `unshare`, le namespace a reçu une
copie de tous les montages de l'hôte, mais ces copies ne sont plus reliées : les
événements de montage qui suivent restent de leur côté. C'est exactement la situation du
conteneur qui ne voit pas le disque monté sur l'hôte cinq minutes après son démarrage.

```diagram
type: blocks
caption: La propagation se règle par montage ; slave reçoit les montages de l'hôte sans jamais lui renvoyer les siens.
nodes:
  - {id: host, label: "namespace de l'hôte", sub: "/ shared, monte « dehors »", at: [2, 1], style: ext}
  - {id: priv, label: "namespace private", sub: "copie isolée", at: [1, 3]}
  - {id: slave, label: "namespace slave", sub: "reçoit seulement", at: [2, 3], style: accent}
  - {id: shared, label: "namespace shared", sub: "même groupe de pairs", at: [3, 3]}
edges:
  - host -- priv: rien ne passe
  - host => slave: dehors descend
  - host <-> shared: dans les deux sens
```

Avec `slave`, le montage `dehors` fait sur l'hôte apparaît dans le namespace, marqué
`private,slave`, alors que `dedans` reste invisible pour l'hôte. Avec `shared`, les deux
montages apparaissent des deux côtés : le namespace est dans le même groupe de pairs,
« peer group », que l'hôte, et tout montage se réplique chez les pairs. Le numéro de ce
groupe est le `shared:N` de `/proc/self/mountinfo`.

Le montage bind est l'autre moitié de l'histoire. `mount --bind ino lecture` rend le
répertoire `ino` visible sous `lecture`. Ce n'est pas une copie : les mêmes inodes sont
servis par les deux chemins. Chaque montage garde ses propres options, si bien qu'un
`remount,bind,ro` rend `lecture` en lecture seule pendant que `ino` reste en écriture.
C'est ainsi qu'un runtime donne un `hostPath` ou un volume en lecture seule à un
conteneur.

Kubernetes expose ce réglage dans `mountPropagation`. `None`, la valeur par défaut,
équivaut à `rprivate`. `HostToContainer` équivaut à `rslave` : le conteneur voit les
montages faits ensuite par l'hôte. `Bidirectional` équivaut à `rshared` et sert aux
pilotes CSI qui montent des volumes pour le nœud ; il exige un conteneur privilégié.

## Vérifie-le toi-même

Prédis, pour chaque mode, quels montages apparaîtront dans chaque vue. Dans un shell root
(`sudo -i`), crée les répertoires puis définis une fonction d'essai.

```bash
mkdir -p /srv/lr03/prop/a /srv/lr03/prop/b
essai() {
  unshare -m --propagation "$1" sleep 60 & P=$!; sleep 1
  mount -t tmpfs dehors /srv/lr03/prop/b
  nsenter -t "$P" -m mount -t tmpfs dedans /srv/lr03/prop/a
  echo "== $1, hôte :";      findmnt -n -o TARGET,SOURCE,PROPAGATION -t tmpfs | grep prop
  echo "== $1, namespace :"; findmnt -N "$P" -n -o TARGET,SOURCE,PROPAGATION -t tmpfs | grep prop
  kill "$P"; wait "$P"; umount /srv/lr03/prop/b; umount /srv/lr03/prop/a 2>/dev/null
}
essai private; essai slave; essai shared
```

- `mkdir -p` : crée les répertoires, parents compris, sans erreur s'ils existent.
- `unshare -m` : lance `sleep` dans un nouveau mount namespace ; `--propagation` fixe le
  type de propagation de tous ses montages.
- `& P=$!` : lance en arrière-plan et garde le PID, qui est celui du namespace.
- `nsenter -t "$P" -m` : exécute `mount` dans le mount namespace de ce processus.
- `findmnt -n -o TARGET,SOURCE,PROPAGATION -t tmpfs` : sans en-tête, ces trois colonnes,
  les tmpfs seulement.
- `findmnt -N "$P"` : lit la table des montages du namespace de ce processus.

```console
== private, hôte :
/srv/lr03/prop/b                              dehors        shared
== private, namespace :
/srv/lr03/prop/a                              dedans        private
== slave, hôte :
/srv/lr03/prop/b                              dehors        shared
== slave, namespace :
/srv/lr03/prop/b                              dehors        private,slave
/srv/lr03/prop/a                              dedans        private
== shared, hôte :
/srv/lr03/prop/b                              dehors        shared
/srv/lr03/prop/a                              dedans        shared
== shared, namespace :
/srv/lr03/prop/b                              dehors        shared
/srv/lr03/prop/a                              dedans        shared
```

Essaie enfin un bind en lecture seule d'un sous-répertoire.

```bash
cd /srv/lr03 && sudo mkdir lecture && sudo mount --bind ino lecture && sudo mount -o remount,bind,ro lecture && findmnt -o TARGET,SOURCE,OPTIONS lecture
```

- `mount --bind ino lecture` : rend le répertoire `ino` visible aussi sous `lecture`.
- `-o remount,bind,ro` : change les options de ce seul montage bind, ici en lecture seule.

```console
TARGET            SOURCE                   OPTIONS
/srv/lr03/lecture /dev/vda1[/srv/lr03/ino] ro,relatime,discard,errors=remount-ro
```

La source `/dev/vda1[/srv/lr03/ino]` dit : le système de fichiers de `/dev/vda1`, vu à
partir de son sous-répertoire `/srv/lr03/ino`. Écrire par `lecture` échoue avec
« Read-only file system », écrire par `ino` réussit.

## Idée reçue

« Un montage bind, c'est un lien symbolique vers un répertoire. » Un lien est un fichier
qui contient un chemin, résolu dans le namespace de celui qui l'ouvre, et qui casse si la
cible bouge. Un bind est une entrée de la table des montages : il fonctionne dans un
chroot ou un conteneur où le chemin d'origine n'existe pas, et il porte ses propres
options.

## Relances probables

- **Pourquoi `unshare -m` crée-t-il des montages privés par défaut ?** Pour l'isolation :
  sans cela, avec la racine partagée posée par systemd, tout montage fait dans le nouveau
  namespace se propagerait à l'hôte, comme le montre le mode `shared` ci-dessus.
- **Comment un pilote CSI rend-il un volume visible aux Pods ?** La documentation de
  Kubernetes cite ce cas pour `Bidirectional`, donc `rshared` : le conteneur du pilote
  monte, et le montage se propage à l'hôte et aux autres conteneurs du même volume.
- **Que sont les namespaces au-delà des montages ?** Réseau, PID, UTS, IPC, utilisateurs,
  cgroup : la vue d'ensemble est dans [[cld-namespaces-linux]].

## Sources

- #link https://man7.org/linux/man-pages/man7/mount_namespaces.7.html#SHARED_SUBTREES — mount_namespaces(7), « Shared subtrees » : types `MS_SHARED`, `MS_SLAVE`, `MS_PRIVATE`, groupes de pairs, champs `shared:N` et `master:N` de mountinfo ; systemd remonte tous les montages en `MS_SHARED` au démarrage.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), option `--propagation` : `private` par défaut pour un nouveau mount namespace.
- #link https://man7.org/linux/man-pages/man8/mount.8.html#DESCRIPTION — mount(8), « Bind mount operation » : `--bind`, et `-o remount,bind,ro` pour changer les options du seul montage bind.
- #link https://man7.org/linux/man-pages/man8/findmnt.8.html#OPTIONS — findmnt(8), option `-N` : lit la table des montages d'un autre processus, donc de son namespace.
- #link https://kubernetes.io/docs/concepts/storage/volumes/#mount-propagation — Kubernetes, Volumes, « Mount propagation » : `None` équivaut à `rprivate` et c'est le défaut, `HostToContainer` à `rslave`, `Bidirectional` à `rshared`, réservé aux conteneurs privilégiés.
