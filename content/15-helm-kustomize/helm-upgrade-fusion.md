---
id: pkg-upgrade-fusion
titre: "Que fait `helm upgrade` sur les objets du cluster, et qu'est-ce que Helm 4 a changé ?"
niveau: 3
tags: [helm, upgrade, server-side-apply]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais ce que Helm envoie à l'API server pendant un upgrade, et ce
qu'il advient d'un champ que le chart ne décrit pas. La réponse qui l'inquiète est
« Helm remplace les objets », parce qu'elle ne résiste ni à un sidecar injecté ni à un
HorizontalPodAutoscaler.

## Réponse en 30 secondes

Un upgrade rend le nouveau chart, le compare aux manifestes de la révision précédente pour
savoir quoi créer et quoi supprimer, puis met à jour les objets communs. Avec Helm 3,
c'est une fusion à trois voies faite par le client : Helm compare l'ancien manifeste, le
nouveau et l'état réel de chaque objet, et envoie un patch. Helm 4 passe par défaut au
server-side apply pour les nouvelles releases : il envoie le manifeste complet sous le nom
de gestionnaire `helm`, et c'est l'API server qui fusionne, en sachant quel acteur possède
chaque champ. Dans les deux cas, un champ ajouté par un autre acteur et absent du chart
survit. Une release créée par Helm 3 reste en fusion côté client sous Helm 4.

## Comprendre

Dans le laboratoire, la release `web` vient d'être installée. Quelqu'un ajoute au
Deployment une variable d'environnement `DEBUG=1` avec `kubectl set env`, un champ que le
chart ne décrit pas. L'upgrade suivant passe le chart à deux réplicas et désactive le
ServiceAccount. Après l'upgrade, le Deployment a deux réplicas, la variable `DEBUG` est
toujours là, et le ServiceAccount `web` a disparu. Trois mécanismes distincts expliquent
ces trois résultats.

```diagram
type: sequence
caption: Un upgrade avec Helm 4. Les objets retirés du chart sont supprimés d'après l'ancienne révision ; les autres sont appliqués côté serveur sous le gestionnaire helm.
actors: [helm, kube-apiserver]
steps:
  - "helm -> kube-apiserver: lit le Secret de la révision 1"
  - "note helm: rend le chart, compare les deux listes d'objets"
  - "helm -> kube-apiserver: écrit le Secret v2, pending-upgrade"
  - "helm => kube-apiserver: PATCH apply, fieldManager=helm"
  - "note kube-apiserver: fusionne champ par champ"
  - "helm -> kube-apiserver: DELETE ServiceAccount web"
  - "helm -> kube-apiserver: Secret v2 deployed, v1 superseded"
```

Le premier mécanisme est la comparaison des deux listes d'objets. Helm relit dans le
Secret de la révision précédente les manifestes qu'il avait rendus. Un objet présent dans
l'ancienne liste et absent de la nouvelle est supprimé, et c'est ainsi que le
ServiceAccount disparaît. Un objet nouveau est créé. Cette comparaison ne regarde que les
manifestes de Helm, donc un objet créé à la main dans le namespace n'est jamais supprimé
par un upgrade.

Le deuxième mécanisme concerne les objets présents des deux côtés. Helm 3 calcule un
patch à partir de trois documents : l'ancien manifeste, le nouveau manifeste et l'état
réel de l'objet. On appelle cela une **fusion à trois voies**. L'ancien manifeste sert à
repérer les champs que le chart a retirés, pour les supprimer. L'état réel sert à calculer
ce qu'il faut modifier pour atteindre le nouveau manifeste. Un champ qui n'existe que dans
l'état réel, comme `DEBUG` ou un sidecar injecté par un service mesh, n'apparaît dans
aucun des deux manifestes, donc le patch n'y touche pas.

Helm 4 confie ce calcul à l'API server par le server-side apply. Helm envoie le manifeste
complet en se déclarant sous le nom `helm`. L'API server tient pour chaque objet la liste
des champs que chaque gestionnaire a posés, dans `metadata.managedFields`. Il applique les
champs de Helm, retire ceux que Helm possédait et n'envoie plus, et laisse intacts ceux
des autres gestionnaires. La variable `DEBUG` appartient à `kubectl-set`, donc elle reste.

La différence se voit quand deux acteurs veulent le même champ. Avec la fusion côté
client, Helm écrase en silence une valeur du chart modifiée à la main. Avec le
server-side apply, l'API server répond par un conflit et l'upgrade échoue, sauf si tu
passes `--force-conflicts`. Ce cas est rejoué dans [[pkg-pending-upgrade-derive]].

Le troisième mécanisme est la continuité entre versions. Helm 4 enregistre dans la
release la méthode utilisée. L'option `--server-side` vaut `auto` pour un upgrade ou un
rollback : Helm reprend la méthode de la révision précédente. Une release née sous
Helm 3 reste donc en fusion côté client après le passage à Helm 4, tant que tu ne forces
pas `--server-side=true`. Dans le laboratoire, le Secret d'une telle release porte
`"apply_method":"csa"` après un upgrade fait avec Helm 4.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Prépare le chart, les values et le
namespace, puis installe.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
kubectl create namespace demo-pkg
helm install web ./web -n demo-pkg -f lab.yaml
```

- `-n demo-pkg` : le namespace de la release.
- `-f lab.yaml` : le fichier de values, qui remplace l'image du chart d'exemple.

Regarde qui a écrit le Deployment, et par quelle opération.

```bash
kubectl -n demo-pkg get deployment web --show-managed-fields \
  -o jsonpath='{range .metadata.managedFields[*]}{.manager}{"\t"}{.operation}{"\n"}{end}'
