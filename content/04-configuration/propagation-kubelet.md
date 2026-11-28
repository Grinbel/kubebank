---
id: cfg-propagation-kubelet
titre: "Comment le kubelet met-il à jour un ConfigMap monté en volume, et pourquoi cela peut-il prendre plus d'une minute ?"
niveau: 4
tags: [configmap, kubelet, volume, subpath]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a ouvert le capot. Il attend le mécanisme des liens
symboliques, l'origine du délai, et la raison pour laquelle `subPath` y échappe. Une
réponse qui s'arrête à « c'est mis à jour au bout d'un moment » montre un usage, pas une
compréhension.

## Réponse en 30 secondes

Le kubelet ne modifie jamais un fichier monté, il remplace un lien symbolique. Dans le
volume, chaque clé est un lien vers `..data`, qui est lui-même un lien vers un dossier
horodaté contenant les vrais fichiers. À la mise à jour, le kubelet écrit un nouveau
dossier horodaté complet, puis fait pointer `..data` dessus par un renommage, opération
atomique : un lecteur voit tout l'ancien contenu ou tout le nouveau, jamais un mélange. Le
délai vient d'ailleurs. Le kubelet apprend le changement presque aussitôt par un watch,
mais il ne réécrit le volume qu'à sa prochaine synchronisation du Pod, qui revient toutes
les 60 à 90 secondes. Un montage `subPath` ne suit pas, parce qu'il est attaché au fichier
d'origine et non au lien.

## Comprendre

Dans le laboratoire, le Pod `lecteur` monte le ConfigMap `app-config` dans `/etc/config`.
Un `ls -la` de ce dossier ne montre aucun fichier ordinaire. Il montre un lien `mode` qui
pointe vers `..data/mode`, un lien `..data` qui pointe vers
`..2026_11_27_21_52_02.2941651347`, et ce dossier au nom horodaté, qui contient le vrai
fichier. Tu passes la valeur de `v1` à `v2`. Vingt-sept secondes plus tard, un nouveau
dossier `..2026_11_27_21_54_30.873246069` a remplacé l'ancien, `..data` pointe dessus, et
le lien `mode` n'a pas été touché.

```diagram
type: blocks
caption: Seul le lien ..data change de cible. Le montage subPath, attaché au fichier d'origine, reste sur l'ancien contenu.
nodes:
  - {id: mode, label: mode, sub: "lien, jamais modifié", at: [1, 1]}
  - {id: data, label: "..data", sub: "lien, remplacé par rename", at: [2, 1], style: accent}
  - {id: newdir, label: nouveau dossier, sub: "..2026_11_27_21_54_30", at: [3, 1]}
  - {id: newfile, label: fichier mode, sub: "v2, nouvel inode", at: [4, 1]}
  - {id: olddir, label: ancien dossier, sub: "supprimé", at: [3, 2], style: muted}
  - {id: oldfile, label: fichier mode, sub: "v1, inode d'origine", at: [4, 2], style: muted}
  - {id: sub, label: "/etc/app/mode", sub: "montage subPath", at: [4, 3]}
edges:
  - mode -> data
  - data => newdir: après
  - data --> olddir: avant
  - newdir -> newfile
  - olddir -> oldfile
  - sub -> oldfile: figé
```

Cette construction existe pour une raison : l'atomicité. Un ConfigMap peut avoir dix
clés, donc dix fichiers. Si le kubelet les réécrivait un par un, une application qui lit
pendant la mise à jour verrait cinq fichiers neufs et cinq anciens, ou un fichier à moitié
écrit. Le kubelet écrit donc tout le nouveau contenu à part, dans un nouveau dossier, puis
crée un lien temporaire `..data_tmp` et le renomme en `..data`. L'appel système `rename`
remplace la destination de façon atomique : à aucun instant `..data` n'est absent, et il
désigne soit l'ancien dossier, soit le nouveau. L'ancien dossier est supprimé ensuite.

Le délai, lui, a deux composantes, que le second schéma place dans le temps.

```diagram
type: sequence
caption: Le kubelet apprend le changement tout de suite, mais ne réécrit le volume qu'à la synchronisation suivante du Pod.
actors: [kubectl, kube-apiserver, kubelet, conteneur]
steps:
  - "kubectl -> kube-apiserver: PATCH ConfigMap : mode = v2"
  - "kube-apiserver -> kubelet: watch : ConfigMap modifié"
  - "note kubelet: cache à jour, volume inchangé"
  - "== jusqu'à la prochaine synchronisation du Pod =="
  - "kubelet => kubelet: nouveau dossier, rename de ..data"
  - "conteneur -> conteneur: relit le fichier, s'il y pense"
```

