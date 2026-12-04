---
id: pkg-etat-release
titre: "Où Helm garde-t-il l'état d'une release, et que fait réellement un rollback ?"
niveau: 2
tags: [helm, release, rollback, secret]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si Helm est pour toi une boîte noire. Il attend que tu nommes l'objet
qui porte l'état d'une release et que tu en déduises ce qu'un rollback peut faire. La
réponse qui l'inquiète situe cet état « sur le poste de celui qui a lancé la commande ».

## Réponse en 30 secondes

Helm n'a pas de base de données : il enregistre chaque révision d'une release dans un
Secret du namespace de la release, de type `helm.sh/release.v1`, nommé
`sh.helm.release.v1.<release>.v<révision>`. Ce Secret contient le chart complet, les
values fournies, les manifestes rendus et le statut de la révision. `helm install` écrit
la révision 1, chaque `helm upgrade` en écrit une nouvelle et marque la précédente
`superseded`. Un rollback ne revient pas en arrière dans l'historique : il relit le
Secret de la révision visée, réapplique ses manifestes et écrit une révision
supplémentaire. Helm garde dix révisions par défaut. Qui peut lire ces Secrets peut lire
toutes les values, mots de passe compris.

## Comprendre

Dans le laboratoire, tu installes la release `web`, tu la passes à deux réplicas par un
upgrade, puis tu reviens à la révision 1. Après ces trois commandes, le namespace
`demo-pkg` contient trois Secrets, un par révision, et le Deployment a retrouvé un seul
réplica.

```diagram
type: blocks
caption: Un rollback vers la révision 1 lit le Secret de cette révision, réapplique ses manifestes et écrit une révision 3. L'historique ne fait qu'avancer.
nodes:
  - {id: s1, label: "…web.v1", sub: "superseded", at: [2, 1], style: store}
  - {id: helm, label: helm rollback web 1, sub: "programme client", at: [1, 2], style: ext}
  - {id: s2, label: "…web.v2", sub: "superseded", at: [2, 2], style: store}
  - {id: obj, label: Deployment web, sub: "revient à 1 réplica", at: [1, 3]}
  - {id: s3, label: "…web.v3", sub: "deployed", at: [2, 3], style: accent}
groups:
  - {label: "Secrets Helm", from: [2, 1], to: [2, 3]}
edges:
  - s1 -> helm: 1. lit la révision 1
  - helm -> obj: 2. applique
  - helm => s3: 3. écrit
```

Helm est un programme client, sans composant dans le cluster. Il lui faut pourtant une
mémoire, parce qu'un upgrade doit savoir ce que la version précédente avait créé pour
supprimer ce qui n'existe plus dans la nouvelle. Cette mémoire est rangée dans le cluster
lui-même, dans le namespace de la release. Elle suit donc la release : un collègue ou un
pipeline qui a accès au namespace voit le même historique que toi.

Le Secret a une seule clé, `release`. Sa valeur est un document JSON compressé par gzip,
puis encodé en base64 par Helm, et Kubernetes ajoute son propre encodage base64 comme
pour tout Secret. Une fois décodé, le document contient le nom, le numéro de révision, le
statut, les values que tu as fournies sous la clé `config`, les manifestes rendus sous
`manifest`, et le chart entier avec ses modèles. C'est pour cela que `helm rollback` ne
prend aucun chemin de chart en argument : tout ce qu'il lui faut est dans le Secret.

Les étiquettes du Secret répètent le nom, la révision et le statut, ce qui permet à Helm
de retrouver la révision `deployed` par une simple sélection. Les statuts courants sont
`deployed` pour la révision en place, `superseded` pour celles qu'une autre a remplacées,
`failed` pour une opération qui a échoué, et les statuts `pending-install`,
`pending-upgrade` et `pending-rollback` pour une opération en cours.

Un rollback vers la révision 1 est donc une opération d'écriture comme une autre. Helm
copie le contenu de la révision 1 dans une nouvelle révision 3, applique ses manifestes
et marque la révision 2 `superseded`. L'historique garde la trace de l'aller et du retour.
Un rollback ne restaure que ce que Helm a rendu : les données d'une base, un volume ou un
schéma migré ne reviennent pas avec lui.

