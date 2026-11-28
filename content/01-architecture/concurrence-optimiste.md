---
id: arch-concurrence-optimiste
titre: "Deux clients modifient le même objet en même temps : que se passe-t-il ?"
niveau: 4
tags: [concurrence, resourceversion, conflit]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà écrit, ou au moins dépanné, un programme qui modifie des
objets Kubernetes. Il attend le mécanisme de la concurrence optimiste, la conduite à tenir
sur un conflit, et la différence entre `resourceVersion`, `generation` et
`observedGeneration`. La réponse qui l'inquiète est « le dernier qui écrit gagne ».

## Réponse en 30 secondes

L'API ne pose pas de verrou, elle applique une concurrence optimiste. Chaque objet porte
une `resourceVersion` qui change à chaque écriture. Un client qui remplace un objet
renvoie la version qu'il avait lue. Si elle ne correspond plus à la version stockée,
quelqu'un a écrit entre-temps, et l'API server refuse par un 409 Conflict. Le client doit
relire l'objet, refaire son changement et réessayer. Le premier qui écrit gagne, le second
est prévenu, et rien n'est écrasé en silence. Un patch, lui, n'est pas conditionnel par
défaut : il passe toujours. Enfin `metadata.generation` avance quand l'état voulu change,
pas quand le `status` est mis à jour, et `status.observedGeneration` dit jusqu'où le
contrôleur a suivi.

## Comprendre

Dans le laboratoire, deux clients lisent le même Deployment `web`, l'objet qui maintient un
nombre voulu de copies d'une application, les réplicas. Ils obtiennent tous deux
la `resourceVersion` 37618. Le client A passe le nombre de réplicas à 2 et renvoie
l'objet : l'écriture est acceptée, et l'objet porte désormais la version 37751. Le client
B passe les réplicas à 3 sur sa copie et la renvoie à son tour. Sa copie porte encore
37618, et l'API server la refuse.

```diagram
type: sequence
caption: Les deux clients partent de la même version. La première écriture change la version de l'objet, donc la seconde, qui porte l'ancienne, est refusée au lieu d'écraser la première.
actors: [client-A, kube-apiserver, client-B]
steps:
  - "client-A -> kube-apiserver: GET web"
  - "kube-apiserver --> client-A: resourceVersion 37618"
  - "client-B -> kube-apiserver: GET web"
  - "kube-apiserver --> client-B: resourceVersion 37618"
  - "client-A -> kube-apiserver: PUT replicas 2, version 37618"
  - "kube-apiserver --> client-A: 200, version 37751"
  - "client-B => kube-apiserver: PUT replicas 3, version 37618"
  - "kube-apiserver --> client-B: 409 Conflict"
  - "client-B -> kube-apiserver: GET, puis PUT à jour"
```

Sans ce contrôle, la copie de B aurait remplacé l'objet entier et le changement de A
aurait disparu sans laisser de trace : c'est ce qu'on appelle une mise à jour perdue. La
solution classique serait un verrou, que le client prendrait avant de modifier. Kubernetes
a choisi la **concurrence optimiste** : personne ne réserve rien, chacun écrit en
indiquant la version qu'il a lue, et le serveur ne refuse que s'il y a eu collision. Ce
choix convient à un système où des dizaines de contrôleurs écrivent sans se connaître,
où les collisions sont rares, et où un client qui meurt ne doit laisser aucun verrou
derrière lui.

La `resourceVersion` est changée par le serveur à chaque modification de l'objet, quelle
qu'elle soit. Le relevé le montre : une fois le Deployment arrivé à deux réplicas, la version est passée
de 37751 à 37774 sans que personne ne touche au `spec`, la partie de l'objet qui décrit
l'état voulu. Le contrôleur de Deployments, le programme du control plane qui fait
respecter ce `spec`, avait seulement mis à jour le `status`, la partie où il décrit l'état
observé. Une conséquence est qu'un conflit ne signifie pas que les deux clients
voulaient changer le même champ. La version porte sur l'objet entier.