La première composante est le temps que met le kubelet à connaître la nouvelle valeur. Il
dépend du réglage `configMapAndSecretChangeDetectionStrategy` du kubelet. Avec `Watch`,
la valeur par défaut, le kubelet garde un watch ouvert, une connexion sur laquelle l'API
server lui pousse chaque modification, sur chaque ConfigMap et chaque
Secret utilisé par ses Pods, et son cache est à jour presque immédiatement. Avec `Cache`,
il redemande l'objet quand une durée de vie expire, et avec `Get` il interroge l'API
server à chaque fois.

La seconde composante domine. Connaître la nouvelle valeur ne déclenche rien : le kubelet
ne réécrit le volume que lorsqu'il resynchronise le Pod, ce qu'il fait périodiquement
selon le réglage `syncFrequency`, une minute par défaut. Son code ajoute à chaque tour un
délai aléatoire qui peut atteindre la moitié de cette période. Deux synchronisations d'un
même Pod sont donc séparées de 60 à 90 secondes, et l'attente dépend de l'instant où la
modification tombe dans cet intervalle. Sur le laboratoire, les mesures faites au moins
trois secondes après le démarrage du Pod ont donné de 16 à 77 secondes. La minute est donc
un ordre de grandeur et pas une borne. La documentation ne promet d'ailleurs pas de délai
précis : elle dit seulement que l'attente peut aller jusqu'à la période de synchronisation
plus le délai de propagation du cache. À l'inverse, toute modification du Pod lui-même provoque une synchronisation immédiate : ajouter une
annotation au Pod juste après avoir modifié le ConfigMap rafraîchit le volume dans la
seconde.

Reste `subPath`. Un montage `subPath` attache dans le conteneur le fichier que le chemin
désignait à la création du conteneur, c'est-à-dire l'inode du fichier d'origine dans
l'ancien dossier horodaté. Le changement de cible de `..data` ne le concerne pas. Après
la mise à jour, l'expérience montre que ce fichier garde son numéro d'inode et que son
compteur de liens tombe à zéro : il a été supprimé du disque avec son dossier, et seul le
montage le maintient en vie, figé sur `v1`.

## Vérifie-le toi-même

