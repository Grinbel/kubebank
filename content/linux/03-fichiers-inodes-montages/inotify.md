---
id: fs-inotify
titre: "Comment un programme apprend-il qu'un fichier a changé, et pourquoi rate-t-il un remplacement ?"
niveau: 4
tags: [inotify, rename, configmap, limites]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends sur quoi porte une surveillance inotify : un inode,
pas un nom. Il attend la conséquence, une application qui ne voit plus rien après un
`sed -i` ou une mise à jour de ConfigMap, et la parade, surveiller le répertoire. Il
attend aussi les limites `max_user_watches` et `max_user_instances`, cause fréquente de
« too many open files » ou de rechargement à chaud cassé. Dire que l'application
« surveille le chemin » montre que le modèle manque.

## Réponse en 30 secondes

inotify est l'interface du noyau qui signale les événements d'un fichier ou d'un
répertoire : modification, changement d'attributs, création, renommage, suppression. Une
surveillance posée sur un fichier s'attache à son inode. Quand un outil remplace le
fichier par un renommage, le nom désigne un nouvel inode et la surveillance reste sur
l'ancien : elle reçoit `DELETE_SELF`, puis plus rien. La parade est de surveiller le
répertoire parent, qui voit passer `MOVED_TO` ou `CREATE` sur le nom, puis de rouvrir le
fichier. Chaque surveillance consomme de la mémoire du noyau, d'où deux plafonds par
utilisateur : `max_user_watches` et `max_user_instances`.

## Comprendre

Le cas concret, relevé dans le clone du labo : deux `inotifywait` surveillent l'un le
fichier `app.conf`, l'autre son répertoire. On ajoute une ligne, on remplace par
`sed -i`, puis on ajoute encore une ligne.

```console
== surveillance du fichier
Setting up watches.
Watches established.
app.conf MODIFY 
app.conf ATTRIB 
app.conf DELETE_SELF 
== surveillance du repertoire
Setting up watches.
Watches established.
./ MODIFY app.conf
./ CREATE sedTz2YnW
./ MODIFY sedTz2YnW
./ MOVED_TO app.conf
./ MODIFY app.conf
```

La surveillance du fichier voit le premier ajout, `MODIFY`. Puis `sed -i` crée un
temporaire et le renomme sur `app.conf` : l'ancien inode perd son dernier nom, ce qui
change son compteur de liens, `ATTRIB`, puis il est libéré, `DELETE_SELF`. Le noyau retire
alors la surveillance. Le troisième ajout, sur le nouvel inode, n'arrive jamais. La
surveillance du répertoire, elle, voit toute l'histoire du nom : la création du
temporaire, son renommage sur `app.conf` et l'ajout suivant.

```diagram
type: blocks
caption: La surveillance du fichier suit l'ancien inode jusqu'à sa disparition ; celle du répertoire voit le nom changer d'inode.
nodes:
  - {id: wdir, label: "watch du répertoire", sub: "voit MOVED_TO app.conf", at: [1, 1], style: accent}
  - {id: dir, label: "répertoire inot/", sub: "entrée « app.conf »", at: [2, 1]}
  - {id: new, label: "nouvel inode", sub: "créé par sed -i", at: [3, 1]}
  - {id: wfile, label: "watch du fichier", sub: "DELETE_SELF, puis rien", at: [1, 2]}
  - {id: old, label: "ancien inode", sub: "0 nom, libéré", at: [2, 2], style: muted}
edges:
  - wdir -> dir
  - dir => new: après rename
  - wfile -> old
  - dir --> old: avant rename
```

Ce comportement découle de la page inotify(7) : la surveillance d'un fichier est fondée
sur l'inode, et un événement arrive par n'importe quel lien vers ce fichier. `sed -i` et
le kubelet remplacent tous deux par renommage, pour l'atomicité décrite dans
[[fs-remplacement-atomique]]. Une application qui surveille son fichier de configuration
voit donc la première mise à jour, au mieux, puis devient sourde.

Le kubelet aggrave le cas : dans un volume de ConfigMap, chaque fichier est un lien
symbolique vers `..data/<clé>`, et la mise à jour bascule le lien `..data`. Le fichier que
l'application a ouvert ne change jamais ; c'est le répertoire qui change de cible. Les
bibliothèques de rechargement robustes surveillent donc le répertoire et relisent le
fichier à chaque événement, comme le montre [[cfg-propagation-kubelet]].

Les limites viennent du coût mémoire. Chaque surveillance occupe une petite structure du
noyau, et chaque instance, ouverte par `inotify_init`, est un descripteur. Le noyau 6.12
calcule la valeur par défaut de `max_user_watches` au démarrage : 1 % de la mémoire
adressable divisé par le coût d'une surveillance, borné entre 8192 et 1048576. La VM de
référence, avec 2 Gio, affiche 15363 ; le clone, avec 1 Gio, tombe au plancher de 8192.
`max_user_instances` vaut 128. Un nœud qui fait tourner beaucoup de Pods avec des outils de
surveillance de fichiers atteint vite ces plafonds.

## Vérifie-le toi-même

Dans un clone, installe `inotify-tools`, puis lance ce script en tant qu'utilisateur
ordinaire. Prédis les événements vus par chaque surveillance.

