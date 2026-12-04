---
id: sec-validating-admission-policy
titre: "Qu'est-ce qu'une ValidatingAdmissionPolicy, et quand lui préférer un webhook, Kyverno ou Gatekeeper ?"
niveau: 3
tags: [admission, cel, politique, webhook]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir comment tu imposes une règle maison à un cluster, et si tu choisis
l'outil selon le besoin plutôt que par habitude. La réponse qui l'inquiète installe un
moteur de politiques complet pour exiger un label, ou ignore que l'API server sait
évaluer une règle sans aucun composant externe.

## Réponse en 30 secondes

Une ValidatingAdmissionPolicy est une règle d'admission écrite en CEL, un langage
d'expressions, et évaluée dans l'API server lui-même. Elle est stable depuis la version
1.30. Elle tient en deux objets : la politique porte les expressions, et un binding dit où
elle s'applique et avec quel effet, refuser, avertir ou auditer. Par rapport à un webhook,
il n'y a ni serveur à maintenir, ni certificat, ni appel réseau sur le chemin des
écritures. Sa limite est de ne juger que la requête reçue : elle n'appelle aucun service
et ne scanne pas l'existant. Au-delà, je passe à Kyverno ou à Gatekeeper, qui sont des
webhooks. Pour vérifier une signature d'image, Kyverno suffit ; Gatekeeper a besoin d'un
fournisseur de données externe.

## Comprendre

Sur le laboratoire, la politique `sec-deploiement-encadre` contient deux expressions :
un Deployment doit porter le label `equipe`, et il ne demande pas plus de cinq réplicas.
Un binding la limite au namespace `demo-sec-vap`. Un Deployment sans label y est refusé
avec ton propre message, et le même Deployment passe dans le namespace voisin. Aucun Pod
supplémentaire ne tourne pour rendre ce verdict.

```diagram
type: blocks
caption: La politique CEL est évaluée dans l'API server. Un webhook, lui, ajoute un appel réseau vers un service à maintenir sur le chemin de chaque écriture.
nodes:
  - {id: client, label: kubectl, sub: "crée un Deployment", at: [1, 1], style: ext}
  - {id: vap, label: ValidatingAdmissionPolicy, sub: "expressions CEL, en mémoire", at: [2, 1], style: accent}
  - {id: hook, label: webhook validant, sub: "appel HTTPS sortant", at: [3, 1]}
  - {id: etcd, label: etcd, at: [4, 1], style: store}
  - {id: svc, label: Kyverno ou Gatekeeper, sub: "Pods, certificat, disponibilité", at: [3, 2], style: muted}
groups:
  - {label: "kube-apiserver, phase de validation", from: [2, 1], to: [3, 1]}
edges:
  - client -> vap
  - vap -> hook: accepté
  - hook -> etcd: accepté
  - hook <-> svc: AdmissionReview
```

CEL, pour Common Expression Language, est un langage d'expressions : une expression
reçoit des variables et rend une valeur, ici vrai ou faux. L'API server
fournit `object`, l'objet envoyé, `oldObject`, l'objet avant modification, `request`, les
attributs de la requête, `namespaceObject`, le namespace visé, et `params` si la politique
est paramétrée. Une expression fausse déclenche l'action du binding.

La séparation en deux objets a une raison. La politique dit quoi vérifier et sur quels
types d'objets, par `matchConstraints`. Le binding dit où et comment : sa
`namespaceSelector` choisit les namespaces, et ses `validationActions` valent `Deny`,
`Warn` ou `Audit`. Tu peux donc écrire une règle une fois, la poser en `Warn` partout
pour mesurer, puis en `Deny` namespace par namespace. Sans binding, une politique n'a
aucun effet.

L'API server vérifie aussi les types. À la création, il confronte chaque expression au
schéma des objets visés et range les erreurs dans `status.typeChecking` : un champ mal
orthographié se voit avant le premier refus. Le champ `failurePolicy` décide du sort
d'une requête quand l'expression échoue à s'évaluer, et vaut `Fail` par défaut.

| Besoin | Outil |
|---|---|
| valider un champ de l'objet envoyé | ValidatingAdmissionPolicy |
| compléter un objet par une règle simple | MutatingAdmissionPolicy, stable depuis la 1.36 |
| appeler un service externe | webhook : le tien, Kyverno ou Gatekeeper |
| vérifier la signature d'une image | Kyverno, ou Gatekeeper avec un fournisseur de données externe |
| générer des ressources, nettoyer, appliquer aux objets déjà là | Kyverno |
| auditer l'existant, règles en Rego, données externes | Gatekeeper |