Crée un ConfigMap et un Pod qui le monte deux fois : en dossier dans `/etc/config`, et la
seule clé `mode` par `subPath` dans `/etc/app/mode`.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create configmap app-config --from-literal=mode=v1
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: lecteur
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    volumeMounts:
    - name: config
      mountPath: /etc/config
    - name: config
      mountPath: /etc/app/mode
      subPath: mode
  volumes:
  - name: config
    configMap:
      name: app-config
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/lecteur --timeout=60s
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-literal=mode=v1` : crée la clé `mode` avec la valeur `v1`.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.

Relève le nœud du Pod, puis lis les deux réglages du kubelet de ce nœud.

```bash
NODE=$(kubectl -n demo-cfg get pod lecteur -o jsonpath='{.spec.nodeName}')
kubectl get --raw /api/v1/nodes/$NODE/proxy/configz | tr ',' '\n' | grep -E 'syncFrequency|configMapAndSecretChangeDetectionStrategy'
```

- `-o jsonpath='{.spec.nodeName}'` : n'affiche que le nom du nœud qui exécute le Pod.
- `--raw /api/v1/nodes/$NODE/proxy/configz` : envoie une requête brute à l'API server, qui
  la relaie au kubelet du nœud ; `configz` rend la configuration en vigueur du kubelet.
- `tr ',' '\n'` : coupe la réponse JSON, écrite sur une seule ligne, à chaque virgule.
- `grep -E` : active les expressions régulières étendues, pour chercher deux réglages à la
  fois.

```console
"syncFrequency":"1m0s"
"configMapAndSecretChangeDetectionStrategy":"Watch"
```

Regarde le contenu du dossier monté, fichiers cachés compris.

```bash
kubectl -n demo-cfg exec lecteur -- ls -la /etc/config
```

- `exec lecteur --` : exécute dans le conteneur du Pod la commande qui suit les deux tirets.
- `-la` : format long, avec les entrées dont le nom commence par un point.

```console
total 12
drwxrwxrwx    3 root     root          4096 Nov 27 21:52 .
drwxr-xr-x    1 root     root          4096 Nov 27 21:52 ..
drwxr-xr-x    2 root     root          4096 Nov 27 21:52 ..2026_11_27_21_52_02.2941651347
lrwxrwxrwx    1 root     root            32 Nov 27 21:52 ..data -> ..2026_11_27_21_52_02.2941651347
lrwxrwxrwx    1 root     root            11 Nov 27 21:52 mode -> ..data/mode
```

Ce dossier n'a rien de magique : c'est un dossier du nœud, que le kubelet tient à jour.
Tu le retrouves sur le nœud, sous le dossier du Pod.

```bash
POD_UID=$(kubectl -n demo-cfg get pod lecteur -o jsonpath='{.metadata.uid}')
docker exec $NODE ls -la /var/lib/kubelet/pods/$POD_UID/volumes/kubernetes.io~configmap/config
```

- `-o jsonpath='{.metadata.uid}'` : n'affiche que l'identifiant unique du Pod, qui nomme
  son dossier sur le nœud.
- `docker exec $NODE` : avec kind, chaque nœud est un conteneur Docker ; cette commande
  exécute la suite dans le nœud.

```console
total 12
drwxrwxrwx 3 root root 4096 Nov 27 21:52 .
drwxr-xr-x 3 root root 4096 Nov 27 21:52 ..
drwxr-xr-x 2 root root 4096 Nov 27 21:52 ..2026_11_27_21_52_02.2941651347
lrwxrwxrwx 1 root root   32 Nov 27 21:52 ..data -> ..2026_11_27_21_52_02.2941651347
lrwxrwxrwx 1 root root   11 Nov 27 21:52 mode -> ..data/mode
```

Compare maintenant les deux montages. Demande pour chacun le numéro d'inode du fichier
final et son nombre de liens.

```bash
kubectl -n demo-cfg exec lecteur -- stat -L -c '%n inode=%i liens=%h' /etc/config/mode /etc/app/mode
```

- `-L` : suit les liens symboliques, pour décrire le fichier final et non le lien.
- `-c '%n inode=%i liens=%h'` : choisit le format, avec le chemin `%n`, le numéro d'inode
  `%i` et le nombre de liens `%h`.

```console
/etc/config/mode inode=43026338 liens=1
/etc/app/mode inode=43026338 liens=1
```

Les deux chemins mènent au même inode, donc au même fichier. Laisse le Pod s'installer
deux minutes, modifie le ConfigMap, et chronomètre l'arrivée de la nouvelle valeur.
Prédis d'abord ce que seront les deux inodes après la mise à jour.

```bash
sleep 120
kubectl -n demo-cfg patch configmap app-config --type merge -p '{"data":{"mode":"v2"}}'
time kubectl -n demo-cfg exec lecteur -- sh -c 'until grep -q v2 /etc/config/mode; do sleep 1; done'
```

- `--type merge` : le correctif est un fragment JSON fusionné dans l'objet existant.
- `-p '{...}'` : le correctif lui-même, la nouvelle valeur de la clé `mode`.
- `time` : mesure la durée de la commande qui suit.
- `sh -c '...'` : lance un shell dans le conteneur pour y exécuter la boucle.
- `grep -q` : cherche sans rien afficher ; la boucle `until` recommence chaque seconde
  tant que le fichier ne contient pas `v2`.

```console
configmap/app-config patched

