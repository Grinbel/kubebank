---
id: ext-crd-schema
titre: "Comment une CRD valide-t-elle ses objets, et à quoi servent ses sous-ressources `status` et `scale` ?"
niveau: 3
tags: [crd, validation, cel, sous-ressources]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà conçu une CRD sérieuse ou seulement appliqué celles des
autres. Il attend que tu saches ce que le schéma refuse sans une ligne de code, où placer
une règle qui croise deux champs, et pourquoi `status` s'écrit par un chemin séparé.

## Réponse en 30 secondes

Une CRD porte, pour chaque version, un schéma OpenAPI v3 que l'API server applique à
chaque écriture : types, champs obligatoires, bornes, valeurs par défaut. Un champ absent
du schéma est retiré avant stockage. Pour une règle qui croise plusieurs champs ou qui
compare l'ancienne valeur à la nouvelle, j'ajoute des règles CEL sous
`x-kubernetes-validations`, évaluées dans l'API server, sans webhook. La sous-ressource
`status` sépare les écritures : l'utilisateur écrit `spec`, le contrôleur écrit `status`
par un chemin à part, avec des droits distincts, et `metadata.generation` n'augmente
pas quand seuls `metadata` ou `status` changent. La sous-ressource `scale` expose le
nombre de réplicas sous la forme standard qu'attendent `kubectl scale` et
l'autoscaler horizontal, le HorizontalPodAutoscaler.

## Comprendre

Sur le laboratoire, la CRD `sites.ext.kubebank.example` décrit un site web : une image, un
nombre de réplicas entre 1 et 5, un drapeau `public` et un domaine. Tu envoies un `Site`
avec `replicas: 9`. L'API server répond `should be less than or equal to 5` et n'écrit
rien dans etcd. Personne n'a programmé ce refus : il vient du schéma.

Le schéma d'une CRD doit être structurel, ce qui veut dire que chaque champ y déclare son
type. Cette contrainte permet trois traitements. Le premier est la validation : `type`,
`required`, `minimum`, `maximum`, `pattern` ou `enum` sont vérifiés à chaque création et à
chaque mise à jour. Le deuxième est le pruning, l'élagage : un champ que le schéma ne
connaît pas est retiré de l'objet avant stockage, comme pour un type natif. `kubectl`
demande par défaut à l'API server une validation stricte, donc une faute de frappe comme
`replcas` est refusée avec un message clair. Un client moins strict verrait le champ
disparaître en silence. Le troisième est le defaulting : le mot-clé `default` remplit les
champs absents, et l'objet stocké est complet.

Un schéma OpenAPI ne sait pas dire « un site public doit avoir un domaine », parce que la
règle porte sur deux champs. C'est le rôle des règles de validation écrites en CEL, pour
Common Expression Language, un petit langage d'expressions sans effet de bord. Une règle se
place sous `x-kubernetes-validations`, à l'endroit du schéma qu'elle concerne, et la
variable `self` y désigne la valeur à cet endroit. Quand l'expression mentionne `oldSelf`,
la règle devient une règle de transition : elle compare l'ancienne valeur à la nouvelle et
ne s'applique qu'aux mises à jour où le champ a une valeur avant et après. La règle
`self == oldSelf` posée sur `domaine` interdit donc de remplacer un domaine par un autre.
Elle n'interdit pas de retirer le champ : pour cela, il faut une règle sur le parent, comme
`!has(oldSelf.domaine) || has(self.domaine)`. Ces règles sont stables depuis Kubernetes
1.29 et tournent dans l'API server, donc sans serveur à maintenir ni panne possible d'un
webhook.

Les sous-ressources répondent à une autre question : qui écrit quoi. Sans sous-ressource
`status`, l'objet entier s'écrit par un seul chemin, et un utilisateur peut écraser l'état
publié par le contrôleur, ou l'inverse. Avec elle, l'objet a plusieurs portes.

