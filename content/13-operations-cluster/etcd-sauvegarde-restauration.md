---
id: ops-etcd-sauvegarde-restauration
titre: "Comment sauvegardes-tu etcd, et comment le restaures-tu ?"
niveau: 2
tags: [etcd, sauvegarde, restauration]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà restauré etcd, pas seulement lancé une sauvegarde. La
réponse qui l'inquiète est « on fait un `etcdctl snapshot save` toutes les nuits » sans
rien dire de la restauration : l'arrêt des API servers, le nouveau dossier de données, et
ce que le cluster perd.

## Réponse en 30 secondes

On sauvegarde etcd avec `etcdctl snapshot save`, qui demande à un membre vivant une copie
cohérente de sa base, authentifiée par un certificat client de l'autorité d'etcd. On range
ce fichier chiffré hors du cluster, parce qu'il contient tous les Secrets. Pour restaurer,
on arrête tous les API servers, on recrée un dossier de données neuf à partir du fichier
avec `etcdutl snapshot restore`, on fait pointer etcd dessus, puis on relance etcd et les
API servers. Tout ce qui a été écrit après le snapshot disparaît. Les conteneurs qui
tournent sur les nœuds, eux, ne reviennent pas en arrière : les contrôleurs devront
réconcilier l'état restauré avec la réalité.

## Comprendre

Sur un laboratoire jetable, un ConfigMap `avant` est créé, puis le snapshot est pris, puis
un ConfigMap `apres` est créé. Après la restauration, `kubectl get configmaps` ne montre
plus que `avant`. C'est tout le contrat d'une restauration : le cluster revient à l'instant
du snapshot, et tout ce qui est venu ensuite est perdu.

```diagram
type: sequence
caption: La restauration ramène l'API à l'instant du snapshot ; l'objet créé ensuite disparaît.
actors: [toi, kube-apiserver, etcd, disque du nœud]
steps:
  - toi -> kube-apiserver: crée le ConfigMap avant
  - toi => etcd: etcdctl snapshot save
  - etcd --> disque du nœud: snapshot.db
  - toi -> kube-apiserver: crée le ConfigMap apres
  - == restauration ==
  - toi -> disque du nœud: etcdutl snapshot restore
  - toi -> kube-apiserver: arrêt, avec etcd
  - toi -> disque du nœud: échange des dossiers member
  - toi -> kube-apiserver: redémarrage, avec etcd
  - kube-apiserver --> toi: avant seulement
```

Deux outils se partagent le travail. `etcdctl` est un client réseau : il parle à un membre
en marche, donc il sert à la sauvegarde. `etcdutl` travaille directement sur des fichiers,
sans serveur : il vérifie un snapshot et fabrique un dossier de données à partir de lui.
La documentation de Kubernetes marque comme dépréciées les commandes `snapshot status` et
`snapshot restore` d'`etcdctl` au profit d'`etcdutl`.

La sauvegarde exige une identité. etcd n'accepte que les clients munis d'un certificat
signé par sa propre autorité, rangée dans `/etc/kubernetes/pki/etcd`. Le snapshot est une
copie de toute la base, Secrets compris, donc il se chiffre et se range ailleurs que sur
le nœud qu'il sert à reconstruire.

La restauration suit un ordre imposé. Les API servers doivent être arrêtés, parce qu'un
API server qui continue d'écrire pendant l'échange produirait un état qui n'est ni
l'ancien ni le snapshot. `etcdutl snapshot restore` ne remplace pas une base : il crée un
dossier neuf, avec une nouvelle identité de cluster etcd. Il reste à faire pointer etcd
sur ce dossier, soit en changeant le chemin `hostPath` du volume `etcd-data` dans le
manifeste, soit, comme ici, en échangeant les sous-dossiers `member` pendant qu'etcd est
arrêté.

Sur un nœud kubeadm, etcd et l'API server sont des static Pods : le kubelet les lance à
partir des fichiers de `/etc/kubernetes/manifests`, sans passer par l'API. Déplacer un
manifeste hors de ce dossier arrête le Pod, le remettre le relance. `kubectl` ne peut pas
les arrêter, puisque l'API est justement ce qu'on arrête. Le mécanisme est détaillé dans
[[ops-static-pods-apiserver]].

