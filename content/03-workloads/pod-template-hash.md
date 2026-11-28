---
id: wl-pod-template-hash
titre: "Comment le contrôleur de Deployments décide-t-il de créer un ReplicaSet, et que fait-il de deux rollouts qui se chevauchent ?"
niveau: 5
tags: [deployment, replicaset, controleurs, rollout]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'expert : elle demande l'algorithme, pas l'usage. Le jury veut savoir
si tu peux prédire le comportement du contrôleur dans un cas qu'aucun tutoriel ne montre,
comme une seconde mise à jour lancée au milieu de la première. La réponse qui inquiète
parle d'une file d'attente de rollouts ou d'un hash que le contrôleur comparerait.

## Réponse en 30 secondes

À chaque réconciliation, le contrôleur liste les ReplicaSets du Deployment et cherche
celui dont le modèle de Pod est identique à `spec.template`, sans tenir compte de
l'étiquette `pod-template-hash`. S'il le trouve, c'est le ReplicaSet courant, même ancien
et vide : c'est ce qui permet un retour arrière sans rien créer. Sinon il en crée un,
nommé d'après une empreinte du modèle, et ajoute cette empreinte au sélecteur et aux
étiquettes pour que les ReplicaSets ne se disputent pas les Pods. Il n'y a jamais de file
d'attente : un seul ReplicaSet est courant, tous les autres sont anciens. Si le modèle
change en plein rollout, le ReplicaSet en cours devient ancien et il est réduit pendant
que le nouveau monte.

## Comprendre

Dans le laboratoire, le Deployment `web` a six réplicas et un rollout lent vers une
version 2 est en cours : l'ancien ReplicaSet est à cinq, le nouveau à trois. Cinq
secondes plus tard, le modèle change encore, vers une version 3. Les événements montrent
alors deux lignes dans la même seconde : le ReplicaSet de la version 2 passe de trois à
zéro, et celui de la version 3 de zéro à trois. La version 2 n'a jamais été terminée, et
la version 1 sert toujours avec ses cinq Pods.

```diagram
type: sequence
caption: Un second changement de modèle en plein rollout. Le ReplicaSet v2 devient ancien avant qu'un seul de ses Pods soit compté disponible, et la version 1 garde la charge jusqu'à l'arrivée de la version 3.
actors: [Deployment web, RS v1, RS v2, RS v3]
steps:
  - "Deployment web -> RS v2: créé, replicas 0 à 3"
  - "Deployment web -> RS v1: replicas 6 à 5"
  - "note Deployment web: le modèle change encore : v3"
  - "Deployment web => RS v2: replicas 3 à 0, d'un coup"
  - "Deployment web -> RS v3: créé, replicas 0 à 3"
  - "RS v3 --> Deployment web: Pods disponibles"
  - "Deployment web -> RS v1: réduit par paliers jusqu'à 0"
  - "Deployment web -> RS v3: monte jusqu'à 6"
```

Le contrôleur ne garde aucune mémoire d'un rollout. À chaque passage, il repart de l'état
présent et répond à une seule question : parmi les ReplicaSets que ce Deployment possède,
lequel a le même modèle de Pod que `spec.template` ? La comparaison porte sur le modèle
entier, champ par champ, après avoir retiré l'étiquette `pod-template-hash`. Elle ne
porte pas sur l'empreinte. Trois cas se présentent.

Aucun ReplicaSet ne correspond. Le contrôleur calcule une empreinte du modèle, un hachage
FNV sur 32 bits, écrit dans un alphabet sans voyelles pour ne former aucun mot. Il crée un
ReplicaSet nommé `<deployment>-<empreinte>` et pose l'étiquette `pod-template-hash` à
trois endroits : sur le ReplicaSet, dans son sélecteur et dans son modèle de Pod. C'est
cette étiquette qui sépare les générations. Le sélecteur du Deployment, `app=web`,
désigne tous les Pods, et le sélecteur de chaque ReplicaSet y ajoute son empreinte. Deux
ReplicaSets du même Deployment ne peuvent donc pas réclamer le même Pod.

Un ReplicaSet correspond. Le contrôleur n'en crée pas et le déclare courant. C'est le cas
d'un changement d'échelle, de stratégie ou de `minReadySeconds`, qui ne touchent pas au
modèle : le numéro de révision ne bouge pas. C'est aussi le cas d'un retour à un modèle
déjà vu. Le vieux ReplicaSet est alors repris tel quel, et comme un autre ReplicaSet porte
un numéro plus grand que le sien, il reçoit le numéro le plus élevé plus un.

