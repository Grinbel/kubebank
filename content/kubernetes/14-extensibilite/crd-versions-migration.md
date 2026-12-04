---
id: ext-crd-versions
titre: "Comment fais-tu évoluer la version d'une CRD sans perdre d'objets ?"
niveau: 5
tags: [crd, versions, conversion, migration]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'auteur d'operator, ou de celui qui doit en mettre un à jour sans
incident. Le jury attend trois notions distinctes : version servie, version de stockage,
`storedVersions`. La réponse qui l'inquiète retire l'ancienne version du manifeste dès que
la nouvelle fonctionne, sans s'être demandé dans quelle version les objets existants sont
écrits sur le disque.

## Réponse en 30 secondes

Une CRD peut servir plusieurs versions, mais chaque objet est écrit dans etcd dans une
seule, la version de stockage du moment de son écriture. Pour passer de v1 à v2, j'ajoute
v2 comme version servie, avec un webhook de conversion si les schémas diffèrent. Je bascule
ensuite le stockage sur v2 : les nouveaux objets s'écrivent en v2, les anciens restent en
v1 sur le disque, et `status.storedVersions` vaut `v1, v2`. Je réécris alors tous les
objets, par une StorageVersionMigration quand le cluster sert cette API, ce qui retire v1
de `storedVersions`. Alors seulement je cesse de servir v1, puis je la supprime. L'API
server refuse de retirer une version encore listée dans `storedVersions`. Et tant que deux
versions coexistent, le webhook de conversion est sur le chemin de lecture des objets.

## Comprendre

Sur le laboratoire, une CRD `cibles` existe en v1 : un objet `Cible` y porte un champ
`hostPort`, par exemple `db.interne:5432`. Tu veux une v2 qui sépare `host` et `port`. Un
objet `ancienne` a été créé en v1. Quand tu le relis par le chemin de la v2, l'API server
te rend `host: db.interne` et `port: 5432`, alors que le disque contient toujours
`hostPort`. Une conversion a eu lieu entre etcd et toi.

```diagram
type: blocks
caption: Chaque objet n'est stocké que dans une version. Quand un client demande une autre version, l'API server fait convertir l'objet par le webhook avant de répondre.
nodes:
  - {id: c1, label: client v1, sub: "attend hostPort", at: [1, 1], style: ext}
  - {id: c2, label: client v2, sub: "attend host et port", at: [1, 2], style: ext}
  - {id: api, label: kube-apiserver, sub: "sert v1 et v2", at: [2, 1]}
  - {id: conv, label: webhook de conversion, sub: "traduit v1 et v2", at: [3, 1], style: accent}
  - {id: etcd, label: etcd, sub: "ancienne en v1, nouvelle en v2", at: [2, 2], w: 2, style: store}
edges:
  - c1 -> api
  - c2 -> api
  - api <-> conv: ConversionReview
  - api <-> etcd: version stockée
```

Trois notions portent tout le sujet. Une version est servie quand son drapeau `served`
vaut `true` : les clients peuvent lire et écrire par son chemin. Une seule version porte
`storage: true` : c'est dans celle-là que l'API server écrit. Enfin `status.storedVersions`
est la mémoire de la CRD : la liste de toutes les versions qui ont un jour été version de
stockage, donc dans lesquelles des objets peuvent encore se trouver sur le disque.

Changer la version de stockage ne réécrit rien. Les objets existants restent tels quels,
et seule une écriture les fait passer à la nouvelle version. C'est pour cela qu'une
migration est une étape à part : il faut réécrire chaque objet, même à l'identique. La
StorageVersionMigration le fait pour un type donné, et retire ensuite l'ancienne version de
`storedVersions`. La méthode manuelle reste possible : relire et réécrire tous les objets,
puis corriger soi-même `storedVersions` par la sous-ressource `status` de la CRD.

