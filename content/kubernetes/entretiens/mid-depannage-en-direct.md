---
id: mid-depannage-en-direct
ordre: 2
titre: "Dépannage en direct : quatre pannes empilées dans un namespace"
profil: mid
duree: 45
poste: "Ingénieur DevOps en équipe d'exploitation, plateforme SaaS d'environ deux cents personnes"
resume: "Un exercice pratique au terminal : une application ne répond pas, quatre pannes s'empilent, et le jury évalue la méthode du candidat, qui diagnostique à voix haute du Pod jusqu'au réseau."
---

## Le cadre

L'entreprise exploite une plateforme SaaS sur plusieurs clusters. Le poste rejoint
l'équipe qui tient l'astreinte. Le jury, deux ingénieurs de cette équipe, partage un
terminal connecté à un cluster de test et annonce : « Le client nous dit que le service
`catalogue` ne répond pas. Le namespace est à toi. Pense à voix haute. »

Le jury ne cherche pas la vitesse. Il veut voir si le candidat lit avant d'agir, s'il
choisit chaque commande selon ce que la précédente lui a appris, et s'il vérifie chaque
correction avant de passer à la suite. Quatre pannes sont empilées : chacune masque la
suivante, ce qui ressemble aux incidents réels.

Niveaux du livre : l'entretien mobilise surtout des questions de niveau 2 et 3 ; les
renvois de niveau 4 et 5 sont des lectures d'approfondissement, pas des attendus.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Cadrage : méthode annoncée avant de taper | 4 |
| 2 | Panne 1 : l'image | 7 |
| 3 | Panne 2 : la sonde de disponibilité | 9 |
| 4 | Panne 3 : le sélecteur du Service | 8 |
| 5 | Panne 4 : la NetworkPolicy et le DNS | 10 |
| 6 | Débriefing et incident vécu | 7 |

## Comment t'en servir

Rejoue l'exercice sur un cluster de test : applique le manifeste cassé, puis cache la
suite et dépanne seul, à voix haute, avant de comparer avec chaque phase. Les sorties
ci-dessous ont été relevées sur le laboratoire du livre, un cluster kind en Kubernetes
v1.37 avec le plugin réseau kindnet, qui applique les NetworkPolicy. À deux, l'un tape et
parle, l'autre lit les répliques du jury et note ce qui a été vérifié.

### Le manifeste cassé

Enregistre ce fichier sous `catalogue-casse.yaml`. Ne le lis pas trop attentivement
avant de commencer, sinon l'exercice perd son intérêt.

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: demo-entretien-depannage
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: catalogue
  namespace: demo-entretien-depannage
spec:
  replicas: 2
  selector:
    matchLabels:
      app: catalogue
  template:
    metadata:
      labels:
        app: catalogue
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53.0
        args: ["netexec", "--http-port=8080"]
        ports:
        - containerPort: 8080
        readinessProbe:
          httpGet:
            path: /healthz
            port: 8081
          periodSeconds: 5
---
apiVersion: v1
kind: Service
metadata:
  name: catalogue
  namespace: demo-entretien-depannage
spec:
  selector:
    app: catalog
  ports:
  - port: 80
    targetPort: 8080
---
apiVersion: v1
kind: Pod
metadata:
  name: client
  namespace: demo-entretien-depannage
  labels:
    app: client
spec:
  containers:
  - name: client
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: sortie-limitee
  namespace: demo-entretien-depannage
spec:
  podSelector: {}
  policyTypes: ["Egress"]
  egress:
  - to:
    - podSelector:
        matchLabels:
          app: catalogue
    ports:
    - protocol: TCP
      port: 8080
