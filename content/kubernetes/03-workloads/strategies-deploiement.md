---
id: wl-strategies-deploiement
titre: "Recreate, rolling update, blue/green, canary : comment les réalises-tu avec les objets natifs ?"
niveau: 3
tags: [deployment, service, canary, blue-green]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut vérifier que tu sais ce que Kubernetes fournit vraiment et ce qui relève
d'un montage. Deux stratégies sont des champs du Deployment, les deux autres se
construisent avec des étiquettes et un Service. La réponse qui inquiète cite quatre
« types de déploiement » comme s'ils étaient quatre valeurs d'un même champ.

## Réponse en 30 secondes

Le Deployment ne connaît que deux stratégies. `Recreate` supprime tous les anciens Pods
puis crée les nouveaux, donc avec une coupure. `RollingUpdate`, la valeur par défaut,
remplace les Pods progressivement. Le blue/green et le canary ne sont pas des champs : je
les construis avec deux Deployments et un Service. En blue/green, les deux versions
tournent au complet et je bascule le sélecteur du Service de l'une à l'autre, ce qui rend
le retour arrière immédiat mais double les ressources. En canary, le Service sélectionne
les deux versions par une étiquette commune, et la part de trafic suit le rapport des
réplicas. Pour un pourcentage précis ou une promotion automatique, il faut un routage
pondéré ou un outil de livraison progressive.

## Comprendre

Un Service est l'objet qui donne un nom et une adresse stables à un groupe de Pods, choisis
par un sélecteur d'étiquettes. Dans le laboratoire, deux Deployments `web-v1` et `web-v2`
de trois réplicas tournent côte à côte, et un Service `web` porte le sélecteur
`app=web,version=v1`. Six requêtes envoyées au Service répondent toutes depuis des Pods `web-v1`. Change le sélecteur en
`version=v2` : les six suivantes répondent toutes depuis `web-v2`. Aucun Pod n'a été créé
ni supprimé. C'est un blue/green, et il tient en une ligne.

```diagram
type: blocks
caption: En blue/green, les deux versions tournent au complet. Le Service n'en vise qu'une, et la bascule consiste à changer son sélecteur.
nodes:
  - {id: c, label: client, at: [1, 1], style: ext}
  - {id: svc, label: Service web, sub: "selector : version=v2", at: [2, 1], style: accent}
  - {id: v2, label: Deployment web-v2, sub: "3 Pods, reçoit tout", at: [3, 1]}
  - {id: v1, label: Deployment web-v1, sub: "3 Pods, en réserve", at: [3, 2], style: muted}
edges:
  - "c -> svc: http://web"
  - "svc => v2: après la bascule"
  - "svc --> v1: avant la bascule"
```

Ce montage repose sur une propriété du Service : il ne connaît pas les Deployments, il
sélectionne des Pods par leurs étiquettes. Tout ce qui change les étiquettes
sélectionnées change la destination du trafic, sans toucher aux Pods. Les quatre
stratégies se comparent sur ce qu'elles coûtent et ce qu'elles protègent.

| Stratégie | Mécanisme | Coupure | Deux versions servent ensemble | Retour arrière |
|---|---|---|---|---|
| `Recreate` | champ `strategy.type` | oui, le temps du redémarrage | jamais | nouveau rollout, avec coupure |
| `RollingUpdate` | champ `strategy.type`, par défaut | non, si la readiness probe est juste, mais quelques échecs restent possibles | oui, pendant le rollout | `rollout undo`, progressif |
| blue/green | deux Deployments, sélecteur du Service | non | jamais | immédiat, on rebascule le sélecteur |
| canary | deux Deployments, étiquette commune | non | oui, tant que dure l'essai | on réduit le canary à zéro |

`Recreate` existe pour les applications qui ne supportent pas deux versions à la fois :
une migration de schéma incompatible, un volume qu'un seul Pod peut monter, un verrou
exclusif. Le contrôleur réduit l'ancien ReplicaSet à zéro, attend la disparition des
Pods, puis crée le nouveau. Dans le laboratoire, le compteur du Deployment passe de 3/3 à
0/3 avant de remonter.

`RollingUpdate` évite la coupure franche, mais impose que deux versions cohabitent quelques
secondes ou quelques minutes. Un client peut donc être servi par l'ancienne version puis
par la nouvelle. L'application doit le tolérer, et la base de données aussi.