La conversion est l'autre moitié. Avec la stratégie par défaut, `None`, l'API server ne
change que le champ `apiVersion` : cela suffit quand les schémas sont identiques, et cela
perd des données quand un champ a changé de nom ou de forme. Dans ce cas la CRD déclare la
stratégie `Webhook` : l'API server envoie les objets à un serveur HTTPS, dans un message
`ConversionReview`, et reçoit leur traduction. La conversion doit fonctionner dans les
deux sens, puisqu'un client v1 peut lire un objet écrit en v2, et les conventions d'API de
Kubernetes demandent que l'aller-retour ne perde aucune information.

Ce webhook n'est pas appelé qu'à l'écriture. Il l'est chaque fois que la version demandée
diffère de la version stockée, y compris pour un watch. S'il est arrêté, la lecture d'un
objet ne réussit plus que dans la version où il est stocké : un objet écrit en v1 ne se lit
plus par le chemin de la v2, et un objet écrit en v2 ne se lit plus par celui de la v1. La
migration a donc un second intérêt : une fois tous les objets en v2 et la v1 retirée, plus
aucune conversion n'est nécessaire.

| Étape | Versions de la CRD | `storedVersions` | Sur le disque |
|---|---|---|---|
| Départ | v1 servie et stockée | `v1` | tout en v1 |
| Ajouter v2 et la conversion | v1 stockée, v2 servie | `v1` | tout en v1 |
| Basculer le stockage | v1 servie, v2 stockée | `v1, v2` | anciens en v1, nouveaux en v2 |
| Migrer les objets | inchangé | `v2` | tout en v2 |
| Retirer v1 | v2 seule | `v2` | tout en v2 |

Avant la dernière étape, la documentation recommande un palier : passer v1 à
`served: false`, vérifier qu'aucun client n'échoue, et seulement ensuite la supprimer. Le
drapeau `deprecated: true` permet aussi, plus tôt, d'envoyer un avertissement à chaque
client qui utilise encore v1.

## Vérifie-le toi-même

Le serveur de conversion d'agnhost ne connaît qu'un cas, celui de la documentation : le
groupe `stable.example.com`, avec `hostPort` en v1 et `host` et `port` en v2. La CRD de
l'expérience reprend donc ce groupe. Fais l'expérience sur un laboratoire à toi, pas sur
un cluster partagé : la CRD, sa conversion et la migration ont une portée cluster. Les
commandes qui lisent etcd nomment le Pod `etcd-kubebank-control-plane`, celui du
laboratoire du livre. Crée la CRD en v1, avec un premier objet ; la première commande
signale une erreur sans conséquence si le namespace `demo-ext` existe déjà.

```bash
kubectl create namespace demo-ext
kubectl apply -f - <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: cibles.stable.example.com
spec:
  group: stable.example.com
  scope: Namespaced
  names:
    plural: cibles
    singular: cible
    kind: Cible
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            hostPort:
              type: string
EOF
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: stable.example.com/v1
kind: Cible
metadata:
  name: ancienne
hostPort: "db.interne:5432"
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-n demo-ext` : le namespace des objets.

Déploie le serveur de conversion, avec un certificat au nom de son Service.

```bash
kubectl create namespace demo-ext-wh
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout tls.key -out tls.crt \
  -subj "/CN=ext-conversion.demo-ext-wh.svc" \
  -addext "subjectAltName=DNS:ext-conversion.demo-ext-wh.svc"
kubectl -n demo-ext-wh create secret tls ext-conversion-tls --cert=tls.crt --key=tls.key
kubectl apply -n demo-ext-wh -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ext-conversion
spec:
  replicas: 1
  selector:
    matchLabels:
      app: ext-conversion
  template:
    metadata:
      labels:
        app: ext-conversion
    spec:
      containers:
        - name: webhook
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args:
            - crd-conversion-webhook
            - --tls-cert-file=/tls/tls.crt
            - --tls-private-key-file=/tls/tls.key
            - --port=8443
          volumeMounts:
            - name: tls
              mountPath: /tls
              readOnly: true
      volumes:
        - name: tls
          secret:
            secretName: ext-conversion-tls
---
apiVersion: v1
kind: Service
metadata:
  name: ext-conversion
spec:
  selector:
    app: ext-conversion
  ports:
    - port: 443
      targetPort: 8443
EOF
kubectl -n demo-ext-wh rollout status deployment/ext-conversion
```

