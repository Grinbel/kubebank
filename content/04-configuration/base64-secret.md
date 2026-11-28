---
id: cfg-secret-base64
titre: "Un Secret Kubernetes est-il chiffré ?"
niveau: 2
tags: [secret, base64, securite]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question est un piège volontaire. Le jury vérifie que tu ne confonds pas encodage et
chiffrement, et que tu sais où la valeur d'un Secret est lisible et par qui. « Oui, il est
chiffré en base64 » est la réponse qui clôt l'entretien.

## Réponse en 30 secondes

Non, pas par défaut. Les valeurs d'un Secret sont encodées en base64, un encodage
réversible sans clé qui sert seulement à transporter des octets quelconques dans du JSON
ou du YAML. L'API server enregistre ensuite le Secret en clair dans etcd, sauf si
l'administrateur a activé le chiffrement au repos. La protection réelle vient d'ailleurs :
le contrôle d'accès RBAC sur la ressource `secrets`, le chiffrement au repos dans etcd, et
le fait que le kubelet ne garde la valeur qu'en mémoire sur le nœud. Il faut aussi savoir
que le droit `list` sur les Secrets donne leur contenu, et que toute personne qui peut
créer un Pod dans un namespace peut y monter n'importe quel Secret de ce namespace.

## Comprendre

Dans le laboratoire, tu crées un Secret `db` avec la clé `password=s3cr3t`. L'API te rend
`password: czNjcjN0`. Tu passes cette chaîne dans `base64 -d` et tu retrouves `s3cr3t`.
Aucune clé n'a été demandée, parce que base64 n'est pas un chiffrement : c'est une façon
d'écrire des octets avec soixante-quatre caractères imprimables. Le champ `data` l'impose
pour qu'un Secret puisse contenir un fichier binaire, une clé privée ou un certificat,
sans casser le format du manifeste.

La bonne question est donc celle-ci : à quels endroits la valeur est-elle lisible, et
qu'est-ce qui la protège à chaque endroit ?

```diagram
type: blocks
caption: La valeur d'un Secret est en clair, ou en simple base64, à chaque étape. Ce qui la protège, ce sont les droits d'accès à l'API, à etcd et au nœud.
nodes:
  - {id: user, label: "toi, ou une CI", sub: "manifeste en base64", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "RBAC sur secrets", at: [2, 1], style: accent}
  - {id: etcd, label: etcd, sub: "en clair par défaut", at: [3, 1], style: store}
  - {id: kubelet, label: kubelet, sub: "copie en mémoire, tmpfs", at: [2, 2]}
  - {id: ctr, label: conteneur, sub: "fichier ou variable, en clair", at: [3, 2]}
edges:
  - user -> api: HTTPS
  - api <-> etcd: lit, écrit
  - kubelet -> api: lit le Secret
  - kubelet -> ctr: monte
```

Dans le manifeste, la valeur est en base64, donc lisible par quiconque lit le fichier.
Un Secret écrit en YAML et poussé dans un dépôt Git est un mot de passe publié. L'API
server est le composant par lequel passent toutes les lectures et écritures d'objets. Par
défaut, il écrit l'objet en clair dans etcd, la base de données du cluster. Le chiffrement
au repos, que l'administrateur configure sur l'API server, change cela : l'objet est
chiffré avant son écriture dans etcd. Sur le nœud, le kubelet, l'agent qui y lance les
conteneurs, garde les fichiers d'un Secret dans un `tmpfs`, un système de fichiers en
mémoire vive, pour qu'ils ne touchent pas le disque. Dans le conteneur, enfin, la valeur est en
clair, puisque l'application doit s'en servir.

Reste l'API elle-même, qui est la voie d'accès la plus courante. Kubernetes y applique
RBAC (Role-Based Access Control), le mécanisme qui dit quel utilisateur peut faire quel
verbe sur quelle ressource. Deux subtilités comptent en entretien. D'abord, le verbe
`list` suffit à lire les valeurs, parce que la réponse à une liste contient les objets
entiers : refuser `get` sans refuser `list` ne protège rien. Ensuite, un utilisateur qui
peut créer un Pod dans un namespace peut y monter un Secret et l'afficher, même sans
aucun droit de lecture sur les Secrets. Le namespace est donc la vraie frontière.

Le champ `type` range les Secrets par usage. `Opaque`, la valeur par défaut, accepte
n'importe quelles clés. Les types intégrés comme `kubernetes.io/tls`,
`kubernetes.io/dockerconfigjson` ou `kubernetes.io/basic-auth` imposent des noms de clés,
ce qui permet à un programme de savoir quoi y trouver. L'API server vérifie la présence
des clés, pas leur contenu : il refuse un Secret TLS sans `tls.key`, mais il accepte un
certificat qui n'en est pas un.

## Vérifie-le toi-même

Crée un Secret, puis relis-le tel que l'API le rend.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create secret generic db --from-literal=password=s3cr3t
kubectl -n demo-cfg get secret db -o yaml
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `generic` : crée un Secret de type `Opaque`, sans contrainte sur les clés.
- `--from-literal=password=s3cr3t` : crée la clé `password` avec cette valeur.
- `-o yaml` : affiche l'objet complet au format YAML.

```console
apiVersion: v1
data:
  password: czNjcjN0
kind: Secret
metadata:
  creationTimestamp: "2026-11-27T21:15:38Z"
  name: db
  namespace: demo-cfg
  resourceVersion: "10923"
  uid: 15e83571-1e9f-4b60-b540-42fbc7c23d98
type: Opaque
```

Décode la valeur. Aucune clé n'est nécessaire.

```bash
kubectl -n demo-cfg get secret db -o jsonpath='{.data.password}' | base64 -d; echo
```

