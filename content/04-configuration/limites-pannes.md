---
id: cfg-limites-pannes
titre: "Un Pod ne démarre pas à cause de sa configuration : quelles sont les pannes classiques des ConfigMaps et des Secrets ?"
niveau: 3
tags: [configmap, secret, depannage, subpath]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste ton expérience de terrain. Il attend que tu relies un statut de Pod à sa
cause, `CreateContainerConfigError` ou `ContainerCreating`, et que tu connaisses les
limites qui ne se découvrent qu'en production : la taille maximale, la référence absente,
et le fichier monté par `subPath` qui ne se met jamais à jour.

## Réponse en 30 secondes

Quatre pannes reviennent. Un ConfigMap ou un Secret ne dépasse pas 1 Mio, l'API refuse
au-delà. Une référence vers un objet absent bloque le Pod : il reste en
`ContainerCreating` si l'objet devait être monté en volume, et en
`CreateContainerConfigError` s'il devait alimenter une variable, et il en est de même
pour une clé absente. Le Pod se débloque seul dès que l'objet apparaît. Marquer la
référence `optional` laisse démarrer le conteneur, avec une variable vide ou un dossier
vide, ce qui déplace la panne dans l'application. Enfin, un fichier monté avec `subPath`
ne reçoit jamais les mises à jour du ConfigMap, alors que le même fichier monté par le
dossier entier les reçoit.

## Comprendre

Dans le laboratoire, trois Pods référencent un ConfigMap `plus-tard` qui n'existe pas
encore. Le premier le monte en volume, le deuxième en tire une variable d'environnement,
le troisième fait les deux mais avec `optional: true`. Quinze secondes plus tard, ils
sont dans trois états différents.

| Référence vers un objet absent | Statut du Pod | Événement | Suite |
|---|---|---|---|
| volume | `ContainerCreating` | `FailedMount` | démarre quand l'objet apparaît |
| variable d'environnement | `CreateContainerConfigError` | `Failed`, `configmap not found` | démarre quand l'objet apparaît |
| clé absente d'un objet existant | `CreateContainerConfigError` | `Failed`, `couldn't find key` | démarre quand la clé apparaît |
| volume ou variable `optional` | `Running` | aucun | variable vide, dossier vide |

Les deux statuts d'erreur viennent de deux moments différents dans le travail du kubelet,
l'agent qui lance les Pods sur le nœud. Il prépare d'abord les volumes du Pod, et tant
qu'un volume ne peut pas être monté, aucun conteneur n'est créé : le Pod reste en
`ContainerCreating`. Il construit ensuite la configuration de chaque conteneur, dont ses
variables d'environnement. S'il ne peut pas résoudre une référence à ce moment-là, il
renonce à créer ce conteneur et l'indique par `CreateContainerConfigError`. Dans les deux
cas il réessaie, donc créer l'objet manquant suffit : sur le laboratoire, les deux Pods
bloqués sont passés `Running` quelques secondes après la création du ConfigMap, sans
aucune autre action.

Le champ `optional` change la règle. La référence absente n'est plus une erreur, le
conteneur démarre, et il reçoit du vide : la variable n'est pas définie, le dossier monté
existe mais ne contient aucun fichier. C'est utile pour une configuration réellement
facultative. C'est dangereux pour le reste, parce que l'erreur ne se voit plus dans
Kubernetes : l'application démarre avec ses valeurs par défaut, et tu découvres la faute
de frappe dans le nom du ConfigMap bien plus tard. Si l'objet apparaît après coup, le
fichier arrive dans le volume, mais la variable reste vide jusqu'au prochain redémarrage.

La limite de taille est de 1 Mio, soit 1 048 576 octets, pour un ConfigMap comme pour un
Secret. Elle protège la mémoire de l'API server, le composant qui reçoit toutes les requêtes
adressées au cluster, et celle du kubelet. Elle rappelle aussi que ces objets ne sont pas
faits pour servir de stockage de fichiers. Une seconde limite, plus basse, surprend ceux qui utilisent `kubectl apply` : cette commande
recopie tout l'objet dans une annotation, et l'ensemble des annotations d'un objet ne
peut pas dépasser 256 Kio. Un ConfigMap de 300 Ko passe donc avec `kubectl create` et
échoue avec `kubectl apply`. L'application côté serveur, `--server-side`, n'utilise pas
cette annotation et n'a pas cette limite.

Reste `subPath`. Monter un volume ConfigMap sur `/etc/app` masque tout ce que l'image
contenait dans ce dossier. Pour ajouter un seul fichier à côté des autres, on monte la
clé avec `subPath`, et ça fonctionne. Mais le fichier ainsi monté est figé à la valeur
qu'il avait à la création du conteneur. Le kubelet met à jour le volume, pas ce montage
particulier. La mise à jour remplace en effet un lien symbolique dans le volume, alors que
le montage `subPath` a été résolu vers le fichier d'origine au démarrage du conteneur ; le
détail est dans [[cfg-propagation-kubelet]].
Dans l'expérience, après modification du ConfigMap, le fichier lu par le dossier vaut
`souple` et le même fichier lu par `subPath` vaut toujours `strict`.

## Vérifie-le toi-même

Commence par la taille. Fabrique un fichier de 1,1 Mo et tente d'en faire un ConfigMap.

```bash
kubectl create namespace demo-cfg
head -c 1100000 /dev/zero | tr '\0' 'a' > gros.txt
kubectl -n demo-cfg create configmap gros --from-file=gros.txt
```

- `head -c 1100000 /dev/zero` : produit 1 100 000 octets nuls, que `tr` remplace par la
  lettre `a` pour obtenir un fichier texte.
- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-file=gros.txt` : crée une clé qui porte le nom du fichier et son contenu.