```bash
cd /srv/lr03 && rm -rf inot && mkdir inot && cd inot
printf 'mode=1\n' > app.conf
inotifywait -m -e modify,attrib,move_self,delete_self app.conf > ../fichier.log 2>&1 &
W1=$!
inotifywait -m -e modify,create,moved_to,delete . > ../dossier.log 2>&1 &
W2=$!
sleep 1
echo 'mode=2' >> app.conf
sed -i 's/2/3/' app.conf
echo 'mode=4' >> app.conf
sleep 1
kill $W1 $W2
echo "== surveillance du fichier"; cat ../fichier.log
echo "== surveillance du repertoire"; cat ../dossier.log
```

- `rm -rf inot` : repart d'un répertoire vide.
- `inotifywait -m` : surveille sans s'arrêter au premier événement.
- `-e modify,attrib,move_self,delete_self` : les événements demandés ; `move_self` et
  `delete_self` concernent l'objet surveillé lui-même.
- `-e modify,create,moved_to,delete .` : sur le répertoire, les événements de ses
  entrées.
- `> ../fichier.log` : journal hors du répertoire surveillé, sinon chaque écriture du
  journal produirait un événement.
- `sed -i` : remplace le fichier par un temporaire renommé, comme dans
  [[fs-remplacement-atomique]].
- `$!` : PID du dernier processus lancé en arrière-plan, pour l'arrêter à la fin.

La sortie est celle du début de la section « Comprendre ». Abaisse ensuite la limite pour
la voir céder, dans le clone seulement, puisque `sysctl -w` agit sur tout le noyau.

```bash
cat /proc/sys/fs/inotify/max_user_watches; sudo sysctl -w fs.inotify.max_user_watches=50; timeout 3 inotifywait -r -e modify /usr/share/doc; echo "code=$?"
```

- `sysctl -w fs.inotify.max_user_watches=50` : abaisse le plafond à 50 surveillances par
  utilisateur.
- `timeout 3` : arrête la commande après trois secondes au plus.
- `inotifywait -r` : pose une surveillance sur chaque sous-répertoire, récursivement.

```console
8192
fs.inotify.max_user_watches = 50
Setting up watches.  Beware: since -r was given, this may take a while!
Failed to watch /usr/share/doc; upper limit on inotify watches reached!
Please increase the amount of inotify watches allowed per user via `/proc/sys/fs/inotify/max_user_watches'.
code=1
```

## Idée reçue

« La valeur par défaut de `max_user_watches` est 8192. » Dans le noyau 6.12, la valeur
se calcule à partir de la mémoire au démarrage, et 8192 n'est que le plancher du calcul : la référence du labo, à 2 Gio, affiche 15363. Avec le même coût par surveillance,
environ 1350 octets d'après ce relevé, une machine de 64 Gio afficherait près de 510 000,
et le plafond de 1048576 ne serait atteint que vers 130 Gio. Relève toujours la valeur sur la machine avant de la recommander.

## Relances probables

- **Pourquoi des outils comme `tail -f` ratent-ils une rotation de journal ?** `tail -f`
  suit le descripteur, donc l'ancien inode ; `tail -F` suit le nom et rouvre le fichier
  quand il change.
- **Les limites sont-elles par conteneur ?** Non, elles sont comptées par UID réel :
  des conteneurs sans user namespace qui tournent sous le même UID sur un nœud partagent
  le même plafond.
- **inotify fonctionne-t-il sur NFS ?** Il ne signale que les événements produits par
  l'API de fichiers de la machine locale ; les changements faits par un autre client du
  serveur n'arrivent pas, et la page inotify(7) conseille de revenir à la scrutation.

## Ce qui distingue une réponse senior

Le senior surveille le répertoire et relit le fichier à chaque événement, en tolérant les
rafales d'événements d'un même remplacement. Il sait que la valeur par défaut de
`max_user_watches` dépend de la mémoire, qu'elle diffère donc d'un nœud à
l'autre, et il la fixe explicitement par sysctl sur les nœuds qui hébergent beaucoup de
Pods. Il relie enfin le symptôme « rechargement à chaud qui ne marche qu'une fois » au
remplacement par renommage, sans accuser l'application.

## Sources

- #link https://man7.org/linux/man-pages/man7/inotify.7.html#DESCRIPTION — inotify(7) : surveillance fondée sur l'inode, événements `IN_MODIFY`, `IN_ATTRIB`, `IN_DELETE_SELF`, `IN_MOVED_TO`, retrait automatique de la surveillance (`IN_IGNORED`) quand le fichier est supprimé.
- #link https://man7.org/linux/man-pages/man7/inotify.7.html#DESCRIPTION — inotify(7), « /proc interfaces » : `max_user_instances` et `max_user_watches` plafonnent instances et surveillances par UID réel.
- #link https://man7.org/linux/man-pages/man7/inotify.7.html#NOTES — inotify(7), « NOTES » : seuls les événements produits par l'API de fichiers locale sont signalés, pas les changements distants d'un système de fichiers réseau.
- #link https://man7.org/linux/man-pages/man1/tail.1.html#DESCRIPTION — tail(1) : `-f` suit le descripteur par défaut, `-F` équivaut à `--follow=name --retry`.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/fs/notify/inotify/inotify_user.c?h=v6.12.118 — Code d'inotify en 6.12, `inotify_user_setup` : `max_user_watches` vaut 1 % de la mémoire adressable divisé par le coût d'une surveillance, borné entre 8192 et 1048576 ; `max_user_instances` vaut 128.
- #link https://man7.org/linux/man-pages/man1/inotifywait.1.html#OPTIONS — inotifywait(1) : options `-m`, `-r` et `-e`, et noms des événements.