```

L'image `agnhost` est une image de test du projet Kubernetes : avec l'argument `netexec`
elle sert du HTTP sur le port donné, avec `pause` elle ne fait rien et sert de Pod
client. Applique le fichier, et donne-toi un raccourci pour ne pas répéter le namespace :

```bash
kubectl apply -f catalogue-casse.yaml
alias k='kubectl -n demo-entretien-depannage'
```

`-f` désigne le fichier à appliquer ; `-n` fixe le namespace de chaque commande lancée
par l'alias `k`.

Attends que le Pod `client` soit `Running` (`k get pods`) avant la première commande
`k exec` : lancée dans les secondes qui suivent l'`apply`, elle peut échouer avec
« container not found », ce qui ne fait pas partie des pannes.

## Déroulé

### 1. Cadrage (4 min)

> **Jury.** Avant de taper quoi que ce soit : par où commences-tu ?

**Une bonne réponse.** Je commence par l'état des objets, pas par le réseau. Un
`get pods` me dit à quelle étape les Pods sont arrêtés, et je choisis la commande
suivante selon l'état : `describe` pour un Pod qui n'a pas démarré ou qui n'est pas
prêt, `logs` pour un Pod qui redémarre. Ensuite seulement je remonte vers le Service et
le réseau. Et je ne supprime rien avant d'avoir lu.

**Ce qui alerte.** Commencer par redémarrer les Pods, ou par une capture de paquets.

**Relance.** « Vas-y. »

Pour travailler ce point : [[dbg-methode]].

Un piège à connaître : si le candidat teste d'abord depuis le client, il obtient ceci,
qui désigne le DNS alors que trois autres pannes attendent derrière.

```console
$ k exec client -- curl -sS -m 5 http://catalogue/hostname
curl: (28) Resolving timed out after 5001 milliseconds
command terminated with exit code 28
```

`exec client --` lance la commande qui suit dans le Pod `client` ; `-sS` fait taire curl
sauf en cas d'erreur, `-m 5` limite l'appel à cinq secondes. Un bon candidat note ce
symptôme et revient à sa méthode : rien ne sert de réparer le chemin vers un serveur
dont on ignore s'il tourne.

### 2. Panne 1 : l'image (7 min)

```console
$ k get deploy,rs,pods
NAME                        READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/catalogue   0/2     2            0           108s

NAME                                   DESIRED   CURRENT   READY   AGE
replicaset.apps/catalogue-5477d9d8f9   2         2         0       108s

NAME                             READY   STATUS         RESTARTS   AGE
pod/catalogue-5477d9d8f9-6f4ht   0/1     ErrImagePull   0          108s
pod/catalogue-5477d9d8f9-sv9m8   0/1     ErrImagePull   0          108s
pod/client                       1/1     Running        0          108s
```

> **Jury.** Qu'est-ce que tu lis, et quelle est ta commande suivante ?

**Une bonne réponse.** La chaîne est complète jusqu'au Pod : le Deployment a créé son
ReplicaSet, qui a créé deux Pods placés sur des nœuds. Ils sont arrêtés au
téléchargement de l'image. `ErrImagePull` est l'échec, `ImagePullBackOff` la pause entre
deux essais : c'est la même panne. Le conteneur n'a jamais démarré, donc pas de logs :
je lis les événements avec `describe`.

**Ce qui alerte.** Lancer `kubectl logs` sur ce Pod, ou le supprimer en espérant mieux.

**Relance.** « Lis-moi le message. »

```console
$ k describe pod catalogue-5477d9d8f9-6f4ht
...
Events:
  Type     Reason     Age                 From               Message
  ----     ------     ----                ----               -------
  Normal   Scheduled  114s                default-scheduler  Successfully assigned demo-entretien-depannage/catalogue-5477d9d8f9-6f4ht to kubebank-worker
  Normal   Pulling    22s (x4 over 114s)  kubelet            spec.containers{web}: Pulling image "registry.k8s.io/e2e-test-images/agnhost:2.53.0"
  Warning  Failed     22s (x4 over 113s)  kubelet            spec.containers{web}: Failed to pull image "registry.k8s.io/e2e-test-images/agnhost:2.53.0": rpc error: code = NotFound desc = failed to pull and unpack image "registry.k8s.io/e2e-test-images/agnhost:2.53.0": failed to resolve reference "registry.k8s.io/e2e-test-images/agnhost:2.53.0": registry.k8s.io/e2e-test-images/agnhost:2.53.0: not found
  Warning  Failed     22s (x4 over 113s)  kubelet            spec.containers{web}: Error: ErrImagePull