```diagram
type: blocks
caption: Un même objet Site et trois chemins d'écriture. Chaque chemin ne modifie qu'une partie de l'objet, donc chaque acteur reçoit un droit RBAC distinct.
nodes:
  - {id: user, label: utilisateur, sub: "kubectl apply", at: [1, 1], style: ext}
  - {id: ctrl, label: contrôleur, sub: "publie l'état observé", at: [1, 2], style: ext}
  - {id: hpa, label: autoscaler, sub: "ou kubectl scale", at: [1, 3], style: ext}
  - {id: main, label: "…/sites/vitrine", sub: "écrit spec, ignore status", at: [2, 1], w: 2}
  - {id: status, label: "…/sites/vitrine/status", sub: "écrit status, ignore le reste", at: [2, 2], w: 2}
  - {id: scale, label: "…/sites/vitrine/scale", sub: "écrit spec.replicas", at: [2, 3], w: 2}
  - {id: obj, label: Site vitrine, sub: "spec + status", at: [4, 2], style: accent}
edges:
  - user -> main
  - ctrl -> status
  - hpa -> scale
  - main -> obj
  - status -> obj
  - scale -> obj
```

Le chemin principal ignore toute modification de `status`, et le chemin `/status` ignore
tout sauf `status`. Le champ `metadata.generation` augmente à chaque modification, sauf
quand elle ne touche que `metadata` ou `status` : pour un Site, cela revient à un changement
de `spec`. Un contrôleur peut donc publier dans `status` la génération qu'il a traitée, et
un lecteur sait si l'état affiché correspond à la dernière demande.

La sous-ressource `scale` traduit ton objet dans le format `autoscaling/v1 Scale`. La CRD
indique trois chemins : où lire le nombre voulu, où lire le nombre observé, où lire le
sélecteur de labels. Tout outil qui sait mettre à l'échelle un Deployment sait alors mettre
à l'échelle un `Site`, sans connaître son schéma. Le sélecteur est obligatoire pour que le
HorizontalPodAutoscaler fonctionne.

Enfin `additionalPrinterColumns` choisit les colonnes de `kubectl get`. Ces colonnes sont
calculées par l'API server, pas par `kubectl`. Une CRD peut aussi déclarer plusieurs
versions, chacune avec son schéma ; ce sujet est traité dans [[ext-crd-versions]].

## Vérifie-le toi-même

Installe la CRD complète dans le namespace `demo-ext`, que tu crées avec
`kubectl create namespace demo-ext` s'il n'existe pas.

```bash
kubectl apply -f - <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: sites.ext.kubebank.example
spec:
  group: ext.kubebank.example
  scope: Namespaced
  names:
    plural: sites
    singular: site
    kind: Site
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          required: [spec]
          properties:
            spec:
              type: object
              required: [image]
              x-kubernetes-validations:
                - rule: "!self.public || has(self.domaine)"
                  message: "un site public doit déclarer un domaine"
              properties:
                image:
                  type: string
                replicas:
                  type: integer
                  minimum: 1
                  maximum: 5
                  default: 1
                public:
                  type: boolean
                  default: false
                domaine:
                  type: string
                  x-kubernetes-validations:
                    - rule: "self == oldSelf"
                      message: "le domaine ne se change pas une fois posé"
            status:
              type: object
              properties:
                readyReplicas:
                  type: integer
                selector:
                  type: string
      subresources:
        status: {}
        scale:
          specReplicasPath: .spec.replicas
          statusReplicasPath: .status.readyReplicas
          labelSelectorPath: .status.selector
      additionalPrinterColumns:
        - name: Voulus
          type: integer
          jsonPath: .spec.replicas
        - name: Prêts
          type: integer
          jsonPath: .status.readyReplicas
        - name: Domaine
          type: string
          jsonPath: .spec.domaine
        - name: Age
          type: date
          jsonPath: .metadata.creationTimestamp
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

Crée un `Site` qui ne donne que son image, puis relis sa `spec`. Prédis les champs que tu
y trouveras.

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: vitrine
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
EOF
kubectl -n demo-ext get site vitrine -o jsonpath='{.spec}{"\n"}'
```

- `-n demo-ext` : le namespace de l'objet.
- `-o jsonpath='{.spec}{"\n"}'` : n'affiche que le champ `spec`, suivi d'un retour à la ligne.

