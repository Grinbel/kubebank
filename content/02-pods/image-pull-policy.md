---
id: pod-image-pull
titre: "imagePullPolicy, tags et digests : quand une image est-elle retéléchargée ?"
niveau: 3
tags: [pod, images, registry, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais prédire quel contenu tourne réellement sur chaque nœud. La
réponse qui l'inquiète est « avec `latest`, on a toujours la dernière version » : elle
montre que le candidat n'a jamais eu deux réplicas du même Deployment sur deux versions
différentes.

## Réponse en 30 secondes

`imagePullPolicy` décide si le kubelet contacte le registre avant de lancer un conteneur.
Avec `IfNotPresent`, il ne télécharge que si l'image manque sur le nœud. Avec `Always`, il
interroge le registre à chaque démarrage de conteneur : le runtime résout le tag en
digest et ne télécharge que les couches absentes, donc c'est peu coûteux, mais le
registre doit répondre. Avec `Never`, il n'utilise que ce qui est déjà sur le nœud. La
valeur par défaut dépend de l'image : `Always` pour le tag `latest` ou sans tag,
`IfNotPresent` sinon. Le vrai sujet est le tag, qui peut être déplacé vers un autre
contenu. Pour faire tourner le même contenu partout, on référence l'image par son digest.

## Comprendre

Dans le laboratoire, deux Pods utilisent la même image `agnhost:2.53`, déjà présente sur
les nœuds. Le kubelet, l'agent qui lance les conteneurs sur chaque nœud, publie un
événement à chaque fois qu'il obtient une image. Pour le Pod `si-absente`, cet événement
dit que l'image est « already
present on machine ». Pour le Pod `toujours`, réglé sur `Always`, il dit « Successfully
pulled image in 284ms », pour une image de 54 Mo. Ce temps est trop court pour un
téléchargement : le container runtime, le logiciel qui gère les images et les conteneurs
pour le kubelet, a seulement demandé au registre à quoi correspond le tag,
puis constaté qu'il possédait déjà toutes les couches.

| Politique | Image présente sur le nœud | Image absente du nœud |
|---|---|---|
| `IfNotPresent` | utilisée sans contacter le registre | téléchargée |
| `Always` | registre interrogé, couches manquantes téléchargées | téléchargée |
| `Never` | utilisée sans contacter le registre | échec `ErrImageNeverPull` |

Pour comprendre ce que change chaque ligne, il faut distinguer deux façons de nommer une
image. Un **tag**, comme `2.53`, est une étiquette posée sur un contenu dans le registre.
Rien n'empêche de la déplacer : pousser une nouvelle image sous le même tag fait pointer
l'étiquette ailleurs. Un digest, comme `sha256:99c6b4bb…`, est l'empreinte du contenu
lui-même. Il ne peut pas désigner autre chose.

```diagram
type: blocks
caption: Un tag repoussé désigne un nouveau contenu. Avec IfNotPresent, le nœud qui avait déjà l'image garde l'ancien, et celui qui la télécharge reçoit le nouveau.
nodes:
  - {id: tag, label: "tag app:1.4", sub: "étiquette déplaçable", at: [2, 1], style: accent}
  - {id: d1, label: "sha256:aaa…", sub: "poussé lundi", at: [1, 2], style: store}
  - {id: d2, label: "sha256:bbb…", sub: "poussé mardi, même tag", at: [3, 2], style: store}
  - {id: n1, label: nœud A, sub: "image en cache depuis lundi", at: [1, 3]}
  - {id: n2, label: nœud B, sub: "télécharge mardi", at: [3, 3]}
edges:
  - tag --> d1: lundi
  - tag => d2: mardi
  - d1 -> n1: en cache
  - d2 -> n2: pull
```

Avec `IfNotPresent` et un tag réutilisé, le nœud A ne retourne jamais au registre et
garde le contenu de lundi, pendant que le nœud B, qui n'avait pas l'image, télécharge
celui de mardi. Un Deployment, l'objet qui fait tourner plusieurs copies identiques d'une application,
fait alors tourner deux versions sous un seul nom s'il a une copie sur chaque nœud.
Avec `Always`, chaque démarrage de conteneur revérifie le tag, donc tout nouveau
conteneur reçoit le contenu courant, mais les conteneurs déjà lancés gardent le leur. Avec
un digest, la question disparaît : le contenu est le même partout, quelle que soit la
politique.

La valeur par défaut est posée par l'API server à la création de l'objet, et elle dépend
de ce que tu as écrit : `Always` si le tag est `latest` ou absent, `IfNotPresent` pour
tout autre tag et pour un digest. Elle n'est pas recalculée ensuite. Un Deployment créé
avec le tag `2.53` puis modifié vers `latest` garde `IfNotPresent`, comme le montre le
laboratoire, et se retrouve dans le pire des cas : un tag mouvant sans revérification.

`Always` n'est pas gratuit pour autant. Le kubelet demande le téléchargement à chaque
démarrage de conteneur, y compris un simple redémarrage après un plantage. Le démarrage
d'un conteneur dépend donc de la disponibilité du registre, même quand l'image est déjà
sur le nœud.

La politique a enfin un effet sur la sécurité. Une image présente sur un nœud pouvait
historiquement être utilisée par n'importe quel Pod placé là, sans les identifiants du
registre privé. Le contrôleur d'admission `AlwaysPullImages`, un module de l'API server qui peut modifier
chaque Pod avant son enregistrement, répond à ce problème en
forçant `Always` sur tous les Pods. Depuis Kubernetes 1.35, le kubelet vérifie aussi par
défaut qu'un Pod présente des identifiants valides pour une image qu'il a lui-même
téléchargée avec un Secret d'identifiants de registre, sauf pour les images préchargées sur le nœud.

## Vérifie-le toi-même

Demande d'abord à l'API server quelle politique il attribuerait à quatre écritures de la
même image, sans rien créer. Prédis les quatre réponses.

```bash
kubectl create namespace demo-pod-image
kubectl -n demo-pod-image run essai --dry-run=server -o jsonpath='{.spec.containers[0].imagePullPolicy}{"\n"}' \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53
kubectl -n demo-pod-image run essai --dry-run=server -o jsonpath='{.spec.containers[0].imagePullPolicy}{"\n"}' \
  --image=registry.k8s.io/e2e-test-images/agnhost:latest
kubectl -n demo-pod-image run essai --dry-run=server -o jsonpath='{.spec.containers[0].imagePullPolicy}{"\n"}' \
  --image=registry.k8s.io/e2e-test-images/agnhost
kubectl -n demo-pod-image run essai --dry-run=server -o jsonpath='{.spec.containers[0].imagePullPolicy}{"\n"}' \
  --image=registry.k8s.io/e2e-test-images/agnhost@sha256:99c6b4bb4a1e1df3f0b3752168c89358794d02258ebebc26bf21c29399011a85
```

- `-n demo-pod-image` : le namespace de la démonstration.
- `--dry-run=server` : envoie la requête à l'API server, qui applique ses valeurs par
  défaut et ses contrôles, mais n'enregistre rien.
- `-o jsonpath='...'` : n'affiche que la politique que l'API server a inscrite.
- `--image=...` : l'image du conteneur, écrite de quatre façons.

```console
IfNotPresent
Always
Always
IfNotPresent
```

Vérifie ensuite que cette valeur n'est pas recalculée quand l'image change.

```bash
kubectl -n demo-pod-image create deployment fige --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-pod-image set image deployment/fige agnhost=registry.k8s.io/e2e-test-images/agnhost:latest
kubectl -n demo-pod-image get deployment fige -o jsonpath='{.spec.template.spec.containers[0].image} {.spec.template.spec.containers[0].imagePullPolicy}{"\n"}'
kubectl -n demo-pod-image delete deployment fige
```

- `--` : ce qui suit est la commande du conteneur.
- `set image deployment/fige agnhost=...` : remplace l'image du conteneur nommé `agnhost`
  dans le modèle de Pod du Deployment.

```console
deployment.apps/fige created
deployment.apps/fige image updated
registry.k8s.io/e2e-test-images/agnhost:latest IfNotPresent
deployment.apps "fige" deleted from demo-pod-image namespace
```

Le tag est devenu `latest`, la politique est restée `IfNotPresent`. Crée maintenant trois
Pods, un par politique. Le troisième demande la version 2.52, absente des nœuds.

```bash
kubectl apply -n demo-pod-image -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: toujours
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    imagePullPolicy: Always
    args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Pod
metadata:
  name: si-absente
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    imagePullPolicy: IfNotPresent
    args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Pod
metadata:
  name: jamais
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.52
    imagePullPolicy: Never
    args: ["netexec", "--http-port=8080"]
EOF
sleep 15
kubectl -n demo-pod-image get pods
kubectl -n demo-pod-image get events --field-selector reason=Pulled -o custom-columns=POD:.involvedObject.name,MESSAGE:.message
```

- `-f -` : lit les manifestes sur l'entrée standard, entre les deux `EOF`.
- `--field-selector reason=Pulled` : ne garde que les événements publiés quand une image
  est disponible pour un conteneur.
- `-o custom-columns=...` : affiche le Pod concerné et le message.

```console
NAME         READY   STATUS              RESTARTS   AGE
jamais       0/1     ErrImageNeverPull   0          15s
si-absente   1/1     Running             0          15s
toujours     1/1     Running             0          15s
POD          MESSAGE
si-absente   Container image "registry.k8s.io/e2e-test-images/agnhost:2.53" already present on machine and can be accessed by the pod
toujours     Successfully pulled image "registry.k8s.io/e2e-test-images/agnhost:2.53" in 284ms (284ms including waiting). Image size: 54468442 bytes.
```

Tue le serveur du Pod `toujours` pour provoquer un simple redémarrage de conteneur, puis
relis ses événements.

```bash
kubectl -n demo-pod-image exec toujours -- kill 1
sleep 5
kubectl -n demo-pod-image get events --field-selector involvedObject.name=toujours,reason=Pulled -o custom-columns=POD:.involvedObject.name,MESSAGE:.message
```

- `kill 1` : envoie SIGTERM au processus numéro 1 du conteneur.
- `involvedObject.name=toujours` : restreint les événements à ce Pod.

```console
POD        MESSAGE
toujours   Successfully pulled image "registry.k8s.io/e2e-test-images/agnhost:2.53" in 284ms (284ms including waiting). Image size: 54468442 bytes.
toujours   Successfully pulled image "registry.k8s.io/e2e-test-images/agnhost:2.53" in 239ms (239ms including waiting). Image size: 54468442 bytes.
```

Le registre a été consulté une seconde fois pour ce redémarrage. Le statut du Pod te dit
enfin quel contenu tourne réellement, quel que soit le tag demandé.

```bash
kubectl -n demo-pod-image get pod toujours -o jsonpath='{.status.containerStatuses[0].image}{"\n"}{.status.containerStatuses[0].imageID}{"\n"}'
```

```console
registry.k8s.io/e2e-test-images/agnhost:2.53
registry.k8s.io/e2e-test-images/agnhost@sha256:99c6b4bb4a1e1df3f0b3752168c89358794d02258ebebc26bf21c29399011a85
```

Le champ `imageID` porte le digest. C'est lui qu'il faut comparer entre deux Pods quand
tu soupçonnes deux versions sous le même tag.

```bash
kubectl delete namespace demo-pod-image
```

## Idée reçue

« `imagePullPolicy: Always` retélécharge toute l'image à chaque fois. » Le kubelet
demande bien un téléchargement à chaque démarrage de conteneur, mais le runtime ne
transfère que les couches qu'il n'a pas. Quand l'image n'a pas changé, l'échange se
limite à la résolution du tag, 284 millisecondes ici pour une image de 54 Mo. Le coût
réel d'`Always` est la dépendance au registre, pas la bande passante.

## Relances probables

- **Pourquoi éviter `latest` en production ?** Parce qu'on ne sait plus quelle version
  tourne ni vers quoi revenir en arrière. La documentation recommande un tag explicite,
  un digest, ou les deux.
- **Un Pod déjà lancé change-t-il de contenu si le tag est repoussé ?** Non. La
  résolution du tag n'a lieu qu'au démarrage d'un conteneur. Un conteneur qui redémarre
  avec `Always`, en revanche, peut repartir sur le nouveau contenu.
- **Que se passe-t-il quand le téléchargement échoue ?** Le conteneur reste `Waiting`
  avec la raison `ErrImagePull`, puis `ImagePullBackOff` pendant que le kubelet espace
  ses tentatives, jusqu'à cinq minutes. La démarche pour en trouver la cause est dans
  [[dbg-imagepullbackoff]].
- **Les images d'un Pod sont-elles téléchargées en parallèle ?** Non. Par défaut le
  kubelet télécharge une image à la fois sur un nœud. Le champ `serializeImagePulls`
  autorise le parallélisme entre Pods, jamais entre les conteneurs d'un même Pod.

## Sources

- #link https://kubernetes.io/docs/concepts/containers/images/#image-pull-policy — Images, section « Image pull policy » : le comportement de `IfNotPresent`, `Always` et `Never` ; avec `Always`, le runtime résout le tag en digest et ne télécharge que les couches absentes ; le risque de mélange de versions avec un tag, et l'intérêt du digest.
- #link https://kubernetes.io/docs/concepts/containers/images/#imagepullpolicy-defaulting — même page, section « Default image pull policy » : la valeur par défaut selon le tag ou le digest, fixée à la création et jamais recalculée.
- #link https://kubernetes.io/docs/concepts/containers/images/#image-names — même page, section « Image names » : un tag peut être déplacé, un digest est une empreinte immuable du contenu ; sans tag, `latest` est supposé.
- #link https://kubernetes.io/docs/concepts/containers/images/#imagepullbackoff — même page, section « ImagePullBackOff » : les tentatives s'espacent jusqu'à 300 secondes.
- #link https://kubernetes.io/docs/concepts/containers/images/#serial-and-parallel-image-pulls — même page, section « Serial and parallel image pulls » : téléchargements en série par défaut, jamais en parallèle pour un même Pod.
- #link https://kubernetes.io/docs/concepts/containers/images/#ensureimagepullcredentialverification — même page, section « Ensure image pull credential verification » : la vérification des identifiants pour une image déjà présente, et la politique par défaut `NeverVerifyPreloadedImages`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#alwayspullimages — Admission Control, section « AlwaysPullImages » : sans lui, une image présente sur un nœud est utilisable par tout Pod qui en connaît le nom.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#KubeletEnsureSecretPulledImages — Feature Gates, entrée « KubeletEnsureSecretPulledImages » : beta et activé par défaut depuis la 1.35.