Deux limites découlent de ce stockage. Un Secret ne dépasse pas 1 MiB, donc un chart
énorme, avec de gros fichiers embarqués, finit par ne plus pouvoir être enregistré. Et
l'option `--history-max`, qui vaut 10 par défaut, borne le nombre de révisions gardées :
tu ne peux pas revenir à une révision que Helm a déjà purgée.

Helm 4 a ajouté un champ à ce document, `apply_method`, qui retient si la release a été
appliquée par server-side apply (`ssa`) ou côté client (`csa`). Le Secret d'une release
créée avec Helm 3.19 dans ce laboratoire ne porte pas ce champ.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Prépare le chart d'exemple, un fichier de
values qui pointe vers une image du registre du projet Kubernetes, et le namespace.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
kubectl create namespace demo-pkg
```

Installe, puis mets à jour vers deux réplicas, et lis l'historique.

```bash
helm install web ./web -n demo-pkg -f lab.yaml
helm upgrade web ./web -n demo-pkg -f lab.yaml --set replicaCount=2
helm history web -n demo-pkg
```

- `-n demo-pkg` : le namespace de la release, où Helm range aussi ses Secrets.
- `-f lab.yaml` : le fichier de values.
- `--set replicaCount=2` : surcharge une valeur pour cet upgrade.

```console
REVISION	UPDATED                 	STATUS    	CHART    	APP VERSION	DESCRIPTION     
1       	Fri Nov 27 22:20:01 2026	superseded	web-0.1.0	1.16.0     	Install complete
2       	Fri Nov 27 22:20:01 2026	deployed  	web-0.1.0	1.16.0     	Upgrade complete
```

Décode maintenant le Secret de la révision 2. Prédis d'abord où tu retrouveras
`replicaCount: 2`.

```bash
kubectl -n demo-pkg get secret sh.helm.release.v1.web.v2 -o jsonpath='{.data.release}' \
  | base64 -d | base64 -d | gunzip \
  | jq '{name, version, status: .info.status, config, apply_method, chart: .chart.metadata.version, templates: (.chart.templates | length), manifest: (.manifest | length)}'