```console
site.ext.kubebank.example/vitrine created
{"image":"registry.k8s.io/e2e-test-images/agnhost:2.53","public":false,"replicas":1}
```

Les deux valeurs par défaut ont été ajoutées par l'API server. Provoque maintenant trois
refus : une borne dépassée, un champ mal orthographié, une règle CEL violée.

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: trop-gros
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
  replicas: 9
EOF
```

```console
The Site "trop-gros" is invalid: spec.replicas: Invalid value: 9: spec.replicas in body should be less than or equal to 5
```

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: faute
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
  replcas: 2
EOF
```

```console
Error from server (BadRequest): error when creating "STDIN": Site in version "v1" cannot be handled as a Site: strict decoding error: unknown field "spec.replcas"
```

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: public-sans-domaine
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
  public: true
EOF
```

```console
The Site "public-sans-domaine" is invalid: spec: Invalid value: un site public doit déclarer un domaine
```

Le troisième message est celui que tu as écrit dans la CRD. Teste la règle de transition :
pose un domaine sur `vitrine`, puis essaie de le changer.

```bash
kubectl -n demo-ext patch site vitrine --type=merge -p '{"spec":{"domaine":"vitrine.example"}}'
kubectl -n demo-ext patch site vitrine --type=merge -p '{"spec":{"domaine":"autre.example"}}'
```

- `--type=merge` : envoie un JSON merge patch ; une ressource définie par CRD n'accepte pas
  le strategic merge patch des types natifs.
- `-p '...'` : le contenu du patch, ici le seul champ à modifier.

```console
site.ext.kubebank.example/vitrine patched
The Site "vitrine" is invalid: spec.domaine: Invalid value: "autre.example": le domaine ne se change pas une fois posé
```

Le premier patch passe parce qu'une règle de transition ne s'applique pas quand le champ
n'avait pas de valeur. Pour la même raison, un patch qui retirerait `domaine` passerait
aussi. Écris maintenant dans `status`, d'abord par le chemin principal, puis par la
sous-ressource, et lis `metadata.generation` après coup.

```bash
kubectl -n demo-ext patch site vitrine --type=merge -p '{"status":{"readyReplicas":1}}'
kubectl -n demo-ext patch site vitrine --subresource=status --type=merge \
  -p '{"status":{"readyReplicas":1,"selector":"app=vitrine"}}'
