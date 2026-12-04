---
id: sec-admission-controllers
titre: "Qu'est-ce qu'un admission controller, et dans quel ordre passent la mutation et la validation ?"
niveau: 2
tags: [admission, mutation, validation, apiserver]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où se décide ce que RBAC ne peut pas décider, et que tu
connais les deux phases de l'admission et leur ordre. La réponse qui l'inquiète réduit
l'admission aux webhooks, sans savoir que la plupart des contrôles sont compilés dans
l'API server et tournent déjà sur son cluster.

## Réponse en 30 secondes

Un admission controller est un module de l'API server qui examine une requête d'écriture
après l'authentification et l'autorisation, et avant l'enregistrement dans etcd. Il voit
l'objet complet, ce que RBAC ne voit pas. L'admission se déroule en deux phases. D'abord
la mutation, où des modules complètent ou modifient l'objet : ajouter le ServiceAccount
par défaut, des requêtes de CPU, un sidecar. Ensuite la validation, où des modules
acceptent ou refusent sans plus rien changer : quotas, Pod Security. La validation passe
en dernier pour juger l'objet définitif. Un seul refus rejette la requête. Plus de vingt
modules intégrés sont actifs par défaut, dont quatre points d'extension : les webhooks
et les politiques CEL, mutants et validants.

## Comprendre

Sur le laboratoire, le namespace `demo-sec-adm` porte un quota qui plafonne la somme
des requêtes de CPU à 500 millicores. Un Pod sans requête de CPU y est refusé :
`must specify requests.cpu`. Tu ajoutes un objet LimitRange qui fixe une requête par
défaut de 100 millicores, et le même Pod est accepté, avec une requête de CPU que tu n'as
jamais écrite. Deux admission controllers viennent de travailler l'un après l'autre :
`LimitRanger` a modifié le Pod, puis `ResourceQuota` l'a compté et accepté.

```diagram
type: blocks
caption: La mutation passe avant la validation, pour que les modules qui refusent jugent l'objet tel qu'il sera enregistré.
nodes:
  - {id: req, label: écriture, sub: "authentifiée, autorisée", at: [1, 1], style: ext}
  - {id: mut, label: "1. mutation", sub: "LimitRanger, webhooks mutants", at: [2, 1], style: accent}
  - {id: schema, label: "2. validation de l'objet", sub: "schéma et règles de l'API", at: [3, 1]}
  - {id: val, label: "3. validation", sub: "ResourceQuota, PodSecurity", at: [4, 1]}
  - {id: etcd, label: etcd, sub: "objet enregistré", at: [4, 2], style: store}
groups:
  - {label: "kube-apiserver", from: [2, 1], to: [4, 1]}
edges:
  - req -> mut
  - mut -> schema: objet complété
  - schema -> val: objet définitif
  - val -> etcd: accepté
```

L'admission ne concerne que les écritures : création, modification, suppression, et
quelques verbes particuliers comme la connexion à un Pod. Une lecture n'y passe jamais.
Elle intervient après l'autorisation, donc RBAC a déjà dit « ce compte peut créer un Pod
ici ». L'admission répond à la question suivante : « ce Pod-là est-il acceptable ? ».

L'ordre des deux phases a une raison. Si la validation passait avant la mutation, un
module pourrait approuver un objet qu'un autre transformerait ensuite, et le contrôle ne
vaudrait rien. La documentation en tire une règle pratique : un contrôle qui doit voir
l'état final de l'objet se place en validation, jamais en mutation. Entre les deux phases,
l'API server valide l'objet lui-même, son schéma et ses règles internes.

Certains modules agissent dans les deux phases. `LimitRanger` et `ServiceAccount` sont
notés « Mutating and Validating » : le second ajoute le compte de service `default` au
Pod qui n'en cite aucun, puis refuse le Pod qui en cite un inexistant. D'autres sont
purement validants, comme `ResourceQuota`, `PodSecurity` ou `NodeRestriction`.

