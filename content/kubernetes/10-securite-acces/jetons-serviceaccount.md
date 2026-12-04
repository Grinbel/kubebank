---
id: acc-jetons-serviceaccount
titre: "Que contient le jeton d'un ServiceAccount, et que veulent dire « lié » et « projeté » ?"
niveau: 3
tags: [serviceaccount, jeton, jwt, tokenrequest]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tes connaissances ne datent pas d'avant Kubernetes 1.24, quand chaque
ServiceAccount recevait un Secret contenant un jeton éternel. Il attend les quatre
propriétés d'un jeton moderne : signé, limité dans le temps, destiné à une audience, lié à
un objet. La réponse qui l'inquiète va chercher le jeton dans un Secret.

## Réponse en 30 secondes

Un jeton de ServiceAccount est un JWT signé par l'API server avec une clé privée dédiée.
Il est émis à la demande par l'API TokenRequest, jamais stocké. Il porte une expiration,
une audience qui dit à quel service il est destiné, et il est lié à un objet, en général
le Pod : une fois ce Pod supprimé, l'API server refuse le jeton. « Projeté » décrit son
arrivée dans le conteneur : le kubelet demande le jeton, l'écrit dans un volume de type
`projected` et le renouvelle avant son expiration. Les Secrets de jetons sans expiration
ne sont plus créés automatiquement depuis la version 1.24. On peut encore en créer un à
la main, mais c'est déconseillé.

## Comprendre

Dans le laboratoire, le Pod `client` contient deux jetons du même ServiceAccount
`acc-app`. Le premier, monté d'office, a pour audience l'adresse du cluster et ouvre
l'API server. Le second, demandé dans le manifeste, a pour audience `acc-coffre` et une
durée de dix minutes : l'API server lui répond 401. Les deux nomment le même compte et
sont signés par la même clé. Ce qui les sépare est écrit dans le jeton.

Un JWT (JSON Web Token) est un texte en trois parties séparées par des points : un
en-tête, une charge utile et une signature. Les deux premières sont du JSON encodé en
base64, lisible par quiconque détient le jeton. La charge utile contient des
revendications, les « claims » :

| Revendication | Rôle | Valeur relevée |
|---|---|---|
| `iss` | l'émetteur, celui qui a signé | `https://kubernetes.default.svc.cluster.local` |
| `sub` | l'identité | `system:serviceaccount:demo-acc-jeton:acc-app` |
| `aud` | les destinataires autorisés à l'accepter | l'adresse du cluster, ou `acc-coffre` |
| `exp` | l'instant après lequel il est refusé | `iat` plus la durée accordée |
| `kubernetes.io` | l'objet auquel il est lié | le Pod `client` et son UID |

```diagram
type: sequence
caption: Le jeton est fabriqué à la demande pour un Pod et une audience. Le service qui le reçoit le fait vérifier par l'API server.
actors: [kubelet, kube-apiserver, conteneur, coffre]
steps:
  - kubelet -> kube-apiserver: TokenRequest (audience, durée, Pod)
  - kube-apiserver --> kubelet: JWT signé avec sa clé privée
  - kubelet -> conteneur: écrit le fichier, puis le renouvelle
  - conteneur => coffre: présente le jeton d'audience acc-coffre
  - coffre -> kube-apiserver: TokenReview, audiences acc-coffre
  - kube-apiserver --> coffre: authentifié, compte et Pod lié
```

L'audience sert à cloisonner. Un service qui reçoit un jeton pourrait le rejouer ailleurs
au nom du Pod. Avec une audience, ce n'est plus possible : l'API server n'accepte que les
jetons dont `aud` contient sa propre audience, et un service bien écrit refuse ceux qui ne
portent pas la sienne. Le jeton `acc-coffre` volé au coffre ne permet donc pas d'appeler
l'API.

La liaison sert à révoquer. Le jeton monté dans un Pod porte le nom et l'UID de ce Pod.
Quand le jeton lui est présenté, l'API server vérifie que cet objet existe encore avec le
même UID. Supprimer le Pod invalide donc ses jetons. Il n'existe aucun moyen de révoquer
un jeton isolé : l'autre levier, plus brutal, est de supprimer puis de recréer le
ServiceAccount, ce qui change son UID et invalide tous ses jetons.