- `-x509`, `-newkey rsa:2048`, `-nodes`, `-days 30` : un certificat autosigné, avec une
  clé RSA neuve non chiffrée, valable trente jours.
- `-keyout`, `-out` : les fichiers de la clé et du certificat.
- `-subj`, `-addext` : le nom DNS du Service, comme sujet et comme `subjectAltName`.
- `--cert`, `--key` : les fichiers rangés dans le Secret TLS.

Ajoute la v2 et la conversion à la CRD. Le stockage reste en v1 pour l'instant.

```bash
CA=$(base64 -w0 tls.crt)
kubectl apply -f - <<EOF
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: cibles.stable.example.com
spec:
  group: stable.example.com
  scope: Namespaced
  names:
    plural: cibles
    singular: cible
    kind: Cible
  conversion:
    strategy: Webhook
    webhook:
      conversionReviewVersions: ["v1"]
      clientConfig:
        service:
          namespace: demo-ext-wh
          name: ext-conversion
          path: /crdconvert
          port: 443
        caBundle: ${CA}
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            hostPort:
              type: string
    - name: v2
      served: true
      storage: false
      schema:
        openAPIV3Schema:
          type: object
          properties:
            host:
              type: string
            port:
              type: string
EOF
```

- `-w0` : `base64` écrit le certificat encodé sur une seule ligne, pour le champ `caBundle`.

Relis le même objet par les deux versions, puis regarde ce que contient etcd. La variable
`ETCD` abrège l'appel à `etcdctl` dans le Pod etcd du laboratoire.

```bash
kubectl -n demo-ext get cibles.v1.stable.example.com ancienne \
  -o jsonpath='{.apiVersion}{"  hostPort="}{.hostPort}{"\n"}'
kubectl -n demo-ext get cibles.v2.stable.example.com ancienne \
  -o jsonpath='{.apiVersion}{"  host="}{.host}{"  port="}{.port}{"\n"}'
ETCD="kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl \
  --cacert /etc/kubernetes/pki/etcd/ca.crt --cert /etc/kubernetes/pki/etcd/server.crt \
  --key /etc/kubernetes/pki/etcd/server.key"
$ETCD get /registry/stable.example.com/cibles/demo-ext --prefix --print-value-only | cut -c1-72
```

- `cibles.v2.stable.example.com` : la forme ressource, version, groupe, qui impose à
  `kubectl` la version à demander.
- `-o jsonpath='...'` : affiche la version reçue et les champs propres à cette version.
- `--cacert`, `--cert`, `--key` : l'autorité et le certificat client présentés à etcd.
- `--prefix` : toutes les clés qui commencent par ce chemin.
- `--print-value-only` : affiche le contenu des clés sans leur nom.
- `-c1-72` : `cut` ne garde que les 72 premiers caractères de chaque ligne.

```console
stable.example.com/v1  hostPort=db.interne:5432
stable.example.com/v2  host=db.interne  port=5432
{"apiVersion":"stable.example.com/v1","hostPort":"db.interne:5432","kind
```

Le disque contient la v1, et le webhook a produit la v2 à la demande. Bascule maintenant
le stockage sur v2 et crée un second objet. Prédis `storedVersions` et le contenu d'etcd.