```

> **Jury.** Conclusion ?

**Une bonne réponse.** `not found` : le registre répond, il n'y a pas de problème
d'authentification ni de réseau, c'est le nom ou le tag qui est faux. Le tag `2.53.0`
n'existe pas ; le Pod client tourne avec `2.53`. Je corrige le Deployment, pas le Pod,
puisque le ReplicaSet recréerait le Pod avec la mauvaise image.

```console
$ k set image deployment/catalogue web=registry.k8s.io/e2e-test-images/agnhost:2.53
deployment.apps/catalogue image updated
```

`set image` remplace l'image du conteneur nommé `web` dans le modèle de Pod du
Deployment, ce qui déclenche un rollout.

**Ce qui alerte.** Ne pas distinguer `not found` d'une erreur 401 ou d'un `no such host`,
qui désignent respectivement un `imagePullSecrets` manquant et un nœud qui ne joint pas
le registre.

**Relance.** « Et si c'était une 401 ? » La réponse attendue tient en une phrase :
registre privé, il faut un Secret de type registre référencé par `imagePullSecrets`.

Pour travailler ce point : [[dbg-imagepullbackoff]], [[pod-image-pull]],
[[cfg-imagepullsecrets]].

### 3. Panne 2 : la sonde de disponibilité (9 min)

```console
$ k get pods -l app=catalogue
NAME                         READY   STATUS             RESTARTS   AGE
catalogue-5477d9d8f9-6f4ht   0/1     ImagePullBackOff   0          2m43s
catalogue-5477d9d8f9-sv9m8   0/1     ImagePullBackOff   0          2m43s
catalogue-66568f6889-qzncn   0/1     Running            0          45s
$ k rollout status deployment/catalogue --timeout=5s
Waiting for deployment "catalogue" rollout to finish: 1 out of 2 new replicas have been updated...
error: timed out waiting for the condition
```

`-l app=catalogue` filtre les Pods par label ; `--timeout=5s` fait rendre la main à
`rollout status` au lieu d'attendre indéfiniment.

> **Jury.** Ta correction a marché ?

**Une bonne réponse.** À moitié. L'image est bonne, le nouveau Pod tourne, mais il est
`0/1` : il n'est pas prêt. Et le rollout est bloqué : le Deployment ne crée le second
nouveau Pod et ne retire les anciens qu'au fur et à mesure que les nouveaux deviennent
prêts. C'est pour cela que les deux anciens Pods cassés sont toujours là. Un Pod
`Running` mais pas prêt échoue à sa readiness probe : `describe` me donne sa réponse.

```console
$ k describe pod catalogue-66568f6889-qzncn
...
  Normal   Started    54s                kubelet            spec.containers{web}: Container started
  Warning  Unhealthy  4s (x12 over 54s)  kubelet            spec.containers{web}: Readiness probe failed: Get "http://10.244.2.34:8081/healthz": dial tcp 10.244.2.34:8081: connect: connection refused
