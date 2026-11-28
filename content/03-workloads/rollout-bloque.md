---
id: wl-rollout-bloque
titre: "Un rollout n'avance plus : comment le détectes-tu et par où commences-tu le diagnostic ?"
niveau: 3
tags: [deployment, rollout, diagnostic]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'astreinte. Le jury veut une méthode qui descend les étages dans
l'ordre, et la preuve que tu sais ce que Kubernetes fait et ne fait pas quand un
déploiement échoue. La réponse qui inquiète est « Kubernetes revient tout seul à la
version précédente », ou une liste de commandes lancées au hasard.

## Réponse en 30 secondes

Un rollout bloqué ne casse rien tout de suite : les bornes du rolling update gardent les
anciens Pods en service. Le Deployment se contente de le signaler. Si rien ne progresse
pendant `progressDeadlineSeconds`, dix minutes par défaut, sa condition `Progressing`
passe à `False` avec la raison `ProgressDeadlineExceeded`, et `kubectl rollout status`
sort en erreur. Il n'y a aucun retour arrière automatique. Pour diagnostiquer, je descends
d'un étage à chaque fois. `kubectl get rs` me dit si le nouveau ReplicaSet a créé ses
Pods. S'il n'en a pas créé, ses événements donnent la raison, souvent un quota. S'il en a
créé, l'état du Pod désigne la cause : `Pending`, erreur d'image, plantage, ou readiness
probe en échec. Ensuite je corrige ou je lance `rollout undo`.

## Comprendre

Dans le laboratoire, le Deployment `web` a quatre réplicas, et quelqu'un le met à jour
avec une image dont le tag n'existe pas. Trente secondes plus tard, `kubectl get rs`
montre deux ReplicaSets, les objets qui maintiennent chacun les Pods d'une version du
modèle : l'ancien avec trois Pods prêts, le nouveau avec deux Pods dont
aucun n'est prêt. Le service fonctionne toujours, aux trois quarts de sa capacité. Le
rollout s'est arrêté exactement là où les bornes `maxSurge` et `maxUnavailable`, le nombre
de Pods en plus et en moins tolérés pendant la mise à jour, l'autorisaient à aller sans
nouveau Pod prêt.

```diagram
type: blocks
caption: Le diagnostic descend d'un étage à la fois. Le Deployment dit qu'il est bloqué, le ReplicaSet dit si les Pods existent, le Pod dit pourquoi il n'est pas prêt.
nodes:
  - {id: dep, label: Deployment, sub: "condition Progressing", at: [1, 2]}
  - {id: rs, label: nouveau ReplicaSet, sub: "DESIRED, CURRENT, READY", at: [2, 2], style: accent}
  - {id: a, label: aucun Pod créé, sub: "quota, admission, droits", at: [3, 1]}
  - {id: b, label: Pod sans conteneur, sub: "Pending, erreur d'image", at: [3, 2]}
  - {id: c, label: Pod jamais prêt, sub: "plantage, readiness probe", at: [3, 3]}
edges:
  - "dep -> rs: quel ReplicaSet ?"
  - "rs -> a: CURRENT < DESIRED"
  - "rs -> b: READY à 0"
  - "rs -> c"
```

Le Deployment sait qu'il n'avance plus parce qu'il mesure le temps écoulé depuis son
dernier progrès. Un progrès est la création d'un ReplicaSet, un changement de taille, ou
un nouveau Pod devenu disponible. Si aucun de ces faits ne survient pendant
`spec.progressDeadlineSeconds`, le contrôleur écrit la condition `Progressing=False`. Il
ne fait rien de plus : il continue d'essayer, il ne supprime pas les Pods fautifs et il ne
revient pas en arrière. C'est un signal destiné à quelqu'un d'autre, un pipeline, un
outil de déploiement ou toi. La commande `kubectl rollout status` lit ce signal et sort
avec le code 1, ce qui en fait le garde-fou naturel d'un pipeline.

La cause se trouve en descendant les étages, parce que chaque étage a son propre journal
d'événements. Le ReplicaSet se lit avec ses trois compteurs. `DESIRED` est ce que le
Deployment lui demande, `CURRENT` ce qu'il a réussi à créer, `READY` ce qui répond.
Quand `CURRENT` reste en dessous, l'API server a refusé les Pods : un quota épuisé, des
droits manquants, ou l'admission, l'étape où l'API server fait contrôler chaque objet par
des règles avant de l'enregistrer, par exemple celles de Pod Security.

