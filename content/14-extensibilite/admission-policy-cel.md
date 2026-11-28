---
id: ext-admission-policy
titre: "Quand remplaces-tu un webhook d'admission par une ValidatingAdmissionPolicy ?"
niveau: 4
tags: [admission, cel, politique]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tes connaissances sur l'admission sont à jour, et si tu sais choisir
l'outil le moins risqué. La réponse qui l'inquiète déploie un serveur de webhook pour
vérifier un label, alors que l'API server sait évaluer cette règle lui-même depuis
plusieurs versions.

## Réponse en 30 secondes

Une ValidatingAdmissionPolicy est une règle d'admission écrite en CEL et évaluée dans
l'API server, stable depuis Kubernetes 1.30. Elle fait le travail d'un webhook validating
sans serveur, sans certificat et sans appel réseau, donc sans la panne qui va avec. La
politique porte la logique, et un objet séparé, le binding, dit où elle s'applique et avec
quel effet : refuser, avertir ou tracer dans l'audit. Je la choisis quand la règle se
décide à partir de la requête, de l'objet, de son namespace et de paramètres. Je garde un
webhook quand la décision dépend d'un système externe. Dans les deux cas je pense aux
sous-ressources : une règle sur `deployments` ne voit pas une écriture sur
`deployments/scale`.

## Comprendre

Sur le laboratoire, une règle interdit plus de trois réplicas par Deployment dans le
namespace `demo-ext`. `kubectl create deployment gros --replicas=5` y est refusé avec ton
propre message, et le cluster ne contient pourtant aucun Pod de webhook, aucun Service,
aucun certificat. La règle tient en deux objets de l'API, et c'est l'API server qui
l'évalue.

```diagram
type: blocks
caption: Un webhook place un Service, un Pod et un certificat sur le chemin de chaque écriture. Une politique CEL est évaluée en mémoire par l'API server.
nodes:
  - {id: kubectl, label: kubectl, sub: "create deployment", at: [1, 1], style: ext}
  - {id: api, label: admission, sub: "étape de validation", at: [2, 1]}
  - {id: vap, label: politique CEL, sub: "évaluée sur place", at: [2, 2], style: accent}
  - {id: svc, label: Service, sub: "appel HTTPS", at: [3, 1], style: muted}
  - {id: pod, label: Pod du webhook, sub: "certificat, réplicas", at: [4, 1], style: muted}
groups:
  - {label: kube-apiserver, from: [2, 1], to: [2, 2]}
edges:
  - kubectl -> api
  - api => vap: expression CEL
  - api --> svc: webhook
  - svc --> pod
```

Le premier objet, `ValidatingAdmissionPolicy`, contient la logique. `matchConstraints`
nomme les ressources et les opérations concernées, et `validations` liste des expressions
CEL, pour Common Expression Language, le langage d'expressions sans effet de bord déjà utilisé par les règles de validation
des CRD. Une expression dispose de variables : `object` pour l'objet soumis, `oldObject`
pour l'ancien, `request` pour les attributs de la requête, `namespaceObject` pour le
namespace, `params` pour un objet de paramètres. Si elle rend `false`, la validation
échoue.

Le second objet, `ValidatingAdmissionPolicyBinding`, rend la politique active. Sans
binding, une politique n'a aucun effet. Le binding choisit le périmètre, par exemple avec
un `namespaceSelector`, et les `validationActions` : `Deny` refuse la requête, `Warn`
renvoie un avertissement au client, `Audit` inscrit l'échec dans l'événement d'audit. Cette
séparation permet à une équipe plateforme d'écrire une politique une fois et de la lier
différemment selon les environnements, d'abord en `Warn`, puis en `Deny`.

Ce que tu gagnes par rapport à un webhook tient à l'endroit où la règle s'exécute. Il n'y
a plus d'appel réseau, donc plus de latence ajoutée par un aller-retour, plus de
certificat qui expire, plus de `failurePolicy` à arbitrer pour le cas où le serveur est
arrêté. Le champ `failurePolicy` existe encore sur une politique, mais il traite un autre
cas : une expression qui produit une erreur à l'évaluation ou une politique mal
configurée. L'API server vérifie aussi les types à la création : une expression qui cite
un champ inexistant est signalée dans `status.typeChecking`, avant d'avoir refusé quoi que
ce soit.

La limite est celle du langage. Une expression CEL ne voit que ce qu'on lui fournit : elle
ne peut pas appeler un registre d'images, interroger une base ou lire un objet quelconque
du cluster. Dès que la décision demande cela, il faut un webhook. Le projet Kubernetes
recommande l'admission en CEL chaque fois qu'elle suffit.

Un piège est commun aux deux mécanismes, et l'expérience ci-dessous le montre. Une règle
qui vise la ressource `deployments` n'est pas consultée pour une écriture sur la
sous-ressource `deployments/scale`, qui est un autre chemin de l'API. Or `kubectl scale`
et le HorizontalPodAutoscaler passent par ce chemin. Une limite de réplicas qui oublie la
sous-ressource se contourne donc avec une commande standard.