Plusieurs correspondent, ce qui arrive rarement, après certaines montées de version du
cluster. Le contrôleur choisit le plus ancien, pour rester déterministe.

Tout ReplicaSet qui n'est pas le courant est un ancien, quel que soit son âge. Cette
règle suffit à expliquer le chevauchement. Quand le modèle passe à la version 3, le
ReplicaSet de la version 2 n'est plus le courant : il rejoint les anciens. Le contrôleur
réduit les anciens dans la limite de `maxUnavailable`, le nombre de Pods qui peuvent
manquer pendant le rollout, et il retire en priorité leurs Pods qui ne sont pas
disponibles, puisque les supprimer ne diminue pas la capacité. Les trois Pods de la
version 2 n'avaient pas encore atteint leur délai `minReadySeconds`, la durée pendant
laquelle un Pod doit rester prêt avant d'être compté disponible, donc ils partent tous
d'un coup, et la place libérée sert à la version 3.

Le nom du ReplicaSet est donc une fonction du seul modèle de Pod. Le même modèle donne le
même nom dans n'importe quel namespace : le ReplicaSet `web-65fdcb68bd` apparaît à
l'identique dans [[wl-deployment-replicaset-pod]] et dans [[arch-apply-au-conteneur]],
créés par la même commande. Si deux modèles différents produisaient la même empreinte, la
création échouerait sur un nom déjà pris. Le contrôleur incrémente alors
`status.collisionCount`, qui entre dans le calcul, et obtient un autre nom.

## Vérifie-le toi-même

Crée un Deployment dont les Pods mettent quinze secondes à devenir disponibles, pour avoir
le temps d'intervenir, puis regarde où l'empreinte a été posée.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 4
  minReadySeconds: 15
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
EOF
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get rs \
  -o 'custom-columns=NAME:.metadata.name,SELECTOR:.spec.selector.matchLabels,TEMPLATE-LABELS:.spec.template.metadata.labels'
kubectl -n demo-wl get deployment web \
  -o jsonpath='{.spec.selector.matchLabels}{"\t"}{.spec.template.metadata.labels}{"\n"}'
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend la fin du rollout.
- `-o 'custom-columns=...'` : affiche pour le ReplicaSet son nom, son sélecteur et les
  étiquettes de son modèle de Pod.
- `-o jsonpath='...'` : affiche les deux mêmes champs lus dans le Deployment, séparés par
  une tabulation.

```console
deployment "web" successfully rolled out
NAME             SELECTOR                                    TEMPLATE-LABELS
web-7cbd69d6fb   map[app:web pod-template-hash:7cbd69d6fb]   map[app:web pod-template-hash:7cbd69d6fb]
{"app":"web"}	{"app":"web"}
```

Le Deployment ne connaît que `app=web`. L'empreinte n'existe que dans le ReplicaSet.
Fais maintenant deux changements qui ne touchent pas au modèle de Pod, et prédis le
nombre de ReplicaSets après coup. La dernière commande servira de témoin dans toute la
suite.

```bash
kubectl -n demo-wl scale deployment web --replicas=6
kubectl -n demo-wl patch deployment web --type=merge -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":2}}}}'
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get rs --sort-by=.metadata.creationTimestamp \
  -o 'custom-columns=NAME:.metadata.name,REVISION:.metadata.annotations.deployment\.kubernetes\.io/revision,DESIRED:.spec.replicas,READY:.status.readyReplicas,VERSION:.spec.template.spec.containers[0].env[0].value'
```

- `--replicas=6` : change le nombre de réplicas.
- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet.
- `-p '...'` : le correctif, qui porte le surplus autorisé à deux Pods.
- `--sort-by=.metadata.creationTimestamp` : trie les ReplicaSets du plus ancien au plus récent.
- `-o 'custom-columns=...'` : affiche le nom, le numéro de révision, la taille voulue, le
  nombre de Pods prêts et la variable `VERSION` du modèle.

```console
NAME             REVISION   DESIRED   READY   VERSION
web-7cbd69d6fb   1          6         6       1
```

Toujours un seul ReplicaSet, toujours en révision 1. Provoque à présent le chevauchement :
change le modèle, attends cinq secondes, change-le encore, attends cinq secondes, et lis
le témoin puis les événements.

```bash
kubectl -n demo-wl set env deployment/web VERSION=2
sleep 5
kubectl -n demo-wl set env deployment/web VERSION=3
sleep 5
kubectl -n demo-wl get events --field-selector involvedObject.kind=Deployment \
  --sort-by=.metadata.resourceVersion -o custom-columns=TIME:.lastTimestamp,MESSAGE:.message
```