```

**Ce qui alerte.** Conclure que l'application plante : le compteur `RESTARTS` est à zéro,
rien ne redémarre. Une readiness en échec ne tue jamais le conteneur.

**Relance.** « La sonde vise le port 8081. Comment sais-tu sur quel port l'application
écoute vraiment ? »

> **Jury.** Comment le vérifies-tu ?

**Une bonne réponse.** Le manifeste dit `--http-port=8080` et `containerPort: 8080`,
mais je veux une preuve : j'appelle le Pod directement sur son adresse depuis le client,
sans passer par le Service ni par le DNS.

```console
$ k exec client -- /agnhost connect --timeout=3s 10.244.2.34:8080
$ echo $?
0
```

`/agnhost connect` tente une connexion TCP et sort avec 0 si elle réussit ; `$?` affiche
ce code de sortie. Le port 8080 répond. Je corrige le port de la sonde dans le
Deployment :

```console
$ k patch deployment catalogue --type=json -p='[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/port","value":8080}]'
deployment.apps/catalogue patched
$ k rollout status deployment/catalogue --timeout=90s
...
deployment "catalogue" successfully rolled out
```

`--type=json` choisit un patch JSON, une liste d'opérations ; `-p` donne cette liste :
remplacer la valeur au chemin indiqué, le port de la sonde du premier conteneur.

**Ce qui alerte.** Tester le port 8081 depuis le client et conclure. Ici l'appel finit
en délai dépassé, non pas parce que rien n'écoute mais parce que la NetworkPolicy
n'autorise que le 8080 : une fausse piste qu'un candidat attentif signale.

**Relance.** « Pourquoi n'a-t-on rien perdu pendant tout ce temps, alors que les Pods
étaient cassés ? » Ici il n'y avait rien à perdre ; sur un vrai rollout, les bornes
du rolling update gardent les anciens Pods prêts tant que les nouveaux ne le sont pas.

Pour travailler ce point : [[pod-probes]], [[wl-rollout-bloque]], [[wl-rolling-update]].

### 4. Panne 3 : le sélecteur du Service (8 min)

```console
$ k get pods -l app=catalogue --show-labels
NAME                         READY   STATUS    RESTARTS   AGE   LABELS
catalogue-75d75b7b46-rgxlk   1/1     Running   0          1s    app=catalogue,pod-template-hash=75d75b7b46,topology.kubernetes.io/zone=zone-a
catalogue-75d75b7b46-w2xvj   1/1     Running   0          2s    app=catalogue,pod-template-hash=75d75b7b46,topology.kubernetes.io/zone=zone-b
$ k get endpointslices
NAME              ADDRESSTYPE   PORTS     ENDPOINTS   AGE
catalogue-slmj6   IPv4          <unset>   <unset>     3m7s
```

`--show-labels` ajoute la colonne des labels de chaque Pod. Le label de zone vient du
laboratoire du livre ; il ne joue aucun rôle ici. Lancée dans les secondes qui suivent le
rollout, la commande montre aussi les deux anciens Pods en `Terminating`, `0/1` : le
Deployment les supprime, et ils disparaissent de la liste peu après.

> **Jury.** Les Pods sont prêts. Le Service devrait marcher, non ?

**Une bonne réponse.** Non : l'EndpointSlice du Service est vide. Des Pods prêts mais
aucune adresse dans l'EndpointSlice, ça désigne le sélecteur. Je compare le sélecteur du
Service aux labels des Pods.

```console
$ k get svc catalogue -o wide
NAME        TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE    SELECTOR
catalogue   ClusterIP   10.96.96.163   <none>        80/TCP    3m7s   app=catalog
```

`-o wide` ajoute la colonne `SELECTOR`. Le Service cherche `app=catalog`, les Pods
portent `app=catalogue`. Je corrige le Service, qui est le seul à se tromper :

```console
$ k patch service catalogue -p '{"spec":{"selector":{"app":"catalogue"}}}'
service/catalogue patched
$ k get endpointslices
NAME              ADDRESSTYPE   PORTS   ENDPOINTS                 AGE
catalogue-slmj6   IPv4          8080    10.244.2.36,10.244.1.37   3m15s
```

Sans `--type`, `kubectl patch` fait un patch de fusion stratégique : le JSON ne contient
que le champ à changer.

**Ce qui alerte.** Changer les labels des Pods dans le Deployment : le sélecteur d'un
Deployment ne se modifie pas après création, et on casse plus qu'on ne répare.

**Relance.** « Distingue-moi une EndpointSlice vide d'une EndpointSlice pleine
d'adresses non prêtes. » Vide : sélecteur. Adresses présentes mais non prêtes : readiness.

Pour travailler ce point : [[dbg-service-muet]], [[svc-endpointslice]].

### 5. Panne 4 : la NetworkPolicy et le DNS (10 min)

```console
$ k exec client -- /agnhost connect --timeout=3s catalogue:80
DNS: lookup catalogue on 10.96.0.10:53: read udp 10.244.3.79:46507->10.96.0.10:53: i/o timeout
command terminated with exit code 1
$ k exec client -- /agnhost connect --timeout=3s 10.96.96.163:80
$ echo $?
0
```

> **Jury.** L'adresse marche, le nom non. Qu'en conclus-tu ?

**Une bonne réponse.** Le chemin vers le Service fonctionne : la ClusterIP répond. Seule
la résolution du nom échoue, en délai dépassé vers `10.96.0.10`, l'adresse du Service de
CoreDNS. Un délai dépassé plutôt qu'un refus ou un « nom inconnu », c'est le paquet qui
n'arrive pas : avant de soupçonner CoreDNS, qui sert tout le cluster, je regarde ce qui
filtre la sortie de mon namespace.

```console
$ k get networkpolicy
NAME             POD-SELECTOR   AGE
sortie-limitee   <none>         4m15s
$ k describe networkpolicy sortie-limitee
...
Spec:
  PodSelector:     <none> (Allowing the specific traffic to all pods in this namespace)
  Not affecting ingress traffic
  Allowing egress traffic:
    To Port: 8080/TCP
    To:
      PodSelector: app=catalogue
  Policy Types: Egress