Sur un 409, la bonne conduite est fixée par les conventions de l'API : relire l'objet,
appliquer à nouveau le changement sur la version fraîche, renvoyer. Renvoyer la même
copie en boucle ne peut pas réussir, et forcer l'écriture en retirant la version revient à
accepter la mise à jour perdue.

Tout dépend en effet du type d'écriture. Un remplacement, `PUT`, est conditionnel dès que
l'objet envoyé contient une `resourceVersion`. Un `PATCH` ne l'est pas par défaut : il
n'envoie que des champs, le serveur les fusionne dans l'objet présent, et le dernier
arrivé l'emporte sur ces champs-là. C'est le bon outil quand le changement ne dépend pas
de la valeur précédente. Quand il en dépend, par exemple pour ajouter un élément à une
liste, il faut une écriture conditionnelle.

Deux autres compteurs complètent le tableau. `metadata.generation` est un numéro de
séquence de l'état voulu : il avance quand la demande change, pas quand le `status` est
mis à jour. Le contrôleur recopie dans `status.observedGeneration` la génération qu'il a
traitée. Dans le relevé, la réponse à l'écriture de A affiche `generation=2 observedGeneration=1` : la demande est
enregistrée, le contrôleur ne l'a pas encore vue, et le `status` décrit toujours l'ancien
état. Quand le contrôleur a fini, les deux valent 2.

La règle exacte dépend du type d'objet, parce que c'est le code de chaque ressource qui
décide d'incrémenter. Pour un Deployment, l'API server compare le `spec` et les
annotations : sur le laboratoire, `kubectl annotate deployment` fait avancer la génération
d'un cran, alors que `kubectl label` la laisse inchangée. Les annotations comptent parce
que le contrôleur les recopie sur les ReplicaSets. Pour un Pod, seul le `spec` compte. Un
ConfigMap ou un Service n'ont pas de génération du tout.

| Champ | Qui l'écrit | Avance quand | Sert à |
|---|---|---|---|
| `metadata.resourceVersion` | l'API server | toute écriture sur l'objet | détecter une collision, reprendre un watch |
| `metadata.generation` | l'API server | l'état voulu change, selon la règle du type | numéroter les demandes |
| `status.observedGeneration` | le contrôleur | il a traité une génération | savoir si le `status` décrit la dernière demande |

## Vérifie-le toi-même

Crée un Deployment, attends qu'il soit prêt, puis fais lire l'objet à deux clients : deux
fichiers, `a.yaml` et `b.yaml`.

```bash
kubectl create namespace demo-arch-conflit
kubectl -n demo-arch-conflit create deployment web --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch-conflit rollout status deployment/web
kubectl -n demo-arch-conflit get deployment web -o yaml > a.yaml
kubectl -n demo-arch-conflit get deployment web -o yaml > b.yaml
grep resourceVersion a.yaml b.yaml
```

- `-n demo-arch-conflit` : le namespace de l'expérience.
- `--replicas=1` : un seul Pod au départ.
- `--image=...` : l'image de test du projet Kubernetes ; `netexec` y lance un serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `-o yaml` : l'objet complet tel que l'API le renvoie, `resourceVersion` comprise.

```console
a.yaml:  resourceVersion: "37618"
b.yaml:  resourceVersion: "37618"
```

Le client A change le nombre de réplicas dans sa copie et la renvoie. La sortie demandée
affiche la version, la génération et la génération observée de l'objet tel que l'API
server le renvoie en réponse à l'écriture.

```bash
sed -i 's/^  replicas: 1/  replicas: 2/' a.yaml
kubectl -n demo-arch-conflit replace -f a.yaml -o jsonpath='{.metadata.resourceVersion}{" generation="}{.metadata.generation}{" observedGeneration="}{.status.observedGeneration}{"\n"}'
```

- `-i` : `sed` modifie le fichier sur place ; l'expression vise la ligne `replicas` du
  `spec`, indentée de deux espaces.
- `replace -f a.yaml` : envoie le fichier entier en remplacement de l'objet, par un `PUT`.
- `-o jsonpath='...'` : au lieu du message habituel, affiche trois champs de la réponse.

```console
37751 generation=2 observedGeneration=1
```

