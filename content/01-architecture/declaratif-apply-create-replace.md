---
id: arch-declaratif
titre: "Que veut dire « déclaratif » dans Kubernetes, et quelle différence entre `kubectl apply`, `create` et `replace` ?"
niveau: 1
tags: [declaratif, kubectl, apply]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que « déclaratif » désigne pour toi un mécanisme et pas un mot de brochure.
Il attend que tu sépares deux choses : le système, qui garde un état voulu et le fait
respecter, et l'outil, dont une seule commande sur les trois travaille de façon
déclarative. La réponse qui l'inquiète est « déclaratif, c'est écrire du YAML ».

## Réponse en 30 secondes

Déclaratif veut dire que tu décris l'état voulu, par exemple trois réplicas de telle image,
et non la suite d'actions pour y arriver. Kubernetes enregistre cette description, et des
contrôleurs corrigent en continu l'écart avec la réalité. Côté `kubectl`, `create` est
impératif : il envoie une création et échoue si l'objet existe déjà. `replace` écrase
l'objet entier avec le contenu du fichier, donc il efface ce que d'autres y avaient changé.
`apply` est la commande déclarative : elle crée l'objet s'il manque, sinon elle calcule la
différence avec ce que tu avais appliqué la fois précédente et n'envoie qu'un patch. Tu
peux la relancer sans risque, et elle laisse en place les champs gérés par d'autres.

## Comprendre

Prends un fichier `web.yaml` qui décrit un Deployment `web`. Un Deployment est l'objet qui
maintient un nombre voulu de copies identiques d'une application, les réplicas, et chaque
réplica est un Pod, un groupe de conteneurs lancé sur une machine du cluster. Ton fichier
ne précise pas le nombre de réplicas. Tu l'appliques, puis un collègue, ou un autoscaler
qui ajuste ce nombre selon la charge, porte le Deployment à trois réplicas. Tu modifies ensuite un argument du conteneur dans ton fichier. Selon la commande
que tu lances, les trois réplicas survivent ou disparaissent, et cette différence résume
toute la question.

Le mot « déclaratif » s'applique d'abord au système. Un objet Kubernetes est un
enregistrement d'intention : son champ `spec` porte l'état voulu, son champ `status` porte
l'état observé, et le control plane, l'ensemble des programmes qui pilotent le cluster,
travaille en permanence à rapprocher le second du
premier. Tu n'écris jamais « démarre deux conteneurs de plus », tu écris « il en faut
trois », et tu peux l'écrire dix fois sans rien casser. Cette propriété ne dépend pas de la
commande utilisée : un Deployment créé par `kubectl create` est surveillé exactement comme
un autre.

Le mot s'applique ensuite à la façon dont tu gères tes fichiers, et là les trois commandes
diffèrent. Avec `create` et `replace`, tu dictes l'opération. Avec `apply`, tu donnes
seulement le fichier, et `kubectl` déduit l'opération en lisant l'objet présent dans le
cluster.

| Commande | Requête envoyée | Si l'objet existe déjà | Si l'objet n'existe pas |
|---|---|---|---|
| `kubectl create -f` | `POST`, l'objet du fichier | erreur `AlreadyExists` | le crée |
| `kubectl replace -f` | `PUT`, l'objet du fichier | l'écrase en entier | erreur `NotFound` |
| `kubectl apply -f` | `GET`, puis `PATCH` des seules différences | le met à jour champ par champ | le crée |

Pour calculer ce patch, `apply` compare trois versions de l'objet : ton fichier, l'objet
présent dans le cluster, et la copie de ton dernier fichier appliqué. `kubectl` range
cette copie dans une annotation, une paire clé-valeur libre attachée à l'objet, nommée
`kubectl.kubernetes.io/last-applied-configuration`. Cette troisième version sert à distinguer deux cas qui se ressemblent. Un champ absent de ton
fichier mais présent dans la dernière version appliquée est un champ que tu as retiré, donc
`apply` le supprime. Un champ absent des deux n'a jamais été le tien, donc `apply` n'y
touche pas.

Dans notre cas, le nombre de réplicas n'a jamais figuré dans ton fichier. `apply` envoie
donc un patch qui ne porte que l'argument modifié, et les trois réplicas restent. `replace`
envoie le fichier entier à la place de l'objet : le champ `replicas` n'y figure pas, il
reprend sa valeur par défaut, un, et deux Pods sont supprimés. La documentation prévient
pour cette raison de ne pas mélanger les deux méthodes sur un même objet. Si le fichier
avait contenu `replicas: 1`, `apply` aurait lui aussi ramené le Deployment à un réplica :
ce que tu écris dans le fichier t'appartient.

## Vérifie-le toi-même

Crée un namespace, un espace de noms qui regroupe des objets et se supprime d'un seul
coup à la fin, puis le fichier du Deployment. Remarque qu'il ne contient pas de champ
`replicas`.

```bash
kubectl create namespace demo-arch-decl
cat > web.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: agnhost
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
EOF
```

- `cat > web.yaml <<'EOF'` : écrit dans le fichier `web.yaml` le texte placé entre les deux
  `EOF`.

Avant de lancer la suite, prédis les trois messages : deux `apply` de suite, puis un
`create` du même fichier.

```bash
kubectl -n demo-arch-decl apply -f web.yaml
kubectl -n demo-arch-decl apply -f web.yaml
kubectl -n demo-arch-decl create -f web.yaml
```

- `-n demo-arch-decl` : le namespace visé.
- `-f web.yaml` : lit l'objet dans le fichier `web.yaml`.