```console
namespace/demo-cfg created
error: failed to create configmap: ConfigMap "gros" is invalid: []: Too long: may not be more than 1048576 bytes
```

Recommence avec 300 Ko, d'abord par `kubectl apply`, puis par l'application côté serveur.

```bash
head -c 300000 /dev/zero | tr '\0' 'a' > moyen.txt
kubectl -n demo-cfg create configmap moyen --from-file=moyen.txt --dry-run=client -o yaml | kubectl apply -f -
kubectl -n demo-cfg create configmap moyen --from-file=moyen.txt --dry-run=client -o yaml | kubectl apply --server-side -f -
rm gros.txt moyen.txt
```

- `--dry-run=client` : fabrique l'objet sans l'envoyer au cluster.
- `-o yaml` : l'affiche en YAML, que la commande suivante lit.
- `-f -` : lit le manifeste sur l'entrée standard.
- `--server-side` : laisse l'API server fusionner l'objet, sans l'annotation que
  `kubectl apply` ajoute d'habitude.

```console
The ConfigMap "moyen" is invalid: metadata.annotations: Too long: may not be more than 262144 bytes
configmap/moyen serverside-applied
```

Passe aux références absentes. Crée les trois Pods, laisse-leur quinze secondes et
prédis leur statut.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: volume-absent
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    volumeMounts:
    - name: config
      mountPath: /etc/config
  volumes:
  - name: config
    configMap:
      name: plus-tard
---
apiVersion: v1
kind: Pod
metadata:
  name: variable-absente
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    env:
    - name: MODE
      valueFrom:
        configMapKeyRef:
          name: plus-tard
          key: mode
---
apiVersion: v1
kind: Pod
metadata:
  name: optionnel
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    env:
    - name: MODE
      valueFrom:
        configMapKeyRef:
          name: plus-tard
          key: mode
          optional: true
    volumeMounts:
    - name: config
      mountPath: /etc/config
  volumes:
  - name: config
    configMap:
      name: plus-tard
      optional: true