```bash
kubectl patch crd cibles.stable.example.com --type=json \
  -p '[{"op":"replace","path":"/spec/versions/0/storage","value":false},{"op":"replace","path":"/spec/versions/1/storage","value":true}]'
kubectl get crd cibles.stable.example.com -o jsonpath='{.status.storedVersions}{"\n"}'
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: stable.example.com/v2
kind: Cible
metadata:
  name: nouvelle
host: cache.interne
port: "6379"
EOF
$ETCD get /registry/stable.example.com/cibles/demo-ext --prefix --print-value-only | cut -c1-72
```

- `--type=json` : envoie un JSON patch ; les deux opérations échangent le drapeau `storage`
  entre la première et la seconde version de la liste.
- `-p '...'` : le contenu du patch.

```console
customresourcedefinition.apiextensions.k8s.io/cibles.stable.example.com patched
["v1","v2"]
cible.stable.example.com/nouvelle created
{"apiVersion":"stable.example.com/v1","hostPort":"db.interne:5432","kind

{"apiVersion":"stable.example.com/v2","host":"cache.interne","kind":"Cib
```

L'objet `ancienne` n'a pas bougé : il est toujours en v1 sur le disque. Essaie de retirer
la v1 de la CRD dès maintenant.

```bash
kubectl patch crd cibles.stable.example.com --type=json -p '[{"op":"remove","path":"/spec/versions/0"}]'
```

```console
The CustomResourceDefinition "cibles.stable.example.com" is invalid: status.storedVersions[0]: Invalid value: "v1": missing from spec.versions; v1 was previously a storage version, and must remain in spec.versions until a storage migration ensures no data remains persisted in v1 and removes v1 from status.storedVersions
```

L'API server protège les objets encore écrits en v1. Arrête maintenant le serveur de
conversion, puis lis `nouvelle` en v2, et `ancienne` en v2 puis en v1. Prédis laquelle des
trois lectures échoue.

```bash
kubectl -n demo-ext-wh scale deployment ext-conversion --replicas=0
kubectl -n demo-ext-wh wait --for=delete pod -l app=ext-conversion --timeout=60s
kubectl -n demo-ext get cibles.v2.stable.example.com nouvelle -o jsonpath='{.host}{"\n"}'
kubectl -n demo-ext get cibles.v2.stable.example.com ancienne -o jsonpath='{.host}{"\n"}'
kubectl -n demo-ext get cibles.v1.stable.example.com ancienne -o jsonpath='{.hostPort}{"\n"}'
kubectl -n demo-ext-wh scale deployment ext-conversion --replicas=1
kubectl -n demo-ext-wh rollout status deployment/ext-conversion
```

- `--replicas=0` puis `--replicas=1` : arrête, puis relance le serveur de conversion.
- `--for=delete`, `-l app=ext-conversion`, `--timeout=60s` : attend, une minute au plus,
  la disparition des Pods qui portent ce label.

```console
deployment.apps/ext-conversion scaled
pod/ext-conversion-6bc87cd7c4-7l8xs condition met
cache.interne
Error from server (InternalError): Internal error occurred: StorageError: corrupt object, Code: 7, Key: /stable.example.com/cibles/demo-ext/ancienne, ResourceVersion: 0, AdditionalErrorMsg: object not decodable revision=512: conversion webhook for stable.example.com/v1, Kind=Cible failed: Post "https://ext-conversion.demo-ext-wh.svc:443/crdconvert?timeout=30s": dial tcp 10.96.105.95:443: connect: no route to host
db.interne:5432
deployment.apps/ext-conversion scaled
```

`nouvelle`, stockée en v2, se lit en v2 sans conversion. `ancienne`, stockée en v1, se lit
encore en v1 mais plus en v2 : sans le webhook, l'API server ne sait pas la traduire et la
qualifie de `corrupt object`. La fin du message dépend du moment : on a relevé aussi
`connection refused` à la place de `no route to host` pour la même panne. Une liste, elle,
peut encore répondre pendant la panne : sur le laboratoire, la liste des `cibles`, demandée en v1 comme en v2, affichait toujours les
deux objets. C'est une observation, relevée trois fois sans écriture intermédiaire : ne
compte pas dessus en production. Le serveur relancé, vérifie que l'API de migration est
servie, puis migre les objets et relis l'état.

