---
id: cfg-rollout-configmap
titre: "Tu modifies un ConfigMap : comment faire prendre la nouvelle valeur aux Pods d'un Deployment ?"
niveau: 2
tags: [configmap, rollout, kustomize, helm]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais que modifier un ConfigMap ne déclenche rien, et si tu connais
une façon propre d'enchaîner un rollout. Il préfère une réponse qui lie la configuration
au modèle de Pod à une réponse qui se limite à « je supprime les Pods ».

## Réponse en 30 secondes

Un Deployment ne relance ses Pods que si son modèle de Pod change, et le contenu d'un
ConfigMap n'en fait pas partie. Modifier le ConfigMap ne déclenche donc aucun rollout.
La solution manuelle est `kubectl rollout restart`, qui écrit une annotation datée dans
le modèle de Pod et provoque un rollout progressif. La solution durable est de faire
dépendre le modèle du contenu de la configuration. Kustomize le fait en ajoutant au nom
du ConfigMap une empreinte de son contenu : un nouveau contenu donne un nouveau nom, donc
un nouveau modèle, donc un rollout. Helm le fait avec une annotation qui porte la somme
SHA-256 du fichier de configuration. Dans les deux cas, on retrouve les sondes, la
progressivité et le retour arrière.

## Comprendre

Dans le laboratoire, le Deployment `web` a deux Pods qui lisent `LOG_LEVEL` dans le
ConfigMap `app-config`, par une variable d'environnement. Tu passes la valeur de `info` à
`debug`. Une minute et demie plus tard, il y a toujours un seul ReplicaSet, l'objet que le
Deployment crée pour chaque version de son modèle de Pod. Les Pods sont les mêmes, et
`printenv LOG_LEVEL` répond toujours `info`. Rien n'a bougé, et rien ne bougera : aucun
rollout, c'est-à-dire aucun remplacement progressif des Pods, n'a été lancé.

La raison est dans ce que surveille le contrôleur de Deployments. Il compare le modèle de
Pod, le champ `spec.template`, à celui du ReplicaSet courant, et il crée un nouveau
ReplicaSet seulement si ce modèle a changé. Or le modèle ne contient que le nom du
ConfigMap, `app-config`, et ce nom est resté le même. Du point de vue du Deployment, tu
n'as rien modifié. Il faut donc que quelque chose change dans le modèle chaque fois que
la configuration change.

La première façon est manuelle. `kubectl rollout restart` ajoute au modèle l'annotation
`kubectl.kubernetes.io/restartedAt` avec l'heure courante. Le modèle a changé, donc le
contrôleur crée un nouveau ReplicaSet et remplace les Pods selon la stratégie du
Deployment. C'est un vrai rollout, pas une suppression brutale. Sa limite est qu'il
dépend d'un humain ou d'un script qui pense à le lancer, et que la configuration et son
déploiement restent deux gestes séparés.

La seconde façon rend le lien automatique, et le schéma en montre le principe avec
Kustomize, l'outil d'assemblage de manifestes intégré à `kubectl`.

```diagram
type: sequence
caption: Kustomize met une empreinte du contenu dans le nom du ConfigMap. Changer le contenu change le nom, donc le modèle de Pod, et le Deployment fait un rollout.
actors: [kustomize, kube-apiserver, controller-manager]
steps:
  - "note kustomize: LOG_LEVEL=debug, empreinte 47668c6k28"
  - "kustomize -> kube-apiserver: crée api-config-47668c6k28"
  - "kustomize => kube-apiserver: Deployment : référence le nouveau nom"
  - "kube-apiserver -> controller-manager: watch : modèle de Pod modifié"
  - "controller-manager -> kube-apiserver: crée un nouveau ReplicaSet"
  - "note controller-manager: rollout progressif"
```

Tu déclares le ConfigMap dans un `configMapGenerator`. Kustomize calcule une empreinte de
son contenu et l'ajoute au nom, puis remplace ce nom partout où le Deployment y fait
référence. Avec `LOG_LEVEL=info`, le laboratoire obtient `api-config-hf678c7m2b`. Avec
`LOG_LEVEL=debug`, il obtient `api-config-47668c6k28`. À l'étape 2 du schéma, le
Deployment reçoit donc un modèle différent, et le rollout suit de lui-même.

Ce procédé apporte plus que l'automatisme. L'ancien ConfigMap n'est pas modifié, il reste
dans le cluster à côté du nouveau. L'ancien ReplicaSet le référence toujours, donc
`kubectl rollout undo` ramène à la fois l'ancien modèle et l'ancienne configuration. Avec
un ConfigMap modifié en place, un retour arrière ne ramène que le modèle, et les Pods
relancés liraient la nouvelle valeur. Le revers est que les anciens ConfigMaps
s'accumulent et qu'il faut les nettoyer.