Le client B fait de même avec sa copie, restée à la version 37618. Prédis la réponse
avant de lancer la commande.

```bash
sed -i 's/^  replicas: 1/  replicas: 3/' b.yaml
kubectl -n demo-arch-conflit replace -f b.yaml -v=6 2>&1 | grep -oE 'status="409 Conflict"|^Error.*'
```

- `-v=6` : fait journaliser par `kubectl` chaque requête HTTP sur la sortie d'erreur ;
  `2>&1` la renvoie vers `grep`.
- `-oE` : `-o` n'affiche que le texte qui correspond au motif, `-E` active les expressions
  régulières étendues ; le motif garde le code HTTP et le message d'erreur.

```console
status="409 Conflict"
Error from server (Conflict): error when replacing "b.yaml": Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again
```

Le message donne lui-même la marche à suivre. Attends que le Deployment ait atteint les
deux réplicas demandés par A,
relève les trois compteurs, puis fais faire à B ce que le message demande : relire,
refaire le changement, renvoyer.

```bash
kubectl -n demo-arch-conflit rollout status deployment/web
kubectl -n demo-arch-conflit get deployment web -o jsonpath='{.metadata.resourceVersion}{" generation="}{.metadata.generation}{" observedGeneration="}{.status.observedGeneration}{"\n"}'
kubectl -n demo-arch-conflit get deployment web -o yaml > b.yaml
sed -i 's/^  replicas: 2/  replicas: 3/' b.yaml
kubectl -n demo-arch-conflit replace -f b.yaml
```

```console
Waiting for deployment "web" rollout to finish: 1 of 2 updated replicas are available...
deployment "web" successfully rolled out
37774 generation=2 observedGeneration=2
deployment.apps/web replaced
```

La génération observée a rejoint la génération, et la version a encore avancé sans
changement du `spec`. L'écriture de B passe, parce qu'elle part de la version présente.
Compare enfin deux patchs : le premier sans condition, le second avec une
`resourceVersion` volontairement périmée.

```bash
kubectl -n demo-arch-conflit patch deployment web --type=merge -p '{"spec":{"replicas":1}}'
kubectl -n demo-arch-conflit patch deployment web --type=merge -p '{"metadata":{"resourceVersion":"1"},"spec":{"replicas":5}}'
kubectl -n demo-arch-conflit get deployment web -o jsonpath='{.spec.replicas}{"\n"}'
```

- `--type=merge` : le patch est un fragment JSON fusionné dans l'objet.
- `-p '...'` : le contenu du patch.

Prédis le nombre de réplicas affiché par la dernière commande.

```console
deployment.apps/web patched
Error from server (Conflict): Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again
1
```

Le premier patch passe sans avoir rien lu. Le second est refusé : un patch qui contient
une `resourceVersion` devient conditionnel. Supprime le namespace et les deux fichiers.

```bash
kubectl delete namespace demo-arch-conflit
rm a.yaml b.yaml
```

## Idée reçue

« Dans Kubernetes, le dernier qui écrit gagne. » C'est vrai d'une écriture sans condition,
un patch ordinaire ou un remplacement dont l'objet ne porte pas de `resourceVersion`,
comme un manifeste écrit à la main. C'est faux d'une mise à jour qui renvoie la version
lue : là, le premier gagne et le second reçoit un 409. Un programme qui lit un objet, le
modifie et le renvoie est dans ce second cas sans y penser, puisque l'objet lu porte sa
version.

## Relances probables

- **Que fait un contrôleur bien écrit après un 409 ?** Il relit l'objet à chaque
  tentative, refait son changement et réessaie avec un délai croissant. La bibliothèque
  client-go fournit pour cela la fonction `RetryOnConflict`, dont la documentation précise
  qu'il faut relire la ressource à chaque essai.
- **Pourquoi tant de conflits dans les journaux d'un opérateur ?** Parce que la version
  porte sur l'objet entier : un utilisateur qui modifie le `spec` et un contrôleur qui
  met à jour le `status` se gênent sans toucher au même champ. Ces conflits sont normaux
  tant qu'ils se résolvent à la tentative suivante. Un patch ou le server-side apply les
  évitent.