Après le redémarrage, le controller manager et le scheduler affichent un redémarrage
chacun. Ils ont perdu leur verrou d'élection pendant la coupure et se sont relancés. La
documentation recommande de toute façon de les redémarrer, avec le kubelet, pour qu'ils
ne gardent pas en mémoire un état plus récent que la base restaurée.

## Vérifie-le toi-même

Cette expérience arrête etcd et l'API server. Joue-la sur un laboratoire que tu peux
casser et recréer avec `sh lab/down.sh && sh lab/up.sh`, jamais sur un cluster partagé.
Commence par l'objet qui doit survivre.

```bash
kubectl create namespace demo-ops
kubectl -n demo-ops create configmap avant --from-literal=moment=avant-le-snapshot
```

- `-n demo-ops` : le namespace visé.
- `--from-literal=moment=avant-le-snapshot` : crée une clé `moment` avec cette valeur.

Prends le snapshot depuis le Pod etcd, qui a accès aux certificats et au dossier
`/var/lib/etcd` du nœud.

```bash
kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/healthcheck-client.crt --key=/etc/kubernetes/pki/etcd/healthcheck-client.key snapshot save /var/lib/etcd/snapshot.db
```

- `exec etcd-kubebank-control-plane --` : lance la commande qui suit dans le Pod etcd.
- `--cacert` : l'autorité qui a signé le certificat du serveur etcd.
- `--cert` et `--key` : le certificat client et sa clé, signés par l'autorité d'etcd.
- `snapshot save` : écrit une copie cohérente de la base dans le fichier indiqué.

```console
{"level":"info","ts":"2026-11-27T22:27:30.438335Z","caller":"snapshot/v3_snapshot.go:111","msg":"fetched snapshot","endpoint":"127.0.0.1:2379","size":"1.1 MB","took":"13.756876ms","etcd-version":"3.7.0"}
Snapshot saved at /var/lib/etcd/snapshot.db
```

La sortie est raccourcie : seules la ligne qui donne la taille du snapshot et la
confirmation sont gardées. Vérifie le fichier avec `etcdutl`.

```bash
kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdutl snapshot status /var/lib/etcd/snapshot.db -w table
```

- `snapshot status` : lit le fichier sans serveur et en affiche le résumé.
- `-w table` : présente le résultat sous forme de tableau.

```console
┌─────────┬──────────┬────────────┬────────────┬─────────┐
│  HASH   │ REVISION │ TOTAL KEYS │ TOTAL SIZE │ VERSION │
├─────────┼──────────┼────────────┼────────────┼─────────┤
│ de276cf │      501 │        361 │     1.1 MB │   3.7.0 │
└─────────┴──────────┴────────────┴────────────┴─────────┘
```

Crée maintenant l'objet qui doit disparaître.

```bash
kubectl -n demo-ops create configmap apres --from-literal=moment=apres-le-snapshot
```

Fabrique le dossier restauré à côté du dossier en service. etcd tourne encore, ce n'est
pas un problème, puisque rien n'est écrasé.

```bash
kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdutl snapshot restore /var/lib/etcd/snapshot.db --data-dir /var/lib/etcd/restauration
```

- `snapshot restore` : crée un dossier de données etcd à partir du snapshot.
- `--data-dir /var/lib/etcd/restauration` : le dossier neuf à créer.

```console
2026-11-27T22:27:35Z	info	snapshot/v3_snapshot.go:334	restored snapshot	{"path": "/var/lib/etcd/snapshot.db", "wal-dir": "/var/lib/etcd/restauration/member/wal", "data-dir": "/var/lib/etcd/restauration", "snap-dir": "/var/lib/etcd/restauration/member/snap", "initial-memory-map-size": 10737418240}
```

Arrête l'API server et etcd en sortant leurs manifestes du dossier surveillé, puis attends
qu'ils aient disparu. Le kubelet relit ce dossier toutes les vingt secondes.

```bash
docker exec kubebank-control-plane mv /etc/kubernetes/manifests/kube-apiserver.yaml /etc/kubernetes/manifests/etcd.yaml /root/
docker exec kubebank-control-plane crictl ps --name 'etcd|kube-apiserver'
```

- `mv … /root/` : déplace les deux manifestes hors de `/etc/kubernetes/manifests`.
- `crictl ps` : liste les conteneurs en marche, vus par containerd.
- `--name 'etcd|kube-apiserver'` : ne garde que les conteneurs dont le nom correspond.

```console
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID              POD                 NAMESPACE
```