EOF
sleep 15
kubectl -n demo-cfg get pods
```

```console
NAME               READY   STATUS                       RESTARTS   AGE
optionnel          1/1     Running                      0          15s
variable-absente   0/1     CreateContainerConfigError   0          15s
volume-absent      0/1     ContainerCreating            0          15s
```

Les événements d'avertissement donnent la cause de chaque blocage.

```bash
kubectl -n demo-cfg get events --field-selector type=Warning -o custom-columns=POD:.involvedObject.name,REASON:.reason,MESSAGE:.message
```

- `--field-selector type=Warning` : ne garde que les avertissements.
- `-o custom-columns=...` : garde trois colonnes, le Pod concerné, la raison et le message.

```console
POD                REASON        MESSAGE
variable-absente   Failed        Error: configmap "plus-tard" not found
volume-absent      FailedMount   MountVolume.SetUp failed for volume "config" : configmap "plus-tard" not found
```

Le Pod `optionnel` tourne. Regarde ce qu'il a reçu : la variable entre crochets, puis le
nombre de fichiers du dossier monté.

```bash
kubectl -n demo-cfg exec optionnel -- sh -c 'echo "MODE=[$MODE]"; ls /etc/config | wc -l'
```

- `exec optionnel --` : exécute dans le conteneur du Pod la commande qui suit les deux
  tirets.
- `sh -c '...'` : lance un shell dans le conteneur, pour que `$MODE` y soit lu.
- `wc -l` : compte les lignes, donc ici les fichiers listés.

```console
MODE=[]
0
```

Crée maintenant le ConfigMap attendu, et attends que les deux Pods bloqués soient prêts.

```bash
kubectl -n demo-cfg create configmap plus-tard --from-literal=mode=strict
kubectl -n demo-cfg wait --for=condition=Ready pod/volume-absent pod/variable-absente --timeout=180s
kubectl -n demo-cfg get pods
```

- `--from-literal=mode=strict` : crée la clé `mode` avec la valeur `strict`.
- `--for=condition=Ready` : rend la main quand les Pods sont prêts.
- `--timeout=180s` : abandonne après trois minutes.

```console
configmap/plus-tard created
pod/volume-absent condition met
pod/variable-absente condition met
NAME               READY   STATUS    RESTARTS   AGE
optionnel          1/1     Running   0          27s
variable-absente   1/1     Running   0          27s
volume-absent      1/1     Running   0          27s
```

Dernière panne, `subPath`. Ce Pod monte le même ConfigMap deux fois : en dossier entier
dans `/etc/dossier`, et la seule clé `mode` par `subPath` dans `/etc/app/mode`.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sous-chemin
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    volumeMounts:
    - name: config
      mountPath: /etc/dossier
    - name: config
      mountPath: /etc/app/mode
      subPath: mode
  volumes:
  - name: config
    configMap:
      name: plus-tard
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/sous-chemin --timeout=60s
```

Modifie le ConfigMap, attends que le dossier ait suivi, puis compare les deux lectures.

```bash
kubectl -n demo-cfg patch configmap plus-tard --type merge -p '{"data":{"mode":"souple"}}'
kubectl -n demo-cfg exec sous-chemin -- sh -c 'until grep -q souple /etc/dossier/mode; do sleep 1; done'
kubectl -n demo-cfg exec sous-chemin -- sh -c 'echo "dossier : $(cat /etc/dossier/mode)"; echo "subPath : $(cat /etc/app/mode)"'
```

- `--type merge` : le correctif est un fragment JSON fusionné dans l'objet existant.
- `-p '{...}'` : le correctif lui-même, la nouvelle valeur de la clé `mode`.
- `grep -q` : cherche sans rien afficher ; la boucle `until` recommence chaque seconde
  tant que le fichier du dossier ne contient pas `souple`.

```console
configmap/plus-tard patched
dossier : souple
subPath : strict
```

