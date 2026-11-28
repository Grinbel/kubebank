---
id: pkg-pending-upgrade-derive
titre: "Une release Helm est bloquée en `pending-upgrade`, ou le cluster ne correspond plus au chart : que fais-tu ?"
niveau: 4
tags: [helm, incident, pending-upgrade, derive]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'incident. Le jury veut voir une méthode : lire l'état avant d'agir,
expliquer la cause, réparer sans aggraver. La réponse qui l'inquiète propose de
désinstaller la release et de la réinstaller, donc de couper le service pour débloquer
un enregistrement.

## Réponse en 30 secondes

`pending-upgrade` veut dire que la dernière révision a été commencée et jamais conclue :
le processus Helm est mort brutalement, tué avec son runner de CI par exemple. Helm
traite ce statut comme un verrou et refuse toute opération suivante avec « another
operation is in progress ». Je vérifie d'abord qu'aucun Helm ne tourne réellement, je lis
`helm history`, puis je fais un `helm rollback` vers la dernière révision `deployed`, ce
qui écrit une révision saine par-dessus. Pour une dérive, c'est-à-dire un objet modifié à
la main, je compare `helm get manifest` au cluster. Avec Helm 3, l'upgrade suivant écrase
la modification sans rien dire ; avec le server-side apply de Helm 4, il échoue sur un
conflit, que je tranche en corrigeant le chart ou avec `--force-conflicts`.

## Comprendre

Dans le laboratoire, un `helm upgrade --wait` est lancé avec une image inexistante, puis
son processus reçoit un `kill -9` au bout de six secondes. L'historique montre alors la
révision 1 en `deployed` et la révision 2 en `pending-upgrade`, avec la description
`Preparing upgrade`. Le `helm upgrade` suivant, pourtant correct, est refusé.

```diagram
type: blocks
caption: Une révision passe par pending-upgrade avant d'être conclue. Si le processus Helm est tué, personne ne la conclut, et ce statut bloque l'opération suivante.
nodes:
  - {id: d1, label: "révision 1", sub: "deployed", at: [1, 1]}
  - {id: p, label: "révision 2", sub: "pending-upgrade", at: [2, 1], style: accent}
  - {id: ok, label: deployed, sub: "fin normale", at: [3, 1], style: muted}
  - {id: next, label: upgrade suivant, sub: "another operation…", at: [1, 2], style: ext}
  - {id: kill, label: "kill -9", sub: "la révision reste telle quelle", at: [2, 2], style: ext}
  - {id: ko, label: failed, sub: "erreur ou SIGTERM", at: [3, 2], style: muted}
edges:
  - d1 -> p: helm upgrade
  - p -> ok: succès
  - p -> ko: échec
  - kill -- p
  - next --> p: refusé
```

Helm écrit le Secret de la nouvelle révision avant de toucher aux objets, avec le statut
`pending-upgrade`. Il applique, attend si on le lui a demandé, puis réécrit ce Secret en
`deployed` ou en `failed`. Ce statut intermédiaire sert de verrou : le code de Helm le
décrit comme un verrou pessimiste contre deux upgrades simultanés. Le verrou n'a pas de
durée de vie. Si le processus disparaît entre les deux écritures, rien dans le cluster ne
viendra le lever, puisque Helm n'a aucun composant côté serveur.

Tous les arrêts ne produisent pas ce blocage. Helm intercepte SIGINT et SIGTERM : dans le
laboratoire, un `kill` ordinaire donne le message `Release web has been cancelled` et
une révision `failed`, qui ne bloque rien. Il faut une mort sans préavis : un `kill -9`,
un conteneur de CI détruit à l'expiration de son délai, un nœud de runner perdu, un
processus tué pour dépassement de mémoire.

La réparation suit de là. Un `helm rollback` vers la dernière révision `deployed` n'est
pas soumis au verrou : il réapplique des manifestes connus et écrit une nouvelle révision
`deployed`, après quoi les upgrades passent de nouveau. La révision bloquée reste dans
l'historique, ce qui garde la trace de l'incident. L'autre remède consiste à supprimer le
Secret de la révision bloquée, ce qui fait de la révision précédente la dernière. Il est
plus rapide, mais il efface la trace et laisse les objets dans l'état où l'upgrade
interrompu les a mis. Dans les deux cas, on s'assure d'abord qu'aucun autre Helm n'est en
train de travailler, sans quoi on casse un verrou légitime.

La **dérive** est l'écart entre ce que Helm a appliqué et ce que contient le cluster.
Ici, quelqu'un porte le Deployment à quatre réplicas avec `kubectl edit`. La suite dépend
de la méthode d'application de la release, relevée sur ce laboratoire.