- `-o jsonpath='{.data.password}'` : n'affiche que la valeur de la clé `password`.
- `base64 -d` : décode le texte reçu ; `echo` ajoute le retour à la ligne final.

```console
s3cr3t
```

Le champ `stringData` évite d'encoder soi-même. Il n'existe qu'à l'écriture : l'API server
encode la valeur et la range dans `data`.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: api
stringData:
  token: abc123
EOF
kubectl -n demo-cfg get secret api -o jsonpath='{.data}{"\n"}'
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
secret/api created
{"token":"YWJjMTIz"}
```

Passe aux types. Prédis ce que répond l'API à un Secret de type `kubernetes.io/tls` qui
n'a pas de clé privée.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: site-tls
type: kubernetes.io/tls
stringData:
  tls.crt: pas-un-certificat
EOF
```

```console
The Secret "site-tls" is invalid: data[tls.key]: Required value
```

Ajoute la clé manquante, toujours avec un contenu qui n'a rien d'un certificat.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: site-tls
type: kubernetes.io/tls
stringData:
  tls.crt: pas-un-certificat
  tls.key: pas-une-cle
EOF
```

```console
Warning: tls: failed to find any PEM data in certificate input
secret/site-tls created
```

L'API server signale par un avertissement que le contenu n'est pas un certificat, et crée
quand même l'objet. Le type garantit donc la forme, pas la validité.

Dernier point, le verbe `list`. Un compte de service est l'identité sous laquelle un Pod
parle à l'API, et chaque namespace en a un nommé `default`. Un Role liste des droits, et
un RoleBinding les attribue à une identité. Donne à ce compte `default` le seul droit de
lister les Secrets, puis agis en son nom.

```bash
kubectl -n demo-cfg create role lecteur-liste --verb=list --resource=secrets
kubectl -n demo-cfg create rolebinding lecteur-liste --role=lecteur-liste --serviceaccount=demo-cfg:default
kubectl -n demo-cfg get secret db --as=system:serviceaccount:demo-cfg:default
kubectl -n demo-cfg get secrets --as=system:serviceaccount:demo-cfg:default -o jsonpath='{.items[*].data.password}{"\n"}'
```

- `--verb=list` : le seul verbe accordé par le Role.
- `--resource=secrets` : la ressource sur laquelle il porte.
- `--role=lecteur-liste` : le Role que le RoleBinding attribue.
- `--serviceaccount=demo-cfg:default` : le bénéficiaire, le compte de service `default` du
  namespace `demo-cfg`.
- `--as=system:serviceaccount:demo-cfg:default` : exécute la commande sous l'identité de ce
  compte de service, pour tester ses droits.
- `-o jsonpath='{.items[*].data.password}{"\n"}'` : dans la liste rendue, n'affiche que la
  clé `password` de chaque Secret.

```console
role.rbac.authorization.k8s.io/lecteur-liste created
rolebinding.rbac.authorization.k8s.io/lecteur-liste created
Error from server (Forbidden): secrets "db" is forbidden: User "system:serviceaccount:demo-cfg:default" cannot get resource "secrets" in API group "" in the namespace "demo-cfg"
czNjcjN0
```

Le `get` est refusé, et la liste rend quand même le mot de passe. Supprime le namespace
quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Le base64 protège au moins des regards. » Il ne protège de rien, et il crée un faux
sentiment de sécurité : un manifeste de Secret a l'air illisible, donc on le commite dans
Git. La documentation de Kubernetes le dit sans détour, base64 n'apporte aucune
confidentialité par rapport au texte clair. Un Secret ne s'écrit pas dans un dépôt, sauf
sous une forme réellement chiffrée par un outil prévu pour cela.

## Relances probables

- **Comment chiffrer les Secrets dans etcd ?** Par le chiffrement au repos : un fichier
  de configuration donné à l'API server liste les ressources à chiffrer et le fournisseur
  de clés, local ou adossé à un service de gestion de clés externe. C'est un réglage de
  l'administrateur du cluster, pas un champ du Secret. La mise
  en place pas à pas est dans [[sec-chiffrement-secrets]].
- **Comment garder des secrets dans Git, alors ?** Avec un outil qui les chiffre avant le
  commit, ou qui ne stocke dans Git qu'une référence vers un coffre externe. La
  comparaison est dans [[cfg-secrets-production]].
- **Quelle différence avec un ConfigMap, finalement ?** Le traitement, pas le format. Le
  tableau comparatif est dans [[cfg-configmap-ou-secret]].
- **À quoi sert le type `kubernetes.io/dockerconfigjson` ?** À porter les identifiants
  d'un registre d'images privé, que le kubelet utilise pour tirer l'image. Voir
  [[cfg-imagepullsecrets]].

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/secret/ — Secrets : les Secrets sont par défaut enregistrés non chiffrés dans etcd, et quiconque peut créer un Pod dans un namespace peut lire les Secrets de ce namespace.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#secret-types — Secrets, section « Types of Secret » : la liste des types intégrés, les clés que chacun exige, et le fait que l'API server ne valide pas le contenu d'un Secret TLS.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#restriction-names-data — Secrets, section « Constraints on Secret names and data » : les valeurs de `data` sont en base64, et `stringData` est fusionné dans `data`.
- #link https://kubernetes.io/docs/concepts/security/secrets-good-practices/ — Good practices for Kubernetes Secrets : base64 n'est pas un chiffrement, le droit `list` donne le contenu des Secrets, et un manifeste de Secret ne se partage pas.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/ — Encrypting Confidential Data at Rest : par défaut l'API server écrit les ressources en clair dans etcd, et le chiffrement au repos se configure sur l'API server.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#information-security-for-secrets — Secrets, section « Information security for Secrets » : le kubelet garde les Secrets montés dans un tmpfs.