```bash
kubectl api-resources --api-group=storagemigration.k8s.io
kubectl apply -f - <<'EOF'
apiVersion: storagemigration.k8s.io/v1
kind: StorageVersionMigration
metadata:
  name: ext-cibles-vers-v2
spec:
  resource:
    group: stable.example.com
    resource: cibles
EOF
kubectl wait --for=condition=Succeeded storageversionmigration/ext-cibles-vers-v2 --timeout=90s
$ETCD get /registry/stable.example.com/cibles/demo-ext --prefix --print-value-only | cut -c1-72
kubectl get crd cibles.stable.example.com -o jsonpath='{.status.storedVersions}{"\n"}'
```

- `--api-group=storagemigration.k8s.io` : ne liste que les types de ce groupe d'API.
- `--for=condition=Succeeded` : attend que la migration annonce sa réussite.
- `--timeout=90s` : abandonne l'attente après 90 secondes.

```console
NAME                       SHORTNAMES   APIVERSION                   NAMESPACED   KIND
storageversionmigrations                storagemigration.k8s.io/v1   false        StorageVersionMigration
storageversionmigration.storagemigration.k8s.io/ext-cibles-vers-v2 created
storageversionmigration.storagemigration.k8s.io/ext-cibles-vers-v2 condition met
{"apiVersion":"stable.example.com/v2","host":"db.interne","kind":"Cible"

{"apiVersion":"stable.example.com/v2","host":"cache.interne","kind":"Cib
["v2"]
```

Le laboratoire, en v1.37.0, sert l'API `storagemigration.k8s.io/v1` sans aucun réglage. Sur
un autre cluster, si la première commande ne liste rien, emploie la méthode manuelle
décrite plus haut. Les deux objets sont en v2 sur le disque, et `storedVersions` ne
contient plus que `v2`. Le retrait de la v1, refusé tout à l'heure, passe.

```bash
kubectl patch crd cibles.stable.example.com --type=json -p '[{"op":"remove","path":"/spec/versions/0"}]'
kubectl -n demo-ext get cibles.v1.stable.example.com
kubectl -n demo-ext get cibles -o custom-columns=NAME:.metadata.name,VERSION:.apiVersion,HOST:.host,PORT:.port
```

- `-o custom-columns=...` : affiche le nom, la version et les deux champs de la v2.

```console
customresourcedefinition.apiextensions.k8s.io/cibles.stable.example.com patched
Error from server (NotFound): Unable to list "stable.example.com/v1, Resource=cibles": the server could not find the requested resource (get cibles.stable.example.com)
NAME       VERSION                 HOST            PORT
ancienne   stable.example.com/v2   db.interne      5432
nouvelle   stable.example.com/v2   cache.interne   6379
```

Aucun objet n'a été perdu, et la conversion n'est plus sollicitée. Supprime l'ensemble.

```bash
kubectl delete storageversionmigration ext-cibles-vers-v2
kubectl delete crd cibles.stable.example.com
kubectl delete namespace demo-ext-wh
rm tls.key tls.crt
```

La dernière ligne efface la clé et le certificat créés dans ton dossier courant.

## Idée reçue

« Passer `storage: true` sur la v2 migre les objets. » Ce drapeau ne décide que des
écritures à venir. L'expérience le montre : après la bascule, l'objet `ancienne` est
toujours en v1 dans etcd, et `storedVersions` vaut `v1, v2`. Supprimer la v1 à ce stade
laisserait des objets que plus personne ne sait décoder, et c'est pourquoi l'API server
refuse l'opération tant que `storedVersions` la mentionne.

## Relances probables

