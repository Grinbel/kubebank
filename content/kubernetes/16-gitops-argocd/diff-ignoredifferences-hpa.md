---
id: gitops-diff-ignoredifferences
titre: "Une Application reste OutOfSync juste après un sync réussi : pourquoi, et que fais-tu d'un HPA qui modifie les réplicas ?"
niveau: 3
tags: [argocd, diff, hpa, ignoredifferences]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a exploité Argo CD assez longtemps pour rencontrer une
dérive qui ne se résout jamais. La réponse qui inquiète est « on relance le sync » ou
« on désactive le self-heal ». La bonne réponse identifie deux acteurs qui écrivent le
même champ, puis choisit lequel des deux en est le propriétaire.

## Réponse en 30 secondes

Une Application reste `OutOfSync` après un sync quand un autre acteur réécrit un champ que
Git définit : un contrôleur, un webhook d'admission qui modifie l'objet, ou une valeur
que Kubernetes normalise. Le cas classique est le HPA, l'autoscaler horizontal, qui écrit
`spec.replicas` d'un Deployment alors que le manifeste de Git fixe aussi ce champ. Sans
self-heal, l'Application est `OutOfSync` en permanence. Avec self-heal, Argo CD et le HPA
se corrigent l'un l'autre sans fin. Le bon remède est de retirer `replicas` du manifeste,
puisque le HPA en est le vrai propriétaire. Sinon, `ignoreDifferences` exclut le champ du
diff, et l'option `RespectIgnoreDifferences=true` empêche en plus chaque sync de l'écraser.

## Comprendre

Dans le laboratoire, Git décrit un Deployment `api` à un réplica et un HPA dont le
minimum est trois. L'Application `derive` est en synchronisation automatique avec
self-heal, le réglage qui fait corriger par Argo CD tout écart né dans le cluster. Quatre-vingt-dix secondes après sa création, les événements du Deployment
comptent cinq montées de un à trois réplicas et quatre descentes de trois à un. Personne
n'a rien fait : deux boucles de contrôle se battent pour un champ.

```diagram
type: sequence
caption: Deux contrôleurs écrivent le même champ. Chacun répare ce que l'autre vient de faire, et des Pods sont créés puis tués à chaque tour.
actors: [Argo CD, Deployment api, HPA]
steps:
  - "Argo CD -> Deployment api: apply : replicas = 1, comme Git"
  - "HPA -> Deployment api: scale : replicas = 3, son minimum"
  - "note Argo CD: diff : 3 dans le cluster, 1 dans Git"
  - "Argo CD => Deployment api: self-heal : replicas = 1"
  - "HPA -> Deployment api: scale : replicas = 3"
  - "== et ainsi de suite =="
```

Le diff d'Argo CD est littéral. Pour chaque champ présent dans le manifeste de Git, il
compare la valeur voulue à la valeur du cluster. Git dit `replicas: 1`, le cluster dit
`3`, donc l'objet est `OutOfSync`. Argo CD ne sait pas que ce champ a un autre
propriétaire légitime, il faut le lui dire.

Trois réponses existent, de la plus propre à la plus large.

| Remède | Effet sur le diff | Effet sur le sync | Quand le choisir |
|---|---|---|---|
| retirer `replicas` du manifeste | le champ n'est plus comparé | le champ n'est plus appliqué | dès que c'est toi qui écris le manifeste |
| `ignoreDifferences` seul | le champ est ignoré | chaque sync remet la valeur de Git | rarement suffisant |
| `ignoreDifferences` et `RespectIgnoreDifferences=true` | le champ est ignoré | la valeur du cluster est conservée | chart tiers qui impose `replicas` |

La deuxième ligne est le piège. Par défaut, `ignoreDifferences` ne sert qu'à calculer
l'état `Synced` ou `OutOfSync`. Au moment du sync, l'état voulu est appliqué tel quel,
`replicas: 1` compris. L'Application paraît alors saine, et chaque déploiement fait
tomber le service à un Pod avant que le HPA ne le remonte.
`RespectIgnoreDifferences=true` corrige cela : Argo CD retire les champs ignorés de ce
qu'il applique, pour une ressource qui existe déjà.

Le même raisonnement vaut pour les autres causes. Un webhook d'admission qui injecte un
conteneur ou une valeur par défaut produit une différence, qu'on ignore par un chemin
ciblé, écrit en pointeur JSON ou en expression `jq`. Quand la règle vaut pour toute la
plateforme, elle se pose une fois dans la ConfigMap `argocd-cm`, par type de ressource.
`ignoreDifferences` accepte aussi `managedFieldsManagers`, qui ignore tous les champs
écrits par un client nommé, par exemple `kube-controller-manager`.

L'option `ServerSideApply=true` change la façon de calculer le diff. Argo CD utilise
alors le Server-Side Diff, stable depuis la version 3.1 : il demande à l'API server un
apply à blanc et compare le résultat à l'objet réel, si bien que les valeurs par défaut
et les contrôles d'admission entrent dans le calcul. Cela ne règle pas le cas du HPA, car
Argo CD applique avec `--force-conflicts` et reprend donc tout champ présent dans Git.