La liste des modules se règle par deux options de l'API server,
`--enable-admission-plugins` et `--disable-admission-plugins`. L'ordre dans lequel tu
les écris n'a aucun effet. Sur notre cluster, kubeadm n'ajoute qu'un module à la liste
par défaut, `NodeRestriction`. Parmi les modules par défaut, quatre exécutent des règles
que tu fournis : `MutatingAdmissionWebhook` et `ValidatingAdmissionWebhook` appellent un
service HTTP à toi, `MutatingAdmissionPolicy` et `ValidatingAdmissionPolicy` évaluent des
expressions CEL (Common Expression Language, un petit langage d'expressions) dans l'API
server, sans appel extérieur.

Un webhook ajoute une dépendance sur le chemin de toutes les écritures. Son champ
`failurePolicy` vaut `Fail` par défaut : si ton service ne répond pas, la requête est
rejetée. C'est le choix sûr pour un contrôle de sécurité, et c'est aussi la cause
classique d'un cluster où plus aucun Pod ne se crée.

## Vérifie-le toi-même

Ces deux premières commandes lisent les options de l'API server sans rien modifier. Lis
d'abord ce que kubeadm a ajouté, puis la liste par défaut que le binaire annonce lui-même.

```bash
docker exec kubebank-control-plane grep admission /etc/kubernetes/manifests/kube-apiserver.yaml
kubectl -n kube-system exec kube-apiserver-kubebank-control-plane -- kube-apiserver -h | grep -o 'default enabled ones ([^)]*)'
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud, qui est un
  conteneur Docker avec kind.
- `-n kube-system exec kube-apiserver-kubebank-control-plane --` : exécute la suite dans le
  Pod de l'API server.
- `-h` : affiche l'aide de `kube-apiserver`, avec la valeur par défaut de chaque option.
- `grep -o '...'` : n'affiche que le fragment qui correspond au motif, ici la parenthèse
  qui énumère les modules par défaut.

```console
    - --enable-admission-plugins=NodeRestriction
default enabled ones (NamespaceLifecycle, LimitRanger, ServiceAccount, TaintNodesByCondition, PodSecurity, Priority, DefaultTolerationSeconds, DefaultStorageClass, StorageObjectInUseProtection, PodGroupProtection, PersistentVolumeClaimResize, RuntimeClass, CertificateApproval, CertificateSigning, ClusterTrustBundleAttest, CertificateSubjectRestriction, DefaultIngressClass, PodTopologyLabels, NodeDeclaredFeatureValidator, PodResizeValidator, MutatingAdmissionPolicy, MutatingAdmissionWebhook, ValidatingAdmissionPolicy, ValidatingAdmissionWebhook, ResourceQuota)
```

Vingt-cinq modules sont actifs sans que personne les ait demandés. Crée maintenant un
namespace avec un quota, puis un Pod qui ne demande aucune ressource.

```bash
kubectl create namespace demo-sec-adm
kubectl -n demo-sec-adm create quota plafond --hard=requests.cpu=500m
kubectl -n demo-sec-adm run sans-requete --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
```

- `-n demo-sec-adm` : le namespace de travail.
- `create quota plafond` : crée un objet ResourceQuota nommé `plafond`.
- `--hard=requests.cpu=500m` : la somme des requêtes de CPU du namespace ne dépasse pas
  un demi-cœur.
- `--image=...` : l'image de test ; `--` introduit la commande du conteneur, ici `pause`.

```console
namespace/demo-sec-adm created
resourcequota/plafond created
Error from server (Forbidden): pods "sans-requete" is forbidden: failed quota: plafond: must specify requests.cpu for: sans-requete
```

Le module `ResourceQuota` refuse un Pod qu'il ne sait pas compter. Ajoute une valeur par
défaut avec un LimitRange, puis prédis le sort du même Pod et le contenu de son champ
`resources`.

```bash
kubectl apply -n demo-sec-adm -f - <<'EOF'
apiVersion: v1
kind: LimitRange
metadata:
  name: defauts
spec:
  limits:
  - type: Container
    defaultRequest:
      cpu: 100m
EOF
kubectl -n demo-sec-adm run complete --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-sec-adm get pod complete -o jsonpath='{.spec.containers[0].resources}{"\n"}{.spec.serviceAccountName}{"\n"}{.metadata.annotations}{"\n"}'
kubectl -n demo-sec-adm get quota plafond
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-o jsonpath='...'` : affiche les ressources du conteneur, le compte de service du Pod
  et ses annotations, une valeur par ligne.

```console
limitrange/defauts created
pod/complete created
{"requests":{"cpu":"100m"}}
default
{"kubernetes.io/limit-ranger":"LimitRanger plugin set: cpu request for container complete"}
NAME      REQUEST                   LIMIT   AGE
plafond   requests.cpu: 100m/500m           0s
```

Trois traces de la phase de mutation : une requête de CPU, un compte de service, et une
annotation où `LimitRanger` signe son intervention. Le quota, en phase de validation, a
compté le Pod une fois complété : 100 millicores sur 500. Demande enfin 450 millicores.

```bash
kubectl -n demo-sec-adm run trop-gros --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"containers":[{"name":"trop-gros","image":"registry.k8s.io/e2e-test-images/agnhost:2.53","args":["pause"],"resources":{"requests":{"cpu":"450m"}}}]}}'
```

- `--overrides='...'` : fusionne ce fragment JSON dans le Pod généré, ici pour fixer sa
  requête de CPU.

```console
Error from server (Forbidden): pods "trop-gros" is forbidden: exceeded quota: plafond, requested: requests.cpu=450m, used: requests.cpu=100m, limited: requests.cpu=500m
```

Supprime le namespace.

```bash
kubectl delete namespace demo-sec-adm
```

## Idée reçue

« L'admission, ce sont les webhooks. » Les webhooks ne sont que deux des modules de la
liste. Tout cluster applique déjà plus de vingt contrôles intégrés, compilés dans le
binaire de l'API server : sans `ServiceAccount`, tes Pods n'auraient pas de jeton, et
sans `ResourceQuota` un objet ResourceQuota serait ignoré. Avant d'installer un moteur de
politiques, regarde ce que les modules intégrés font déjà, Pod Security compris.

## Relances probables

- **Où se place l'admission par rapport à RBAC ?** Après. L'authentification, puis
  l'autorisation, puis l'admission : le trajet complet et les codes d'erreur de chaque
  étape sont dans [[acc-authn-authz-admission]].
- **Pourquoi un Deployment est-il accepté alors que ses Pods sont refusés ?** Parce que
  l'admission juge chaque objet à sa création, et que les Pods sont créés plus tard par
  un contrôleur. L'exemple de Pod Security est dans [[sec-pod-security-admission]].
- **Comment écrire ta propre règle sans maintenir un serveur ?** Avec une
  ValidatingAdmissionPolicy, évaluée dans l'API server, que décrit
  [[sec-validating-admission-policy]]. Le choix entre politique et webhook est discuté
  dans [[ext-admission-policy]].
- **Un webhook mutant voit-il les changements d'un autre ?** Pas forcément. Les modules
  intégrés sont rejoués quand un webhook modifie l'objet, mais un webhook n'est rappelé
  que si son `reinvocationPolicy` vaut `IfNeeded`, et sa valeur par défaut est `Never`.
  Le fonctionnement d'un webhook est détaillé dans [[ext-webhooks]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#what-are-they — Admission Control in Kubernetes, section « What are they? » : des modules compilés dans kube-apiserver, qui traitent les écritures et jamais les lectures, et qui sont mutants, validants ou les deux.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#admission-control-phases — même page, section « Admission control phases » : la phase de mutation précède la phase de validation, et un seul refus rejette la requête.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#admission-control-extension-points — même page, section « Admission control extension points » : les quatre modules extensibles, webhooks et politiques.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#limitranger — même page, sections « LimitRanger », « ResourceQuota » et « ServiceAccount » : le type de chaque module, mutant, validant ou les deux.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#is-there-a-recommended-set-of-admission-controllers-to-use — même page : les modules recommandés sont actifs par défaut, et l'ordre de l'option `--enable-admission-plugins` ne compte pas.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#what-are-admission-webhooks — Dynamic Admission Control, section « What are admission webhooks? » : les webhooks mutants sont appelés d'abord, l'objet est validé par l'API server, puis viennent les webhooks validants ; un contrôle qui doit voir l'état final se place en validation.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#failure-policy — même page, section « Failure policy » : les valeurs `Ignore` et `Fail` de `failurePolicy` ; l'exemple de la section « Matching requests: matchConditions » de la même page marque `Fail` comme valeur par défaut.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#reinvocation-policy — même page, section « Reinvocation policy » : les modules intégrés sont rejoués après une modification par un webhook, et `reinvocationPolicy` vaut `Never` par défaut.