- **Le server-side apply remplace-t-il ce mécanisme ?** Il le complète. Il détecte les
  conflits champ par champ, entre gestionnaires déclarés, là où la `resourceVersion` les
  détecte objet par objet. [[ext-ssa]] montre ces conflits par champ sur un cas réel.
- **Où Kubernetes s'appuie-t-il lui-même sur ce contrôle ?** Partout. L'élection du
  leader se joue sur une écriture conditionnelle d'une Lease, comme le décrit
  [[arch-leader-election]]. Et un Pod déjà placé ne peut pas l'être une seconde fois :
  l'API refuse l'attribution par un conflit, « pod is already assigned to node ».

## Ce qui distingue une réponse senior

Une réponse senior choisit le type d'écriture selon l'intention. Pour imposer une valeur
quoi qu'il arrive, elle prend un patch ou un apply. Pour un changement qui dépend de
l'état lu, elle prend une mise à jour conditionnelle et écrit la boucle de reprise. Elle
sait qu'un contrôleur décide à partir d'un cache local alimenté par un watch, donc
légèrement en retard, et que le 409 est précisément le filet qui rend ce retard
inoffensif. Elle ne lit jamais un `status` sans comparer `observedGeneration` à
`generation`, parce qu'un pipeline qui teste « tous les réplicas sont prêts » juste après
une écriture peut lire l'état de la version précédente. C'est ce que fait
`kubectl rollout status` avant de conclure. Elle sait enfin que les Pods ont eux aussi
une génération observée, écrite par le kubelet, stable depuis Kubernetes 1.35.

## Sources

- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#concurrency-control-and-consistency — API Conventions, section « Concurrency Control and Consistency » : la concurrence optimiste par `resourceVersion`, le code 409, la conduite à tenir sur un conflit, et l'exemple des deux clients.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#metadata — API Conventions, section « Metadata » : `generation` est un numéro de séquence de l'état voulu, posé par le système et croissant.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/registry/apps/deployment/strategy.go — Kubernetes v1.37.0, stratégie de mise à jour des Deployments, fonction `PrepareForUpdate` : la génération est incrémentée quand le `spec` ou les annotations changent, les annotations parce qu'elles sont recopiées sur les ReplicaSets.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#typical-status-properties — API Conventions, section « Typical status properties » : `observedGeneration` est la génération la plus récente observée par le composant chargé d'agir.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#patch-and-apply — Kubernetes API Concepts, section « Updates to existing resources » : un `PUT` porte la `resourceVersion` et reçoit un 409 si elle est périmée ; un patch convient quand le changement ne dépend pas des données existantes, et peut être rendu conditionnel.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#update-mechanism-choose — même page, section « Choosing an update mechanism » : les inconvénients du `PUT` en cas de contention, même sur des champs que l'on ne modifie pas, et les avantages du patch et du server-side apply.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#conflicts — Server-Side Apply, section « Conflicts » : les conflits entre gestionnaires de champs.
- #link https://github.com/kubernetes/client-go/blob/master/util/retry/util.go — client-go, paquet retry : la fonction `RetryOnConflict`, qui exige de relire la ressource à chaque tentative.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/registry/core/pod/storage/storage.go — Kubernetes v1.37.0, sous-ressource `pods/binding`, fonctions `setPodNodeAndMetadata` et `assignPod` : l'attribution d'un Pod qui a déjà un nœud échoue par « pod … is already assigned to node », renvoyé comme un conflit.
- #link https://kubernetes.io/docs/concepts/workloads/pods/#pod-generation — Pods, section « Pod generation » : `metadata.generation` avance à chaque modification d'un champ modifiable du `spec`, et le kubelet écrit `status.observedGeneration`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#feature-gates — Feature Gates, liste : `PodObservedGenerationTracking` est stable depuis la version 1.35.
- #link https://github.com/kubernetes/kubectl/blob/master/pkg/polymorphichelpers/rollout_status.go — kubectl, code de `rollout status` : la commande compare `Generation` à `Status.ObservedGeneration` et affiche « Waiting for deployment spec update to be observed » tant que le contrôleur n'a pas rattrapé la demande.