## Vérifie-le toi-même

Cette section réutilise Argo CD, le CLI et le dépôt de [[gitops-application-etats]].
Pousse un Deployment à un réplica et un HPA dont le minimum est trois.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/hpa && cat > work/hpa/tout.yaml && /srv/publier "hpa : Deployment à 1 replica et HPA de 3 à 5"' <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 1
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: api
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        resources:
          requests: {cpu: 50m}
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api
  minReplicas: 3
  maxReplicas: 5
  metrics:
  - type: Resource
    resource:
      name: cpu
      target: {type: Utilization, averageUtilization: 80}
EOF
```

- `-n demo-gitops-git` : le namespace du serveur Git.
- `exec -i` : transmet l'entrée standard, ici les manifestes, à la commande du Pod.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `sh -c '...'` : écrit le fichier dans le clone puis publie le commit.
- `mkdir -p work/hpa` : crée le dossier, sans erreur s'il existe déjà.

```console
385d140 hpa : Deployment à 1 replica et HPA de 3 à 5
```

Crée l'Application avec self-heal, attends quatre-vingt-dix secondes, puis lis les
événements de mise à l'échelle. Prédis le nombre de lignes et la valeur de la colonne
`NB`.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: derive
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: hpa
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-hpa
  syncPolicy:
    automated:
      selfHeal: true
    syncOptions:
    - CreateNamespace=true
EOF
sleep 90
kubectl -n demo-gitops-hpa get events --field-selector reason=ScalingReplicaSet -o custom-columns=NB:.count,DERNIER:.lastTimestamp,MESSAGE:.message
```

- `-f -` : lit le manifeste sur l'entrée standard.
- `sleep 90` : laisse le temps à plusieurs tours de la boucle.
- `--field-selector reason=ScalingReplicaSet` : ne garde que les événements de mise à
  l'échelle du Deployment.
- `-o custom-columns=...` : affiche le nombre d'occurrences, l'heure de la dernière et le
  message.

```console
application.argoproj.io/derive created
NB    DERNIER                MESSAGE
1     2026-11-27T22:42:32Z   Scaled up replica set api-7d987b8cf4 from 0 to 1
5     2026-11-27T22:43:32Z   Scaled up replica set api-7d987b8cf4 from 1 to 3
4     2026-11-27T22:43:20Z   Scaled down replica set api-7d987b8cf4 from 3 to 1
```

Cinq montées et quatre descentes en une minute et demie. Demande à Argo CD ce qu'il voit,
et à l'API qui a écrit dans le Deployment.

```bash
argocd app diff derive
kubectl -n demo-gitops-hpa get deployment api -o jsonpath='{range .metadata.managedFields[*]}{.manager}{" "}{.operation}{" "}{.subresource}{"\n"}{end}'
```

- `app diff derive` : affiche l'écart entre le cluster, à gauche, et Git, à droite.
- `-o jsonpath='{range .metadata.managedFields[*]}...'` : liste, pour chaque client qui a
  écrit dans l'objet, son nom, l'opération et la sous-ressource utilisée.

```console
===== apps/Deployment demo-gitops-hpa/api ======
106c106
<   replicas: 3
---
>   replicas: 1
kube-controller-manager Update scale
argocd-controller Update 
kube-controller-manager Update status
```

Le diff tient en une ligne, et deux clients écrivent : le HPA, qui tourne dans le
`kube-controller-manager` et passe par la sous-ressource `scale`, et `argocd-controller`.
Déclare maintenant que ce champ n'appartient pas à Git.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: derive
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: hpa
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-hpa
  ignoreDifferences:
  - group: apps
    kind: Deployment
    jsonPointers:
    - /spec/replicas
  syncPolicy:
    automated:
      selfHeal: true
    syncOptions:
    - CreateNamespace=true
    - RespectIgnoreDifferences=true
EOF
sleep 60
kubectl -n argocd get application derive
kubectl -n demo-gitops-hpa get events --field-selector reason=ScalingReplicaSet -o custom-columns=NB:.count,DERNIER:.lastTimestamp,MESSAGE:.message
```

- `sleep 60` : laisse passer plusieurs cycles du HPA.

```console
application.argoproj.io/derive configured
NAME     SYNC STATUS   HEALTH STATUS
derive   Synced        Healthy
NB    DERNIER                MESSAGE
1     2026-11-27T22:42:32Z   Scaled up replica set api-7d987b8cf4 from 0 to 1
6     2026-11-27T22:44:17Z   Scaled up replica set api-7d987b8cf4 from 1 to 3
5     2026-11-27T22:44:14Z   Scaled down replica set api-7d987b8cf4 from 3 to 1
```

Les compteurs ont pris un tour de plus, joué dans les secondes qui ont précédé l'arrivée
de la nouvelle version, puis ils se sont figés : la commande suivante le confirme.
L'Application est `Synced`, avec trois réplicas dans le cluster et un seul dans Git.
Reste à vérifier qu'un vrai déploiement ne remet pas un réplica. Pousse un changement de la requête CPU.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/cpu: 50m/cpu: 60m/" work/hpa/tout.yaml && /srv/publier "hpa : requête CPU à 60m"'
argocd app get derive --refresh > /dev/null
argocd app wait derive --sync --health --timeout 120 > /dev/null
kubectl -n demo-gitops-hpa get deployment api -o jsonpath='{.spec.replicas}{" réplicas, requête CPU "}{.spec.template.spec.containers[0].resources.requests.cpu}{"\n"}'
kubectl -n demo-gitops-hpa get events --field-selector reason=ScalingReplicaSet -o custom-columns=NB:.count,DERNIER:.lastTimestamp,MESSAGE:.message | grep "from 3 to 1"
```