```console
deployment.apps/web created
deployment.apps/web unchanged
Error from server (AlreadyExists): error when creating "web.yaml": deployments.apps "web" already exists
```

Le deuxième `apply` répond `unchanged` : il n'a trouvé aucune différence et n'a rien écrit.
`create` échoue, parce qu'il demande une création et que l'objet existe. Joue maintenant le
rôle du collègue, puis change un argument dans ton fichier.

```bash
kubectl -n demo-arch-decl scale deployment web --replicas=3
sed -i 's/--http-port=8080/--http-port=8081/' web.yaml
```

- `--replicas=3` : écrit directement trois réplicas dans l'objet du cluster, sans passer par
  ton fichier.
- `-i` : `sed` modifie le fichier sur place ; l'expression remplace le port 8080 par 8081.

Applique le fichier modifié en demandant à `kubectl` de journaliser ses requêtes, puis lis
le nombre de réplicas et les arguments du conteneur. Prédis le verbe HTTP envoyé et le
nombre de réplicas avant de regarder.

```bash
kubectl -n demo-arch-decl apply -f web.yaml -v=6 2>&1 | grep -oE 'verb="P[A-Z]+"|^deployment.*'
kubectl -n demo-arch-decl get deployment web -o jsonpath='{.spec.replicas}{" "}{.spec.template.spec.containers[0].args}{"\n"}'
```

- `-v=6` : niveau de journalisation de `kubectl` à partir duquel chaque requête HTTP est
  affichée, sur la sortie d'erreur ; `2>&1` la renvoie vers `grep`.
- `-oE` : `-o` n'affiche que le texte qui correspond au motif, `-E` active les expressions
  régulières étendues ; le motif garde le verbe des requêtes d'écriture et le message final.
- `-o jsonpath='...'` : n'affiche que les deux champs demandés, suivis d'un retour à la ligne.

```console
verb="PATCH"
deployment.apps/web configured
3 ["netexec","--http-port=8081"]
```

Le port a changé et les trois réplicas sont toujours là. Lance la même vérification avec
`replace`.

```bash
kubectl -n demo-arch-decl replace -f web.yaml -v=6 2>&1 | grep -oE 'verb="P[A-Z]+"|^deployment.*'
kubectl -n demo-arch-decl get deployment web -o jsonpath='{.spec.replicas}{" "}{.spec.template.spec.containers[0].args}{"\n"}'
```

```console
verb="PUT"
deployment.apps/web replaced
1 ["netexec","--http-port=8081"]
```

Le fichier n'a pas changé entre les deux commandes, et pourtant le Deployment est retombé à
un réplica : `PUT` a remplacé l'objet entier par le fichier. Supprime le namespace pour
finir.

```bash
kubectl delete namespace demo-arch-decl
```

## Idée reçue

« Déclaratif, ça veut dire écrire du YAML plutôt que des commandes. » `kubectl create -f` et
`kubectl replace -f` lisent eux aussi un fichier YAML, et la documentation les classe
pourtant dans la gestion impérative, parce que c'est toi qui choisis l'opération. Le format
du fichier ne dit rien. Ce qui rend une gestion déclarative, c'est que tu fournis seulement
l'état voulu et que l'outil ou le système calcule lui-même le chemin pour y arriver.

## Relances probables

- **Tu retires un champ de ton fichier et tu relances `apply` : que devient-il ?** Il est
  supprimé de l'objet, parce qu'il figure dans l'annotation de la dernière configuration
  appliquée et plus dans le fichier. Sans cette annotation, `apply` ne pourrait pas
  distinguer un champ retiré d'un champ posé par quelqu'un d'autre.
- **Tu supprimes un fichier entier du dossier : `apply` supprime-t-il l'objet ?** Non.
  `apply` ne traite que les fichiers qu'on lui donne. La documentation recommande
  `kubectl delete -f`, et décrit une option `--prune` dont le mode historique est resté en
  alpha.
- **Qu'apporte le server-side apply ?** Le calcul de la fusion passe de `kubectl` à l'API
  server, qui note dans `metadata.managedFields` quel acteur gère chaque champ. Deux
  acteurs qui veulent des valeurs différentes pour un même champ reçoivent un conflit
  explicite au lieu de s'écraser en silence. La comparaison détaillée avec l'apply
  côté client, conflits compris, est dans [[ext-ssa]].
- **Qui fait respecter l'état une fois l'objet enregistré ?** Les contrôleurs, par une
  boucle de réconciliation : voir [[arch-reconciliation]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/#kubernetes-objects — Objects In Kubernetes, section « Understanding Kubernetes objects » : un objet est un « record of intent », avec un `spec` pour l'état voulu et un `status` pour l'état observé.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/object-management/ — Kubernetes Object Management : les trois techniques (commandes impératives, configuration impérative par fichier, configuration déclarative), l'avertissement sur `replace` qui abandonne les changements absents du fichier, et la note selon laquelle `apply` utilise l'opération patch.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#how-apply-calculates-differences-and-merges-changes — Declarative Management of Kubernetes Objects Using Configuration Files, section « How apply calculates differences and merges changes » : le calcul du patch à partir du fichier, de l'objet présent et de l'annotation `last-applied-configuration`.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#how-to-delete-objects — même page, section « How to delete objects » : `kubectl delete -f` recommandé, et `--prune` en alternative, dont le mode par liste blanche est en alpha.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/ — Server-Side Apply : le suivi des champs par gestionnaire dans `managedFields`, les conflits, et la comparaison avec l'apply côté client.
