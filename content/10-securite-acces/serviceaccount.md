---
id: acc-serviceaccount
titre: "À quoi sert un ServiceAccount ?"
niveau: 1
tags: [serviceaccount, identite, pod]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre qu'un ServiceAccount est une identité, pas un droit, et qu'il est
destiné aux programmes, pas aux personnes. La réponse qui l'inquiète est « c'est ce qui
donne des permissions au Pod », parce qu'elle saute l'étape RBAC et laisse croire que le
compte `default` suffit à tout.

## Réponse en 30 secondes

Un ServiceAccount est l'identité d'un programme auprès de l'API server. C'est un objet
du cluster, rangé dans un namespace, alors que les utilisateurs humains n'ont aucun objet.
Chaque Pod s'exécute sous un ServiceAccount : celui que cite `spec.serviceAccountName`,
sinon le compte `default` de son namespace. Le kubelet demande pour lui un jeton signé,
lié à ce Pod, et le dépose dans un fichier du conteneur. Le programme présente ce jeton à
l'API, qui le reconnaît sous le nom `system:serviceaccount:<namespace>:<nom>`. Le compte
ne donne par lui-même aucun droit : il faut lui lier un rôle RBAC. On crée donc un
ServiceAccount par application, avec les seuls droits dont elle a besoin.

## Comprendre

Dans le laboratoire, un Pod `client` tourne sous le ServiceAccount `acc-lecteur` du
namespace `demo-acc-sa`. Depuis ce Pod, une requête qui liste les Pods du namespace
reçoit un refus, et le message nomme l'appelant :
`system:serviceaccount:demo-acc-sa:acc-lecteur`. L'API server sait donc qui parle, et
il refuse parce que ce compte n'a encore reçu aucun droit. Le schéma montre d'où vient
cette identité.

```diagram
type: sequence
caption: Le kubelet obtient le jeton et le dépose dans le conteneur. Le programme n'a qu'à lire un fichier.
actors: [kubelet, kube-apiserver, conteneur]
steps:
  - kubelet -> kube-apiserver: demande un jeton pour acc-lecteur
  - kube-apiserver --> kubelet: jeton signé, lié au Pod
  - kubelet -> conteneur: monte le fichier token
  - conteneur => kube-apiserver: GET pods, Authorization Bearer
  - note kube-apiserver: system:serviceaccount:demo-acc-sa:acc-lecteur
  - kube-apiserver --> conteneur: 403, puis 200 après le RoleBinding
```

Un ServiceAccount est d'abord un objet de l'API, de portée namespace. Kubernetes en crée
un nommé `default` dans chaque namespace, et le recrée si tu le supprimes. Quand un Pod
ne cite aucun compte, le contrôle d'admission lui attribue celui-là. Un Pod ne peut citer
qu'un compte de son propre namespace, et le compte doit exister avant le Pod.

Le compte arrive dans le conteneur sous la forme de trois fichiers, montés dans
`/var/run/secrets/kubernetes.io/serviceaccount`. Le fichier `token` contient le jeton,
`ca.crt` contient le certificat de l'autorité qui a signé celui de l'API server, et
`namespace` contient le nom du namespace. Les bibliothèques clientes de Kubernetes lisent
ces trois fichiers sans aucune configuration, ce qui explique qu'un opérateur déployé
dans un Pod « trouve » le cluster tout seul. Le jeton est demandé par le kubelet à l'étape
1, il est lié à ce Pod précis et il est renouvelé avant son expiration.