- `sed -i "s/.../.../"` : modifie la requête CPU dans le fichier du clone.
- `app get derive --refresh` : demande une comparaison immédiate avec le dernier commit.
- `> /dev/null` : masque la sortie.
- `app wait derive --sync --health` : attend que l'Application soit `Synced` et `Healthy`.
- `--timeout 120` : abandonne après 120 secondes.
- `-o jsonpath='{.spec.replicas}...'` : affiche le nombre de réplicas et la requête CPU du
  Deployment du cluster.
- `grep "from 3 to 1"` : ne garde que la ligne des descentes à un réplica.

```console
88bcc34 hpa : requête CPU à 60m
3 réplicas, requête CPU 60m
5     2026-11-27T22:44:14Z   Scaled down replica set api-7d987b8cf4 from 3 to 1
```

Le commit est appliqué, la requête vaut `60m`, et le compteur des descentes est resté à
cinq, avec la même heure : le sync n'a pas touché aux réplicas.

## Idée reçue

« Il suffit d'ajouter `ignoreDifferences` sur `/spec/replicas`. » Cela fait disparaître
l'alerte, pas l'écrasement. Sans `RespectIgnoreDifferences=true`, chaque sync réapplique
le manifeste complet, donc la valeur de Git. Le défaut ne se voit plus dans l'interface
et se manifeste à chaque livraison, par une chute brève du nombre de Pods. Il devient
plus difficile à trouver qu'avant.

## Relances probables

- **Pourquoi ne pas simplement désactiver le self-heal ?** Parce que la dérive resterait
  affichée pour toujours. Une Application `OutOfSync` en permanence apprend à l'équipe à
  ignorer ce signal, et le jour d'une vraie dérive personne ne la voit.
- **Que se passe-t-il quand on retire `replicas` d'un manifeste déjà déployé ?** La
  documentation de Kubernetes prévient d'une baisse ponctuelle à un Pod, parce que la
  valeur par défaut du champ est un. Elle décrit comment l'éviter selon que l'apply est
  fait côté client ou côté serveur, voir [[ext-ssa]]. Le HPA lui-même est expliqué dans
  [[res-hpa]].
- **Comment traiter un champ injecté par un webhook, comme un `caBundle` ?** Par une règle
  `ignoreDifferences` au niveau du système, dans `argocd-cm`, pour le type concerné. La
  documentation donne cet exemple pour les `MutatingWebhookConfiguration`.
- **Le Server-Side Diff voit-il les modifications des webhooks ?** Pas par défaut. Il faut
  l'annotation `argocd.argoproj.io/compare-options: IncludeMutationWebhook=true` sur
  l'Application.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/diffing/ — Diffing Customization : les causes d'un état `OutOfSync` après un sync réussi, et `ignoreDifferences` avec `jsonPointers`, `jqPathExpressions` et `managedFieldsManagers`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/diffing/#system-level-configuration — Diffing Customization, section « System-Level Configuration » : les règles posées dans `argocd-cm`, dont l'exemple du `caBundle`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-options/#respect-ignore-differences-configs — Sync Options, section « Respect ignore differences configs » : par défaut `ignoreDifferences` ne sert qu'au diff, et `RespectIgnoreDifferences=true` l'étend au sync pour une ressource existante.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/best_practices/#leaving-room-for-imperativeness — Best Practices, section « Leaving Room For Imperativeness » : ne pas suivre `replicas` dans Git quand un HPA le gère.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-options/#server-side-apply — Sync Options, section « Server-Side Apply » : Argo CD applique alors avec `--server-side --force-conflicts`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/diff-strategies/#server-side-diff — Diff Strategies, section « Server-Side Diff » : stable depuis la v3.1.0, utilisé automatiquement avec Server-Side Apply, et l'annotation `IncludeMutationWebhook=true`.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling — Horizontal Pod Autoscaling, section « Migrating Deployments and StatefulSets to horizontal autoscaling » : retirer `spec.replicas` du manifeste quand un HPA est actif, et la baisse ponctuelle à éviter.