- **Quand la stratégie `None` suffit-elle ?** Quand les versions ont le même schéma, par
  exemple pour promouvoir une `v1beta1` en `v1` sans rien changer. L'API server ne
  réécrit alors que le champ `apiVersion`. Dès qu'une donnée change de champ, il faut un
  webhook.
- **Que doit garantir un webhook de conversion ?** Un aller-retour sans perte entre les
  versions, et aucune modification de `metadata` hors labels et annotations : un
  changement de nom, de namespace ou d'UID fait échouer la requête.
- **Comment migrer sans StorageVersionMigration ?** En listant tous les objets et en les
  réécrivant à l'identique, puis en retirant l'ancienne version de `storedVersions` par un
  patch de la sous-ressource `status` de la CRD.
- **Comment prévenir les clients avant de retirer une version ?** Avec `deprecated: true`
  sur la version, qui fait renvoyer un avertissement à chaque appel, puis `served: false`
  comme palier réversible. Le schéma de chaque version est traité dans [[ext-crd-schema]].

## Ce qui distingue une réponse senior

Une réponse senior traite le webhook de conversion comme le composant le plus sensible
d'un operator. Un webhook d'admission en panne bloque des écritures ; un webhook de
conversion en panne rend des objets illisibles dans toute version autre que celle où ils
sont stockés, ce que l'expérience montre avec l'erreur `corrupt object`, et tout ce qui
lit ces objets dans cette version en souffre. Elle en tire une règle d'exploitation : garder la fenêtre à deux versions la plus courte possible, migrer le
stockage dès que la nouvelle version est stable, et supprimer l'ancienne pour sortir la
conversion du chemin. Elle sait aussi reconnaître le garde-fou quand il se déclenche. Une
montée de version d'operator qui saute des étapes apporte une CRD où manque une version
encore listée dans `storedVersions`. La mise à jour est alors refusée avec l'erreur
relevée plus haut. Elle lit donc `status.storedVersions` avant toute mise à jour de CRD, et
termine la migration au lieu de forcer le remplacement.

## Sources

- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#overview — Versions in CustomResourceDefinitions, section « Overview » : la procédure pour ajouter une version, migrer les objets stockés, puis retirer l'ancienne après un palier `served: false`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#webhook-conversion — même page, section « Webhook conversion » : les cas où la conversion est appelée, dont la lecture dans une autre version et le watch ; le serveur d'exemple d'agnhost.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#permissible-mutations — même page, section « Permissible mutations » : ce qu'un webhook de conversion peut modifier dans `metadata`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#writing-reading-and-updating-versioned-customresourcedefinition-objects — même page, section « Writing, reading, and updating versioned CustomResourceDefinition objects » : un objet est écrit dans la version de stockage du moment, jamais converti automatiquement ; la stratégie `None` ne change que `apiVersion`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#previous-storage-versions — même page, section « Previous storage versions » : le rôle de `status.storedVersions`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#upgrade-existing-objects-to-a-new-stored-version — même page, section « Upgrade existing objects to a new stored version » : la StorageVersionMigration, et la méthode manuelle avec le patch de `storedVersions`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/#version-deprecation — même page, section « Version deprecation » : le drapeau `deprecated` et l'avertissement renvoyé aux clients.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api_changes.md#on-compatibility — Changing the API, section « On compatibility » : un changement d'API doit supporter l'aller-retour entre versions sans perte d'information.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/storage-version-migration/ — Migrate Kubernetes Objects Using Storage Version Migration : la page annonce l'API `storagemigration.k8s.io/v1` activée par défaut, ce que le laboratoire confirme en v1.37.0.
- #link https://github.com/kubernetes/kubernetes/blob/master/test/images/agnhost/crd-conversion-webhook/converter/example_converter.go — Source du convertisseur d'agnhost : la conversion entre `hostPort` et `host`, `port` pour le groupe `stable.example.com`.
