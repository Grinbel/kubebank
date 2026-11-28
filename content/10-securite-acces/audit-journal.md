---
id: acc-audit
titre: "Comment savoir qui a fait quoi sur un cluster, et comment fonctionne le journal d'audit ?"
niveau: 4
tags: [audit, journal, apiserver, securite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où se trouve la seule trace fiable des actions sur un cluster,
qu'elle n'existe pas par défaut, et qu'une politique mal écrite la rend soit inutile, soit
dangereuse. La réponse qui l'inquiète cite `kubectl get events`, qui ne dit jamais qui a
agi.

## Réponse en 30 secondes

La trace se trouve dans le journal d'audit de l'API server. Comme toute action passe par
lui, il peut écrire pour chaque requête un événement : qui, depuis quelle adresse, quel
verbe, quel objet, quelle réponse, et quelle décision d'autorisation. Ce journal est
désactivé tant qu'on ne fournit pas une politique d'audit. La politique est une liste de
règles lues dans l'ordre, et la première qui correspond fixe le niveau : `None`,
`Metadata`, `Request` avec le corps de la requête, ou `RequestResponse` avec la réponse en
plus. Les événements partent vers un fichier ou vers un webhook. Je garde les Secrets au
niveau `Metadata`, sinon leur contenu se retrouve dans le journal, et j'exporte le
journal hors du nœud.

## Comprendre

Sur un cluster jetable configuré avec une politique d'audit, crée un Secret, puis cherche
sa trace. Le fichier de journal contient une ligne JSON qui dit que l'utilisateur
`kubernetes-admin`, depuis l'adresse `172.20.0.1`, avec `kubectl`, a créé le Secret
`acc-mdp` dans le namespace `demo-acc-audit`, qu'il y était autorisé par telle liaison
RBAC, le contrôle d'accès par rôles, et que la réponse fut 201. La valeur du Secret n'y
figure pas. Chacun de ces détails résulte d'un choix de la politique.

```diagram
type: sequence
caption: L'API server confronte chaque requête à la politique. La première règle qui correspond décide de ce qui sera écrit.
actors: [client, kube-apiserver, politique, journal]
steps:
  - client -> kube-apiserver: requête, étape RequestReceived
  - kube-apiserver -> politique: quelle est la première règle qui correspond ?
  - politique --> kube-apiserver: un niveau, de None à RequestResponse
  - kube-apiserver --> client: réponse, étape ResponseComplete
  - kube-apiserver => journal: un événement JSON par étape conservée
```

Un événement d'audit est produit à plusieurs moments de la vie d'une requête, les étapes.
`RequestReceived` marque l'arrivée de la requête, avant tout traitement.
`ResponseStarted` n'existe que pour les requêtes longues comme `watch`, quand les en-têtes
de réponse partent. `ResponseComplete` marque la fin de la réponse. La plupart des
politiques retirent `RequestReceived` avec `omitStages`, ce qui allège le journal sans
rien perdre : l'événement final contient déjà l'heure de réception.

Le niveau règle la quantité d'information. `None` n'écrit rien. `Metadata` écrit
l'identité, l'horodatage, le verbe, la ressource et le code de réponse, sans aucun corps.
`Request` ajoute le corps de la requête, donc l'objet envoyé. `RequestResponse` ajoute le
corps de la réponse. Ces deux derniers niveaux ne s'appliquent qu'aux requêtes qui visent
une ressource.

La politique est un fichier lu par l'API server, désigné par `--audit-policy-file`. Ses
règles sont évaluées dans l'ordre et la première qui correspond l'emporte, comme dans un
pare-feu. Une règle filtre sur les utilisateurs, les groupes, les verbes, les ressources,
les namespaces ou les URL hors ressources. L'ordre est donc une décision de sécurité.
Dans la politique du laboratoire, la règle qui met les Secrets au niveau `Metadata`
précède celle qui met les écritures du namespace au niveau `RequestResponse`. Inverse les
deux, et la valeur de chaque Secret créé dans ce namespace est écrite dans le journal,
seulement encodée en base64, donc lisible par quiconque ouvre le fichier.

Les événements sont remis à un backend. Le backend `log` écrit des lignes JSON dans un
fichier du nœud, avec une rotation réglée par `--audit-log-maxsize`, `--audit-log-maxage`
et `--audit-log-maxbackup`. Le backend `webhook` les envoie à un service distant. Sans
`--audit-policy-file`, aucun événement n'est produit, quel que soit le backend.

L'événement porte deux annotations précieuses en enquête.
`authorization.k8s.io/decision` vaut `allow` ou `forbid`, et
`authorization.k8s.io/reason` cite la liaison RBAC qui a autorisé la requête. Quand une
requête est faite par impersonation, l'événement garde les deux identités : `user` pour
celui qui s'est authentifié, `impersonatedUser` pour l'identité empruntée.

## Vérifie-le toi-même

Activer l'audit demande de modifier l'API server : fais-le sur un cluster jetable, jamais
sur un cluster partagé. Dans un dossier vide, écris la politique puis la configuration de
kind qui la monte dans le nœud du control plane.

```bash
cat > audit-policy.yaml <<'EOF'
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages:
  - RequestReceived
rules:
  - level: None
    nonResourceURLs: ["/healthz*", "/livez*", "/readyz*", "/version"]
  - level: None
    verbs: ["watch"]
  - level: Metadata
    resources:
      - group: ""
        resources: ["secrets", "configmaps"]
  - level: RequestResponse
    verbs: ["create", "update", "patch", "delete"]
    namespaces: ["demo-acc-audit"]
  - level: Metadata
EOF
cat > kind-config.yaml <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    kubeadmConfigPatches:
      - |
        kind: ClusterConfiguration
        apiServer:
          extraArgs:
            audit-policy-file: /etc/kubernetes/policies/audit-policy.yaml
            audit-log-path: /var/log/kubernetes/kube-apiserver-audit.log
          extraVolumes:
            - name: audit-policies
              hostPath: /etc/kubernetes/policies
              mountPath: /etc/kubernetes/policies
              readOnly: true
              pathType: DirectoryOrCreate
            - name: audit-logs
              hostPath: /var/log/kubernetes
              mountPath: /var/log/kubernetes
              readOnly: false
              pathType: DirectoryOrCreate
    extraMounts:
      - hostPath: ./audit-policy.yaml
        containerPath: /etc/kubernetes/policies/audit-policy.yaml
        readOnly: true
  - role: worker
EOF
```

La politique se lit de haut en bas : rien pour les sondes de santé ni pour les `watch`,
les métadonnées seules pour les Secrets et les ConfigMaps, le corps complet pour les
écritures du namespace `demo-acc-audit`, les métadonnées pour tout le reste. Crée le
cluster et pointe `kubectl` dessus.

```bash
kind create cluster --name kb-acc --image "$NODE_IMAGE" --config kind-config.yaml --kubeconfig kb-acc.kubeconfig
export KUBECONFIG=$PWD/kb-acc.kubeconfig
docker exec kb-acc-control-plane grep audit- /etc/kubernetes/manifests/kube-apiserver.yaml
```

- `--name kb-acc` : le nom du cluster jetable.
- `--image "$NODE_IMAGE"` : l'image de nœud du laboratoire ; la variable est définie dans
  le fichier `lab/versions.env` du dépôt, à charger avant avec la commande `source`.
- `--config` : le fichier de configuration de kind écrit ci-dessus.
- `--kubeconfig` : le fichier où kind écrit l'accès au nouveau cluster, pour ne pas
  toucher à ton kubeconfig habituel.

```console
Creating cluster "kb-acc" ...
 ✓ Ensuring node image (kindest/node:v1.37.0) 🖼️
 ✓ Preparing nodes 📦 📦 
 ✓ Writing configuration 📜
 ✓ Starting control-plane 🕹️
 ✓ Installing CNI 🔌
 ✓ Installing StorageClass 💾
 ✓ Joining worker nodes 🚜
Set kubectl context to "kind-kb-acc"
    - --audit-policy-file=/etc/kubernetes/policies/audit-policy.yaml
    - --audit-log-path=/var/log/kubernetes/kube-apiserver-audit.log
      name: audit-logs
      name: audit-policies
    name: audit-logs
    name: audit-policies
```

L'API server tourne avec les deux options d'audit. Produis maintenant cinq actions : un
namespace, un Secret, un ServiceAccount, une lecture refusée faite au nom d'un autre
utilisateur, et une suppression.

```bash
kubectl create namespace demo-acc-audit
kubectl -n demo-acc-audit create secret generic acc-mdp --from-literal=mdp=tres-secret
kubectl -n demo-acc-audit create serviceaccount acc-robot
kubectl -n demo-acc-audit get secret acc-mdp --as=acc-curieux
kubectl -n demo-acc-audit delete serviceaccount acc-robot
```

- `-n demo-acc-audit` : le namespace visé.
- `--from-literal=mdp=tres-secret` : la clé et la valeur du Secret.
- `--as=acc-curieux` : fait la requête au nom de cet utilisateur, par impersonation.

```console
namespace/demo-acc-audit created
secret/acc-mdp created
serviceaccount/acc-robot created
Error from server (Forbidden): secrets "acc-mdp" is forbidden: User "acc-curieux" cannot get resource "secrets" in API group "" in the namespace "demo-acc-audit"
serviceaccount "acc-robot" deleted from demo-acc-audit namespace
```

Copie le journal sur ta machine et compte ses lignes. Le cluster a un peu plus d'une
minute.

```bash
docker exec kb-acc-control-plane cat /var/log/kubernetes/kube-apiserver-audit.log > audit.log
wc -l audit.log
```

- `wc -l` : compte les lignes, donc les événements.

```console
1437 audit.log
```

Cherche l'événement de création du Secret. Prédis s'il contient la valeur `tres-secret`.
L'API transporte la valeur d'un Secret encodée en base64 : c'est donc aussi sous cette
forme qu'il faut la chercher.

```bash
jq 'select(.objectRef.name == "acc-mdp" and .verb == "create")' audit.log
grep -c -e tres-secret -e "$(printf tres-secret | base64)" audit.log
```

- `select(...)` : ne garde que les événements qui visent cet objet avec ce verbe.
- `grep -c` : compte les lignes qui contiennent l'un des motifs.
- `-e` : donne un motif ; l'option se répète, ici pour la valeur en clair puis pour sa
  forme base64, que calcule `printf tres-secret | base64`.

```console
{
  "kind": "Event",
  "apiVersion": "audit.k8s.io/v1",
  "level": "Metadata",
  "auditID": "25766636-8f09-4275-8092-10a2318326b4",
  "stage": "ResponseComplete",
  "requestURI": "/api/v1/namespaces/demo-acc-audit/secrets?fieldManager=kubectl-create&fieldValidation=Strict",
  "verb": "create",
  "user": {
    "username": "kubernetes-admin",
    "groups": [
      "kubeadm:cluster-admins",
      "system:authenticated"
    ],
    "extra": {
      "authentication.kubernetes.io/credential-id": [
        "X509SHA256=fbb20ac41a8d2330938edb2a2deb9b8da350c0f15045173fce139ff5a804973f"
      ]
    }
  },
  "sourceIPs": [
    "172.20.0.1"
  ],
  "userAgent": "kubectl/v1.37.3 (linux/amd64) kubernetes/f81a9c5",
  "objectRef": {
    "resource": "secrets",
    "namespace": "demo-acc-audit",
    "name": "acc-mdp",
    "apiVersion": "v1"
  },
  "responseStatus": {
    "metadata": {},
    "code": 201
  },
  "requestReceivedTimestamp": "2026-11-27T22:04:17.340338Z",
  "stageTimestamp": "2026-11-27T22:04:17.343664Z",
  "annotations": {
    "authorization.k8s.io/decision": "allow",
    "authorization.k8s.io/reason": "RBAC: allowed by ClusterRoleBinding \"kubeadm:cluster-admins\" of ClusterRole \"cluster-admin\" to Group \"kubeadm:cluster-admins\""
  }
}
0
```

L'événement est au niveau `Metadata` : il dit tout de la requête sauf son contenu, et la
valeur du Secret n'apparaît nulle part dans le journal, ni en clair ni en base64. Compare
avec la création du ServiceAccount, que la quatrième règle place au niveau
`RequestResponse`.

```bash
jq 'select(.objectRef.name == "acc-robot" and .verb == "create") | {level, requestObject, responseObject}' audit.log
```

- `{level, requestObject, responseObject}` : n'affiche que ces trois champs de l'événement.

```console
{
  "level": "RequestResponse",
  "requestObject": {
    "kind": "ServiceAccount",
    "apiVersion": "v1",
    "metadata": {
      "name": "acc-robot",
      "namespace": "demo-acc-audit"
    }
  },
  "responseObject": {
    "kind": "ServiceAccount",
    "apiVersion": "v1",
    "metadata": {
      "name": "acc-robot",
      "namespace": "demo-acc-audit",
      "uid": "f5cd0989-aeb3-49c6-b9bb-40468acf24c5",
      "resourceVersion": "734",
      "creationTimestamp": "2026-11-27T22:04:17Z"
    }
  }
}
```

Tu lis ici l'objet envoyé et l'objet enregistré. Retrouve maintenant la lecture refusée :
qui le journal désigne-t-il ?

```bash
jq 'select(.impersonatedUser.username == "acc-curieux" and .objectRef.name == "acc-mdp") | {user: .user.username, impersonatedUser: .impersonatedUser.username, verb, objectRef, code: .responseStatus.code, annotations}' audit.log
```

- `.objectRef.name == "acc-mdp"` : écarte les deux requêtes de découverte de l'API que
  `kubectl` a envoyées sous la même identité empruntée avant de lire le Secret.

```console
{
  "user": "kubernetes-admin",
  "impersonatedUser": "acc-curieux",
  "verb": "get",
  "objectRef": {
    "resource": "secrets",
    "namespace": "demo-acc-audit",
    "name": "acc-mdp",
    "apiVersion": "v1"
  },
  "code": 403,
  "annotations": {
    "authorization.k8s.io/decision": "forbid",
    "authorization.k8s.io/reason": ""
  }
}
```

Les deux identités sont là, et la tentative refusée est tracée comme les autres. Réponds
enfin à la question d'enquête la plus courante, « qui a supprimé cet objet », puis
regarde qui remplit le journal.

```bash
jq -r 'select(.verb == "delete" and .objectRef.namespace == "demo-acc-audit") | [.requestReceivedTimestamp, .user.username, .objectRef.resource, .objectRef.name, .responseStatus.code] | @tsv' audit.log
jq -r '.user.username' audit.log | sort | uniq -c | sort -rn | head -6
```

- `jq -r` : affiche du texte brut, sans guillemets JSON.
- `@tsv` : met les champs choisis sur une ligne, séparés par des tabulations.
- `uniq -c` : compte les lignes identiques consécutives, d'où le `sort` qui précède.
- `sort -rn` : trie par nombre décroissant.
- `head -6` : ne garde que les six premières lignes.

```console
2026-11-27T22:04:17.464250Z	kubernetes-admin	serviceaccounts	acc-robot	200
    430 system:apiserver
    265 system:node:kb-acc-worker
    213 system:kube-controller-manager
    211 system:node:kb-acc-control-plane
     96 system:kube-scheduler
     77 kubernetes-admin
```

Sur 1437 événements, 77 viennent de toi : le reste est le bruit de fond des composants.
Garde ce cluster pour [[acc-chaine-autorisation]] et [[acc-noeud-compromis]], qui s'en
servent, ou supprime-le avec `kind delete cluster --name kb-acc`.

## Idée reçue

« Pour savoir qui a supprimé le Deployment, je regarde `kubectl get events`. » Les
Events de l'API décrivent ce que font les contrôleurs et les kubelets : un Pod planifié,
une image tirée, une sonde en échec. Ils ne portent pas l'identité de l'auteur d'une
requête, et l'API server ne les conserve qu'une heure par défaut. L'événement d'audit est un
autre objet, du groupe `audit.k8s.io`, qui n'est pas stocké dans l'API. Sans politique
d'audit configurée avant l'incident, la question n'a pas de réponse.

## Relances probables

- **Pourquoi ne pas tout journaliser en `RequestResponse` ?** Pour trois raisons : le
  volume, la mémoire consommée par l'API server, et surtout le contenu. Les corps des
  Secrets et des demandes de jetons se retrouveraient, lisibles, dans un fichier que bien
  plus de gens lisent que les Secrets eux-mêmes.
- **Que voit-on d'un `kubectl exec` ?** La requête d'ouverture sur la sous-ressource
  `pods/exec`, avec l'identité, le Pod et la commande de lancement, qui figure dans l'URL.
  Ce qui est tapé ensuite dans une session interactive ne passe par aucune requête
  d'API : sur le cluster jetable, la commande de lancement se retrouve dans le journal,
  les frappes de la session n'y sont pas.
- **Comment voit-on qu'une identité a été empruntée ?** Par le champ `impersonatedUser`,
  à côté de `user`. L'impersonation est décrite dans [[acc-can-i-forbidden]].
- **Le journal dit-il quel module a autorisé la requête ?** Oui, par l'annotation
  `authorization.k8s.io/reason`, qui distingue RBAC du Node authorizer, comme le montre
  [[acc-chaine-autorisation]]. Un refus d'admission n'y figure pas : l'autorisation a
  répondu `allow`, et seul le code de réponse montre le refus.

## Ce qui distingue une réponse senior

Une réponse senior donne des ordres de grandeur et parle d'exploitation. Le cluster du
laboratoire, vide et âgé d'à peine plus d'une minute, a déjà produit 1437 événements et
1 493 458 octets, soit environ un kilo-octet par événement au niveau `Metadata`. Une
vraie politique commence donc par des règles `None` ciblées sur les lectures répétitives des composants,
et monte en `RequestResponse` seulement sur les écritures sensibles, RBAC en tête. Elle
connaît le compromis du mode d'écriture : le backend `log` est bloquant par défaut, donc
aucun événement n'est perdu, alors que le backend `webhook` regroupe les envois et peut en
abandonner quand son tampon déborde. Elle sait enfin qu'un journal resté sur le nœud du
control plane est à la merci de celui qui compromet ce nœud, et l'expédie vers un
stockage que les administrateurs du cluster ne peuvent pas réécrire.

## Sources

- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/ — Auditing : les quatre étapes d'un événement, la mémoire consommée par l'audit et le rôle des backends.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-policy — Auditing, section « Audit policy » : les quatre niveaux, la première règle qui correspond l'emporte, et l'absence d'événement sans `--audit-policy-file`.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-backends — Auditing, section « Audit backends » : les backends `log` et `webhook` et les options de rotation du fichier.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#batching — Auditing, section « Event batching » : le mode `blocking` par défaut du backend `log`, le mode `batch` du backend `webhook` et son tampon.
- #link https://kubernetes.io/docs/reference/config-api/apiserver-audit.v1/ — kube-apiserver Audit Configuration (v1) : les champs d'une règle de politique et ceux d'un événement, dont `omitStages`, `impersonatedUser` et `objectRef`.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/audit-annotations/#authorization-k8s-io-decision — Audit Annotations, section « authorization.k8s.io/decision » : l'annotation qui vaut `allow` ou `forbid`, suivie de l'annotation `reason`.
- #link https://kind.sigs.k8s.io/docs/user/auditing/ — kind, Auditing : la configuration de kind qui monte une politique d'audit et active le journal dans l'API server.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--event-ttl`, une heure par défaut, qui borne la durée de conservation des Events de l'API.