```

La politique sélectionne tous les Pods du namespace et n'autorise en sortie que le TCP
8080 vers les Pods `catalogue`. La requête DNS vers CoreDNS est une sortie comme une
autre : elle est coupée. On remarque au passage que l'appel à la ClusterIP sur le port
80 passe alors que la politique n'autorise que le 8080 : sur ce laboratoire, avec kindnet,
la politique voit le Pod et le port réels, après la traduction faite par le Service. Ce
n'est pas une règle générale : la documentation dit que l'ordre entre cette réécriture
d'adresse et le filtrage n'est pas défini et peut changer selon le plugin réseau et
l'implémentation des Services. Une politique qui doit marcher partout vise donc les Pods
et leur port, pas l'adresse du Service.

**Ce qui alerte.** Redémarrer CoreDNS, ou supprimer la NetworkPolicy « pour voir » :
quelqu'un l'a posée pour une raison.

**Relance.** « Corrige sans tout ouvrir. »

> **Jury.** Écris la correction.

**Une bonne réponse.** J'ajoute une seconde politique qui autorise la sortie vers les
Pods CoreDNS de `kube-system`, en UDP et en TCP sur le port 53. Les NetworkPolicy
s'additionnent : je n'ai pas besoin de toucher à la première. J'enregistre ce fichier
sous `autoriser-dns.yaml` :

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: autoriser-dns
  namespace: demo-entretien-depannage
spec:
  podSelector: {}
  policyTypes: ["Egress"]
  egress:
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
```

Le `namespaceSelector` et le `podSelector` sont dans le même élément de la liste `to` :
ils se combinent, donc seuls les Pods `k8s-app: kube-dns` du namespace `kube-system`
sont visés.

```console
$ k apply -f autoriser-dns.yaml
networkpolicy.networking.k8s.io/autoriser-dns created
$ k exec client -- curl -s -m 3 http://catalogue/hostname
catalogue-75d75b7b46-w2xvj
```

L'application répond, avec le nom du Pod qui a servi la requête. Fin de l'exercice.

**Ce qui alerte.** Séparer `namespaceSelector` et `podSelector` en deux éléments de
liste : cela ouvre le port 53 vers tout `kube-system` et vers tous les Pods du namespace.

