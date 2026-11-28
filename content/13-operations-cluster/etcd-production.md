---
id: ops-etcd-production
titre: "Qu'est-ce qu'on surveille et qu'on entretient sur un etcd de production : compaction, défragmentation, quota, latence disque ?"
niveau: 4
tags: [etcd, compaction, defragmentation, quota]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà vu un etcd se remplir, et si tu distingues les trois
gestes qui le contiennent. La réponse qui l'inquiète confond compaction et
défragmentation, ou ignore qu'un quota dépassé fige toutes les écritures du cluster.

## Réponse en 30 secondes

etcd garde l'historique de chaque clé, donc sa base grossit à chaque modification. La
compaction efface les anciennes révisions ; l'API server la demande toutes les cinq
minutes. Elle libère de la place à l'intérieur du fichier, mais le fichier ne rétrécit
pas : c'est la défragmentation qui rend l'espace au disque, membre par membre, en bloquant
ce membre pendant qu'elle tourne. Au-dessus de tout cela, un quota, de 2 Gio par défaut :
s'il est dépassé, etcd lève l'alarme NOSPACE et n'accepte plus que des lectures et des
suppressions. Il faut alors compacter, défragmenter et désarmer l'alarme. Enfin, etcd
écrit chaque requête sur le disque d'une majorité de membres, donc un disque lent fait
perdre le leader.

## Comprendre

Sur un laboratoire jetable, un même ConfigMap d'environ 700 Ko est remplacé soixante
fois. La base etcd passe de 1,6 Mo à 47 Mo, alors qu'un seul objet existe. Une compaction
puis une défragmentation la ramènent à 1,2 Mo. Avec un quota abaissé à 16 Mio, la même
boucle échoue au dix-huitième tour sur `etcdserver: mvcc: database space exceeded`.

```diagram
type: blocks
caption: La compaction libère des pages dans le fichier sans le réduire ; seule la défragmentation rend la place au disque.
nodes:
  - {id: avant, label: base de 47 Mo, sub: "60 versions du ConfigMap", at: [1, 1], style: store}
  - {id: comp, label: après compaction, sub: "47 Mo, pages libres", at: [2, 1], style: store}
  - {id: defrag, label: après défragmentation, sub: "1,2 Mo", at: [3, 1], style: accent}
  - {id: quota, label: quota, sub: "2 Gio par défaut", at: [2, 2], style: muted}
edges:
  - avant -> comp: compaction
  - comp -> defrag: defrag
  - quota -- comp: plafond du fichier
```

etcd est une base **MVCC**, pour MultiVersion Concurrency Control : chaque écriture crée
une nouvelle révision au lieu d'écraser l'ancienne. C'est ce qui permet aux watches de
Kubernetes de reprendre à une révision donnée. Le prix est que soixante remplacements
laissent soixante versions dans la base. La compaction fixe une révision en dessous de
laquelle l'historique est oublié : une lecture plus ancienne échoue ensuite sur `required
revision has been compacted`. Avec kubeadm, etcd ne compacte pas seul ; c'est l'API server
qui le demande, selon son option `--etcd-compaction-interval`, de cinq minutes par défaut.

La compaction ne réduit pas le fichier. etcd stocke ses données dans bbolt, une base qui
garde les pages libérées pour les réutiliser au lieu de les rendre au système de fichiers.
Dans l'expérience, la taille reste de 47 Mo après la compaction. La défragmentation
réécrit la base dans un fichier compact. Elle ne se réplique pas, donc elle se lance sur
chaque membre, et elle bloque les lectures et les écritures du membre traité. On la lance
membre après membre, jamais sur tous à la fois.

Le **quota** protège la stabilité. Il porte sur la taille du fichier, fragmentation
comprise. Une fois dépassé, etcd lève l'alarme NOSPACE pour tout le cluster et n'accepte
plus que les lectures et les suppressions. Pour Kubernetes, cela veut dire plus de
création de Pod, plus de renouvellement de Lease, plus de mise à jour de statut. L'alarme
ne disparaît pas seule, même après avoir libéré de la place : il faut la désarmer. La
documentation d'etcd fixe le quota à 2 Gio par défaut et conseille de ne pas dépasser
8 Gio.

Reste le disque. etcd ne confirme une écriture qu'une fois qu'elle est écrite sur le
disque d'une majorité de membres. Si le leader met plus longtemps à écrire que le délai
d'élection, d'une seconde par défaut, les autres le croient mort et en élisent un autre.
La documentation d'etcd demande un percentile 99 de `wal_fsync_duration_seconds`
inférieur à dix millisecondes, et recommande des SSD.

## Vérifie-le toi-même

Ces expériences modifient etcd et finissent par bloquer toutes les écritures. Joue-les
sur un laboratoire que tu peux casser et recréer avec `sh lab/down.sh && sh lab/up.sh`.
Commence par une fonction qui raccourcit les appels à `etcdctl`.

```bash
ectl() { kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/healthcheck-client.crt --key=/etc/kubernetes/pki/etcd/healthcheck-client.key "$@"; }
kubectl create namespace demo-ops
```

- `-n kube-system` : le namespace du Pod etcd.
- `exec etcd-kubebank-control-plane --` : lance `etcdctl` dans le Pod etcd.
- `--cacert`, `--cert`, `--key` : l'autorité d'etcd, puis le certificat client et sa clé.
- `"$@"` : transmet à `etcdctl` les arguments donnés à la fonction.

Remplace soixante fois le même ConfigMap par un contenu aléatoire.

```bash
for i in $(seq 1 60); do head -c 520000 /dev/urandom | base64 -w0 > blob.txt; kubectl -n demo-ops create configmap gros --from-file=blob=blob.txt --dry-run=client -o yaml > gros.yaml; if [ $i = 1 ]; then kubectl create -f gros.yaml >/dev/null; else kubectl replace -f gros.yaml >/dev/null; fi; done
```

- `head -c 520000 /dev/urandom` : lit 520 000 octets aléatoires.
- `base64 -w0` : les encode en texte, sans retour à la ligne.
- `--from-file=blob=blob.txt` : crée une clé `blob` avec le contenu du fichier.
- `--dry-run=client -o yaml` : écrit le manifeste sans rien envoyer à l'API.
- `-f gros.yaml` : le manifeste à créer, puis à remplacer.

Prédis la taille de la base, puis lis-la avec la révision courante.

```bash
ectl endpoint status -w json | jq '.[0].Status | {revision: .header.revision, dbSize, dbSizeInUse}'
```

- `endpoint status` : l'état du membre interrogé.
- `-w json` : la sortie en JSON.
- `jq '…'` : garde la révision, la taille du fichier et la taille utilisée.

```console
{
  "revision": 928,
  "dbSize": 47394816,
  "dbSizeInUse": 43253760
}
```

Lis une ancienne version, compacte jusqu'à la révision courante, puis relis-la.

```bash
ectl get /registry/configmaps/demo-ops/gros --rev=880 --keys-only
ectl compaction 928
ectl get /registry/configmaps/demo-ops/gros --rev=880 --keys-only
```

- `get /registry/configmaps/demo-ops/gros` : lit la clé où l'API server range ce ConfigMap.
- `--rev=880` : lit la clé telle qu'elle était à la révision 880.
- `--keys-only` : n'affiche que le nom de la clé.
- `compaction 928` : oublie l'historique antérieur à la révision 928.

```console
/registry/configmaps/demo-ops/gros