Pour la durée, la documentation annonce une heure par défaut, et le kubelet renouvelle le
fichier dès que le jeton a dépassé 80 % de sa durée de vie ou 24 heures. Une application
doit donc relire le fichier régulièrement, pas le garder en mémoire. Le laboratoire
montre un détail que peu de candidats connaissent. Le volume demande 3607 secondes, mais
le jeton monté d'office expire un an plus tard, et porte un champ `warnafter` placé à une
heure. L'option `--service-account-extend-token-expiration` de l'API server, active par
défaut, prolonge ces jetons pour ne pas casser les applications qui ne relisent jamais
leur fichier. Un jeton d'office qui fuit reste donc utilisable tant que son Pod existe.

Reste l'ancien mécanisme. Avant la version 1.24, chaque ServiceAccount recevait un Secret
de type `kubernetes.io/service-account-token`, avec un jeton sans expiration ni audience.
Ce Secret n'est plus créé. Ceux qui avaient été créés automatiquement sont marqués
invalides après un an sans usage, puis supprimés par le control plane s'ils restent
inutilisés une année de plus ; ces deux délais sont les valeurs par défaut. Tu peux
encore créer ce Secret toi-même, et le control plane le remplit : la porte existe, mais
la documentation recommande de ne pas la prendre.

## Vérifie-le toi-même

Crée un namespace et un ServiceAccount, puis cherche le Secret qu'un cluster d'avant la
version 1.24 aurait créé.

```bash
kubectl create namespace demo-acc-jeton
kubectl -n demo-acc-jeton create serviceaccount acc-app
kubectl -n demo-acc-jeton get secrets
```

- `-n demo-acc-jeton` : le namespace visé.

```console
namespace/demo-acc-jeton created
serviceaccount/acc-app created
No resources found in demo-acc-jeton namespace.
```

Définis une fonction qui décode la charge utile d'un JWT lu sur son entrée standard.

```bash
decode() { jq -R 'split(".")[1] | gsub("-";"+") | gsub("_";"/") | @base64d | fromjson'; }
```

- `jq -R` : lit l'entrée comme du texte brut et non comme du JSON.
- `split(".")[1]` : garde la deuxième partie du jeton, la charge utile.
- `gsub(...)` : ramène l'alphabet base64 des URL à l'alphabet base64 ordinaire.
- `@base64d | fromjson` : décode le base64, puis lit le résultat comme du JSON.

Demande un jeton de dix minutes et décode-le.

```bash
kubectl -n demo-acc-jeton create token acc-app --duration=10m | decode
```

- `create token` : appelle l'API TokenRequest pour ce ServiceAccount.
- `--duration=10m` : la durée de vie demandée.

```console
{
  "aud": [
    "https://kubernetes.default.svc.cluster.local"
  ],
  "exp": 1795815452,
  "iat": 1795814852,
  "iss": "https://kubernetes.default.svc.cluster.local",
  "jti": "8d0a0b37-42c7-4eb1-b7fd-e62125510108",
  "kubernetes.io": {
    "namespace": "demo-acc-jeton",
    "serviceaccount": {
      "name": "acc-app",
      "uid": "911cec77-f5e4-4319-b308-9aeeda486c10"
    }
  },
  "nbf": 1795814852,
  "sub": "system:serviceaccount:demo-acc-jeton:acc-app"
}
```

L'écart entre `exp` et `iat` vaut 600 secondes. Ce jeton n'est lié à aucun Pod. Lance
maintenant un Pod qui demande, en plus du jeton d'office, un jeton pour l'audience
`acc-coffre`.

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: client
  namespace: demo-acc-jeton
spec:
  serviceAccountName: acc-app
  containers:
    - name: agnhost
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      args: ["pause"]
      volumeMounts:
        - name: jeton-coffre
          mountPath: /var/run/secrets/coffre
  volumes:
    - name: jeton-coffre
      projected:
        sources:
          - serviceAccountToken:
              path: token
              audience: acc-coffre
              expirationSeconds: 600