Le blue/green supprime cette cohabitation côté trafic et permet de tester la nouvelle
version complète avant de l'exposer, par exemple à travers un second Service. Il coûte le
double de ressources pendant la bascule. Le changement de sélecteur n'est pas atomique à
l'échelle du cluster, parce que kube-proxy, le composant qui programme les règles réseau
des Services, met à jour séparément les règles de chaque nœud. Le changement ne coupe pas
non plus les connexions déjà ouvertes : sur le laboratoire, une connexion HTTP gardée
ouverte continue de recevoir ses réponses de l'ancienne version après la bascule.

Le canary expose une petite part des utilisateurs à la nouvelle version. Avec un Service
et des réplicas, la part est le rapport des Pods : un Pod canary pour trois Pods stables
donne environ un quart du trafic. La granularité est donc grossière, puisque 1 % demande
cent Pods, et la répartition est aléatoire par connexion, sans notion d'utilisateur. Un
pourcentage exact demande un routage pondéré, par exemple une HTTPRoute avec des poids, la
ressource de routage HTTP de la Gateway API. L'automatisation de la promotion demande un
contrôleur spécialisé.

## Vérifie-le toi-même

Commence par `Recreate`. Crée un Deployment de trois réplicas avec cette stratégie.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: lot
spec:
  replicas: 3
  strategy:
    type: Recreate
  selector:
    matchLabels: {app: lot}
  template:
    metadata:
      labels: {app: lot}
    spec:
      containers:
      - name: lot
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        env:
        - {name: VERSION, value: "1"}
EOF
kubectl -n demo-wl rollout status deployment/lot
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend que le Deployment soit prêt.

Dans un second terminal, lance `kubectl -n demo-wl get deployment lot -w`, puis déclenche
une mise à jour. Prédis la plus petite valeur que prendra la colonne `READY`.

```bash
kubectl -n demo-wl set env deployment/lot VERSION=2
kubectl -n demo-wl rollout status deployment/lot
```

- `-w` : dans le second terminal, garde la liste ouverte et affiche chaque changement.
- `set env ... VERSION=2` : change le modèle de Pod, donc déclenche un rollout.

Voici la surveillance du second terminal, sans les lignes répétées.

```console
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
lot    3/3     3            3           1s
lot    3/3     0            3           1s
lot    0/3     0            0           1s
lot    0/3     3            0           2s
lot    1/3     3            1           3s
lot    2/3     3            2           3s
lot    3/3     3            3           3s
```

Le compteur tombe à 0/3 : pendant environ deux secondes, aucun Pod ne sert. Passe au blue/green.
Crée les deux versions, le Service qui vise la première, et un Pod client pour envoyer les
requêtes.

```bash
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-v1
spec:
  replicas: 3
  selector:
    matchLabels: {app: web, version: v1}
  template:
    metadata:
      labels: {app: web, version: v1}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-v2
spec:
  replicas: 3
  selector:
    matchLabels: {app: web, version: v2}
  template:
    metadata:
      labels: {app: web, version: v2}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web, version: v1}
  ports:
  - {port: 80, targetPort: 8080}
EOF
kubectl -n demo-wl run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53
kubectl -n demo-wl rollout status deployment/web-v1
kubectl -n demo-wl rollout status deployment/web-v2
kubectl -n demo-wl wait --for=condition=Ready pod/client --timeout=60s
```

- `run client --image=...` : crée un Pod nu nommé `client`, qui ne fait qu'attendre.
- `wait --for=condition=Ready` : attend que ce Pod soit prêt ; `--timeout=60s` borne
  l'attente à une minute.

Laisse quelques secondes au cluster pour programmer le nouveau Service, puis envoie six
requêtes. Le chemin `/hostname` renvoie le nom du Pod qui répond.

```bash
kubectl -n demo-wl exec client -- sh -c 'for i in 1 2 3 4 5 6; do curl -s http://web/hostname; echo; done'
```

- `exec client --` : exécute dans le Pod `client` la commande placée après les deux tirets.
- `sh -c '...'` : fait exécuter la boucle par un shell du conteneur ; `-c` lui passe la
  commande en argument.
- `curl -s` : envoie la requête sans afficher de barre de progression.

```console
web-v1-d7db987b-bbhlx
web-v1-d7db987b-mbgj8
web-v1-d7db987b-mbgj8
web-v1-d7db987b-gz5fc
web-v1-d7db987b-gz5fc
web-v1-d7db987b-gz5fc
```

Bascule le Service vers la seconde version et renvoie six requêtes avec la même commande.

```bash
kubectl -n demo-wl set selector service web 'app=web,version=v2'
```

- `set selector service web '...'` : remplace le sélecteur du Service par les étiquettes
  données.