compacted revision 928
Error: etcdserver: mvcc: required revision has been compacted
command terminated with exit code 1
```

La sortie est raccourcie d'une ligne de journal. Regarde la taille, défragmente, regarde
encore.

```bash
ectl endpoint status -w json | jq '.[0].Status | {revision: .header.revision, dbSize, dbSizeInUse}'
ectl defrag
ectl endpoint status -w json | jq '.[0].Status | {revision: .header.revision, dbSize, dbSizeInUse}'
```

- `defrag` : réécrit la base du membre interrogé dans un fichier compact.

```console
{
  "revision": 942,
  "dbSize": 47394816,
  "dbSizeInUse": 44240896
}
Finished defragmenting etcd member[127.0.0.1:2379]. took 31.835061ms
{
  "revision": 942,
  "dbSize": 1232896,
  "dbSizeInUse": 1224704
}
```

Le fichier n'a pas bougé après la compaction, et la taille utilisée n'a pas encore baissé :
etcd libère les pages en tâche de fond. La défragmentation ramène le fichier à 1,2 Mo.
Abaisse maintenant le quota à 16 Mio dans le manifeste d'etcd, puis attends une minute
que le kubelet relance le Pod.

```bash
docker exec kubebank-control-plane sed -i '/--snapshot-count=10000/a\    - --quota-backend-bytes=16777216' /etc/kubernetes/manifests/etcd.yaml
ectl endpoint status -w json | jq '.[0].Status | {dbSize, quota: .dbSizeQuota}'
```

- `sed -i` : modifie le fichier sur place.
- `'/--snapshot-count=10000/a\…'` : ajoute la ligne de l'option après celle de
  `--snapshot-count`.
- `--quota-backend-bytes=16777216` : un quota de 16 Mio, en octets.

```console
{
  "dbSize": 1417216,
  "quota": 16777216
}
```

Relance la boucle de remplacement jusqu'au premier échec.

```bash
for i in $(seq 1 60); do head -c 520000 /dev/urandom | base64 -w0 > blob.txt; kubectl -n demo-ops create configmap gros --from-file=blob=blob.txt --dry-run=client -o yaml > gros.yaml; kubectl replace -f gros.yaml >/dev/null 2>err.txt || { echo "echec au tour $i"; cat err.txt; break; }; done
ectl alarm list
```

- `2>err.txt` : range le message d'erreur dans un fichier.
- `|| { …; break; }` : en cas d'échec, affiche le tour et l'erreur, puis sort de la boucle.
- `alarm list` : les alarmes levées sur le cluster etcd.

```console
echec au tour 18
Error from server: error when replacing "gros.yaml": etcdserver: mvcc: database space exceeded
memberID:10276657743932975437 alarm:NOSPACE
```

Prédis ce qui marche encore : une lecture, une création ?

```bash
kubectl -n demo-ops get configmaps
kubectl -n demo-ops create configmap petit --from-literal=a=b
```

- `--from-literal=a=b` : crée une clé `a` de valeur `b`.

```console
NAME               DATA   AGE
gros               1      2m28s
kube-root-ca.crt   1      8m29s
error: failed to create configmap: etcdserver: mvcc: database space exceeded
```

Le numéro du tour dépend de la taille de la base au départ : une seconde exécution a
échoué au quatorzième. La lecture passe, la création échoue. Répare dans l'ordre de la documentation d'etcd : compacter
à la révision courante, défragmenter, désarmer.

```bash
ectl endpoint status -w json | jq '.[0].Status.header.revision'
ectl compaction 1066
ectl defrag
ectl alarm disarm
kubectl -n demo-ops create configmap petit --from-literal=a=b
```

- `alarm disarm` : lève les alarmes ; la commande affiche celle qu'elle désarme.

```console
1066
compacted revision 1066
Finished defragmenting etcd member[127.0.0.1:2379]. took 17.2778ms
memberID:10276657743932975437 alarm:NOSPACE
configmap/petit created
```

Les écritures reprennent. Recrée ensuite le laboratoire pour retrouver le quota par défaut.

## Idée reçue

« La compaction libère de la place sur le disque. » Elle libère de la place dans le
fichier, que etcd réutilisera pour ses prochaines écritures. Le fichier garde sa taille,
et le quota se mesure sur cette taille. Un etcd compacté mais jamais défragmenté peut
atteindre son quota avec une base à moitié vide.

## Relances probables

- **Pourquoi ne pas défragmenter les trois membres en même temps ?** Parce que chaque
  membre en défragmentation bloque ses lectures et ses écritures. Sur deux membres à la
  fois, le cluster peut perdre sa majorité pendant l'opération.
- **Quelle métrique surveiller pour anticiper le quota ?**
  `etcd_mvcc_db_total_size_in_bytes`, la taille du fichier, comparée au quota, et `etcd_mvcc_db_total_size_in_use_in_bytes`,
  la part réellement utilisée. Un grand écart dit qu'une défragmentation rendrait de la
  place.
- **Faut-il monter le quota à 8 Gio pour être tranquille ?** Un quota plus haut retarde
  l'alarme mais allonge chaque snapshot, chaque défragmentation et chaque rattrapage d'un
  membre. Une base qui grossit trouve d'abord sa cause : souvent un contrôleur qui réécrit
  un objet en boucle, ou des Events trop nombreux.
- **Que se passe-t-il pour l'élection si le disque ralentit ?** Le leader rate ses
  battements de cœur et un autre membre est élu, avec le même défaut si les disques sont
  identiques. Le rôle du leader et de la majorité dans etcd est expliqué dans
  [[arch-etcd-quorum]].

## Ce qui distingue une réponse senior

Un senior chiffre et ordonne. Il sait que l'API server compacte toutes les cinq minutes,
que le quota par défaut est de 2 Gio et qu'il se mesure fragmentation comprise, et que la
sortie de NOSPACE exige trois gestes dans l'ordre. Il défragmente membre par membre et
il programme cette tâche plutôt que de l'attendre d'une alarme. Il regarde la latence du `fsync` avant d'accuser le réseau, et il sait qu'un disque partagé
avec d'autres charges suffit à faire tomber le leader.

## Sources

- #link https://etcd.io/docs/v3.7/op-guide/maintenance/ — etcd v3.7, Maintenance : la compaction de l'historique, la défragmentation membre par membre qui bloque le membre, le quota, l'alarme NOSPACE qui n'accepte que lectures et suppressions, la séquence compacter, défragmenter, désarmer.
- #link https://etcd.io/docs/v3.7/dev-guide/limit/#storage-size-limit — etcd v3.7, System limits, section « Storage size limit » : quota de 2 Gio par défaut, 8 Gio au plus conseillé.
- #link https://etcd.io/docs/v3.7/faq/#what-does-the-etcd-warning-failed-to-send-out-heartbeat-on-time-mean — etcd v3.7 FAQ : le percentile 99 de `wal_fsync_duration_seconds` doit rester sous 10 ms.
- #link https://etcd.io/docs/v3.7/op-guide/hardware/ — etcd v3.7, Hardware recommendations : sensibilité à la latence d'écriture du disque, recommandation des SSD.
- #link https://etcd.io/docs/v3.7/tuning/ — etcd v3.7, Tuning : battement de cœur de 100 ms et délai d'élection de 1 000 ms par défaut.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--etcd-compaction-interval`, de cinq minutes par défaut.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#cluster-defragmentation — Operating etcd clusters for Kubernetes, section « Cluster defragmentation » : une opération coûteuse, à lancer aussi rarement que possible mais assez pour rester sous le quota.
