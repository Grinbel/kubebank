---
id: pkg-helm-ci
titre: "Comment déployer avec Helm depuis un pipeline : attente, retour arrière automatique et secrets ?"
niveau: 4
tags: [helm, ci, rollback, secrets]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si ton pipeline sait qu'un déploiement a échoué. Il attend que tu
expliques ce que signifie le code de retour de `helm upgrade`, comment tu obtiens un
retour arrière sans intervention, et où passent les mots de passe. La réponse qui
l'inquiète est un pipeline vert devant des Pods en `ImagePullBackOff`.

## Réponse en 30 secondes

En CI, j'utilise `helm upgrade --install`, qui installe ou met à jour selon que la
release existe : la même commande sert à chaque exécution. Par défaut Helm rend la main
dès que l'API server a accepté les objets, donc un code de retour zéro ne dit rien des
Pods. J'ajoute `--wait` et un `--timeout` pour que Helm attende que les objets soient
prêts et échoue sinon. Avec `--rollback-on-failure`, l'ancien `--atomic`, il revient
seul à la dernière révision réussie quand l'attente échoue. Les secrets ne passent ni par
`--set` ni par un fichier de values en clair, parce que Helm enregistre les values dans
la release : le chart référence un Secret créé par ailleurs, par exemple depuis un
coffre.

## Comprendre

Dans le laboratoire, un upgrade pousse une étiquette d'image qui n'existe pas. Sans
option d'attente, `helm upgrade` affiche `STATUS: deployed` et renvoie zéro, alors que le
nouveau Pod est en `ErrImagePull`. Avec `--rollback-on-failure --timeout 30s`, la même
commande reste bloquée trente secondes, renvoie 1, et l'historique montre une révision
`failed` suivie d'une révision `Rollback to 3`.

```diagram
type: sequence
caption: Un upgrade en échec avec --rollback-on-failure. Helm attend que le Deployment soit prêt, constate le dépassement du délai, puis réapplique la dernière révision réussie.
actors: [pipeline, helm, kube-apiserver]
steps:
  - "pipeline -> helm: upgrade --install --rollback-on-failure"
  - "helm -> kube-apiserver: écrit la révision 4, applique les objets"
  - "note kube-apiserver: rollout : nouveau Pod en ErrImagePull"
  - "helm -> kube-apiserver: watch : attend l'état prêt"
  - "note helm: délai de 30 s dépassé"
  - "helm => kube-apiserver: réapplique la révision 3"
  - "helm -> kube-apiserver: révision 4 failed, révision 5 deployed"
  - "helm --> pipeline: code de retour 1"
```

Le premier piège vient de la définition du succès. Pour Helm, sans `--wait`, une release
est `deployed` dès que l'API server a accepté les manifestes. Ce qui se passe ensuite, le
rollout du Deployment, le tirage de l'image, les sondes, est l'affaire des contrôleurs et
du kubelet. Le pipeline est vert parce que la description a été enregistrée, pas parce
que l'application tourne.

L'option `--wait` change cette définition. Helm surveille alors les objets de la release
jusqu'à ce qu'ils soient prêts, pendant la durée de `--timeout`, cinq minutes par défaut.
Helm 4 évalue cet état avec la bibliothèque kstatus : sa stratégie par défaut quand tu
écris `--wait` s'appelle `watcher`, et l'ancienne méthode reste disponible sous le nom
`legacy`. Sans l'option, la stratégie est `hookOnly` : Helm n'attend que les hooks. Si le
délai expire, la commande échoue et la révision est marquée `failed`. Le Deployment
reste pourtant à mi-chemin : le rolling update garde les anciens Pods en service, donc
l'application répond encore, mais un Pod cassé traîne et la release n'est plus `deployed`.

`--rollback-on-failure` ajoute le nettoyage. Quand l'attente échoue, Helm lance lui-même
un rollback vers la dernière révision réussie, puis renvoie quand même un code d'erreur.
L'option active l'attente à elle seule. Elle porte ce nom depuis Helm 4 : `--atomic`
fonctionne encore et affiche un avertissement de dépréciation.