Helm arrive au même résultat par un autre chemin. Le chart, le paquet Helm qui génère les
manifestes, garde un nom de ConfigMap fixe, et place dans les annotations du modèle de Pod
la somme SHA-256 du fichier de configuration rendu. Le contenu change, la somme change, le modèle change. Cette variante
déclenche bien le rollout, mais le ConfigMap est modifié en place : un `kubectl rollout
undo` ne ramènerait pas l'ancienne configuration. Le retour arrière passe alors par Helm
lui-même, avec `helm rollback`, qui restaure la révision entière de la release,
c'est-à-dire de l'installation suivie par Helm.

## Vérifie-le toi-même

Crée un ConfigMap et un Deployment de deux Pods qui en importe toutes les clés en
variables d'environnement.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create configmap app-config --from-literal=LOG_LEVEL=info
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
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
        envFrom:
        - configMapRef:
            name: app-config
EOF
kubectl -n demo-cfg rollout status deployment/web
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-literal=LOG_LEVEL=info` : crée la clé `LOG_LEVEL` avec la valeur `info`.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Modifie le ConfigMap, laisse passer une minute et demie, puis regarde les ReplicaSets et
la variable dans un des Pods. Prédis les deux sorties.

```bash
kubectl -n demo-cfg patch configmap app-config --type merge -p '{"data":{"LOG_LEVEL":"debug"}}'
sleep 90
kubectl -n demo-cfg get replicasets
kubectl -n demo-cfg exec deployment/web -- printenv LOG_LEVEL
```

- `--type merge` : le correctif est un fragment JSON fusionné dans l'objet existant.
- `-p '{...}'` : le correctif lui-même, ici la nouvelle valeur de `LOG_LEVEL`.
- `exec deployment/web --` : exécute la commande dans un des Pods du Deployment.

```console
configmap/app-config patched
NAME             DESIRED   CURRENT   READY   AGE
web-78cf4f8dd6   2         2         2       91s
info
```

Un seul ReplicaSet, et l'ancienne valeur. Déclenche maintenant le rollout à la main.

```bash
kubectl -n demo-cfg rollout restart deployment/web
kubectl -n demo-cfg rollout status deployment/web
kubectl -n demo-cfg get replicasets
kubectl -n demo-cfg exec deployment/web -- printenv LOG_LEVEL
kubectl -n demo-cfg get deployment web -o jsonpath='{.spec.template.metadata.annotations}{"\n"}'
```

- `-o jsonpath='{.spec.template.metadata.annotations}{"\n"}'` : n'affiche que les
  annotations du modèle de Pod, suivies d'un retour à la ligne.

```console
deployment.apps/web restarted
deployment "web" successfully rolled out
NAME             DESIRED   CURRENT   READY   AGE
web-78cf4f8dd6   0         0         0       92s
web-cb4b74577    2         2         2       1s
debug
{"kubectl.kubernetes.io/restartedAt":"2026-11-27T22:24:27+01:00"}
```

Un second ReplicaSet est apparu, et la dernière ligne montre ce qui a changé dans le
modèle : une annotation datée, rien d'autre.

Passe à la méthode automatique. Dans un dossier vide, écris un Deployment `api` et un
fichier `kustomization.yaml` qui génère son ConfigMap.

```bash
mkdir kusto && cd kusto
cat > deployment.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
      - name: agnhost
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        envFrom:
        - configMapRef:
            name: api-config
EOF
cat > kustomization.yaml <<'EOF'
namespace: demo-cfg
resources:
- deployment.yaml
configMapGenerator:
- name: api-config
  literals:
  - LOG_LEVEL=info
