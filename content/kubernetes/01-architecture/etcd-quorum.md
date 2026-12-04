---
id: arch-etcd-quorum
titre: "Que contient etcd, pourquoi lui faut-il un nombre impair de membres, et qu'est-ce que le quorum ?"
niveau: 3
tags: [etcd, quorum, haute-disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste trois choses en une question : si tu sais que tout l'état du cluster tient
dans etcd, si tu sais calculer une tolérance aux pannes, et si tu sais ce que fait le
cluster quand la majorité est perdue. La réponse qui l'inquiète est « deux membres, ça fait
de la redondance ».

## Réponse en 30 secondes

etcd est la base clé-valeur du control plane. Il contient tout l'état du cluster : chaque
objet de l'API, Secrets compris, y est une clé, et l'API server est le seul à y lire et à
y écrire. Perdre etcd sans sauvegarde, c'est perdre le cluster. Pour rester disponible,
etcd tourne en plusieurs membres qui se répliquent avec l'algorithme Raft. Une écriture
n'est validée que lorsqu'une majorité de membres l'a enregistrée. Cette majorité s'appelle
le quorum : deux membres sur trois, trois sur cinq. On choisit un nombre impair parce
qu'un membre ajouté pour arriver à un nombre pair n'apporte aucune tolérance de plus.
Trois membres supportent une panne, quatre aussi, avec une machine de plus qui peut
tomber.

## Comprendre

Dans le laboratoire, tu crées un Secret `api`, l'objet de l'API fait pour porter un mot de
passe, un jeton ou une clé, puis tu le cherches directement dans etcd. Tu le trouves sous la clé
`/registry/secrets/demo-arch-etcd/api`. La forme de cette clé dit comment l'API server
range les objets : un préfixe `/registry`, le type de ressource, le namespace, le nom. Tous
les objets du cluster suivent ce rangement, et l'état du cluster n'existe nulle part
ailleurs. Les autres composants du control plane ne gardent rien : ils reconstruisent ce
qu'ils savent en relisant l'API.

La valeur de la clé est l'objet sérialisé au format protobuf, un encodage binaire. Le mot
de passe s'y lit en clair, parce que par défaut l'API server n'applique aucun chiffrement
avant d'écrire dans etcd. Un accès en lecture à etcd, ou à l'une de ses sauvegardes, vaut
donc un accès à tous les Secrets du cluster. etcd attribue aussi à chaque modification un
numéro de révision croissant, et c'est ce numéro que l'API te montre dans le champ
`metadata.resourceVersion` de l'objet.

Une base qui porte tout ne peut pas reposer sur une seule machine. etcd tourne donc en
plusieurs **membres**, qui tiennent chacun une copie complète des données. Ils se
coordonnent avec Raft, un algorithme de consensus : un membre élu, le leader, reçoit les
écritures et les propose aux autres, appelés followers. Une écriture est validée quand une majorité des
membres l'a inscrite dans son journal. Cette majorité s'appelle le quorum, et vaut la
moitié du nombre de membres, arrondie à l'entier inférieur, plus un.

```diagram
type: blocks
caption: Avec trois membres, le quorum est de deux. Le leader valide l'écriture dès qu'un follower l'a inscrite, même si le troisième membre ne répond pas.
nodes:
  - {id: api, label: kube-apiserver, sub: "seul client d'etcd", at: [1, 2]}
  - {id: m1, label: "etcd, membre 1", sub: "leader", at: [2, 2], style: accent}
  - {id: m2, label: "etcd, membre 2", sub: "follower : a inscrit l'écriture", at: [3, 1], style: store}
  - {id: m3, label: "etcd, membre 3", sub: "follower : en panne", at: [3, 3], style: muted}
edges:
  - api <-> m1: écrit, validé
  - m1 <-> m2: réplique, accusé
  - m1 --> m3: sans réponse
```

La règle de la majorité protège la cohérence. Si le réseau coupe le cluster en deux, un
seul des deux côtés peut réunir une majorité, donc un seul côté continue d'accepter des
écritures, et il ne peut pas exister deux versions divergentes de l'état. Le prix est que
le côté minoritaire s'arrête, même s'il est en parfaite santé.

| Membres | Quorum | Pannes tolérées |
|---|---|---|
| 1 | 1 | 0 |
| 2 | 2 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |
| 6 | 4 | 2 |
| 7 | 4 | 3 |

Le tableau, tiré de la documentation d'etcd, explique le nombre impair. Passer de trois à
quatre membres fait monter le quorum de deux à trois, donc le cluster ne tolère toujours
qu'une panne, avec une machine de plus susceptible de tomber. Un nombre pair coûte plus
cher sans rien protéger de plus. En pratique on choisit trois membres, ou cinq quand il
faut survivre à deux pannes. Au-delà, chaque écriture doit être répliquée sur plus de
machines et les performances baissent : la documentation déconseille de dépasser sept.

Quand le quorum est perdu, etcd ne valide plus rien. L'expérience ci-dessous le montre avec
trois membres dont deux sont figés. Les écritures échouent, et les lectures par l'API
échouent aussi, parce que l'API server demande par défaut des lectures garanties à jour,
qui passent elles aussi par la majorité. Les données du membre survivant sont intactes, et
le cluster repart seul dès qu'une majorité est de retour. Si elle ne revient jamais, il
reste la restauration depuis une sauvegarde.

## Vérifie-le toi-même

Commence sur le cluster de laboratoire, qui n'a qu'un membre etcd. La fonction ci-dessous
évite de répéter les certificats à chaque commande.

```bash
etcd() { kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key "$@"; }
kubectl create namespace demo-arch-etcd
kubectl -n demo-arch-etcd create secret generic api --from-literal=motdepasse=azerty123
```

- `-n kube-system exec etcd-kubebank-control-plane --` : exécute la suite dans le Pod etcd
  du laboratoire.
- `--cacert`, `--cert`, `--key` : l'autorité de certification et le certificat client que
  `etcdctl` présente à etcd, qui refuse toute connexion non authentifiée.
- `"$@"` : transmet à `etcdctl` les arguments donnés à la fonction.
- `--from-literal=motdepasse=azerty123` : une clé `motdepasse` et sa valeur, dans le Secret.

Prédis sous quelle forme le mot de passe apparaît dans etcd, puis lis la clé.

```bash
etcd get /registry/secrets/demo-arch-etcd --prefix --keys-only
etcd get /registry/secrets/demo-arch-etcd/api -w fields
kubectl -n demo-arch-etcd get secret api -o jsonpath='{.metadata.resourceVersion}{"\n"}'
```

- `--prefix` : renvoie toutes les clés qui commencent par le chemin donné.
- `--keys-only` : affiche les clés sans leurs valeurs.
- `-w fields` : affiche chaque champ de la réponse sur une ligne, la valeur avec ses octets
  non imprimables échappés.
- `-o jsonpath='...'` : n'affiche que la version de ressource vue par l'API.

```console
/registry/secrets/demo-arch-etcd/api

"Revision" : 27493
"Key" : "/registry/secrets/demo-arch-etcd/api"
"CreateRevision" : 27493
"ModRevision" : 27493
"Version" : 1
"Value" : "k8s\x00\n\f\n\x02v1\x12\x06Secret\x12\xdb\x01\n\xb7\x01\n\x03api\x12\x00\x1a\x0edemo-arch-etcd\"\x00*$c140b4e1-ba6b-4bcd-a6ba-58bf6b159a052\x008\x00B\b\b\xf0\xee\xa7\xd8\x06\x10\x00\x8a\x01g\n\x0ekubectl-create\x12\x06Update\x1a\x02v1\"\b\b\xf0\xee\xa7\xd8\x06\x10\x002\bFieldsV1:3\n1{\"f:data\":{\".\":{},\"f:motdepasse\":{}},\"f:type\":{}}B\x00\x12\x17\n\nmotdepasse\x12\tazerty123\x1a\x06Opaque\x1a\x00\"\x00"
27493
```

La valeur est du protobuf, et `azerty123` s'y lit sans décodage. `ModRevision` et
`resourceVersion` portent le même nombre, 27493. La sortie réelle compte six lignes de
plus, retirées ici, dont l'identifiant du membre. Sa ligne `Revision` est la révision
courante de tout etcd : elle dépasse `ModRevision` dès qu'un autre objet du cluster a été
écrit après le Secret. Supprime le namespace, puis passe au quorum.

```bash
kubectl delete namespace demo-arch-etcd
```

Le quorum ne se montre pas avec un seul membre. Crée un cluster jetable de trois nœuds de
control plane, avec son propre fichier kubeconfig pour ne pas toucher au contexte de ton
laboratoire.

```bash
kind create cluster --name kb-arch --image kindest/node:v1.37.0 --kubeconfig kb-arch.kubeconfig --config - <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: control-plane
- role: control-plane
EOF
```

- `--name kb-arch` : le nom du cluster ; ses nœuds s'appellent `kb-arch-control-plane`,
  `kb-arch-control-plane2` et `kb-arch-control-plane3`. kind ajoute un quatrième conteneur,
  `kb-arch-external-load-balancer`, qui répartit les requêtes entre les trois API servers.
- `--image kindest/node:v1.37.0` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig kb-arch.kubeconfig` : écrit les accès dans ce fichier plutôt que dans ton
  kubeconfig habituel.
- `--config -` : lit la description du cluster sur l'entrée standard.

Les deux fonctions suivantes parlent au premier nœud sans intermédiaire : `k1` lance
`kubectl` contre l'API server de ce nœud, `etcd1` lance `etcdctl` dans son conteneur etcd.
Elles restent utilisables quand les deux autres nœuds sont figés.

```bash
k1() { docker exec kb-arch-control-plane kubectl --kubeconfig /etc/kubernetes/admin.conf \
  --server https://127.0.0.1:6443 "$@"; }
etcd1() { docker exec kb-arch-control-plane sh -c 'crictl exec "$(crictl ps --name etcd -q)" etcdctl \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key "$@"' etcd1 "$@"; }
etcd1 endpoint status --cluster -w table
```

- `--kubeconfig /etc/kubernetes/admin.conf` : les accès administrateur présents sur le nœud.
- `--server` : vise l'API server du nœud lui-même plutôt que le répartiteur de charge placé
  devant les trois.
- `sh -c '...'` : lance un shell dans le nœud pour y enchaîner deux commandes `crictl`.
- `crictl ps --name etcd -q` : `--name` filtre sur le nom du conteneur, `-q` n'affiche que
  son identifiant, que `crictl exec` utilise pour y lancer `etcdctl`.
- `endpoint status --cluster` : interroge tous les membres du cluster etcd.
- `-w table` : met la réponse en tableau.

```console
┌─────────────────────────┬──────────────────┬───────────┬───────────┬────────────┬────────┐
│        ENDPOINT         │        ID        │ IS LEADER │ RAFT TERM │ RAFT INDEX │ ERRORS │
├─────────────────────────┼──────────────────┼───────────┼───────────┼────────────┼────────┤
│ https://172.20.0.7:2379 │  c5b87c6cf91dba6 │     false │         2 │        826 │        │
│ https://172.20.0.8:2379 │ 3ad19a78757cfa27 │      true │         2 │        826 │        │
│ https://172.20.0.9:2379 │ 98580223c087548b │     false │         2 │        826 │        │
└─────────────────────────┴──────────────────┴───────────┴───────────┴────────────┴────────┘
```

Le tableau réel compte seize colonnes, dont six sont gardées ici. Trois membres, un
leader, et le même `RAFT INDEX` partout : les trois journaux sont au même point. Fige un
membre et écris.

```bash
k1 create namespace demo-arch-quorum
docker pause kb-arch-control-plane3
k1 -n demo-arch-quorum create configmap une-panne --from-literal=membres=2
```

- `docker pause` : suspend tous les processus du nœud, donc son membre etcd.
- `create configmap` : crée un ConfigMap, un objet qui range des paires clé-valeur de
  configuration ; il sert ici d'écriture témoin.
- `-n demo-arch-quorum` : le namespace de l'expérience.
- `--from-literal=membres=2` : une donnée quelconque, ici le nombre de membres encore actifs.

```console
namespace/demo-arch-quorum created
kb-arch-control-plane3
configmap/une-panne created
```

Deux membres sur trois forment encore une majorité, l'écriture passe. Si le membre figé
était le leader d'etcd, l'écriture peut échouer par `etcdserver: request timed out,
possibly due to previous leader failure`, le temps que les deux autres en élisent un
nouveau : relance-la après quelques secondes. Fige un deuxième
membre, puis prédis le sort d'une écriture et celui d'une lecture.

```bash
docker pause kb-arch-control-plane2
k1 -n demo-arch-quorum create configmap deux-pannes --from-literal=membres=1 --request-timeout=15s
k1 -n demo-arch-quorum get configmaps --request-timeout=15s
etcd1 endpoint status -w table
```

- `--request-timeout=15s` : `kubectl` abandonne après quinze secondes au lieu d'attendre.

```console
kb-arch-control-plane2
error: failed to create configmap: etcdserver: request timed out
Unable to connect to the server: net/http: request canceled (Client.Timeout exceeded while awaiting headers)
┌────────────────┬──────────────────┬───────────┬───────────┬────────────┬───────────────────────┐
│    ENDPOINT    │        ID        │ IS LEADER │ RAFT TERM │ RAFT INDEX │        ERRORS         │
├────────────────┼──────────────────┼───────────┼───────────┼────────────┼───────────────────────┤
│ 127.0.0.1:2379 │ 3ad19a78757cfa27 │     false │         2 │        831 │ etcdserver: no leader │
└────────────────┴──────────────────┴───────────┴───────────┴────────────┴───────────────────────┘
```

L'écriture et la lecture échouent toutes les deux. Le message de la lecture varie d'un
essai à l'autre, par exemple `context deadline exceeded`. Le membre survivant tourne, mais
il a renoncé à son rôle de leader, faute de majorité. Ses données sont pourtant là : demande-lui
une lecture locale, qui ne passe pas par le consensus.

```bash
etcd1 get /registry/configmaps/demo-arch-quorum --prefix --keys-only --consistency=s
```

- `--consistency=s` : lecture « serializable », servie par le membre interrogé à partir de
  ses propres données, sans garantie qu'elles soient les plus récentes.

```console
/registry/configmaps/demo-arch-quorum/kube-root-ca.crt

/registry/configmaps/demo-arch-quorum/une-panne
```

Rends un membre au cluster, attends dix secondes et écris à nouveau.

```bash
docker unpause kb-arch-control-plane2
sleep 10
k1 -n demo-arch-quorum create configmap retour --from-literal=membres=2
k1 -n demo-arch-quorum get configmaps
```

- `docker unpause` : reprend l'exécution des processus du nœud.

```console
kb-arch-control-plane2
configmap/retour created
NAME               DATA   AGE
deux-pannes        1      32s
kube-root-ca.crt   1      33s
retour             1      0s
une-panne          1      32s
```

Le cluster est reparti sans intervention. Regarde la première ligne de la liste : le
ConfigMap `deux-pannes` existe, alors que sa création avait répondu par une erreur, et la
lecture locale précédente ne le montrait pas encore. Le résultat n'est pas garanti : lors
d'un autre essai, une écriture expirée pendant l'élection d'un leader n'a jamais été
créée. La documentation d'etcd le dit ainsi : quand une opération expire, le client ne
peut pas savoir si elle a été appliquée. Supprime le cluster jetable.

```bash
docker unpause kb-arch-control-plane3
kind delete cluster --name kb-arch
rm kb-arch.kubeconfig
```

## Idée reçue

« Avec deux membres etcd, j'ai de la redondance. » Avec deux membres, le quorum est de
deux : la perte de n'importe lequel arrête les écritures. Tu as deux copies des données,
mais deux fois plus de chances de panne qu'avec un seul membre, et aucune tolérance de
plus. La redondance utile commence à trois.

## Relances probables

- **Quorum perdu : les applications s'arrêtent-elles ?** Non. Les Pods tournent et le
  trafic passe, mais plus rien ne peut être modifié ni réparé. C'est le cas décrit dans
  [[arch-panne-control-plane]], en plus grave si les données ne reviennent pas.
- **Une écriture qui répond par un délai dépassé a-t-elle échoué ?** Tu ne peux pas le
  savoir. La documentation d'etcd dit que le client reste dans l'incertitude sur une
  opération qui expire, et l'expérience montre un ConfigMap créé malgré l'erreur. Un
  client sérieux relit l'état avant de rejouer une écriture.
- **Comment sauvegarde-t-on etcd ?** Par un instantané, pris avec `etcdctl snapshot save`
  sur un membre en service. Le fichier contient tout l'état du cluster, Secrets compris,
  donc il se chiffre et se protège comme la base elle-même. La sauvegarde et la
  restauration sont déroulées pas à pas dans [[ops-etcd-sauvegarde-restauration]].
- **Comment éviter que les Secrets soient lisibles dans etcd ?** En configurant le
  chiffrement au repos dans l'API server, qui chiffre alors les objets choisis avant de
  les écrire. Le contrôle d'accès à etcd reste nécessaire : un accès en écriture à etcd
  équivaut à un accès administrateur au cluster. La configuration du chiffrement est
  donnée dans [[sec-chiffrement-secrets]].

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/#etcd — Cluster Architecture, section « etcd » : la base clé-valeur cohérente et hautement disponible qui garde toutes les données du cluster.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/ — Operating etcd clusters for Kubernetes : etcd est un système à leader, à faire tourner avec un nombre impair de membres ; sans leader, le cluster ne peut plus modifier son état ; la section « Backing up an etcd cluster » décrit `etcdctl snapshot save`.
- #link https://etcd.io/docs/v3.7/faq/#why-an-odd-number-of-cluster-members — etcd FAQ, « Why an odd number of cluster members? » : la formule du quorum, (n/2)+1, et la raison du nombre impair.
- #link https://etcd.io/docs/v3.7/faq/#what-is-failure-tolerance — etcd FAQ, « What is failure tolerance? » : le tableau taille, majorité, tolérance, et l'argument de la partition réseau ; la question voisine sur la taille maximale recommande de ne pas dépasser sept membres.
- #link https://etcd.io/docs/v3.7/op-guide/failures/#majority-failure — etcd, Failure modes, section « Majority failure » : sans majorité le cluster n'accepte plus d'écritures, et il repart seul quand une majorité est de retour.
- #link https://etcd.io/docs/v3.7/learning/api_guarantees/#operation-completed — etcd, KV API guarantees, section « Operation completed » : le client peut rester incertain du sort d'une opération qui expire ; la section « Linearizability » de la même page décrit les lectures serializable.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : les options `--etcd-prefix`, dont la valeur par défaut est `/registry`, et `--storage-media-type`, dont la valeur par défaut est le protobuf.
- #link https://kubernetes.io/docs/concepts/configuration/secret/ — Secrets : par défaut les Secrets sont stockés non chiffrés dans etcd.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/ — Encrypting Confidential Data at Rest : la configuration du chiffrement au repos dans l'API server.
- #link https://kubernetes.io/docs/concepts/security/api-server-bypass-risks/#the-etcd-api — Kubernetes API Server Bypass Risks, section « The etcd API » : un accès direct à etcd équivaut à un accès administrateur, et seuls l'API server et l'outil de sauvegarde en ont besoin.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#concurrency-control-and-consistency — API Conventions, section « Concurrency Control and Consistency » : la `resourceVersion` est aujourd'hui adossée à la `mod_revision` d'etcd, sans que les clients doivent s'appuyer sur ce détail.