```

- `--show-managed-fields` : garde le champ `metadata.managedFields`, que kubectl masque
  par défaut.
- `-o jsonpath='{range ...}{end}'` : affiche, pour chaque entrée, le nom du gestionnaire
  et le type d'opération, séparés par une tabulation.

```console
helm	Apply
kube-controller-manager	Update
```

L'opération `Apply` signale un server-side apply. Avec Helm 3.19, la même commande
affiche `Update` en face de `helm` sur ce laboratoire, parce que le client envoie un
patch ordinaire.
Ajoute maintenant un champ étranger au chart.

```bash
kubectl -n demo-pkg set env deployment/web DEBUG=1
```

- `set env deployment/web DEBUG=1` : ajoute une variable d'environnement au conteneur du
  Deployment.

Prédis ce que deviennent le nombre de réplicas, la variable `DEBUG` et le ServiceAccount
`web` après cet upgrade.

```bash
helm upgrade web ./web -n demo-pkg -f lab.yaml --set replicaCount=2 --set serviceAccount.create=false
kubectl -n demo-pkg get deployment web -o jsonpath='{.spec.replicas}{" "}{.spec.template.spec.containers[0].env}{"\n"}'
kubectl -n demo-pkg get serviceaccounts
```

- `--set replicaCount=2` : un champ que le chart possède et qu'il change.
- `--set serviceAccount.create=false` : le chart ne rend plus de ServiceAccount.
- `-o jsonpath='{.spec.replicas}{" "}{...env}{"\n"}'` : affiche le nombre de réplicas
  puis les variables d'environnement du premier conteneur.

```console
Release "web" has been upgraded. Happy Helming!
2 [{"name":"DEBUG","value":"1"}]
NAME      AGE
default   0s
```

Le champ du chart a changé, le champ étranger a survécu, et l'objet retiré du chart a été
supprimé : avant l'upgrade, la même liste montrait aussi le ServiceAccount `web`. La
liste des gestionnaires compte à présent une ligne `kubectl-set`, propriétaire de la
variable. Supprime le namespace.

```bash
kubectl delete namespace demo-pkg
```

## Idée reçue

« Après un `helm upgrade`, le cluster correspond exactement au chart. » Il correspond au
chart pour les champs que le chart décrit. Tout ce qu'un autre acteur a ajouté reste en
place, avec Helm 3 comme avec Helm 4, et Helm ne te le signale pas. Pour connaître
l'écart réel, il faut comparer `helm get manifest` à l'état du cluster, ou confier cette
comparaison à un outil de GitOps.

## Relances probables

- **Pourquoi un chart omet-il `replicas` quand un HorizontalPodAutoscaler est activé ?**
  Parce que deux acteurs se disputeraient le champ. Le chart d'exemple n'écrit `replicas`
  que si `autoscaling.enabled` est faux, ce qui laisse le champ à l'autoscaler. La
  documentation du server-side apply décrit ce transfert de propriété ; voir [[ext-ssa]].
- **Que fait `--force-replace`, l'ancien `--force` ?** Il remplace l'objet au lieu de le
  fusionner, donc les champs étrangers au chart sont perdus : dans le laboratoire, la
  variable `DEBUG` a disparu. Helm 4 refuse de le combiner au server-side apply, il faut
  y ajouter `--server-side=false`.
- **Un rollback utilise-t-il la même mécanique ?** Oui, il applique les manifestes de la
  révision visée par la même voie. C'est expliqué dans [[pkg-etat-release]].
- **Et les CRD ?** Helm ne les met pas à jour lors d'un upgrade quand elles sont dans le
  dossier `crds/`, ce que montre [[pkg-crd]].

## Sources

- #link https://helm.sh/docs/overview/#server-side-apply — Helm 4 Overview, section « Server-Side Apply » : Helm 4 utilise le server-side apply par défaut à l'installation, reprend la méthode de la révision précédente aux upgrades et rollbacks, et les releases créées par Helm 3 restent en client-side apply.
- #link https://helm.sh/docs/v3/faq/changes_since_helm2/#improved-upgrade-strategy-3-way-strategic-merge-patches — Changes Since Helm 2, section « Improved Upgrade Strategy » : Helm 3 calcule le patch à partir de l'ancien manifeste, de l'état réel et du nouveau manifeste, ce qui préserve un sidecar injecté.
- #link https://github.com/helm/community/blob/main/hips/hip-0023.md — HIP-0023, « Utilize Server Side Apply for installs/upgrades » : le gestionnaire de champs `helm`, le champ `apply_method` de la release, les options `--server-side` et `--force-conflicts`.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#field-management — Server-Side Apply, section « Field management » : l'API server suit le propriétaire de chaque champ dans `managedFields` et signale un conflit quand un autre gestionnaire possède le champ.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#transferring-ownership — Server-Side Apply, section « Transferring ownership » : le transfert du champ `replicas` d'un utilisateur vers le HorizontalPodAutoscaler.
- #link https://helm.sh/docs/helm/helm_upgrade/ — helm upgrade : les options `--server-side`, `--force-conflicts` et `--force-replace`.