EOF
```

Applique le dossier, puis demande au Deployment le nom du ConfigMap qu'il référence.

```bash
kubectl apply -k .
kubectl -n demo-cfg rollout status deployment/api
kubectl -n demo-cfg get deployment api -o jsonpath='{.spec.template.spec.containers[0].envFrom[0].configMapRef.name}{"\n"}'
```

- `-k .` : fait assembler par Kustomize les manifestes du dossier courant, puis les
  applique.
- `-o jsonpath='{...configMapRef.name}{"\n"}'` : n'affiche que le nom du ConfigMap
  référencé par le premier conteneur.

```console
configmap/api-config-hf678c7m2b created
deployment.apps/api created
deployment "api" successfully rolled out
api-config-hf678c7m2b
```

Le fichier disait `api-config`, le cluster a reçu `api-config-hf678c7m2b` des deux côtés.
Change la valeur dans le fichier et applique de nouveau.

```bash
sed -i 's/LOG_LEVEL=info/LOG_LEVEL=debug/' kustomization.yaml
kubectl apply -k .
kubectl -n demo-cfg rollout status deployment/api
kubectl -n demo-cfg get replicasets -l app=api
kubectl -n demo-cfg exec deployment/api -- printenv LOG_LEVEL
```

- `sed -i 's/ancien/nouveau/'` : remplace le texte directement dans le fichier.
- `-l app=api` : ne liste que les ReplicaSets qui portent le label `app=api`.

```console
configmap/api-config-47668c6k28 created
deployment.apps/api configured
deployment "api" successfully rolled out
NAME             DESIRED   CURRENT   READY   AGE
api-66445c5786   0         0         0       2s
api-6c5846d5cf   2         2         2       1s
debug
```

Un nouveau ConfigMap, un nouveau ReplicaSet, la nouvelle valeur, sans commande de
redémarrage. Vérifie enfin le retour arrière.

```bash
kubectl -n demo-cfg rollout undo deployment/api
kubectl -n demo-cfg rollout status deployment/api
kubectl -n demo-cfg exec deployment/api -- printenv LOG_LEVEL
```

```console
deployment.apps/api rolled back
deployment "api" successfully rolled out
info
```

Le retour arrière ramène `info`, parce que l'ancien ConfigMap existe encore et que
l'ancien modèle le désigne. La commande affiche aussi un avertissement sur l'annotation
de `kubectl apply`, sans effet ici. Nettoie quand tu as fini.

```bash
cd .. && rm -r kusto
kubectl delete namespace demo-cfg
```

- `rm -r` : supprime le dossier et son contenu.

## Idée reçue

« Il suffit de supprimer les Pods, le Deployment les recrée avec la nouvelle
configuration. » Ça marche, et c'est la pire des méthodes. Supprimer tous les Pods d'un
coup interrompt le service, sans la progressivité ni les sondes d'un rollout. Et si la
nouvelle configuration est fausse, tous les Pods la lisent en même temps, sans ancien
ReplicaSet vers lequel revenir. `kubectl rollout restart` fait le même travail en
respectant la stratégie du Deployment.

## Relances probables

- **Et si le ConfigMap est monté en volume plutôt qu'en variable ?** Les fichiers se
  mettent à jour seuls, comme l'explique [[cfg-env-ou-volume]], mais tous les Pods
  changent presque en même temps et sans contrôle. Beaucoup d'équipes préfèrent quand
  même passer par un rollout, pour garder la progressivité et le retour arrière.
- **Que deviennent les anciens ConfigMaps générés par Kustomize ?** Ils restent dans le
  cluster. `kubectl apply` ne supprime un objet disparu des manifestes que si tu lui
  passes l'option `--prune`. Un outil GitOps comme Argo CD s'en charge quand sa
  synchronisation automatique est réglée avec `prune`.
  Les générateurs de Kustomize et leur suffixe d'empreinte sont détaillés dans
  [[pkg-kustomize-generateurs-patches]].
- **Peut-on combiner cette méthode avec des ConfigMaps immutables ?** Oui, et c'est son
  complément naturel : chaque version a son nom et ne change plus jamais. Voir
  [[cfg-immutable]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#updating-a-deployment — Deployments, section « Updating a Deployment » : un rollout n'est déclenché que si le modèle de Pod, `.spec.template`, change.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_rollout/kubectl_rollout_restart/ — kubectl rollout restart : la commande qui relance le rollout d'une ressource.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#kubectl-k8s-io-restart-at — Well-Known Labels, Annotations and Taints, entrée `kubectl.kubernetes.io/restartedAt` : l'annotation que `kubectl rollout restart` pose sur le modèle de Pod pour forcer la création de nouveaux Pods.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#generating-resources — Declarative Management of Kubernetes Objects Using Kustomize, section « Generating Resources » : `configMapGenerator`, le suffixe d'empreinte ajouté au nom, et le remplacement du nom dans le Deployment.
- #link https://helm.sh/docs/howto/charts_tips_and_tricks/#automatically-roll-deployments — Chart Development Tips and Tricks, section « Automatically Roll Deployments » : l'annotation `checksum/config` calculée avec `sha256sum` pour relancer un Deployment quand un ConfigMap change.
- #link https://helm.sh/docs/helm/helm_rollback/ — helm rollback : la commande qui ramène une release à une révision précédente.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#alternative-kubectl-apply-f-directory-prune — Declarative Management of Kubernetes Objects Using Configuration Files, section « Alternative: kubectl apply -f directory --prune » : l'option `--prune` supprime les objets appliqués auparavant et absents de l'appel courant.
- #link https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/#automatic-pruning — Automated Sync Policy, section « Automatic Pruning » : par défaut Argo CD ne supprime pas une ressource retirée de Git, sauf si l'option `prune` est activée.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-back-a-deployment — Deployments, section « Rolling Back a Deployment » : le retour arrière restaure le modèle de Pod d'une révision précédente.