| Ce que tu vois | Ce que cela signifie | Commande suivante |
|---|---|---|
| `CURRENT` inférieur à `DESIRED` | l'API refuse les Pods : quota, admission, droits | `kubectl describe rs`, événements `FailedCreate` |
| Pod `Pending` | aucun nœud ne convient | `kubectl describe pod`, événement du scheduler |
| `ErrImagePull`, `ImagePullBackOff` | image introuvable ou registre inaccessible | `kubectl describe pod`, message du kubelet |
| `CrashLoopBackOff` | le conteneur démarre puis sort | `kubectl logs --previous` |
| `Running` mais `0/1` | la readiness probe échoue | `kubectl describe pod`, événements `Unhealthy` |

Le champ `minReadySeconds` ajoute une étape à ce tableau. Par défaut, un Pod est
disponible dès qu'il est prêt. Avec `minReadySeconds: 10`, il doit rester prêt dix
secondes sans redémarrer avant d'être compté, et le rollout attend. Ce délai attrape les
conteneurs qui passent leur sonde puis plantent quelques secondes après, et il ralentit
d'autant chaque palier. L'API impose que `progressDeadlineSeconds` soit plus grand, sinon
chaque rollout serait déclaré en échec.

Deux décisions restent à prendre. Si la cause est dans le modèle de Pod, tu corriges le
modèle ou tu lances `kubectl rollout undo`, et le contrôleur abandonne le ReplicaSet
fautif. Si elle est extérieure, comme un quota ou un registre en panne, revenir en arrière
ne répare rien : il faut lever l'obstacle, et le rollout reprend seul.

## Vérifie-le toi-même

Crée le Deployment avec une échéance de trente secondes, pour ne pas attendre dix minutes.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 4
  progressDeadlineSeconds: 30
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
        readinessProbe:
          httpGet: {path: /healthz, port: 8080}
EOF
kubectl -n demo-wl rollout status deployment/web
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend la fin du rollout et sort en erreur s'il dépasse son échéance.

Demande maintenant un tag d'image qui n'existe pas. Prédis combien d'anciens Pods
resteront en service, sachant que les bornes par défaut autorisent un Pod indisponible
sur quatre.

```bash
kubectl -n demo-wl set image deployment/web web=registry.k8s.io/e2e-test-images/agnhost:2.99
kubectl -n demo-wl rollout status deployment/web
echo "code de retour : $?"
```

- `set image deployment/web web=...` : change l'image du conteneur nommé `web` dans le
  modèle de Pod.
- `$?` : le code de retour de la commande précédente, zéro en cas de succès.

```console
deployment.apps/web image updated
Waiting for deployment "web" rollout to finish: 2 out of 4 new replicas have been updated...
Waiting for deployment "web" rollout to finish: 2 out of 4 new replicas have been updated...
error: deployment "web" exceeded its progress deadline
code de retour : 1
```

La commande rend la main au bout de trente secondes avec une erreur. Descends les étages.

```bash
kubectl -n demo-wl get rs
kubectl -n demo-wl get pods
kubectl -n demo-wl get deployment web \
  -o jsonpath='{range .status.conditions[*]}{.type}{"\t"}{.status}{"\t"}{.reason}{"\t"}{.message}{"\n"}{end}'
```

- `rs` : l'abréviation de `replicasets`.
- `-o jsonpath='{range ...}...{end}'` : parcourt les conditions du Deployment et affiche le
  type, l'état, la raison et le message de chacune, séparés par des tabulations.

```console
NAME             DESIRED   CURRENT   READY   AGE
web-5b4d67b878   3         3         3       32s
web-8d474897b    2         2         0       31s
NAME                   READY   STATUS         RESTARTS   AGE
web-5b4d67b878-22qdw   1/1     Running        0          32s
web-5b4d67b878-2fl5r   1/1     Running        0          32s
web-5b4d67b878-pgvzp   1/1     Running        0          32s
web-8d474897b-gvg9n    0/1     ErrImagePull   0          31s
web-8d474897b-tpmr2    0/1     ErrImagePull   0          31s
Available	True	MinimumReplicasAvailable	Deployment has minimum availability.
Progressing	False	ProgressDeadlineExceeded	ReplicaSet "web-8d474897b" has timed out progressing.
```