EOF
kubectl -n demo-acc-jeton wait --for=condition=Ready pod/client --timeout=60s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `--timeout=60s` : abandonne l'attente après soixante secondes.

```console
pod/client created
pod/client condition met
```

Décode le jeton monté d'office. Prédis ce qui s'ajoute dans `kubernetes.io`, et calcule
l'écart entre `exp` et `iat`.

```bash
kubectl -n demo-acc-jeton exec client -- cat /var/run/secrets/kubernetes.io/serviceaccount/token | decode
```

```console
{
  "aud": [
    "https://kubernetes.default.svc.cluster.local"
  ],
  "exp": 1827350852,
  "iat": 1795814852,
  "iss": "https://kubernetes.default.svc.cluster.local",
  "jti": "64672237-8c0a-493d-9c11-d69dabf92d31",
  "kubernetes.io": {
    "namespace": "demo-acc-jeton",
    "node": {
      "name": "kubebank-worker2",
      "uid": "840622d8-603a-45eb-b06b-c43897a590ac"
    },
    "pod": {
      "name": "client",
      "uid": "0c5a8286-2f23-4a4c-98c0-fb69a1f741be"
    },
    "serviceaccount": {
      "name": "acc-app",
      "uid": "911cec77-f5e4-4319-b308-9aeeda486c10"
    },
    "warnafter": 1795818459
  },
  "nbf": 1795814852,
  "sub": "system:serviceaccount:demo-acc-jeton:acc-app"
}
```

Le jeton nomme son Pod et son nœud. L'écart entre `exp` et `iat` vaut 31 536 000
secondes, un an, et `warnafter` tombe 3607 secondes après `iat` : c'est la prolongation
décrite plus haut. Regarde le second jeton, puis présente chacun à l'API server.

```bash
kubectl -n demo-acc-jeton exec client -- cat /var/run/secrets/coffre/token | decode | jq -c '{aud, duree: (.exp - .iat)}'
kubectl -n demo-acc-jeton exec client -- sh -c 'curl -s -o /dev/null -w "%{http_code}\n" --cacert /var/run/secrets/kubernetes.io/serviceaccount/ca.crt -H "Authorization: Bearer $(cat /var/run/secrets/coffre/token)" https://kubernetes.default.svc/api'
kubectl -n demo-acc-jeton exec client -- sh -c 'curl -s -o /dev/null -w "%{http_code}\n" --cacert /var/run/secrets/kubernetes.io/serviceaccount/ca.crt -H "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api'
```

- `jq -c '{aud, duree: (.exp - .iat)}'` : n'affiche, sur une ligne, que l'audience et la
  durée de vie calculée.
- `sh -c '...'` : fait exécuter la ligne par un shell dans le conteneur, pour que
  `$(cat ...)` y lise le jeton.
- `-s` : curl n'affiche pas sa barre de progression.
- `-o /dev/null` : curl jette le corps de la réponse.
- `-w "%{http_code}\n"` : curl affiche à la place le code HTTP reçu.
- `--cacert` : le certificat d'autorité avec lequel curl vérifie celui de l'API server.
- `-H` : ajoute l'en-tête HTTP qui porte le jeton.

```console
{"aud":["acc-coffre"],"duree":600}
401
200
```

Le jeton destiné au coffre est refusé par l'API server, alors que sa signature est
valide. Joue maintenant le rôle d'un service qui reçoit un jeton et veut le vérifier : il
le soumet à l'API TokenReview.

```bash
JETON=$(kubectl -n demo-acc-jeton exec client -- cat /var/run/secrets/kubernetes.io/serviceaccount/token)
kubectl create -o json -f - <<EOF | jq .status
apiVersion: authentication.k8s.io/v1
kind: TokenReview
spec:
  token: $JETON
EOF
```

- `-o json` : affiche l'objet renvoyé par l'API en JSON ; `jq .status` n'en garde que le
  verdict.