- `set env ... VERSION=2` : change une variable du modèle de Pod, donc le modèle.
- `sleep 5` : attend cinq secondes, moins que les quinze nécessaires à un Pod pour être
  disponible.
- `--field-selector involvedObject.kind=Deployment` : ne garde que les événements du Deployment.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure et le message.

```console
NAME             REVISION   DESIRED   READY    VERSION
web-7cbd69d6fb   1          5         5        1
web-676bc845c7   2          0         <none>   2
web-6c6f9f8794   3          3         3        3
TIME                   MESSAGE
2026-11-27T21:43:42Z   Scaled up replica set web-7cbd69d6fb from 0 to 4
2026-11-27T21:43:58Z   Scaled up replica set web-7cbd69d6fb from 4 to 6
2026-11-27T21:44:18Z   Scaled up replica set web-676bc845c7 from 0 to 2
2026-11-27T21:44:18Z   Scaled down replica set web-7cbd69d6fb from 6 to 5
2026-11-27T21:44:18Z   Scaled up replica set web-676bc845c7 from 2 to 3
2026-11-27T21:44:24Z   Scaled down replica set web-676bc845c7 from 3 to 0
2026-11-27T21:44:24Z   Scaled up replica set web-6c6f9f8794 from 0 to 3
```

Il y a trois ReplicaSets. Celui de la version 2 a été vidé en une fois à 21:44:24, à la
seconde où celui de la version 3 a été créé, et celui de la version 1 n'a pas bougé de
cinq. Supprime le délai pour finir vite, ce qui ne change pas le modèle, puis reviens au
modèle de la version 1. Prédis si un quatrième ReplicaSet apparaît.

```bash
kubectl -n demo-wl patch deployment web --type=merge -p '{"spec":{"minReadySeconds":0}}'
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl set env deployment/web VERSION=1
kubectl -n demo-wl rollout status deployment/web
```

- `-p '{"spec":{"minReadySeconds":0}}'` : retire le délai de disponibilité.

```console
NAME             REVISION   DESIRED   READY    VERSION
web-7cbd69d6fb   4          6         6        1
web-676bc845c7   2          0         <none>   2
web-6c6f9f8794   3          0         <none>   3
```

Aucun ReplicaSet n'a été créé. Le plus ancien, `web-7cbd69d6fb`, a été reconnu à son
modèle et repris, et sa révision est passée de 1 à 4. Termine par un redémarrage, qui ne
change ni l'image ni la configuration.

```bash
kubectl -n demo-wl rollout restart deployment/web
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get deployment web -o jsonpath='{.spec.template.metadata.annotations}{"\n"}'
kubectl delete namespace demo-wl
```

- `rollout restart` : demande le remplacement progressif de tous les Pods.
- `-o jsonpath='{.spec.template.metadata.annotations}{"\n"}'` : affiche les annotations du
  modèle de Pod.

```console
deployment.apps/web restarted
deployment "web" successfully rolled out
NAME             REVISION   DESIRED   READY    VERSION
web-7cbd69d6fb   4          0         <none>   1
web-676bc845c7   2          0         <none>   2
web-6c6f9f8794   3          0         <none>   3
web-58f4f88848   5          6         6        1
{"kubectl.kubernetes.io/restartedAt":"2026-11-27T22:44:46+01:00"}
```

Un quatrième ReplicaSet existe, avec la même `VERSION` que le premier. `kubectl` n'a rien
ordonné au contrôleur : il a écrit l'heure dans une annotation du modèle de Pod. Le
modèle a changé, donc l'empreinte aussi, et le mécanisme ordinaire a fait le reste.

## Idée reçue

« Un nouveau rollout attend la fin du précédent. » Il n'existe ni file d'attente ni
verrou. Le contrôleur vise toujours le dernier modèle écrit, et abandonne sur-le-champ
celui qu'il était en train de déployer. C'est ce qui rend `rollout undo` efficace en
plein incident : le ReplicaSet fautif devient un ancien et il est vidé en priorité. La
contrepartie est qu'un outil qui applique deux changements coup sur coup fait démarrer
puis jeter des Pods pour rien.

## Relances probables

- **Que se passe-t-il si on change le nombre de réplicas pendant un rollout ?** Le
  contrôleur répartit les réplicas ajoutés ou retirés entre les ReplicaSets actifs, en
  proportion de leur taille. La documentation appelle cela le proportional scaling. Un
  autoscaler peut donc agir en plein rollout sans fausser les bornes.
- **Comment grouper plusieurs changements en un seul rollout ?** Avec
  `kubectl rollout pause`, les modifications du modèle s'accumulent sans créer de
  ReplicaSet, et `kubectl rollout resume` en déclenche un seul. Appliquer un manifeste
  complet en une fois donne le même résultat.