real	0m27,112s
user	0m0,042s
sys	0m0,024s
```

Vingt-sept secondes cette fois. Cinq autres passages, avec la même attente, ont donné
16, 24, 25, 49 et 68 secondes : le chiffre change à chaque essai. L'attente de deux minutes
sert à tomber à un moment quelconque entre deux synchronisations. Sans elle, le résultat
dépend de l'instant exact de la modification. Lancée dans la seconde qui suit le passage
du Pod à `Ready`, elle a été visible en moins d'une seconde lors de cinq essais. Lancée
trois ou dix secondes plus tard, elle a demandé 77 et 71 secondes. Relance les deux
commandes d'observation.

```bash
kubectl -n demo-cfg exec lecteur -- ls -la /etc/config
kubectl -n demo-cfg exec lecteur -- stat -L -c '%n inode=%i liens=%h' /etc/config/mode /etc/app/mode
```

```console
total 12
drwxrwxrwx    3 root     root          4096 Nov 27 21:54 .
drwxr-xr-x    1 root     root          4096 Nov 27 21:52 ..
drwxr-xr-x    2 root     root          4096 Nov 27 21:54 ..2026_11_27_21_54_30.873246069
lrwxrwxrwx    1 root     root            31 Nov 27 21:54 ..data -> ..2026_11_27_21_54_30.873246069
lrwxrwxrwx    1 root     root            11 Nov 27 21:52 mode -> ..data/mode
/etc/config/mode inode=42998075 liens=1
/etc/app/mode inode=43026338 liens=0
```

Le dossier horodaté est nouveau, `..data` date de 21:54, et le lien `mode` date toujours
de 21:52. Le fichier vu par le dossier a un nouvel inode. Celui du montage `subPath` a
gardé l'ancien, avec zéro lien : il lit encore `v1`.

Dernière observation, le renommage lui-même. Dans un premier terminal, lance pendant
vingt secondes un observateur d'événements du noyau sur le fichier et sur le dossier.

```bash
timeout 20 kubectl -n demo-cfg exec lecteur -- inotifyd - /etc/config/mode /etc/config
```

- `timeout 20` : arrête la commande au bout de vingt secondes.
- `inotifyd - FICHIER DOSSIER` : affiche sur la sortie standard, à cause du tiret, chaque
  événement que le noyau signale sur ces chemins.

Dans un second terminal, modifie le ConfigMap et ajoute aussitôt une annotation au Pod
pour forcer sa synchronisation.

```bash
kubectl -n demo-cfg patch configmap app-config --type merge -p '{"data":{"mode":"v3"}}'
kubectl -n demo-cfg annotate pod lecteur kubebank/coup-de-pouce=1
```

Le premier terminal affiche aussitôt la séquence. Les lignes d'ouverture et de lecture
ont été retirées ici pour ne garder que les changements.

```console
n	/etc/config	..2026_11_27_21_54_33.4081242546
e	/etc/config	..2026_11_27_21_54_33.4081242546
n	/etc/config	..data_tmp
m	/etc/config	..data_tmp
y	/etc/config	..data
e	/etc/config/mode
D	/etc/config/mode
x	/etc/config/mode
d	/etc/config	..2026_11_27_21_54_30.873246069
```

La lettre `n` signale une création, `e` un changement de métadonnées, `m` et `y` un
déplacement hors du dossier puis dans le dossier, `D` et `d` une suppression. Tu lis donc l'algorithme dans
l'ordre : nouveau dossier, lien `..data_tmp`, renommage en `..data`, suppression de l'ancien dossier. Sur le
fichier `mode` lui-même, l'observateur n'a jamais reçu l'événement `c`, qui signale une
modification. Il a reçu `D` puis `x` : le fichier qu'il surveillait a été supprimé, et il
ne surveille plus rien. Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Quand le ConfigMap change, le kubelet réécrit le fichier. » Deux erreurs. Il ne le fait
pas quand le ConfigMap change mais à la synchronisation suivante du Pod, jusqu'à une
minute et demie après. Et il ne réécrit pas le fichier : il en crée un autre, dans un autre
dossier, et bascule un lien. La différence compte pour tout programme qui surveille son
fichier de configuration, parce que le fichier ouvert ou surveillé n'est jamais modifié.
Il disparaît.

## Relances probables

- **Peut-on forcer une propagation immédiate ?** Oui, en modifiant le Pod, par exemple
  une annotation : la documentation le mentionne et l'expérience le confirme. Réduire
  `syncFrequency` est possible aussi, mais c'est un réglage du kubelet entier, donc de
  tous les Pods du nœud, et pas d'une application.
- **Les Secrets et la downward API suivent-ils le même mécanisme ?** Oui. Les volumes
  `secret`, `downwardAPI` et `projected` utilisent le même écrivain atomique et les mêmes
  liens `..data`, voir [[cfg-volumes-projetes]] et [[cfg-downward-api]].
- **Comment une application doit-elle surveiller son fichier ?** En surveillant le
  dossier ou le lien `..data`, pas le fichier, ou plus simplement en relisant le fichier
  à intervalles réguliers. Elle doit aussi rouvrir le fichier à chaque lecture : un
  descripteur gardé ouvert reste sur l'ancien contenu.
- **Comment éviter le piège de `subPath` ?** En montant le dossier entier ailleurs, ou en
  passant par un rollout à chaque changement. Les autres pannes sont dans
  [[cfg-limites-pannes]].

## Ce qui distingue une réponse senior

Une réponse senior traite la propagation comme une cohérence à terme, sans garantie de
délai. Elle en tire une règle de conception : une application ne doit jamais dépendre du
fait que tous ses Pods voient la nouvelle configuration au même instant. Pendant une
minute ou plus, une partie de la flotte lit l'ancienne valeur et l'autre la nouvelle,
chaque Pod étant synchronisé à son rythme.

Elle sait aussi que l'atomicité s'arrête au renommage. Les fichiers d'un même volume
changent ensemble, mais un programme qui lit deux fichiers l'un après l'autre peut lire le
premier avant la bascule et le second après. La documentation le signale pour une clé et
son certificat projetés dans deux fichiers, et recommande dans ce cas un fichier unique.

Elle connaît le coût côté control plane. Avec la stratégie `Watch`, chaque kubelet tient
un watch par ConfigMap et par Secret monté, ce qui pèse sur l'API server des très gros
clusters. C'est une des raisons d'être des objets immutables, dont le kubelet cesse la
surveillance, comme l'explique [[cfg-immutable]].

Elle choisit enfin entre mise à jour en place et rollout. La mise à jour en place est
rapide et sans redémarrage, mais elle atteint tous les Pods en une minute et demie, sans
sonde pour l'arrêter et sans révision vers laquelle revenir. Pour un changement risqué,
un nouveau ConfigMap et un rollout, décrits dans [[cfg-rollout-configmap]], rendent
l'erreur progressive et réversible. Elle vérifie pour finir ce qu'elle affirme : la page
pratique « Configure a Pod to Use a ConfigMap » décrit encore un cache à durée de vie,
alors que la référence de configuration du kubelet donne `Watch` par défaut, ce que
`configz` confirme sur le cluster.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically — ConfigMaps, section « Mounted ConfigMaps are updated automatically » : le kubelet vérifie la fraîcheur du ConfigMap à chaque synchronisation périodique, la propagation se fait par défaut par watch, le délai total peut atteindre la période de synchronisation plus le délai du cache, et un montage `subPath` ne reçoit pas les mises à jour.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : `syncFrequency` vaut une minute par défaut, et `configMapAndSecretChangeDetectionStrategy` accepte `Get`, `Cache` ou `Watch`, ce dernier étant la valeur par défaut.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/#mounted-configmaps-are-updated-automatically — Configure a Pod to Use a ConfigMap, section « Mounted ConfigMaps are updated automatically » : modifier une annotation du Pod déclenche un rafraîchissement immédiat ; la page décrit par ailleurs un cache à durée de vie.
- #link https://kubernetes.io/docs/tasks/inject-data-application/downward-api-volume-expose-pod-information/#store-pod-fields — Expose Pod Information to Containers Through Files, section « Store Pod fields » : les fichiers sont des liens vers `..data`, lui-même un lien vers un dossier temporaire, mis à jour de façon atomique par `rename(2)`.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/kubelet/pod_workers.go — Kubernetes, `pod_workers.go` : après une synchronisation réussie, le Pod est remis en file pour la période de resynchronisation allongée d'un délai aléatoire, de facteur 0,5 au plus (`workerResyncIntervalJitterFactor`), soit 60 à 90 secondes avec le réglage par défaut.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/volume/util/atomic_writer.go — Kubernetes, `atomic_writer.go` : l'algorithme de l'écrivain atomique en douze étapes, dont le dossier horodaté, le lien `..data_tmp` renommé en `..data`, et le conseil de surveiller `..data` avec inotify.
- #link https://man7.org/linux/man-pages/man2/rename.2.html — rename(2) : si la destination existe, elle est remplacée de façon atomique, sans instant où un autre processus la trouverait absente.
- #link https://man7.org/linux/man-pages/man7/inotify.7.html — inotify(7) : les événements du noyau sur un fichier ou un dossier surveillé, dont la suppression du fichier surveillé.
- #link https://kubernetes.io/docs/concepts/storage/projected-volumes/#podcertificate — Projected Volumes, section « podCertificate projected volumes » : l'écriture atomique par liens symboliques garantit qu'un fichier est lu en entier, ancien ou nouveau, mais deux fichiers lus séparément peuvent venir de deux versions.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#using-secrets-as-files-from-a-pod — Secrets, section « Using Secrets as files from a Pod » : le même mécanisme et les mêmes stratégies de détection pour les Secrets montés.