L'identité obtenue comporte un nom, `system:serviceaccount:demo-acc-sa:acc-lecteur`, et
deux groupes : `system:serviceaccounts` pour tous les comptes de service du cluster, et
`system:serviceaccounts:demo-acc-sa` pour ceux du namespace. RBAC (Role-Based Access
Control, le contrôle d'accès par rôles) peut lier un rôle au nom ou à l'un des groupes.
Tant qu'aucune liaison n'existe, le compte n'a que les droits de découverte de l'API
accordés à tout utilisateur authentifié.

De là vient la pratique d'un ServiceAccount par application. Si dix Deployments partagent
le compte `default`, un droit accordé pour l'un vaut pour les dix, et le journal d'audit
ne distingue plus qui a fait quoi. Pour un Pod qui n'appelle jamais l'API, le plus sûr est
de ne monter aucun jeton, avec `automountServiceAccountToken: false` : un attaquant qui
prend la main sur le conteneur n'y trouve alors aucune identité à réutiliser.

## Vérifie-le toi-même

Crée un namespace et regarde les comptes de service qu'il contient avant que tu n'aies
rien fait.

```bash
kubectl create namespace demo-acc-sa
kubectl -n demo-acc-sa get serviceaccounts
```

- `-n demo-acc-sa` : le namespace visé.

```console
namespace/demo-acc-sa created
NAME      AGE
default   0s
```

Le compte `default` existe déjà. Crée un compte dédié et lance un Pod qui l'utilise.

```bash
kubectl -n demo-acc-sa create serviceaccount acc-lecteur
kubectl -n demo-acc-sa run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"serviceAccountName":"acc-lecteur"}}' -- pause
kubectl -n demo-acc-sa wait --for=condition=Ready pod/client --timeout=60s
```

- `--image` : l'image du conteneur.
- `--overrides` : fusionne ce fragment JSON dans le Pod généré, ici pour fixer son
  ServiceAccount.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `--timeout=60s` : abandonne l'attente après soixante secondes.

```console
serviceaccount/acc-lecteur created
pod/client created
pod/client condition met
```

Liste ce que le kubelet a monté dans le conteneur.

```bash
kubectl -n demo-acc-sa exec client -- ls /var/run/secrets/kubernetes.io/serviceaccount
```

```console
ca.crt
namespace
token
```

Appelle maintenant l'API depuis le Pod, avec ce jeton. Prédis la réponse : le compte
existe, mais aucun rôle ne lui est lié.

```bash
kubectl -n demo-acc-sa exec client -- sh -c 'curl -s --cacert /var/run/secrets/kubernetes.io/serviceaccount/ca.crt -H "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/v1/namespaces/demo-acc-sa/pods'
```

- `sh -c '...'` : fait exécuter la ligne par un shell dans le conteneur, pour que
  `$(cat ...)` lise le jeton à cet endroit et non sur ta machine.
- `-s` : curl n'affiche pas sa barre de progression.
- `--cacert` : le certificat d'autorité avec lequel curl vérifie celui de l'API server.
- `-H` : ajoute l'en-tête HTTP qui porte le jeton.

```console
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "pods is forbidden: User \"system:serviceaccount:demo-acc-sa:acc-lecteur\" cannot list resource \"pods\" in API group \"\" in the namespace \"demo-acc-sa\"",
  "reason": "Forbidden",
  "details": {
    "kind": "pods"
  },
  "code": 403
}
```

Le code est 403 et non 401 : l'identité est reconnue, le droit manque. Accorde-lui la
lecture des Pods du namespace, puis rejoue la requête en n'affichant que le code HTTP.

```bash
kubectl -n demo-acc-sa create role acc-lecture-pods --verb=get,list --resource=pods
kubectl -n demo-acc-sa create rolebinding acc-lecteur-lit-pods --role=acc-lecture-pods --serviceaccount=demo-acc-sa:acc-lecteur
kubectl -n demo-acc-sa exec client -- sh -c 'curl -s -o /dev/null -w "%{http_code}\n" --cacert /var/run/secrets/kubernetes.io/serviceaccount/ca.crt -H "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/v1/namespaces/demo-acc-sa/pods'
```

- `--verb=get,list` : les verbes que le rôle autorise.
- `--resource=pods` : la ressource sur laquelle ils portent.
- `--role` : le rôle que la liaison accorde.
- `--serviceaccount=demo-acc-sa:acc-lecteur` : le bénéficiaire, sous la forme
  `namespace:nom`.
- `-o /dev/null` : curl jette le corps de la réponse.
- `-w "%{http_code}\n"` : curl affiche à la place le code HTTP reçu.

```console
role.rbac.authorization.k8s.io/acc-lecture-pods created
rolebinding.rbac.authorization.k8s.io/acc-lecteur-lit-pods created
200
```

Le même jeton, sans redémarrage du Pod, obtient maintenant 200 : le droit est attaché au
compte, pas au jeton. Lance enfin un Pod qui refuse le montage automatique.

```bash
kubectl -n demo-acc-sa run muet --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"automountServiceAccountToken":false}}' -- pause
kubectl -n demo-acc-sa wait --for=condition=Ready pod/muet --timeout=60s
kubectl -n demo-acc-sa exec muet -- ls /var/run/secrets/kubernetes.io/serviceaccount
kubectl -n demo-acc-sa get pod muet -o jsonpath='{.spec.serviceAccountName}{"\n"}'
```

- `-o jsonpath='{.spec.serviceAccountName}{"\n"}'` : n'affiche que le compte de service
  du Pod.

```console
pod/muet created
pod/muet condition met
ls: /var/run/secrets/kubernetes.io/serviceaccount: No such file or directory
command terminated with exit code 1
default
```

Le Pod `muet` a toujours un ServiceAccount, `default`, mais plus aucun jeton à présenter.
Supprime le namespace.

```bash
kubectl delete namespace demo-acc-sa
```

```console
namespace "demo-acc-sa" deleted
```

## Idée reçue

« Le ServiceAccount `default` a des droits par défaut, c'est pour cela que les Pods
fonctionnent. » Il n'en a aucun, hormis la découverte de l'API accordée à toute identité
authentifiée. La plupart des Pods fonctionnent parce qu'ils n'appellent jamais l'API
server. Le danger vient de l'inverse : un administrateur pressé lie un rôle large à
`default`, et tous les Pods du namespace en héritent sans que personne l'ait décidé.

## Relances probables

- **Comment donne-t-on des droits à un ServiceAccount ?** Avec un RoleBinding ou un
  ClusterRoleBinding dont le sujet est de type `ServiceAccount`, avec son nom et son
  namespace. Les quatre objets de RBAC sont décrits dans [[acc-rbac-objets]].
- **Que contient le jeton, et combien de temps vit-il ?** C'est un JWT signé par l'API
  server et lié au Pod. Le kubelet le demande pour une heure et le renouvelle, mais sur le
  laboratoire le jeton monté d'office n'expire en réalité qu'au bout d'un an. La raison
  est dans [[acc-jetons-serviceaccount]].
- **Un ServiceAccount sert-il à autre chose qu'à appeler l'API ?** Oui. Il peut porter des
  `imagePullSecrets` que ses Pods utilisent pour tirer leurs images, et son jeton peut
  prouver l'identité du Pod à un service extérieur, ce que décrit
  [[acc-oidc-identite-workload]].

## Sources

- #link https://kubernetes.io/docs/concepts/security/service-accounts/ — Service Accounts : un compte de service est une identité non humaine, de portée namespace, comparée aux utilisateurs dans un tableau.
- #link https://kubernetes.io/docs/concepts/security/service-accounts/#default-service-accounts — Service Accounts, section « Default service accounts » : le compte `default` de chaque namespace, recréé s'il est supprimé, sans autre droit que la découverte de l'API.
- #link https://kubernetes.io/docs/concepts/security/service-accounts/#assign-to-pod — Service Accounts, section « Assign a ServiceAccount to a Pod » : le jeton de courte durée obtenu par l'API TokenRequest et monté en volume projeté, et le champ `automountServiceAccountToken`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#service-account-tokens — Authenticating, section « Service account tokens » : le nom `system:serviceaccount:(NAMESPACE):(SERVICEACCOUNT)` et les deux groupes attribués.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#opt-out-of-api-credential-automounting — Configure Service Accounts for Pods, section « Opt out of API credential automounting » : le refus du montage sur le compte ou sur le Pod, le Pod ayant priorité.
- #link https://kubernetes.io/docs/tasks/run-application/access-api-from-pod/#directly-accessing-the-rest-api — Accessing the Kubernetes API from a Pod, section « Directly accessing the REST API » : les trois fichiers montés, le jeton, le certificat de la CA et le namespace.
- #link https://kubernetes.io/docs/tasks/run-application/access-api-from-pod/#without-using-a-proxy — Accessing the Kubernetes API from a Pod, section « Without using a proxy » : l'appel de l'API avec curl depuis un conteneur, avec ces trois fichiers.