```console
service/web selector updated
web-v2-7789ccf5df-gd4c8
web-v2-7789ccf5df-mvpvz
web-v2-7789ccf5df-h9g7d
web-v2-7789ccf5df-gd4c8
web-v2-7789ccf5df-gd4c8
web-v2-7789ccf5df-h9g7d
```

Tout le trafic a changé de version en une commande, et la même commande avec `version=v1`
le ramène. Transforme maintenant le montage en canary : un seul Pod `web-v2`, et un
sélecteur qui ne distingue plus les versions. Prédis la part de réponses `web-v2` sur
quarante requêtes.

```bash
kubectl -n demo-wl scale deployment web-v2 --replicas=1
kubectl -n demo-wl set selector service web 'app=web'
kubectl -n demo-wl rollout status deployment/web-v2
sleep 3
kubectl -n demo-wl exec client -- sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40; do curl -s http://web/hostname; echo; done' \
  | cut -d- -f1,2 | sort | uniq -c
kubectl delete namespace demo-wl
```

- `--replicas=1` : réduit le canary à un Pod, face aux trois Pods de `web-v1`.
- `sleep 3` : laisse trois secondes à kube-proxy pour retirer de ses règles les deux Pods
  `web-v2` supprimés. Sans cette pause, une requête peut partir vers un Pod qui n'existe
  plus, et `curl` reste alors bloqué plus d'une minute avant d'abandonner.
- `cut -d- -f1,2` : coupe chaque ligne aux tirets, option `-d-`, et garde les deux premiers
  champs, option `-f1,2`, soit `web-v1` ou `web-v2`.
- `sort` puis `uniq -c` : regroupe les lignes identiques et les compte, grâce à l'option `-c`.

```console
     32 web-v1
      8 web-v2
```

Huit réponses sur quarante viennent du canary, soit 20 %, pour un quart attendu avec un
Pod sur quatre. L'écart est normal sur un si petit échantillon, puisque chaque connexion
est attribuée au hasard.

## Idée reçue

« Blue/green et canary sont des stratégies de Deployment. » Le champ `strategy.type`
n'accepte que `Recreate` et `RollingUpdate`. Le reste est une convention d'étiquettes
autour d'un Service, que tu pilotes toi-même ou que tu confies à un outil. La conséquence
est que personne ne surveille le canary à ta place : avec les objets natifs, la décision
de promouvoir ou d'annuler, et les métriques qui la fondent, sont à ta charge.

## Relances probables

- **Comment promouvoir un canary qui se comporte bien ?** En augmentant ses réplicas et
  en réduisant ceux de la version stable, par paliers. Ou plus simplement en mettant à
  jour le Deployment stable par un rolling update, puis en supprimant le canary.
- **Peut-on faire un canary avec un seul Deployment ?** En partie, avec
  `kubectl rollout pause` juste après le début d'un rollout : quelques Pods de la nouvelle
  version servent à côté des anciens. La proportion reste dictée par `maxSurge` et
  `maxUnavailable`, décrits dans [[wl-rolling-update]]. Une
  proportion réglée par paliers demande un contrôleur dédié, voir [[gitops-argo-rollouts]].
- **Quelle est la limite du blue/green pour une application avec base de données ?** Les
  deux versions partagent la même base. Le schéma doit donc convenir aux deux pendant
  toute la période où un retour arrière reste possible, sinon la bascule inverse casse.
- **Comment revenir en arrière après un rolling update ?** Avec `kubectl rollout undo`,
  dont le mécanisme est détaillé dans [[wl-rollback]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy — Deployments, section « Strategy » : `strategy.type` vaut `Recreate` ou `RollingUpdate`, cette dernière par défaut ; avec `Recreate` tous les Pods existants sont arrêtés avant la création des nouveaux.
- #link https://kubernetes.io/docs/concepts/workloads/management/#canary-deployments — Managing Workloads, section « Canary deployments » : deux Deployments partagent une étiquette sélectionnée par un seul Service, et le rapport des réplicas règle la part de trafic.
- #link https://kubernetes.io/docs/tutorials/stateless-application/canary-deployment/ — Deploy a Release Using a Canary Deployment : trois Pods stables et un Pod canary donnent environ 25 % du trafic au canary ; une HTTPRoute de la Gateway API permet des pourcentages exacts ; des outils automatisent la promotion.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#services-in-kubernetes — Service, section « Services in Kubernetes » : l'ensemble des Pods visés par un Service est déterminé par son sélecteur.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies : kube-proxy programme sur chaque nœud, de son côté, les règles qui réalisent un Service.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pausing-and-resuming-a-deployment — Deployments, section « Pausing and Resuming a rollout of a Deployment » : la mise en pause d'un rollout.