Le nouveau ReplicaSet a bien créé ses deux Pods, `CURRENT` vaut `DESIRED` : le problème est
donc dans les Pods. Leur état nomme la cause, et les événements d'un des deux la
détaillent. Remplace le nom par l'un des tiens.

```bash
kubectl -n demo-wl get events --field-selector involvedObject.name=web-8d474897b-gvg9n \
  --sort-by=.metadata.resourceVersion -o custom-columns=TYPE:.type,REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=...` : ne garde que les événements de ce Pod.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche le type, la raison et le message.

```console
TYPE      REASON      MESSAGE
Normal    Scheduled   Successfully assigned demo-wl/web-8d474897b-gvg9n to kubebank-worker2
Normal    Pulling     Pulling image "registry.k8s.io/e2e-test-images/agnhost:2.99"
Warning   Failed      Failed to pull image "registry.k8s.io/e2e-test-images/agnhost:2.99": rpc error: code = NotFound desc = failed to pull and unpack image "registry.k8s.io/e2e-test-images/agnhost:2.99": failed to resolve reference "registry.k8s.io/e2e-test-images/agnhost:2.99": registry.k8s.io/e2e-test-images/agnhost:2.99: not found
Warning   Failed      Error: ErrImagePull
Normal    BackOff     Back-off pulling image "registry.k8s.io/e2e-test-images/agnhost:2.99"
Warning   Failed      Error: ImagePullBackOff
```

Vingt secondes plus tard, les deux ReplicaSets sont dans le même état : rien ne s'est
réparé seul. Reviens en arrière.

```bash
kubectl -n demo-wl rollout undo deployment/web
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get rs
```

- `rollout undo` : recopie dans le Deployment le modèle de Pod de la révision précédente.

```console
Warning: resource deployments/web was previously managed with 'kubectl apply'. Rolling back will not update the kubectl.kubernetes.io/last-applied-configuration annotation, which may cause unexpected behavior on future 'kubectl apply' operations. Consider using 'kubectl apply' with your previous configuration file instead.
deployment.apps/web rolled back
Waiting for deployment "web" rollout to finish: 3 of 4 updated replicas are available...
deployment "web" successfully rolled out
NAME             DESIRED   CURRENT   READY   AGE
web-5b4d67b878   4         4         4       59s
web-8d474897b    0         0         0       58s
```

L'avertissement de `kubectl` mérite d'être lu : le retour arrière modifie le cluster, pas
ton fichier ni ton dépôt Git, et le prochain `apply` du fichier fautif recommencera.
Regarde maintenant l'effet de `minReadySeconds`. Dans un second terminal, lance
`kubectl -n demo-wl get deployment web -w`.

```bash
kubectl -n demo-wl patch deployment web --type=merge -p '{"spec":{"minReadySeconds":10}}'
kubectl -n demo-wl set env deployment/web VERSION=2
kubectl -n demo-wl rollout status deployment/web
```

- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet.
- `-p '...'` : le correctif, qui exige dix secondes à l'état prêt avant de compter un Pod.
- `-w` : dans le second terminal, affiche chaque changement du Deployment.
- `set env ... VERSION=2` : change le modèle de Pod pour déclencher un rollout.

Voici un extrait de la surveillance du second terminal.

```console
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    3/4     2            3           68s
web    5/4     2            3           69s
web    5/4     2            5           79s
web    3/4     4            3           79s
web    5/4     4            3           89s
web    5/4     4            4           90s
web    4/4     4            4           99s
```

À 69 secondes, cinq Pods sont prêts mais trois seulement sont disponibles : les deux
nouveaux attendent leurs dix secondes. Le rollout n'avance qu'à 79 secondes. Le rollout
entier a pris une trentaine de secondes, contre quelques secondes sans ce délai. Termine par
deux cas limites : demande un `minReadySeconds` supérieur à l'échéance, puis bloque les
créations de Pods par un quota.

```bash
kubectl -n demo-wl patch deployment web --type=merge -p '{"spec":{"minReadySeconds":40}}'
kubectl -n demo-wl create quota limite --hard=pods=5
kubectl -n demo-wl scale deployment web --replicas=6
kubectl -n demo-wl get rs
kubectl -n demo-wl get events --field-selector reason=FailedCreate \
  -o custom-columns=SOURCE:.reportingComponent,OBJECT:.involvedObject.name,REASON:.reason,MESSAGE:.message
kubectl delete namespace demo-wl
```