```console
{
  "audiences": [
    "https://kubernetes.default.svc.cluster.local"
  ],
  "authenticated": true,
  "user": {
    "extra": {
      "authentication.kubernetes.io/credential-id": [
        "JTI=64672237-8c0a-493d-9c11-d69dabf92d31"
      ],
      "authentication.kubernetes.io/node-name": [
        "kubebank-worker2"
      ],
      "authentication.kubernetes.io/node-uid": [
        "840622d8-603a-45eb-b06b-c43897a590ac"
      ],
      "authentication.kubernetes.io/pod-name": [
        "client"
      ],
      "authentication.kubernetes.io/pod-uid": [
        "0c5a8286-2f23-4a4c-98c0-fb69a1f741be"
      ]
    },
    "groups": [
      "system:serviceaccounts",
      "system:serviceaccounts:demo-acc-jeton",
      "system:authenticated"
    ],
    "uid": "911cec77-f5e4-4319-b308-9aeeda486c10",
    "username": "system:serviceaccount:demo-acc-jeton:acc-app"
  }
}
```

Supprime le Pod, attends quinze secondes, puis soumets le même jeton, qui n'expire que
dans un an.

```bash
kubectl -n demo-acc-jeton delete pod client --now
sleep 15
kubectl create -o json -f - <<EOF | jq .status
apiVersion: authentication.k8s.io/v1
kind: TokenReview
spec:
  token: $JETON
EOF
```

- `--now` : supprime sans attendre le délai d'arrêt gracieux.

```console
pod "client" deleted from demo-acc-jeton namespace
{
  "error": "[invalid bearer token, service account token has been invalidated]",
  "user": {}
}
```

Le jeton est invalidé parce que son Pod n'existe plus. La documentation annonce une
invalidation immédiate. Dans le laboratoire, le jeton a encore été accepté pendant une
dizaine de secondes après la disparition du Pod, d'où l'attente de quinze secondes. Crée
enfin, à la main, un Secret de jeton à l'ancienne, et décode ce que le control plane y
dépose.

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: acc-app-eternel
  namespace: demo-acc-jeton
  annotations:
    kubernetes.io/service-account.name: acc-app