| Ce qui a changé dans le cluster | Helm 3.19, client-side apply | Helm 4.3, server-side apply |
|---|---|---|
| Un champ que le chart fixe, `replicas` | remis à la valeur du chart, sans message | upgrade refusé, conflit avec `kubectl-edit` |
| Un champ absent du chart, une variable ajoutée | conservé | conservé |
| Un objet de la release supprimé | recréé | recréé |

Le refus de Helm 4 rend visible un désaccord entre le chart et la personne qui a modifié
l'objet. Il se tranche de deux façons : reporter la valeur voulue dans le chart, ou
passer `--force-conflicts` pour que Helm reprenne le champ. Une release créée par
Helm 3 reste en client-side apply sous Helm 4, donc elle garde l'ancien comportement.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Installe la release.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
kubectl create namespace demo-pkg
helm install web ./web -n demo-pkg -f lab.yaml --wait
```

- `-n demo-pkg` : le namespace de la release.
- `-f lab.yaml` : le fichier de values.
- `--wait` : attend que les objets soient prêts.

Lance un upgrade qui ne peut pas aboutir, en arrière-plan, et tue son processus comme le
ferait un runner de CI détruit.

```bash
helm upgrade web ./web -n demo-pkg -f lab.yaml --set image.tag=inexistant --wait --timeout 5m &
sleep 6
kill -9 $!
```

- `--set image.tag=inexistant` : une image que le registre ne connaît pas, pour que
  l'attente dure.
- `--timeout 5m` : la durée maximale de l'attente.
- `&` : lance la commande en arrière-plan ; `$!` est le numéro du processus ainsi lancé.
- `kill -9` : envoie SIGKILL, que le processus ne peut ni intercepter ni traiter.

Prédis le statut de la révision 2 et le résultat d'un nouvel upgrade.

```bash
helm history web -n demo-pkg
helm upgrade web ./web -n demo-pkg -f lab.yaml
```

```console
REVISION	UPDATED                 	STATUS         	CHART    	APP VERSION	DESCRIPTION      
1       	Fri Nov 27 22:44:43 2026	deployed       	web-0.1.0	1.16.0     	Install complete 
2       	Fri Nov 27 22:44:44 2026	pending-upgrade	web-0.1.0	1.16.0     	Preparing upgrade
Error: UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress
```

Sur la sortie d'erreur, Helm 4 peut afficher avant la ligne `Error:` une ligne
`level=WARN msg="upgrade failed"` qui répète la même erreur ; elle est retirée ici.

Aucune opération n'est en cours, mais Helm ne peut pas le savoir. Reviens à la dernière
révision `deployed`.

```bash
helm rollback web 1 -n demo-pkg --wait
helm history web -n demo-pkg
```

- `rollback web 1` : réapplique le contenu de la révision 1 dans une nouvelle révision.

```console
Rollback was a success! Happy Helming!
REVISION	UPDATED                 	STATUS         	CHART    	APP VERSION	DESCRIPTION      
1       	Fri Nov 27 22:44:43 2026	superseded     	web-0.1.0	1.16.0     	Install complete 
2       	Fri Nov 27 22:44:44 2026	pending-upgrade	web-0.1.0	1.16.0     	Preparing upgrade
3       	Fri Nov 27 22:44:51 2026	deployed       	web-0.1.0	1.16.0     	Rollback to 1    
```

La révision 3 est saine et la révision 2 reste comme témoin. Crée maintenant une dérive :
`kubectl edit`, ici piloté par `sed` pour ne pas ouvrir d'éditeur, puis un upgrade.

```bash
KUBE_EDITOR="sed -i 's/replicas: 1/replicas: 4/'" kubectl -n demo-pkg edit deployment web
helm upgrade web ./web -n demo-pkg -f lab.yaml
```

- `KUBE_EDITOR="sed -i ..."` : remplace l'éditeur de `kubectl edit` par une commande qui
  modifie le fichier sur place, comme si tu avais changé la ligne à la main.

```console
deployment.apps/web edited
Error: UPGRADE FAILED: conflict occurred while applying object demo-pkg/web apps/v1, Kind=Deployment: Apply failed with 1 conflict: conflict with "kubectl-edit" using apps/v1: .spec.replicas
```

L'API server refuse : le champ `replicas` appartient désormais à `kubectl-edit`. Mesure
l'écart entre ce que Helm a rendu et ce que le cluster contient.

```bash
helm get manifest web -n demo-pkg | grep 'replicas:'
kubectl -n demo-pkg get deployment web -o jsonpath='{.spec.replicas}{"\n"}'
```

- `-o jsonpath='{.spec.replicas}{"\n"}'` : n'affiche que le nombre de réplicas demandé.

```console
  replicas: 1