Reste la question des secrets. Tout ce que tu passes en values, par `-f` ou par `--set`,
est enregistré dans le Secret de la release, lisible par quiconque peut lire les Secrets
du namespace ou lancer `helm get values`. Une valeur passée par `--set` apparaît aussi
dans les journaux du pipeline si la commande y est affichée. La pratique saine sépare
les deux flux : le chart ne reçoit que le nom d'un Secret existant, et ce Secret est créé
par un autre mécanisme, par exemple External Secrets Operator, qui le synchronise depuis
un coffre comme Vault ou le gestionnaire de secrets d'un cloud.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Prépare le chart et installe-le avec la
commande qu'un pipeline utiliserait.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
kubectl create namespace demo-pkg
helm upgrade --install web ./web -n demo-pkg -f lab.yaml --wait --timeout 60s
```

- `upgrade --install` : met à jour la release si elle existe, l'installe sinon.
- `-n demo-pkg` : le namespace de la release.
- `-f lab.yaml` : le fichier de values.
- `--wait` : attend que les objets soient prêts avant de rendre la main.
- `--timeout 60s` : la durée maximale de cette attente.

```console
Release "web" does not exist. Installing it now.
NAME: web
LAST DEPLOYED: Fri Nov 27 22:40:51 2026
NAMESPACE: demo-pkg
STATUS: deployed
REVISION: 1
DESCRIPTION: Install complete
```

Pousse maintenant une image qui n'existe pas, sans option d'attente. Prédis le code de
retour et le statut de la release.

```bash
helm upgrade --install web ./web -n demo-pkg -f lab.yaml --set image.tag=inexistant > /dev/null; echo "code de retour : $?"
helm status web -n demo-pkg | grep STATUS
kubectl -n demo-pkg get pods
```

- `--set image.tag=inexistant` : une étiquette que le registre ne connaît pas.

```console
code de retour : 0
STATUS: deployed
NAME                   READY   STATUS         RESTARTS   AGE
web-586b799f45-v67h6   0/1     ErrImagePull   0          10s
web-7cb97cbbcf-7s6sw   1/1     Running        0          11s
```

Helm annonce un succès, et le nouveau Pod ne démarrera jamais. L'ancien Pod tourne
encore, parce que le rolling update ne retire un ancien Pod que lorsqu'un nouveau est
prêt. Reviens à la révision 1, puis rejoue le même upgrade avec le retour arrière
automatique.

```bash
helm rollback web 1 -n demo-pkg --wait
helm upgrade --install web ./web -n demo-pkg -f lab.yaml --set image.tag=inexistant --rollback-on-failure --timeout 30s; echo "code de retour : $?"
helm history web -n demo-pkg
```

- `rollback web 1` : ramène la release au contenu de la révision 1.
- `--rollback-on-failure` : attend que les objets soient prêts, et revient à la dernière
  révision réussie si l'attente échoue.
- `--timeout 30s` : un délai court pour l'exemple ; en production il couvre la durée d'un
  rollout normal.

```console
Rollback was a success! Happy Helming!
Error: UPGRADE FAILED: release web failed, and has been rolled back due to rollback-on-failure being set: resource Deployment/demo-pkg/web not ready. status: InProgress, message: Pending termination: 1
context deadline exceeded
code de retour : 1
REVISION	UPDATED                 	STATUS    	CHART    	APP VERSION	DESCRIPTION                                                                                                          
1       	Fri Nov 27 22:40:51 2026	superseded	web-0.1.0	1.16.0     	Install complete                                                                                                     
2       	Fri Nov 27 22:40:52 2026	superseded	web-0.1.0	1.16.0     	Upgrade complete                                                                                                     
3       	Fri Nov 27 22:41:02 2026	superseded	web-0.1.0	1.16.0     	Rollback to 1                                                                                                        
4       	Fri Nov 27 22:41:02 2026	failed    	web-0.1.0	1.16.0     	Upgrade "web" failed: resource Deployment/demo-pkg/web not ready. status: InProgress, message: Pending termination...
5       	Fri Nov 27 22:41:32 2026	deployed  	web-0.1.0	1.16.0     	Rollback to 3                                                                                                        
```

Sur la sortie d'erreur, Helm 4 peut afficher avant la ligne `Error:` une ligne
`level=WARN msg="upgrade failed"` qui répète la même erreur ; elle est retirée ici.

Le pipeline échoue, ce qui est le bon résultat, et le cluster est revenu à un état sain :
la révision 5 est une copie de la révision 3. La révision 2, elle, porte la mention
`Upgrade complete` alors qu'elle était cassée. Passe enfin un faux secret par la ligne de
commande et relis-le.

```bash
helm upgrade --install web ./web -n demo-pkg -f lab.yaml --set apiKey=s3cr3t --wait > /dev/null
helm get values web -n demo-pkg
kubectl delete namespace demo-pkg
```

- `--set apiKey=s3cr3t` : une valeur que le chart n'utilise même pas.

```console
USER-SUPPLIED VALUES:
apiKey: s3cr3t
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: 1.27-0
namespace "demo-pkg" deleted
```

La valeur est enregistrée dans la release, en clair pour qui peut lire le namespace,
alors qu'aucun modèle ne s'en sert.

## Idée reçue

« `--rollback-on-failure` garantit un déploiement sans risque. » Il annule ce que Helm a
appliqué, rien d'autre. Un hook `pre-upgrade` qui a migré un schéma de base n'est pas
défait, donc l'ancienne version redémarre face à un schéma qu'elle ne connaît pas. Le
rollback peut lui-même échouer. Et pendant toute la durée de l'attente, des Pods de la
nouvelle version ont pu recevoir du trafic s'ils étaient prêts sans être corrects.
L'option réduit le temps de réparation, elle ne remplace pas des sondes fiables et des
migrations compatibles avec la version précédente.

## Relances probables

- **Que se passe-t-il si le pipeline est tué pendant l'attente ?** Cela dépend du signal.
  Helm intercepte SIGTERM et marque la révision `failed`. Tué sans préavis, par SIGKILL ou
  avec son conteneur, il n'a pas le temps de la marquer : elle reste `pending-upgrade` et
  bloque le déploiement suivant. La remise en état est dans [[pkg-pending-upgrade-derive]].
- **Comment éviter que deux pipelines déploient la même release en même temps ?** Par un
  verrou côté CI, un groupe de concurrence par release et par environnement. Helm
  refuse la seconde opération, mais ce refus fait échouer un pipeline légitime.
- **Que vérifier avant même de déployer ?** Le rendu, avec `helm lint` puis
  `helm template` passé à `kubectl apply --dry-run=server`, comme le montre
  [[pkg-templates-values]].
- **Quels droits donner au compte du pipeline ?** Ceux des objets du chart dans le
  namespace visé, plus la lecture et l'écriture des Secrets de ce namespace, puisque
  Helm y range ses révisions. Ce dernier droit donne accès à tous les Secrets du
  namespace, ce qui plaide pour un namespace par application.

## Ce qui distingue une réponse senior

Une réponse senior dimensionne le délai. Un `--timeout` plus court que le temps réel
d'un rollout, avec ses sondes et ses réplicas, provoque des rollbacks sur des
déploiements sains ; elle le cale donc sur la durée mesurée, et sur le champ
`progressDeadlineSeconds` du Deployment. Elle sait que `--wait` ne vaut que ce que
valent les readiness probes : un Pod prêt trop tôt rend l'attente inutile. Elle traite la
migration de base comme une étape compatible dans les deux sens, parce qu'aucun rollback
Helm ne la défait. Elle distingue enfin le modèle où le pipeline pousse vers le cluster,
avec des identifiants de cluster stockés dans la CI, du modèle GitOps où un contrôleur
dans le cluster tire depuis Git, et elle dit lequel elle choisirait selon le nombre de
clusters et les exigences d'audit.

## Sources

- #link https://helm.sh/docs/helm/helm_upgrade/ — helm upgrade : les options `--install`, `--wait` et ses stratégies `watcher`, `hookOnly` et `legacy`, `--timeout` à cinq minutes par défaut, et `--rollback-on-failure`, qui active l'attente.
- #link https://helm.sh/docs/overview/#cli-flags-renamed — Helm 4 Overview, section « CLI Flags renamed » : `--atomic` devient `--rollback-on-failure`, l'ancien nom émettant un avertissement de dépréciation.
- #link https://helm.sh/docs/overview/#better-resource-monitoring — Helm 4 Overview, section « Better resource monitoring » : l'intégration de kstatus pour suivre l'état des objets déployés.
- #link https://helm.sh/docs/intro/using_helm/ — Using Helm : Helm n'attend pas que les objets tournent avant de rendre la main, sauf avec les options d'attente.
- #link https://helm.sh/docs/topics/advanced/#storage-backends — Advanced Helm Techniques, section « Storage backends » (page marquée comme non encore mise à jour pour Helm 4) : les informations de release contiennent les fichiers de values et peuvent donc contenir des données sensibles.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#progress-deadline-seconds — Deployments, section « Progress Deadline Seconds » : le délai après lequel un Deployment signale que son rollout ne progresse plus.
- #link https://kubernetes.io/docs/concepts/security/secrets-good-practices/ — Good practices for Kubernetes Secrets : l'accès aux Secrets selon le moindre privilège et le recours à un stockage externe.
- #link https://external-secrets.io/latest/ — External Secrets Operator : un opérateur qui synchronise dans des Secrets Kubernetes les secrets d'un système externe.