kubectl -n demo-ext get site vitrine -o jsonpath='{.metadata.generation}{"\n"}'
```

- `--subresource=status` : adresse la requête au chemin `/status` de l'objet au lieu du
  chemin principal.

```console
site.ext.kubebank.example/vitrine patched (no change)
site.ext.kubebank.example/vitrine patched
2
```

Le chemin principal a ignoré le `status`. La génération vaut 2 : la création, puis l'ajout
du domaine ; l'écriture du `status` ne l'a pas changée. Termine par la mise à l'échelle.

```bash
kubectl -n demo-ext scale site vitrine --replicas=3
kubectl -n demo-ext get sites
kubectl get --raw /apis/ext.kubebank.example/v1/namespaces/demo-ext/sites/vitrine/scale
kubectl -n demo-ext scale site vitrine --replicas=8
```

- `--replicas=3` : le nombre de réplicas demandé, que `kubectl scale` écrit par la
  sous-ressource `scale`.
- `--raw` : envoie une requête GET au chemin d'API donné et affiche la réponse brute.

```console
site.ext.kubebank.example/vitrine scaled
NAME      VOULUS   PRÊTS   DOMAINE           AGE
vitrine   3        1       vitrine.example   1s
{"kind":"Scale","apiVersion":"autoscaling/v1","metadata":{"name":"vitrine","namespace":"demo-ext","uid":"92ee8dcf-1310-438e-b6e6-224be9bde180","resourceVersion":"13461","creationTimestamp":"2026-11-27T21:19:15Z"},"spec":{"replicas":3},"status":{"replicas":1,"selector":"app=vitrine"}}
The Site "vitrine" is invalid: spec.replicas: Invalid value: 8: spec.replicas in body should be less than or equal to 5
```

`kubectl scale` ne connaît pas le type `Site` : il a écrit dans l'objet `Scale`, et l'API
server a reporté la valeur dans `spec.replicas`. La borne du schéma s'applique aussi par ce
chemin, d'où le dernier refus.

Les questions suivantes du chapitre réutilisent cette CRD et l'objet `vitrine`. Quand tu
as fini, `kubectl delete crd sites.ext.kubebank.example` retire le type et ses objets, et
`kubectl delete namespace demo-ext` retire le namespace.

## Idée reçue

« Pour valider une ressource personnalisée, il faut un webhook d'admission. » C'était vrai
pour les règles qui croisent plusieurs champs avant les règles CEL. Aujourd'hui le schéma
et `x-kubernetes-validations` couvrent la plupart des besoins, transitions interdites
comprises. Un webhook reste nécessaire quand la décision dépend d'un autre objet ou d'un système
externe, parce qu'une règle CEL de CRD ne voit que l'objet validé.

## Relances probables

- **Que se passe-t-il pour les objets existants quand tu durcis le schéma ?** Ils restent
  stockés tels quels. Le validation ratcheting, stable depuis la 1.33, accepte une mise à
  jour qui ne touche pas la partie devenue invalide. Pour la plupart des contraintes du
  schéma, la règle ne s'impose donc qu'aux valeurs modifiées.
- **Une règle CEL peut-elle coûter cher ?** Oui. L'API server estime le coût de chaque
  règle à la création de la CRD et refuse celles qui pourraient être trop lentes. Borner
  les chaînes et les listes avec `maxLength` et `maxItems` évite ce refus.
- **Pourquoi le contrôleur ne doit-il pas écrire dans `spec` ?** Parce que `spec` est la
  demande de l'utilisateur et `status` l'observation du contrôleur. Les mélanger crée des
  conflits d'écriture, voir [[ext-ssa]] et [[ext-controleur]].
- **Et si la validation dépend d'un autre objet ?** Il faut alors une politique ou un
  webhook d'admission, voir [[ext-admission-policy]] et [[ext-webhooks]].

## Sources

- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#specifying-a-structural-schema — Extend the Kubernetes API with CustomResourceDefinitions, section « Specifying a structural schema » : le schéma structurel est obligatoire en `apiextensions.k8s.io/v1`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#field-pruning — même page, section « Field pruning » : un champ inconnu du schéma est retiré avant stockage, et kubectl le refuse en amont.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#validation-rules — même page, section « Validation rules » : les règles CEL de `x-kubernetes-validations`, stables depuis la v1.29, la variable `self`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#transition-rules — même page, section « Transition rules » : une règle qui cite `oldSelf` ne s'applique qu'aux mises à jour où l'ancienne et la nouvelle valeur existent ; posée sur un champ facultatif, elle ne voit ni son ajout ni son retrait, qui se contrôlent par une règle sur le parent.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#resource-use-by-validation-functions — même page, section « Resource use by validation functions » : l'estimation du coût des règles et l'intérêt de borner les tailles.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#validation-ratcheting — même page, section « Validation ratcheting » : une mise à jour est acceptée si la partie invalide n'a pas été modifiée.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#defaulting — même page, section « Defaulting » : les valeurs par défaut déclarées dans le schéma.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#subresources — même page, section « Subresources » : ce que chaque chemin ignore, la règle d'incrément de `metadata.generation`, les trois chemins de la sous-ressource `scale` et le sélecteur exigé par l'HPA.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#additional-printer-columns — même page, section « Additional printer columns » : les colonnes de `kubectl get` sont produites par l'API server.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#setting-the-field-validation-level — Kubernetes API Concepts, section « Validation for unrecognized or duplicate fields » : les niveaux `Ignore`, `Warn` et `Strict` de validation des champs.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/ — kubectl apply : l'option `--validate` vaut `strict` par défaut et s'appuie sur la validation côté serveur.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#advanced-features-and-flexibility — Custom Resources, section « Advanced features and flexibility » : le strategic merge patch n'est pas pris en charge par les CRD.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `CRDValidationRatcheting` est stable depuis la v1.33.