```

- `-o jsonpath='{.data.release}'` : n'affiche que la valeur de la clé `release` du Secret.
- `base64 -d` : décode du base64 ; il en faut deux, un pour l'encodage de Kubernetes et
  un pour celui de Helm.
- `gunzip` : décompresse le document, sans option.
- `jq '{...}'` : ne garde que quelques champs du JSON, et remplace les modèles et les
  manifestes par leur nombre et leur taille pour que la sortie reste lisible.

```console
{
  "name": "web",
  "version": 2,
  "status": "deployed",
  "config": {
    "image": {
      "repository": "registry.k8s.io/e2e-test-images/nginx",
      "tag": "1.27-0"
    },
    "replicaCount": 2
  },
  "apply_method": "ssa",
  "chart": "0.1.0",
  "templates": 9,
  "manifest": 1913
}
```

Les values fournies sont sous `config`, en clair pour qui sait décoder. Les neuf modèles
du chart et 1913 caractères de manifestes rendus sont dans le même document. Reviens à la
révision 1, puis regarde l'historique et les Secrets.

```bash
helm rollback web 1 -n demo-pkg
helm history web -n demo-pkg
kubectl -n demo-pkg get secrets -L version,status
```

- `web 1` : la release, puis la révision visée ; sans numéro, Helm revient à la précédente.
- `-L version,status` : ajoute une colonne par étiquette citée.

```console
Rollback was a success! Happy Helming!
REVISION	UPDATED                 	STATUS    	CHART    	APP VERSION	DESCRIPTION     
1       	Fri Nov 27 22:20:01 2026	superseded	web-0.1.0	1.16.0     	Install complete
2       	Fri Nov 27 22:20:01 2026	superseded	web-0.1.0	1.16.0     	Upgrade complete
3       	Fri Nov 27 22:20:09 2026	deployed  	web-0.1.0	1.16.0     	Rollback to 1   
NAME                        TYPE                 DATA   AGE   VERSION   STATUS
sh.helm.release.v1.web.v1   helm.sh/release.v1   1      8s    1         superseded
sh.helm.release.v1.web.v2   helm.sh/release.v1   1      8s    2         superseded
sh.helm.release.v1.web.v3   helm.sh/release.v1   1      0s    3         deployed
```

Le rollback a créé la révision 3. `kubectl -n demo-pkg get deployment web` affiche de
nouveau `1/1`. Désinstalle, et constate que les Secrets partent avec la release.

```bash
helm uninstall web -n demo-pkg
kubectl -n demo-pkg get secrets
kubectl delete namespace demo-pkg
```

```console
release "web" uninstalled
No resources found in demo-pkg namespace.
namespace "demo-pkg" deleted
```

## Idée reçue

« `helm rollback` annule le dernier upgrade, comme un `git reset`. » Rien n'est effacé.
Le rollback ajoute une révision dont le contenu est celui de la révision visée, et
l'historique montre les trois lignes. La comparaison juste est `git revert`. La nuance
compte en incident : après un rollback, la révision fautive reste lisible avec
`helm get manifest web --revision 2`, et c'est elle qu'il faut étudier.

## Relances probables

- **Que se passe-t-il si quelqu'un supprime ces Secrets ?** `helm list` ne montre plus la
  release, alors que ses objets tournent toujours. Dans le laboratoire, avec Helm 3.19
  comme avec Helm 4.3, un nouvel `helm install` du même nom les a repris et a recommencé
  l'historique à la révision 1, parce qu'ils portaient encore le label
  `app.kubernetes.io/managed-by: Helm` et les annotations `meta.helm.sh/release-name` et
  `meta.helm.sh/release-namespace` de cette release. Pour des objets sans ces marques,
  Helm refuse, sauf avec `--take-ownership`.
- **Peut-on stocker l'état ailleurs ?** Oui, la variable `HELM_DRIVER` accepte `secret`,
  `configmap` ou `sql`. La documentation met en garde contre le passage aux ConfigMaps :
  le rôle `view` fourni par Kubernetes lit les ConfigMaps mais pas les Secrets, et une
  release contient les values.
- **Que devient une release dont l'upgrade est tué en cours de route ?** Si le processus
  Helm meurt sans préavis, sa dernière révision reste en `pending-upgrade` et bloque la
  suivante. La remise en état est dans [[pkg-pending-upgrade-derive]].
- **Le rollback annule-t-il une modification faite à la main sur un objet ?** Cela dépend
  de la façon dont Helm applique, expliquée dans [[pkg-upgrade-fusion]].

## Sources

- #link https://helm.sh/docs/topics/advanced/#storage-backends — Advanced Helm Techniques, section « Storage backends » (page marquée comme non encore mise à jour pour Helm 4) : l'état d'une release est stocké par défaut dans des Secrets du namespace de la release, la variable `HELM_DRIVER` change de backend, et ces données peuvent contenir des informations sensibles.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/action.go — Code de Helm v4.3.2, `action.go`, fonction `Init` : un `HELM_DRIVER` vide ou `secret` choisit le stockage en Secrets, `configmap` le stockage en ConfigMaps.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/rollback.go — Code de Helm v4.3.2, `rollback.go`, fonction `prepareRollback` : la révision écrite par un rollback porte le numéro `currentRelease.Version + 1`.
- #link https://helm.sh/docs/topics/advanced/#allow-helm-to-take-ownership-of-existing-resources — Advanced Helm Techniques, section « Allow Helm to take ownership of existing resources » : Helm reconnaît ses objets aux annotations `meta.helm.sh/release-name` et `meta.helm.sh/release-namespace` et au label `app.kubernetes.io/managed-by`, et `--take-ownership` lui fait adopter les autres.
- #link https://helm.sh/docs/helm/helm_status/ — helm status : la liste des statuts possibles d'une release, dont `deployed`, `superseded`, `failed` et les trois statuts `pending-`.
- #link https://helm.sh/docs/glossary/#rollback — Glossary, entrée « Rollback » (page marquée comme non encore mise à jour pour Helm 4) : une release ramenée à une révision antérieure reçoit un nouveau numéro de révision ; le laboratoire le confirme avec Helm v4.3.2.
- #link https://helm.sh/docs/helm/helm_rollback/ — helm rollback : le second argument est le numéro de révision ; omis, Helm revient à la révision précédente.
- #link https://helm.sh/docs/helm/helm_upgrade/ — helm upgrade : l'option `--history-max` limite le nombre de révisions gardées, 10 par défaut.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#restriction-data-size — Secrets, section « Size limit » : un Secret ne dépasse pas 1 MiB.
- #link https://helm.sh/docs/overview/#server-side-apply — Helm 4 Overview, section « Server-Side Apply » : Helm 4 retient la méthode d'application d'une release et la réutilise aux upgrades et aux rollbacks.