**Relance.** « Et si ce plugin réseau n'appliquait pas les NetworkPolicy ? » La
politique serait acceptée par l'API sans aucun effet : il faut savoir lequel tourne
avant de s'y fier, ou d'accuser une politique.

Pour travailler ce point : [[net-default-deny-dns]], [[net-networkpolicy-selecteurs]],
[[net-networkpolicy-limites]], [[dbg-dns-ne-resout-pas]].

### 6. Débriefing et incident vécu (7 min)

> **Jury.** Si c'était la production, qu'aurais-tu fait différemment ?

**Une bonne réponse.** Pas de bonne réponse unique : le jury veut entendre la différence
entre réparer un cluster de test et une production. J'aurais d'abord regardé l'impact et
décidé tout de suite s'il fallait revenir en arrière avec `rollout undo` plutôt que
corriger en direct. Ensuite, toutes mes corrections ont été faites avec `set image` et
`patch` : en production, elles doivent revenir dans la source, Git ou le chart, sinon le
prochain déploiement réintroduit les pannes. Enfin, je chercherais pourquoi ces erreurs
sont passées : un `helm template` ou un test de fumée en CI aurait attrapé le tag faux,
une revue le sélecteur.

**Ce qui alerte.** « Pareil, mais plus vite. »

**Relance.** « Parle-moi d'un incident réel où tu t'es trompé de piste. »

Pour travailler ce point : [[prod-incidents-garde-fous]], [[wl-rollback]].

> **Jury.** Un incident où tu t'es trompé de piste : comment l'as-tu compris ?

**Une bonne réponse.** Le jury écoute la même structure que dans tout récit d'incident :
le symptôme, la piste suivie et pourquoi elle semblait bonne, l'indice qui l'a démentie,
la cause, et ce qui a changé ensuite. Admettre la fausse piste est le cœur de la
question ; le piège DNS du début de cet exercice en est un bon exemple.

**Ce qui alerte.** Un candidat qui ne s'est jamais trompé.

**Relance.** Le jury conclut.

Pour travailler ce point : [[dbg-methode]].

### Ménage

```bash
kubectl delete namespace demo-entretien-depannage
```

Supprimer le namespace supprime tout ce qu'il contient, politiques comprises.

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Méthode | Supprime, redémarre, devine | get, puis describe ou logs selon l'état | Annonce ce que chaque commande doit trancher avant de la taper |
| Lecture des sorties | Survole les messages | Cite le mot qui compte : `not found`, `connection refused`, slice vide | Explique pourquoi le rollout est bloqué et les vieux Pods encore là |
| Corrections | Corrige le Pod ou supprime la politique | Corrige l'objet propriétaire, vérifie après chaque correction | Pense au retour des corrections dans la source |
| Réseau | « C'est le réseau » | Sépare nom, adresse et port | Sait que l'ordre entre traduction du Service et filtrage dépend du plugin, et vise les Pods plutôt que la ClusterIP |
| Communication | Silence au clavier | Pense à voix haute | Signale ses fausses pistes et les écarte avec une preuve |

## Ce que le jury retient

Le jury retient moins le temps total que la façon de passer d'une panne à la suivante.
Un candidat qui vérifie chaque correction voit tout de suite que la panne a changé de
forme et repart de l'état. Celui qui enchaîne les essais sans relire finit par toucher
CoreDNS ou supprimer la NetworkPolicy, et c'est ce geste-là, plus que la lenteur, qui
fait pencher la décision.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#selector — Deployments, section « Selector » : en `apps/v1`, `.spec.selector` est immuable après la création du Deployment.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-ipblock-selectors — Network Policies, paragraphe sur `ipBlock` : il n'est pas défini si la réécriture d'adresse source ou destination a lieu avant ou après le traitement de la NetworkPolicy, et le comportement peut différer selon le plugin réseau et l'implémentation des Services.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#prerequisites — Network Policies, section « Prerequisites » : une NetworkPolicy créée sans plugin réseau qui l'implémente n'a aucun effet.