type: kubernetes.io/service-account-token
EOF
kubectl -n demo-acc-jeton get secret acc-app-eternel -o jsonpath='{.data.token}' | base64 -d | decode
```

- `-o jsonpath='{.data.token}'` : n'affiche que le champ `token` du Secret.
- `base64 -d` : décode la valeur, que l'API renvoie encodée en base64.

```console
secret/acc-app-eternel created
{
  "iss": "kubernetes/serviceaccount",
  "kubernetes.io/serviceaccount/namespace": "demo-acc-jeton",
  "kubernetes.io/serviceaccount/secret.name": "acc-app-eternel",
  "kubernetes.io/serviceaccount/service-account.name": "acc-app",
  "kubernetes.io/serviceaccount/service-account.uid": "911cec77-f5e4-4319-b308-9aeeda486c10",
  "sub": "system:serviceaccount:demo-acc-jeton:acc-app"
}
```

Ni `exp` ni `aud` : ce jeton vaut tant que le Secret existe, et quiconque lit les Secrets
du namespace devient ce compte. Supprime le namespace.

```bash
kubectl delete namespace demo-acc-jeton
```

```console
namespace "demo-acc-jeton" deleted
```

## Idée reçue

« Le jeton d'un ServiceAccount est stocké dans un Secret du namespace. » C'était vrai
jusqu'à la version 1.23. Aujourd'hui `kubectl get secrets` ne montre rien dans un
namespace neuf, et le champ `secrets` du ServiceAccount est vide. Le jeton n'existe que
dans le fichier que le kubelet écrit dans le Pod, et l'API server ne le conserve pas : il
vérifie la signature à chaque requête. Un script qui lit ce Secret pour récupérer un
jeton échoue sur tout cluster récent, et doit passer à `kubectl create token`.

## Relances probables

- **Comment une CI extérieure au cluster obtient-elle un jeton ?** Avec `kubectl create
  token` et une durée courte, ou mieux, en échangeant sa propre identité contre un accès
  par une fédération OIDC, sujet de [[acc-oidc-identite-workload]]. Le Secret de jeton
  permanent est la solution à éviter.
- **Comment révoquer un jeton volé ?** On ne révoque pas un jeton isolé. On supprime
  l'objet auquel il est lié, le Pod le plus souvent, ou le ServiceAccount lui-même. Les
  droits du compte se retirent par RBAC, décrit dans [[acc-rbac-objets]].
- **Avec quelle clé le jeton est-il signé ?** Avec la clé privée que désigne l'option
  `--service-account-signing-key-file` de l'API server, `sa.key` sur un cluster kubeadm.
  La clé publique `sa.pub` sert à vérifier. Ces fichiers sont décrits dans
  [[acc-pki-certificats]].
- **Un service peut-il vérifier le jeton sans appeler l'API server ?** Oui, avec les clés
  publiques que l'API server publie. Il vérifie alors la signature, l'audience et
  l'expiration, mais il ne saura pas que le Pod a été supprimé.

## Ce qui distingue une réponse senior

Une réponse senior relie chaque propriété à une attaque. L'audience arrête le rejeu d'un
jeton par le service qui l'a reçu. La liaison au Pod ramène la durée utile d'un jeton volé
à la durée de vie du Pod. Pour le jeton d'office, l'expiration ne protège que si la
prolongation d'un an est désactivée, ce qui se prépare en surveillant la métrique
`serviceaccount_stale_tokens_total` avant de passer `--service-account-extend-token-expiration` à `false`. Elle sait enfin
chercher les restes de l'ancien monde : les Secrets de type
`kubernetes.io/service-account-token` encore présents, et l'étiquette
`kubernetes.io/legacy-token-last-used` qui dit quand chacun a servi pour la dernière fois.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#bound-service-account-tokens — Managing Service Accounts, section « Bound service account tokens » : les objets auxquels un jeton peut être lié, et le refus d'un jeton dont l'objet n'existe plus.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#bound-service-account-token-volume — Managing Service Accounts, section « Bound service account token volume mechanism » : le volume projeté à trois sources, la durée d'une heure par défaut, et la suppression du Pod pour invalider un jeton, faute de mécanisme de révocation.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#delete-short-lived — Managing Service Accounts, section « Delete/invalidate a short-lived ServiceAccount token » : aucun jeton ne se révoque isolément, et recréer le ServiceAccount change son UID, ce qui invalide tous ses jetons.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#serviceaccount-token-volume-projection — Configure Service Accounts for Pods, section « ServiceAccount token volume projection » : l'audience et la durée demandées dans le Pod, le schéma de la charge utile, et le renouvellement à 80 % de la durée de vie ou après 24 heures.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--service-account-extend-token-expiration`, active par défaut, qui prolonge jusqu'à un an les jetons injectés par l'admission.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : la métrique `serviceaccount_stale_tokens_total` de l'API server, qui compte les jetons projetés utilisés après leur expiration nominale.
- #link https://kubernetes.io/docs/concepts/security/service-accounts/#authenticating-credentials — Service Accounts, section « Authenticating service account credentials » : les contrôles faits sur un jeton, et la différence entre TokenReview et une validation hors ligne.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#auto-generated-legacy-serviceaccount-token-clean-up — Managing Service Accounts, section « Auto-generated legacy ServiceAccount token clean up » : plus de Secret généré depuis la version 1.24, et le marquage puis la purge des anciens jetons inutilisés depuis un an.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#manually-create-a-long-lived-api-token-for-a-serviceaccount — Configure Service Accounts for Pods, section « Manually create a long-lived API token for a ServiceAccount » : le Secret créé à la main, rempli par le control plane, et la recommandation d'utiliser TokenRequest à la place.
- #link https://kubernetes.io/docs/reference/kubernetes-api/definitions/token-review-v1-authentication/ — TokenReview : l'API qui vérifie un jeton et renvoie l'identité correspondante, avec le champ `audiences`.