## Vérifie-le toi-même

Crée la politique et son binding, limité au namespace `demo-ext`, que tu crées avec
`kubectl create namespace demo-ext` s'il n'existe pas.

```bash
kubectl apply -f - <<'EOF'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: ext-replicas-max
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: ["apps"]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["deployments"]
  validations:
    - expression: "object.spec.replicas <= 3"
      messageExpression: "'au plus 3 réplicas ici, demandé : ' + string(object.spec.replicas)"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: ext-replicas-max-demo
spec:
  policyName: ext-replicas-max
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: demo-ext
EOF
```

- `-f -` : lit les deux manifestes sur l'entrée standard, entre les deux `EOF`.

Attends quelques secondes, puis demande cinq réplicas dans `demo-ext` et, à blanc, dans
`default`.

```bash
kubectl -n demo-ext create deployment gros --replicas=5 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n default create deployment gros --replicas=5 --dry-run=server \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
```

- `-n` : le namespace visé.
- `--replicas=5` : le nombre de Pods demandé.
- `--image=...` : l'image du conteneur ; ce qui suit `--` est sa commande.
- `--dry-run=server` : l'API server traite la requête, admission comprise, mais n'enregistre
  rien.

```console
error: failed to create deployment: deployments.apps "gros" is forbidden: ValidatingAdmissionPolicy 'ext-replicas-max' with binding 'ext-replicas-max-demo' denied request: au plus 3 réplicas ici, demandé : 5
deployment.apps/gros created (server dry run)
```

Le refus cite la politique, le binding et ton message. Hors périmètre, la requête passe.
Crée maintenant un Deployment conforme, puis essaie de le faire grossir de deux façons.
Prédis le résultat de chacune.

```bash
kubectl -n demo-ext create deployment petit --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-ext patch deployment petit --type=merge -p '{"spec":{"replicas":5}}'
kubectl -n demo-ext scale deployment petit --replicas=5
kubectl -n demo-ext get deployment petit -o jsonpath='{.spec.replicas}{"\n"}'
```

- `--type=merge` : envoie un JSON merge patch ; `-p` en donne le contenu.
- `-o jsonpath='{.spec.replicas}{"\n"}'` : n'affiche que le nombre de réplicas demandé.

```console
deployment.apps/petit created
The deployments "petit" is invalid: : ValidatingAdmissionPolicy 'ext-replicas-max' with binding 'ext-replicas-max-demo' denied request: au plus 3 réplicas ici, demandé : 5
deployment.apps/petit scaled
5
```

Le patch est refusé, et `kubectl scale` passe : il écrit sur `deployments/scale`, que la
politique ne vise pas. Ramène le Deployment à deux réplicas, ajoute la sous-ressource à la
politique, puis laisse deux ou trois secondes à l'API server avant de lancer la troisième
commande : lancée dans la seconde qui suit le patch, elle passe encore.

```bash
kubectl -n demo-ext scale deployment petit --replicas=2
kubectl patch validatingadmissionpolicy ext-replicas-max --type=json \
  -p '[{"op":"add","path":"/spec/matchConstraints/resourceRules/0/resources/-","value":"deployments/scale"}]'
kubectl -n demo-ext scale deployment petit --replicas=5
```

- `--type=json` : envoie un JSON patch ; l'opération `add` sur un chemin terminé par `-`
  ajoute un élément en fin de liste.

```console
deployment.apps/petit scaled
validatingadmissionpolicy.admissionregistration.k8s.io/ext-replicas-max patched
The deployments "petit" is invalid: : ValidatingAdmissionPolicy 'ext-replicas-max' with binding 'ext-replicas-max-demo' denied request: au plus 3 réplicas ici, demandé : 5
```

La même expression sert pour les deux chemins, parce que l'objet `Scale` a lui aussi un
champ `spec.replicas`. Passe ensuite le binding en mode avertissement, en laissant là
aussi deux ou trois secondes entre le patch et la création.

```bash
kubectl patch validatingadmissionpolicybinding ext-replicas-max-demo --type=merge \
  -p '{"spec":{"validationActions":["Warn","Audit"]}}'
kubectl -n demo-ext create deployment gros --replicas=5 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
```

```console
validatingadmissionpolicybinding.admissionregistration.k8s.io/ext-replicas-max-demo patched
Warning: Validation failed for ValidatingAdmissionPolicy 'ext-replicas-max' with binding 'ext-replicas-max-demo': au plus 3 réplicas ici, demandé : 5
deployment.apps/gros created
```

Le Deployment est créé, et le client reçoit l'avertissement. Vérifie enfin le contrôle de
types avec une politique qui contient une faute de frappe.