La liste est vide : les deux composants sont arrêtés. Échange les dossiers, en gardant
l'ancien de côté.

```bash
docker exec kubebank-control-plane sh -c 'mv /var/lib/etcd/member /root/member.ancien && mv /var/lib/etcd/restauration/member /var/lib/etcd/member && rmdir /var/lib/etcd/restauration && ls /var/lib/etcd'
```

- `sh -c '…'` : lance la suite de commandes dans un shell du nœud.
- `&&` : n'exécute la commande suivante que si la précédente a réussi.

```console
member
snapshot.db
```

Remets les manifestes en place, attends une minute, puis prédis la liste des ConfigMaps.

```bash
docker exec kubebank-control-plane mv /root/etcd.yaml /root/kube-apiserver.yaml /etc/kubernetes/manifests/
kubectl -n demo-ops get configmaps
kubectl -n kube-system get pods
```

```console
NAME               DATA   AGE
avant              1      109s
kube-root-ca.crt   1      109s
NAME                                             READY   STATUS    RESTARTS      AGE
etcd-kubebank-control-plane                      1/1     Running   0             2m14s
kube-apiserver-kubebank-control-plane            1/1     Running   0             2m13s
kube-controller-manager-kubebank-control-plane   1/1     Running   1 (93s ago)   2m14s
kube-scheduler-kubebank-control-plane            1/1     Running   1 (89s ago)   2m13s
```

`apres` a disparu, `avant` est revenu tel quel. La liste des Pods est raccourcie au
control plane : le controller manager et le scheduler ont redémarré une fois, faute
d'avoir pu renouveler leur verrou pendant la coupure. Pour revenir à un laboratoire
propre, recrée-le avec `sh lab/down.sh && sh lab/up.sh`.

## Idée reçue

« Un snapshot etcd sauvegarde mes applications. » Il sauvegarde les objets de l'API : les
Deployments, les Secrets, les PersistentVolumeClaims. Il ne contient aucun octet des
volumes. Restaurer etcd sans restaurer les disques recrée des réclamations de volume qui
pointent vers des données absentes ou plus récentes que les objets.

## Relances probables

- **Pourquoi ne pas simplement copier le dossier `/var/lib/etcd` ?** Parce qu'un membre en
  marche modifie ce dossier pendant la copie, qui serait incohérente. La documentation
  n'admet la copie du fichier `member/snap/db` que depuis un dossier qu'aucun processus
  etcd n'utilise.
- **Et avec trois membres etcd ?** On restaure le même snapshot sur chaque membre, avec un
  dossier neuf et la liste des membres du nouveau cluster, et tous les API servers restent
  arrêtés jusqu'au bout. Le cas d'une majorité perdue est traité dans
  [[ops-etcd-perte-quorum]].
- **Que risquent les contrôleurs après une restauration ?** Leurs caches locaux ont vu des
  révisions plus récentes que le snapshot, et peuvent ne pas se rafraîchir. La
  documentation d'etcd recommande, pour Kubernetes, de restaurer avec `--bump-revision`,
  qui fait sauter le compteur de révisions en avant, et `--mark-compacted`, qui coupe les
  watches et force les caches à se reconstruire. L'expérience ci-dessus s'en passe ; une
  production ne devrait pas.
- **À quelle fréquence sauvegarder ?** Autant que la perte de données que l'équipe accepte.
  Ce choix, le RPO, se raisonne avec le reste du plan dans [[ops-reprise-apres-sinistre]].

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#backing-up-an-etcd-cluster — Operating etcd clusters for Kubernetes, section « Backing up an etcd cluster » : `etcdctl snapshot save` avec certificats, le chiffrement du snapshot, la copie de `member/snap/db` réservée à un dossier inutilisé.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#restoring-an-etcd-cluster — même page, section « Restoring an etcd cluster » : arrêter tous les API servers, restaurer avec `etcdutl`, changer le `hostPath` du volume `etcd-data`, redémarrer les autres composants.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#understanding-etcdctl-and-etcdutl — même page, section « Understanding etcdctl and etcdutl » : le client réseau et l'outil qui travaille sur les fichiers.
- #link https://etcd.io/docs/v3.7/op-guide/recovery/ — etcd v3.7, Disaster recovery : `etcdutl snapshot restore` crée un nouveau dossier de données et une nouvelle identité de cluster.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/ — Create static Pods : le kubelet lance et arrête les Pods selon les fichiers du dossier surveillé.