Kyverno et Gatekeeper sont deux moteurs de politiques qui s'installent dans le cluster et
reçoivent les requêtes par des webhooks. Kyverno s'écrit en YAML et en CEL ; il valide,
modifie, génère et supprime des ressources, vérifie des images, et produit des rapports
sur les objets existants. Gatekeeper exécute des politiques décrites par deux types
d'objets, ConstraintTemplate et Constraint, avec le moteur Open Policy Agent et son
langage Rego, et il audite les ressources déjà présentes. Il ne lit pas lui-même un
registre : pour une signature, il interroge un fournisseur de données externe, un service
à part comme Ratify ou le fournisseur Cosign de la communauté. Les deux savent aujourd'hui
s'appuyer sur CEL, et Gatekeeper peut générer des ValidatingAdmissionPolicy à partir de
ses propres modèles.

## Vérifie-le toi-même

Crée deux namespaces, puis la politique et son binding. Ce sont des objets de portée
cluster : le binding est ce qui les cantonne au namespace `demo-sec-vap`.

```bash
kubectl create namespace demo-sec-vap
kubectl create namespace demo-sec-temoin
kubectl apply -f - <<'EOF'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: sec-deploiement-encadre
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["deployments"]
  validations:
  - expression: "has(object.metadata.labels) && 'equipe' in object.metadata.labels"
    message: "un Deployment doit porter le label equipe"
  - expression: "object.spec.replicas <= 5"
    messageExpression: "'5 replicas au plus, ' + string(object.spec.replicas) + ' demandes'"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: sec-deploiement-encadre-demo
spec:
  policyName: sec-deploiement-encadre
  validationActions: ["Deny"]
  matchResources:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: demo-sec-vap
EOF
```

- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Attends une quinzaine de secondes que l'API server charge la politique. Prédis ensuite le
sort du même Deployment sans label dans les deux namespaces.

```bash
kubectl -n demo-sec-vap create deployment web --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-sec-temoin create deployment web --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --dry-run=server -- /agnhost pause
```

- `-n demo-sec-vap` : le namespace visé par le binding ; `-n demo-sec-temoin` : un
  namespace qu'il ne vise pas.
- `--image=...` : l'image de test ; `--` introduit la commande du conteneur.
- `--dry-run=server` : l'API server joue toute l'admission mais n'enregistre rien.

```console
error: failed to create deployment: deployments.apps "web" is forbidden: ValidatingAdmissionPolicy 'sec-deploiement-encadre' with binding 'sec-deploiement-encadre-demo' denied request: un Deployment doit porter le label equipe
deployment.apps/web created (server dry run)
```

Le refus cite la politique, le binding et ton message. Crée maintenant un Deployment
conforme, puis demande neuf réplicas de deux façons : en modifiant le Deployment, puis
avec `kubectl scale`. Prédis le résultat de chacune.

```bash
kubectl apply -n demo-sec-vap -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    equipe: paiement
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
      - name: agnhost
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["pause"]
EOF
kubectl -n demo-sec-vap patch deployment web -p '{"spec":{"replicas":9}}'
kubectl -n demo-sec-vap scale deployment web --replicas=9
```

- `patch deployment web -p '...'` : modifie l'objet Deployment avec ce fragment JSON.
- `scale deployment web --replicas=9` : demande neuf réplicas par la sous-ressource
  `scale` du Deployment.

```console
deployment.apps/web created
The deployments "web" is invalid: : ValidatingAdmissionPolicy 'sec-deploiement-encadre' with binding 'sec-deploiement-encadre-demo' denied request: 5 replicas au plus, 9 demandes
deployment.apps/web scaled
```

Le `patch` est refusé, avec le message calculé par `messageExpression`. Le `scale` passe,
et le Deployment a bien neuf réplicas. La politique vise la ressource `deployments`, et
`kubectl scale` écrit dans `deployments/scale`, une sous-ressource que la règle ne cite
pas. Une seconde politique posée sur `deployments/scale`, réduite à l'expression sur
`object.spec.replicas`, ferme ce passage : sur le laboratoire, elle refuse le `scale` avec
le même message. La garder identique ne marcherait pas, parce que l'objet Scale ne porte
pas les labels du Deployment. Supprime les objets.

```bash
kubectl delete validatingadmissionpolicybinding sec-deploiement-encadre-demo
kubectl delete validatingadmissionpolicy sec-deploiement-encadre
kubectl delete namespace demo-sec-vap demo-sec-temoin
```

## Idée reçue