4
```

Le chart dit 1, le cluster dit 4. Décide que le chart a raison et reprends le champ.

```bash
helm upgrade web ./web -n demo-pkg -f lab.yaml --force-conflicts
kubectl -n demo-pkg get deployment web -o jsonpath='{.spec.replicas}{"\n"}'
kubectl delete namespace demo-pkg
```

- `--force-conflicts` : fait gagner Helm sur les champs qu'un autre gestionnaire possède.

```console
Release "web" has been upgraded. Happy Helming!
1
namespace "demo-pkg" deleted
```

## Idée reçue

« Une release bloquée, il faut la désinstaller et la réinstaller. » `helm uninstall`
supprime les objets de la release, donc le Deployment et son Service : c'est une coupure
de service pour corriger une ligne de métadonnées. Le blocage tient dans un Secret de
quelques kilooctets. Un rollback ou la suppression de ce seul Secret le lève, sans
toucher aux Pods qui servent le trafic.

## Relances probables

- **Comment éviter que cela se reproduise ?** En donnant au job de CI un délai plus long
  que le `--timeout` de Helm, pour que Helm échoue proprement avant d'être tué, et en
  empêchant deux pipelines de viser la même release. Les options de déploiement sont
  détaillées dans [[pkg-helm-ci]].
- **Comment détecter une dérive avant l'upgrade ?** Helm seul ne la signale pas. La
  sortie de `helm get manifest` passée à `kubectl diff -f -`, avec le namespace de la
  release, montre l'écart : dans le laboratoire, les lignes `- replicas: 4` et
  `+ replicas: 1`. Un outil de GitOps fait cette comparaison en continu.
- **Pourquoi `--force-conflicts` n'est-il pas le réglage par défaut du pipeline ?** Parce
  qu'il écrase aussi les champs qu'un contrôleur possède légitimement, comme `replicas`
  géré par un HorizontalPodAutoscaler. Le bon correctif est alors de retirer le champ du
  chart, comme l'explique [[pkg-upgrade-fusion]].
- **Où est enregistré ce statut ?** Dans le Secret de la révision et dans son étiquette
  `status`, décrits dans [[pkg-etat-release]].

## Ce qui distingue une réponse senior

Une réponse senior commence par ne rien casser : elle vérifie qu'aucun pipeline ne
tourne encore avant de lever un verrou, et elle regarde l'état des Pods, parce qu'un
upgrade interrompu a pu appliquer une partie des objets. Elle choisit le rollback plutôt
que la suppression du Secret quand elle veut un état connu, et l'inverse quand le
rollback relancerait des hooks coûteux. Elle traite la cause : un délai de job mal réglé,
un runner préemptible, l'absence de verrou de concurrence. Sur la dérive, elle refuse
l'idée qu'un `kubectl edit` en production soit un événement normal : soit le changement
remonte dans le chart, soit le champ sort du chart parce qu'un contrôleur en est le
propriétaire. Elle sait enfin que la migration de Helm 3 vers Helm 4 ne change pas le
comportement des releases existantes, et qu'un conflit nouveau sur un champ indique une
release créée depuis.

## Sources

- #link https://helm.sh/docs/helm/helm_status/ — helm status : les statuts possibles d'une release, dont `pending-install`, `pending-upgrade` et `pending-rollback`.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/upgrade.go — Code de Helm v4.3.2, `upgrade.go` : un upgrade échoue avec `errPending` quand la dernière révision est dans un statut `pending`, ce que le commentaire appelle un verrou pessimiste, et la nouvelle révision est créée en `pending-upgrade` avec la description « Preparing upgrade ».
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/cmd/upgrade.go — Code de Helm v4.3.2, commande `upgrade` : SIGINT et SIGTERM sont interceptés et annulent l'opération proprement.
- #link https://helm.sh/docs/helm/helm_rollback/ — helm rollback : ramène une release à une révision antérieure.
- #link https://helm.sh/docs/overview/#server-side-apply — Helm 4 Overview, section « Server-Side Apply » : server-side apply par défaut pour les nouvelles releases, et maintien du client-side apply pour celles créées par Helm 3.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#conflicts — Server-Side Apply, section « Conflicts » : un apply qui change un champ possédé par un autre gestionnaire échoue, et le forcer transfère la propriété du champ.
- #link https://helm.sh/docs/v3/faq/changes_since_helm2/#improved-upgrade-strategy-3-way-strategic-merge-patches — Changes Since Helm 2, section « Improved Upgrade Strategy » : avec la fusion à trois voies de Helm 3, l'état réel est pris en compte et un champ du chart modifié à la main est ramené à la valeur du manifeste.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_diff/ — kubectl diff : compare des manifestes à l'état réel des objets du cluster.