La boucle a rendu la main en soixante-quatorze secondes lors d'un essai, et en
quatre-vingt-trois secondes lors d'un autre. Le fichier monté par `subPath`, lui, n'a pas
changé, et il ne changera pas avant la recréation du Pod. Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« `optional: true` rend le déploiement plus robuste. » Il le rend plus silencieux. Sans
lui, une référence fausse bloque le nouveau Pod, le rollout, c'est-à-dire le remplacement
progressif des Pods d'un Deployment, s'arrête, et les anciens Pods
continuent de servir : l'erreur est visible et sans conséquence. Avec lui, le nouveau Pod
démarre avec une configuration vide, passe ses sondes s'il a des valeurs par défaut, et
remplace les anciens. `optional` se réserve aux configurations dont l'absence est un cas
prévu par l'application.

## Relances probables

- **Comment ajouter un fichier dans un dossier de l'image sans `subPath` ?** En montant
  le ConfigMap dans un dossier à part et en indiquant ce chemin à l'application, ou en
  réunissant plusieurs sources dans un volume projeté, voir [[cfg-volumes-projetes]].
- **Pourquoi `subPath` ne suit-il pas les mises à jour ?** Parce que la mise à jour
  remplace un lien symbolique dans le volume, et que le montage `subPath` a été résolu
  vers le fichier d'origine au démarrage du conteneur. Le détail est dans
  [[cfg-propagation-kubelet]].
- **Que faire d'une configuration de plus de 1 Mio ?** La sortir de l'API : un volume, une
  image dédiée, ou un service de stockage que l'application interroge. La documentation
  le dit, un ConfigMap n'est pas conçu pour de gros blocs de données.
- **Et une clé au nom inhabituel, comme `1mauvais-nom` ou `a.b`, avec `envFrom` ?** Elle
  devient une variable telle quelle : depuis la v1.34, un nom de variable accepte tout
  caractère ASCII imprimable sauf `=`. La documentation décrit encore des clés invalides
  ignorées avec un événement, mais sur le laboratoire ces deux clés arrivent dans
  l'environnement, où un shell ne sait pas les lire avec `$`.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/configmap/#motivation — ConfigMaps, section « Motivation » : les données d'un ConfigMap ne peuvent pas dépasser 1 Mio, et un ConfigMap n'est pas conçu pour de gros blocs de données.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#restriction-data-size — Secrets, section « Size limit » : un Secret est limité à 1 Mio, pour ne pas épuiser la mémoire de l'API server et du kubelet.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/#restrictions — Configure a Pod to Use a ConfigMap, section « Restrictions » : un Pod qui référence un ConfigMap ou une clé absents ne démarre pas, sauf référence `optional` ; la page dit aussi que les clés invalides d'un `envFrom` sont ignorées avec un événement, cas que la validation assouplie des noms de variables ne laisse plus se produire avec une clé de ConfigMap.
- #link https://kubernetes.io/docs/tasks/inject-data-application/define-environment-variable-container/ — Define Environment Variables for a Container : un nom de variable d'environnement peut contenir tout caractère ASCII imprimable sauf `=`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `RelaxedEnvironmentVariableValidation` est stable et verrouillé depuis la v1.34.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/#optional-configmaps — Configure a Pod to Use a ConfigMap, section « Optional ConfigMaps » : avec `optional`, la variable ou le volume est vide si le ConfigMap ou la clé n'existe pas.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#restriction-secret-must-exist — Secrets, section « Optional Secrets » : par défaut un Secret est requis, et aucun conteneur du Pod ne démarre tant qu'il manque.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/#mounted-configmaps-are-updated-automatically — Configure a Pod to Use a ConfigMap, section « Mounted ConfigMaps are updated automatically » : un ConfigMap optionnel créé après le démarrage du Pod finit par apparaître dans le volume, et un montage `subPath` ne reçoit pas les mises à jour.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/annotations/#syntax-and-character-set — Annotations, section « Syntax and character set » : la taille totale des annotations d'un objet ne dépasse pas 256 Kio.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#how-to-create-objects — Declarative Management of Kubernetes Objects Using Configuration Files, section « How to create objects » : `kubectl apply` enregistre la configuration appliquée dans l'annotation `kubectl.kubernetes.io/last-applied-configuration`.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/ — Server-Side Apply : la fusion est faite par l'API server, qui suit les champs gérés sans l'annotation de `kubectl apply`.
