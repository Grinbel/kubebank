---
id: wl-rolling-update
titre: "Comment se déroule un rolling update, et que règlent `maxSurge` et `maxUnavailable` ?"
niveau: 2
tags: [deployment, rollout, disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui se passe réellement pendant une mise à jour, et pas
seulement que « Kubernetes remplace les Pods un par un ». Il attend les deux bornes, leur
valeur par défaut, et le rôle de la readiness probe. La réponse qui inquiète ignore que,
par défaut, un quart des Pods peut être indisponible.

## Réponse en 30 secondes

Quand le modèle de Pod change, le Deployment crée un nouveau ReplicaSet et déplace les
réplicas de l'ancien vers le nouveau par petits pas. Deux bornes encadrent chaque pas.
`maxSurge` est le nombre de Pods autorisés en plus du nombre voulu, et `maxUnavailable`
le nombre de Pods qui peuvent manquer à l'appel. Les deux valent 25 % par défaut, le
premier arrondi au supérieur, le second à l'inférieur. Le contrôleur n'avance que lorsque
les nouveaux Pods sont prêts, donc c'est la readiness probe qui cadence le rollout. Pour
ne jamais perdre de capacité, je mets `maxUnavailable` à zéro et je garde un surplus.
Sur des nœuds pleins, je fais l'inverse.

## Comprendre

Dans le laboratoire, un Deployment `web` de quatre réplicas reçoit une nouvelle variable
d'environnement. Le modèle de Pod a changé, donc un rollout démarre. Avec les valeurs par
défaut, 25 % de quatre donne un Pod de surplus et un Pod indisponible : le contrôleur doit
garder en permanence au plus cinq Pods au total et au moins trois Pods disponibles.

```diagram
type: sequence
caption: Quatre réplicas, bornes par défaut. Le contrôleur utilise d'abord toute sa marge, puis avance d'un cran chaque fois qu'un nouveau Pod devient prêt.
actors: [Deployment web, ReplicaSet v1, ReplicaSet v2]
steps:
  - "Deployment web => ReplicaSet v2: replicas 0 à 1, le surplus"
  - "Deployment web -> ReplicaSet v1: replicas 4 à 3, l'indisponible"
  - "Deployment web -> ReplicaSet v2: replicas 1 à 2"
  - "note Deployment web: 3 anciens + 2 nouveaux = 5, il attend"
  - "ReplicaSet v2 --> Deployment web: un Pod v2 est prêt"
  - "Deployment web -> ReplicaSet v1: replicas 3 à 2"
  - "Deployment web -> ReplicaSet v2: replicas 2 à 3"
  - "== ainsi de suite, jusqu'à 0 et 4 =="
```

Le Deployment ne remplace aucun Pod lui-même. Il modifie seulement le nombre de réplicas
de deux ReplicaSets, et chaque ReplicaSet crée ou supprime ses Pods. Un ReplicaSet est
l'objet qui maintient un nombre donné de Pods identiques, et le Deployment en crée un par
version du modèle de Pod. À chaque passage, le contrôleur calcule ce que les bornes lui permettent. Il peut agrandir le nouveau
ReplicaSet tant que le total reste sous quatre plus `maxSurge`. Il peut réduire l'ancien
tant que le nombre de Pods disponibles reste au-dessus de quatre moins `maxUnavailable`.
Aux étapes 1 à 3, il consomme toute sa marge d'un coup, puis il est bloqué. Seul un
événement le débloque : un nouveau Pod devient disponible.

Un Pod est disponible quand il est prêt, c'est-à-dire quand sa readiness probe réussit.
Cette sonde est un contrôle que le kubelet, l'agent de Kubernetes sur chaque nœud, lance
régulièrement contre le conteneur, ici une requête HTTP sur `/healthz`.
Cette sonde est donc le feu vert du rollout. Sans elle, un Pod est compté prêt dès que
son conteneur tourne, et le contrôleur supprime les anciens Pods alors que les nouveaux
n'écoutent peut-être pas encore. Avec une sonde qui échoue, le rollout s'arrête de
lui-même après l'étape 3, et les trois anciens Pods continuent de servir.

Les deux bornes s'expriment en nombre ou en pourcentage du nombre de réplicas. Le
pourcentage de `maxSurge` s'arrondit au supérieur, celui de `maxUnavailable` à
l'inférieur. Avec dix réplicas, 25 % donne donc trois Pods de surplus et deux
indisponibles. Avec trois réplicas ou moins, `maxUnavailable` tombe à zéro, et la mise à
jour ne retire un ancien Pod qu'après l'arrivée d'un nouveau. L'API refuse que les deux
bornes valent zéro, puisque le contrôleur ne pourrait plus rien faire.

| Réglage | Effet pendant le rollout | Quand le choisir |
|---|---|---|
| `maxSurge: 1`, `maxUnavailable: 0` | jamais moins de Pods prêts que voulu, un Pod en trop | service dimensionné au plus juste |
| `maxSurge: 0`, `maxUnavailable: 1` | jamais un Pod de plus, un Pod en moins | nœuds pleins, quota serré, licence par instance |
| deux pourcentages élevés | rollout rapide, capacité réduite et pic de ressources | traitements par lots, environnements de test |

Un détail trompe les calculs de capacité : un Pod en cours d'arrêt ne compte plus dans
ces bornes, alors qu'il occupe encore son nœud jusqu'à la fin de son délai d'arrêt. Le
nombre réel de Pods peut donc dépasser un moment le total autorisé.

## Vérifie-le toi-même

Crée le Deployment avec une readiness probe, puis lis la stratégie que l'API a remplie
par défaut.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 4
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        env:
        - {name: VERSION, value: "1"}
        readinessProbe:
          httpGet: {path: /healthz, port: 8080}
EOF
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get deployment web -o jsonpath='{.spec.strategy}{"\n"}'
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend que le Deployment soit entièrement déployé et prêt.
- `-o jsonpath='{.spec.strategy}{"\n"}'` : n'affiche que le champ `spec.strategy`, suivi
  d'un retour à la ligne.

```console
deployment "web" successfully rolled out
{"rollingUpdate":{"maxSurge":"25%","maxUnavailable":"25%"},"type":"RollingUpdate"}
```

Ouvre un second terminal et laisse-y tourner la surveillance des ReplicaSets.

```bash
kubectl -n demo-wl get rs -w
```

- `rs` : l'abréviation de `replicasets`.
- `-w` : après la liste, reste connecté et affiche une ligne à chaque changement ; `Ctrl-C`
  l'arrête.

Dans le premier terminal, change le modèle de Pod et suis le rollout. Avant de lancer,
prédis le plus grand nombre total de Pods que tu verras.

```bash
kubectl -n demo-wl set env deployment/web VERSION=2
kubectl -n demo-wl rollout status deployment/web
```

- `set env ... VERSION=2` : modifie une variable d'environnement dans le modèle de Pod, ce
  qui suffit à déclencher un rollout sans changer d'image.

Voici la surveillance du second terminal, réduite aux lignes où un compteur change.

```console
NAME             DESIRED   CURRENT   READY   AGE
web-558877cf75   4         4         4       6s
web-d597dd456    1         0         0       0s
web-558877cf75   3         4         4       7s
web-d597dd456    2         1         0       0s
web-558877cf75   3         3         3       7s
web-d597dd456    2         2         1       1s
web-558877cf75   2         3         3       8s
web-d597dd456    3         2         1       1s
web-558877cf75   2         2         2       8s
web-d597dd456    3         3         2       1s
web-558877cf75   1         2         2       8s
web-d597dd456    4         3         2       1s
web-558877cf75   1         1         1       8s
web-d597dd456    4         4         3       2s
web-558877cf75   0         1         1       9s
web-558877cf75   0         0         0       9s
web-d597dd456    4         4         4       2s
```

La colonne `DESIRED` est ce que le Deployment demande à chaque ReplicaSet. Additionne les
deux à chaque instant : la somme ne dépasse jamais cinq. Le nouveau ReplicaSet passe à 1
puis à 2 avant qu'un seul de ses Pods soit prêt, puis chaque Pod prêt dans la colonne
`READY` libère un cran. Les événements du Deployment donnent la même histoire en clair.

```bash
kubectl -n demo-wl get events --field-selector involvedObject.kind=Deployment \
  --sort-by=.metadata.resourceVersion -o custom-columns=TIME:.lastTimestamp,MESSAGE:.message
```

- `--field-selector involvedObject.kind=Deployment` : ne garde que les événements du Deployment.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure et le message.

```console
TIME                   MESSAGE
2026-11-27T21:18:13Z   Scaled up replica set web-558877cf75 from 0 to 4
2026-11-27T21:18:20Z   Scaled up replica set web-d597dd456 from 0 to 1
2026-11-27T21:18:20Z   Scaled down replica set web-558877cf75 from 4 to 3
2026-11-27T21:18:20Z   Scaled up replica set web-d597dd456 from 1 to 2
2026-11-27T21:18:21Z   Scaled down replica set web-558877cf75 from 3 to 2
2026-11-27T21:18:21Z   Scaled up replica set web-d597dd456 from 2 to 3
2026-11-27T21:18:21Z   Scaled down replica set web-558877cf75 from 2 to 1
2026-11-27T21:18:21Z   Scaled up replica set web-d597dd456 from 3 to 4
2026-11-27T21:18:22Z   Scaled down replica set web-558877cf75 from 1 to 0
```

Interdis maintenant toute indisponibilité. Dans le second terminal, remplace la
surveillance par celle du Deployment, avec `kubectl -n demo-wl get deployment web -w`,
puis relance un rollout.

```bash
kubectl -n demo-wl patch deployment web --type=merge \
  -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":1,"maxUnavailable":0}}}}'
kubectl -n demo-wl set env deployment/web VERSION=3
```

- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet existant.
- `-p '...'` : le correctif, qui fixe les deux bornes ; il ne touche pas au modèle de Pod
  et ne déclenche donc aucun rollout à lui seul.

Voici la surveillance du Deployment, sans les lignes répétées.

```console
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    4/4     4            4           23s
web    4/4     0            4           23s
web    4/4     1            4           23s
web    5/4     1            5           24s
web    4/4     1            4           24s
web    4/4     2            4           24s
web    5/4     2            5           25s
web    4/4     2            4           25s
web    4/4     3            4           25s
web    5/4     3            5           26s
web    4/4     3            4           26s
web    4/4     4            4           26s
web    5/4     4            5           27s
web    4/4     4            4           27s
```

La colonne `READY` oscille entre 4/4 et 5/4 et ne descend jamais sous quatre. `UP-TO-DATE`
compte les Pods du nouveau modèle et monte d'un par cycle. Fais l'inverse : aucun surplus,
un Pod indisponible.

```bash
kubectl -n demo-wl patch deployment web --type=merge \
  -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":0,"maxUnavailable":1}}}}'
kubectl -n demo-wl set env deployment/web VERSION=4
```

```console
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    4/4     4            4           38s
web    4/4     0            4           38s
web    3/4     0            3           38s
web    3/4     1            3           38s
web    4/4     1            4           39s
web    3/4     1            3           39s
web    3/4     2            3           39s
web    4/4     2            4           40s
web    3/4     2            3           40s
web    3/4     3            3           40s
web    4/4     3            4           41s
web    3/4     3            3           41s
web    3/4     4            3           41s
web    4/4     4            4           42s
```

Cette fois le compteur oscille entre 4/4 et 3/4 et ne monte jamais à cinq : un ancien Pod
est retiré avant que son remplaçant existe. Demande enfin les deux bornes à zéro, puis
nettoie.

```bash
kubectl -n demo-wl patch deployment web --type=merge \
  -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":0,"maxUnavailable":0}}}}'
kubectl delete namespace demo-wl
```

```console
The Deployment "web" is invalid: spec.strategy.rollingUpdate.maxUnavailable: Invalid value: 0: may not be 0 when `maxSurge` is 0
```

## Idée reçue

« Un rolling update garantit zéro coupure. » Il garantit seulement un nombre de Pods
prêts. Si la readiness probe manque ou ment, des Pods incapables de répondre sont comptés
comme prêts. Et de l'autre côté, un ancien Pod reçoit encore des requêtes pendant qu'il
s'arrête, parce que son retrait des Services, les objets qui répartissent le trafic
entre les Pods, n'est pas instantané. Pour approcher l'absence de coupure, il faut une sonde honnête et un arrêt propre de l'application en
plus des deux bornes, et même alors les mesures de [[pod-arret-sans-perte]] montrent une
forte baisse des échecs, pas leur disparition garantie.

## Relances probables

- **Qu'est-ce qui déclenche un rollout ?** Uniquement un changement dans `spec.template`,
  le modèle de Pod. Changer le nombre de réplicas ou la stratégie n'en déclenche pas. Le
  mécanisme de détection est décrit dans [[wl-pod-template-hash]].
- **Que se passe-t-il si les nouveaux Pods ne deviennent jamais prêts ?** Le rollout reste
  bloqué à la limite des bornes, les anciens Pods continuent de servir, et le Deployment
  finit par signaler un dépassement de délai. Le diagnostic est dans [[wl-rollout-bloque]].
- **Comment revenir à la version précédente ?** Avec `kubectl rollout undo`, qui rejoue le
  même mécanisme vers l'ancien ReplicaSet, conservé à zéro réplica. Voir [[wl-rollback]].
- **Un Deployment d'un seul réplica subit-il une coupure ?** Pas avec les valeurs par
  défaut : 25 % de un donne un surplus de un et zéro indisponible, donc le nouveau Pod est
  prêt avant que l'ancien parte. Il y a coupure avec la stratégie `Recreate`, comparée dans
  [[wl-strategies-deploiement]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment — Deployments, section « Rolling Update Deployment » : définition de `maxUnavailable` et `maxSurge`, valeur par défaut de 25 %, arrondi à l'inférieur pour l'un et au supérieur pour l'autre, interdiction du double zéro.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#updating-a-deployment — Deployments, section « Updating a Deployment » : un rollout n'est déclenché que par un changement du modèle de Pod ; les Pods en cours d'arrêt ne sont pas comptés dans les Pods disponibles.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#min-ready-seconds — Deployments, section « Min Ready Seconds » : un Pod est disponible dès qu'il est prêt, sauf délai supplémentaire demandé.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#readiness-probe — Liveness, Readiness, and Startup Probes, section « Readiness probe » : la sonde dit quand un conteneur peut recevoir du trafic, et un échec retire le Pod des EndpointSlices.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : le retrait du Pod des EndpointSlices est évalué en même temps que le kubelet commence l'arrêt, et non avant.