- `create quota limite --hard=pods=5` : crée un ResourceQuota qui plafonne le namespace à
  cinq Pods.
- `--replicas=6` : demande un Pod de plus que le plafond.
- `--field-selector reason=FailedCreate` : ne garde que les échecs de création.

```console
The Deployment "web" is invalid: spec.progressDeadlineSeconds: Invalid value: 30: must be greater than minReadySeconds
resourcequota/limite created
deployment.apps/web scaled
NAME             DESIRED   CURRENT   READY   AGE
web-5b4d67b878   0         0         0       118s
web-8d474897b    0         0         0       117s
web-d597dd456    6         5         5       51s
SOURCE                  OBJECT          REASON         MESSAGE
replicaset-controller   web-d597dd456   FailedCreate   Error creating: pods "web-d597dd456-mtc8p" is forbidden: exceeded quota: limite, requested: pods=1, used: pods=5, limited: pods=5
```

La première commande est refusée, comme annoncé plus haut : l'échéance de trente secondes
doit dépasser `minReadySeconds`. La sortie des événements est réduite à sa première ligne.
Le quota illustre la première ligne du tableau de diagnostic : `CURRENT` vaut 5 pour
`DESIRED` à 6, aucun Pod fautif n'existe, et la raison se lit dans les événements du ReplicaSet, pas dans ceux d'un Pod.

## Idée reçue

« Si le déploiement échoue, Kubernetes revient à la version précédente. » Le Deployment
ne revient jamais en arrière de lui-même. Après l'échéance il pose une condition, et il
laisse les deux ReplicaSets dans l'état où ils sont, indéfiniment. Ce sont les outils
placés au-dessus qui décident : un pipeline qui teste le code de retour de
`rollout status`, Helm avec son option `--rollback-on-failure`, appelée `--atomic` dans
Helm 3, ou un contrôleur de livraison progressive.

## Relances probables

- **Le service est-il dégradé pendant qu'un rollout est bloqué ?** Il tourne avec le
  nombre de Pods garanti par `maxUnavailable`, soit trois sur quatre ici. Pour ne perdre
  aucune capacité dans ce cas, on met `maxUnavailable` à zéro, comme expliqué dans
  [[wl-rolling-update]].
- **Pourquoi `kubectl get deployment` peut-il afficher `READY 5/4` ?** Parce que le
  surplus autorisé par `maxSurge` est compté. Le premier nombre additionne les Pods prêts
  de tous les ReplicaSets, anciens et nouveau.
- **Que fais-tu dans un pipeline ?** `kubectl rollout status` avec l'option `--timeout`,
  puis un retour arrière ou une alerte si le code de retour n'est pas zéro. Sans cette
  étape, le pipeline est vert alors que rien ne tourne. La même attente avec Helm, et son
  retour arrière automatique, sont décrits dans [[pkg-helm-ci]].
- **Le retour arrière est-il toujours la bonne réponse ?** Non. Il ne restaure que le
  modèle de Pod, et il est inutile quand la cause est extérieure au Deployment. Les
  limites de `rollout undo` sont dans [[wl-rollback]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment — Deployments, section « Failed Deployment » : les causes d'un rollout bloqué, la condition `ProgressDeadlineExceeded`, l'absence de toute action automatique et le code de retour de `kubectl rollout status`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#progress-deadline-seconds — Deployments, section « Progress Deadline Seconds » : valeur par défaut de 600 secondes, le contrôleur continue d'essayer, et le champ doit dépasser `minReadySeconds`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#min-ready-seconds — Deployments, section « Min Ready Seconds » : durée minimale à l'état prêt, sans plantage, pour qu'un Pod soit compté disponible ; zéro par défaut.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#progressing-deployment — Deployments, section « Progressing Deployment » : ce que le contrôleur compte comme un progrès.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/ — Resource Quotas : un quota de namespace fait refuser par l'API la création des objets qui le dépasseraient.
- #link https://helm.sh/docs/helm/helm_upgrade/ — Helm, commande `helm upgrade` : l'option `--rollback-on-failure` fait revenir Helm à la dernière release réussie quand la mise à jour échoue.
- #link https://helm.sh/docs/v3/helm/helm_upgrade/ — Helm 3, commande `helm upgrade` : la même fonction s'y appelait `--atomic`.