```bash
kubectl apply -f - <<'EOF'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: ext-faute-de-frappe
spec:
  matchConstraints:
    resourceRules:
      - apiGroups: ["apps"]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["deployments"]
  validations:
    - expression: "object.spec.replicaz <= 3"
EOF
kubectl get validatingadmissionpolicy ext-faute-de-frappe \
  -o jsonpath='{.status.typeChecking.expressionWarnings[0].warning}'
```

- `-o jsonpath='{.status.typeChecking.expressionWarnings[0].warning}'` : n'affiche que le
  texte du premier avertissement du contrôle de types.

```console
validatingadmissionpolicy.admissionregistration.k8s.io/ext-faute-de-frappe created
apps/v1, Kind=Deployment: ERROR: <input>:1:12: undefined field 'replicaz'
 | object.spec.replicaz <= 3
 | ...........^
```

La politique est acceptée, mais son statut dit que le champ `replicaz` n'existe pas dans
un Deployment. Le contrôle de types a lieu après l'acceptation de la politique : si la
dernière commande n'affiche rien, relance-la quelques secondes plus tard. Supprime ce que tu as créé, le binding en premier.

```bash
kubectl delete validatingadmissionpolicybinding ext-replicas-max-demo
kubectl delete validatingadmissionpolicy ext-replicas-max ext-faute-de-frappe
kubectl -n demo-ext delete deployment gros petit
```

## Idée reçue

« Une politique sur les Deployments couvre toutes les façons de modifier un Deployment. »
Elle couvre les écritures sur la ressource `deployments`. Les sous-ressources, dont
`scale` et `status`, sont des chemins distincts qu'il faut nommer dans les règles.
L'expérience le montre : `kubectl scale` a porté le Deployment à cinq réplicas malgré une
politique en `Deny`. La remarque vaut à l'identique pour les `rules` d'un webhook.

## Relances probables

- **Comment rendre la limite configurable par namespace ?** Avec `paramKind` dans la
  politique et `paramRef` dans le binding. L'expression lit alors `params`, un ConfigMap ou
  une ressource personnalisée, et chaque binding désigne ses propres paramètres.
- **Et pour modifier un objet à l'admission, sans webhook ?** La MutatingAdmissionPolicy
  fait la même chose côté mutation, en CEL, et elle est stable depuis Kubernetes 1.36.
- **Une politique peut-elle verrouiller le cluster ?** Elle peut refuser des écritures
  légitimes si l'expression est fausse. En revanche les politiques et leurs bindings sont
  exemptés d'admission par politique, donc tu peux toujours corriger ou supprimer la règle
  fautive.
- **Que reste-t-il aux webhooks ?** Les décisions qui demandent un appel externe ou une
  logique que CEL n'exprime pas. Leur fonctionnement et leurs risques sont décrits dans
  [[ext-webhooks]].

## Ce qui distingue une réponse senior

Une réponse senior parle du déploiement de la règle autant que de la règle. Elle introduit
toute nouvelle politique avec `validationActions: [Warn, Audit]`, mesure combien de
requêtes existantes la violeraient, puis seulement passe en `Deny` : sur le laboratoire,
la métrique `apiserver_validating_admission_policy_check_total` de l'API server compte ces
évaluations par politique, par binding et par action. Elle énumère les chemins d'écriture
avant d'écrire `matchConstraints`, sous-ressources comprises, parce qu'une règle
contournable par `kubectl scale` donne une fausse assurance. Elle sait aussi que
l'admission ne juge que les écritures à venir : les objets déjà présents qui violent la
règle restent en place, et il faut un audit séparé pour les trouver. Enfin elle garde les
webhooks pour ce qu'eux seuls savent faire, et compte chaque webhook retiré comme une
dépendance en moins sur le chemin d'écriture de l'API.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/ — Validating Admission Policy : alternative déclarative et intégrée aux webhooks validating, stable depuis la v1.30 ; une politique sans binding n'a pas d'effet.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#validation-actions — même page, section « Validation actions » : `Deny`, `Warn`, `Audit`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#failure-policy — même page, section « Failure Policy » : le traitement des erreurs d'évaluation et de configuration.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#validation-expression — même page, section « Validation Expression » : les variables `object`, `oldObject`, `request`, `params`, `namespaceObject`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#type-checking — même page, section « Type checking » : le contrôle des types et le champ `status.typeChecking`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#parameter-resources — même page, section « Parameter resources » : `paramKind` et `paramRef`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#api-kinds-exempt-from-admission-validation — même page, section « API kinds exempt from admission validation » : politiques et bindings échappent à l'admission par politique.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#matching-requests-rules — Dynamic Admission Control, section « Matching requests: rules » : `"*"` désigne les ressources sans leurs sous-ressources, qui se nomment à part.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#choose-admission-mechanism — Admission Webhook Good Practices, section « Choose an admission control mechanism » : le projet recommande l'admission en CEL quand elle suffit.
- #link https://kubernetes.io/docs/reference/access-authn-authz/mutating-admission-policy/ — Mutating Admission Policy : l'équivalent pour la mutation, en CEL.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `MutatingAdmissionPolicy` est stable depuis la v1.36.