- **Pourquoi un changement de ConfigMap ne redémarre-t-il pas les Pods ?** Parce que le
  modèle de Pod ne contient que le nom du ConfigMap, qui n'a pas changé. Pour lier les
  deux, on place une empreinte du contenu dans une annotation du modèle, ou on change le
  nom du ConfigMap à chaque version. Voir [[cfg-rollout-configmap]].
- **Deux Deployments peuvent-ils avoir le même sélecteur ?** L'API ne l'interdit pas, mais
  chacun prend les ReplicaSets et les Pods de l'autre pour les siens, et ils se
  combattent. L'adoption qui rend cela possible est décrite dans
  [[wl-garbage-collection]].

## Ce qui distingue une réponse senior

Une réponse senior tire les conséquences de la règle « modèle comparé, empreinte
calculée ». Elle sait pourquoi le contrôleur compare les modèles plutôt que les
empreintes : l'empreinte d'un même modèle peut changer quand une nouvelle version de
Kubernetes ajoute un champ à l'API, et une comparaison d'empreintes risquerait alors de
redémarrer tous les Pods du cluster à la montée de version. Elle sait aussi ce que la
règle ne voit pas. Un webhook d'admission, un service que l'API appelle pour modifier les
objets à leur création, peut injecter dans chaque Pod un sidecar, un conteneur auxiliaire.
Il ne touche pas au modèle du Deployment : changer la configuration de
l'injecteur ne déclenche aucun rollout, et il faut un `rollout restart`. À l'inverse, un
outil qui réécrit une annotation du modèle à chaque application, une date de déploiement
par exemple, redémarre tous les Pods à chaque passage. Elle surveille enfin le nombre de
ReplicaSets : un Deployment qui n'atteint jamais l'état complet ne nettoie pas son
historique, et chaque essai laisse un ReplicaSet de plus.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pod-template-hash-label — Deployments, section « Pod-template-hash label » : l'étiquette est ajoutée au ReplicaSet, à son sélecteur et à son modèle de Pod pour que les ReplicaSets d'un Deployment ne se recouvrent pas.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rollover-aka-multiple-updates-in-flight — Deployments, section « Rollover (aka multiple updates in-flight) » : une mise à jour pendant un rollout crée un nouveau ReplicaSet et fait passer le précédent parmi les anciens, sans attendre.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#updating-a-deployment — Deployments, section « Updating a Deployment » : un rollout est déclenché si et seulement si le modèle de Pod change.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#proportional-scaling — Deployments, section « Proportional scaling » : la répartition des réplicas entre ReplicaSets actifs lors d'un changement d'échelle en plein rollout.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pausing-and-resuming-a-deployment — Deployments, section « Pausing and Resuming a rollout of a Deployment » : les changements faits pendant la pause ne déclenchent qu'un rollout à la reprise.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#clean-up-policy — Deployments, section « Clean up Policy » : le nettoyage des anciens ReplicaSets ne commence qu'une fois le Deployment complet.
- #link https://github.com/kubernetes/kubernetes/tree/v1.37.0/pkg/controller/deployment — Code du contrôleur de Deployments, v1.37.0 : `util/deployment_util.go` contient `EqualIgnoreHash` et `FindNewReplicaSet`, la comparaison des modèles sans l'étiquette et le choix du plus ancien ; dans `sync.go`, `getNewReplicaSet` crée le ReplicaSet, gère `collisionCount` et ne relève le numéro de révision d'un ReplicaSet existant que s'il est inférieur au plus grand numéro des anciens plus un ; dans `rolling.go`, `cleanupUnhealthyReplicas` retire d'abord les Pods non disponibles des anciens ReplicaSets.
- #link https://github.com/kubernetes/kubernetes/tree/v1.37.0/pkg/controller — Code commun des contrôleurs, v1.37.0 : la fonction `ComputeHash` de `controller_utils.go` calcule un hachage FNV 32 bits du modèle de Pod et de `collisionCount`.
- #link https://github.com/kubernetes/kubernetes/tree/v1.37.0/staging/src/k8s.io/apimachinery/pkg/util/rand — Paquet `rand` d'apimachinery, v1.37.0 : `SafeEncodeString` écrit l'empreinte dans un alphabet sans voyelles.
- #link https://helm.sh/docs/howto/charts_tips_and_tricks/#automatically-roll-deployments — Helm, Chart Development Tips and Tricks, section « Automatically Roll Deployments » : placer une somme de contrôle du ConfigMap dans une annotation du modèle pour déclencher un rollout quand la configuration change.