« Une règle sur les Deployments couvre tout ce qui modifie un Deployment. » L'expérience
montre que non : `kubectl scale`, comme un HorizontalPodAutoscaler, passe par la
sous-ressource `scale`, qui est une cible distincte pour l'admission. Une politique
d'admission se teste donc par les chemins d'écriture réels, pas seulement par
`kubectl apply`. La même vigilance vaut pour les Pods : une règle posée sur les
Deployments ne voit ni les Jobs, ni les Pods créés à la main.

## Relances probables

- **Comment déployer une nouvelle politique sans bloquer personne ?** Par un binding en
  `validationActions: ["Warn", "Audit"]`, qui renvoie un avertissement et annote le
  journal d'audit sans rien refuser. Tu passes à `Deny` quand les alertes ont cessé.
  `Deny` et `Warn` ne se combinent pas.
- **Que se passe-t-il si l'expression plante, par exemple sur un champ absent ?** Le
  `failurePolicy` de la politique décide : `Fail` rejette la requête, `Ignore` la laisse
  passer. C'est pour cela que l'expression commence par `has(object.metadata.labels)`.
- **Pourquoi ne pas tout faire avec Pod Security Admission ?** Parce qu'il ne connaît que
  trois profils fixes, décrits dans [[sec-pod-security-admission]]. Une règle sur un
  label, un registre d'images ou un nombre de réplicas demande une politique à toi.
- **Où cette politique s'exécute-t-elle dans le trajet d'une requête ?** Dans la phase de
  validation de l'admission, après les mutations, comme le détaille
  [[sec-admission-controllers]]. La comparaison avec un webhook écrit par toi, latence et
  panne comprises, est dans [[ext-admission-policy]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/ — Validating Admission Policy : fonctionnalité stable depuis la v1.30, alternative déclarative et interne aux webhooks validants, écrite en CEL ; une politique et un binding au moins.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#validation-actions — même page, section « Validation actions » : `Deny`, `Warn`, `Audit`, et l'interdiction de combiner `Deny` et `Warn`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#validation-expression — même page, section « Validation Expression » : les variables `object`, `oldObject`, `request`, `params`, `namespaceObject`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#type-checking — même page, section « Type checking » : les erreurs de type rangées dans `status.typeChecking`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#failure-policy — même page, section « Failure Policy » : `Fail` ou `Ignore` quand l'évaluation échoue.
- #link https://kubernetes.io/docs/reference/using-api/cel/ — Common Expression Language in Kubernetes : les expressions CEL sont évaluées dans l'API server, ce qui en fait une alternative aux mécanismes externes comme les webhooks.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/ — Horizontal Pod Autoscaling : les Deployments et StatefulSets ont une sous-ressource `scale`, par laquelle passe la mise à l'échelle.
- #link https://kubernetes.io/docs/reference/access-authn-authz/mutating-admission-policy/ — Mutating Admission Policy : l'équivalent mutant, en CEL, par apply configuration ou JSON patch.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#MutatingAdmissionPolicy — Feature Gates : `MutatingAdmissionPolicy`, alpha en 1.30, beta en 1.34, stable et activée par défaut depuis la v1.36.
- #link https://kyverno.io/docs/introduction/ — Kyverno, Introduction : politiques en YAML et CEL, validation, mutation, génération, nettoyage, vérification d'images et rapports.
- #link https://kyverno.io/docs/introduction/how-kyverno-works/ — Kyverno, How Kyverno Works : Kyverno reçoit les requêtes par des webhooks d'admission validants et mutants.
- #link https://open-policy-agent.github.io/gatekeeper/website/docs/ — Gatekeeper, Introduction : un webhook validant et mutant qui applique des politiques exécutées par Open Policy Agent, avec ConstraintTemplate, Constraint, audit et données externes.
- #link https://open-policy-agent.github.io/gatekeeper/website/docs/externaldata/ — Gatekeeper, External Data : Gatekeeper interroge des sources externes, comme un registre d'images, par des fournisseurs de données ; la validation de signatures fait partie des usages cités, et Ratify et cosign-gatekeeper-provider figurent parmi les fournisseurs de la communauté.
- #link https://kyverno.io/docs/policy-types/image-validating-policy/ — Kyverno, ImageValidatingPolicy : la politique qui vérifie les signatures et les attestations des images.
- #link https://open-policy-agent.github.io/gatekeeper/website/docs/validating-admission-policy/ — Gatekeeper, Validating Admission Policy : Gatekeeper accepte CEL dans ses modèles et peut générer des ValidatingAdmissionPolicy.
