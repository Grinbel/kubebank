---
id: arch-reconciliation
titre: "Qu'est-ce qu'une boucle de réconciliation, et que veut dire « level-triggered » ?"
niveau: 2
tags: [controleurs, reconciliation, declaratif]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends pourquoi Kubernetes se répare seul, y compris après
une panne de ses propres composants. La première moitié de la question se récite, la
seconde demande d'avoir compris qu'un contrôleur raisonne sur un état et non sur un
historique. La réponse qui l'inquiète est « le contrôleur réagit aux événements ».

## Réponse en 30 secondes

Une boucle de réconciliation est le programme d'un contrôleur. Il lit l'état voulu, inscrit
dans le `spec` d'un objet, il observe l'état réel, il compare, il agit pour réduire
l'écart, et il recommence sans fin. Le contrôleur de ReplicaSets, par exemple, compte les
Pods et en crée ou en supprime jusqu'au nombre demandé. Level-triggered veut dire qu'il
décide d'après l'état présent, pas d'après les événements qui y ont mené. Un système
edge-triggered réagirait à « un Pod vient d'être supprimé », et manquerait la réparation
s'il manquait cet événement. Un contrôleur Kubernetes constate « il en faut trois, j'en
vois un », donc il répare aussi ce qui s'est passé pendant qu'il était arrêté.

## Comprendre

Sur un cluster d'essai, un Deployment `web` demande trois Pods, trois copies d'un même
groupe de conteneurs. Le Deployment confie ce nombre à un ReplicaSet, l'objet qui
maintient un nombre fixe de Pods identiques. Tu arrêtes le programme
qui héberge les contrôleurs, `kube-controller-manager`, puis tu supprimes deux Pods. Rien
ne se passe : il reste un Pod, aussi longtemps que tu attends. Tu relances le programme, et
les deux Pods manquants sont créés dans la minute. Le contrôleur n'a pourtant vu aucune
des deux suppressions, puisqu'il ne tournait pas quand elles ont eu lieu.

```diagram
type: sequence
caption: Le contrôleur n'a pas besoin d'avoir vu les suppressions. À son retour il relit l'état présent, compare au nombre voulu et corrige l'écart.
actors: [toi, kube-apiserver, controller-manager]
steps:
  - "== controller-manager arrêté =="
  - "toi -> kube-apiserver: DELETE Pod, deux fois"
  - "note kube-apiserver: voulu : 3 Pods, existant : 1"
  - "== controller-manager relancé =="
  - "controller-manager -> kube-apiserver: lit les ReplicaSets et les Pods"
  - "kube-apiserver --> controller-manager: voulu 3, existant 1"
  - "controller-manager => kube-apiserver: crée 2 Pods"
  - "note controller-manager: puis observe à nouveau, sans fin"
```

Un contrôleur est un programme qui surveille un type d'objet et rapproche l'état réel de
l'état voulu. L'état voulu est écrit dans le champ `spec` de l'objet, et le contrôleur
publie ce qu'il observe dans le champ `status`. La documentation le compare à un thermostat : tu règles une température, il
mesure celle de la pièce et allume ou coupe le chauffage. Le projet Kubernetes en donne
l'implémentation la plus simple, une boucle de trois lignes : lire l'état voulu, lire
l'état réel, appliquer les changements. Chaque passage dans cette boucle s'appelle une
réconciliation.

Les mots **level-triggered** et edge-triggered décrivent ce qui déclenche l'action. Un
front, edge en anglais, est une transition : « le nombre de Pods vient de passer de trois à
deux ». Un niveau, level, est un état : « le nombre de Pods vaut un ». Un système
déclenché par les fronts doit voir chaque transition, dans l'ordre, sans en perdre une
seule. Un système déclenché par le niveau n'a besoin que de l'état présent.

| | Edge-triggered | Level-triggered |
|---|---|---|
| Ce qui déclenche l'action | un événement, « un Pod a été supprimé » | un écart constaté, « voulu 3, existant 1 » |
| Si un événement est manqué | l'action est perdue | l'écart se voit à l'observation suivante |
| Après un redémarrage | il faudrait rejouer l'historique | il suffit de relire l'état présent |

Kubernetes a fait le second choix parce qu'un contrôleur peut être arrêté pendant une
durée quelconque, et qu'une connexion peut tomber au mauvais moment. Les conventions de
l'API le disent avec un exemple : si une valeur passe de 2 à 5 puis redescend à 3, le
système n'a pas à passer par 5, il va droit vers la dernière valeur demandée. Les
événements de l'API existent et les contrôleurs s'en servent, mais seulement comme un
réveil : ils indiquent quel objet revoir, et la décision se prend en relisant l'état
complet de cet objet.

Cette conception impose une règle à qui écrit un contrôleur : une réconciliation doit
pouvoir être rejouée sans dommage. Le même objet repasse dans la boucle après une erreur,
après un redémarrage, ou lors d'une resynchronisation périodique. Le contrôleur ne dit donc
jamais « crée un Pod », il dit « assure-toi qu'il y en a trois », et ne fait rien quand
c'est déjà le cas.

L'expérience montre enfin où vit l'état observé. Pendant que le contrôleur est arrêté,
`kubectl get replicaset` continue d'afficher trois Pods courants alors qu'il n'en reste
qu'un. Le champ `status` est écrit par le contrôleur : sans lui, plus personne ne le met à
jour, et il garde la dernière observation.

## Vérifie-le toi-même

L'expérience arrête un composant du control plane. Pour ne rien risquer sur ton
laboratoire, crée un cluster jetable d'un seul nœud, avec son propre fichier kubeconfig, le fichier
qui dit à `kubectl` quel cluster joindre et avec quels identifiants.

```bash
kind create cluster --name kb-arch --image kindest/node:v1.37.0 --kubeconfig kb-arch.kubeconfig
```

- `--name kb-arch` : le nom du cluster ; son unique nœud s'appelle `kb-arch-control-plane`.
- `--image kindest/node:v1.37.0` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig kb-arch.kubeconfig` : écrit les accès dans ce fichier plutôt que dans ton
  kubeconfig habituel.

Crée le Deployment, puis supprime un Pod pendant que tout fonctionne.

```bash
kubectl --kubeconfig kb-arch.kubeconfig create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl --kubeconfig kb-arch.kubeconfig rollout status deployment/web
kubectl --kubeconfig kb-arch.kubeconfig delete "$(kubectl --kubeconfig kb-arch.kubeconfig get pods -o name | head -n 1)"
kubectl --kubeconfig kb-arch.kubeconfig get pods
```

- `--kubeconfig kb-arch.kubeconfig` : vise le cluster jetable et non ton laboratoire.
- `--replicas=3` : l'état voulu, trois Pods.
- `--image=...` : l'image de test du projet Kubernetes ; `netexec` y lance un serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `rollout status` : attend que les trois Pods soient prêts avant de rendre la main.
- `-o name` : affiche seulement `pod/<nom>` ; `head -n 1` garde la première ligne, donc un
  seul Pod est supprimé.

```console
pod "web-65fdcb68bd-htbql" deleted from default namespace
NAME                   READY   STATUS    RESTARTS   AGE
web-65fdcb68bd-2d64z   1/1     Running   0          2s
web-65fdcb68bd-krxsl   1/1     Running   0          18s
web-65fdcb68bd-vkwp6   1/1     Running   0          18s
```

Le remplaçant `2d64z` existe déjà quand la commande suivante s'exécute. Arrête maintenant
les contrôleurs. Sur un cluster kind, `kube-controller-manager` est un Pod statique : le
kubelet le lance parce que son manifeste se trouve dans un dossier du nœud, et l'arrête
quand le fichier en sort.

```bash
docker exec kb-arch-control-plane mv /etc/kubernetes/manifests/kube-controller-manager.yaml /root/
sleep 10
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get pods -l component=kube-controller-manager
```

- `docker exec kb-arch-control-plane` : exécute la commande dans le nœud, qui est un
  conteneur Docker.
- `-n kube-system` : le namespace des composants du cluster.
- `-l component=kube-controller-manager` : ne liste que le Pod qui porte ce label.

```console
No resources found in kube-system namespace.
```

Supprime ensuite deux Pods, attends trente secondes, et prédis ce que vont afficher les
deux tableaux.

```bash
kubectl --kubeconfig kb-arch.kubeconfig delete $(kubectl --kubeconfig kb-arch.kubeconfig get pods -o name | head -n 2)
sleep 30
kubectl --kubeconfig kb-arch.kubeconfig get replicaset,pods
```

- `-n 2` : `head` garde deux lignes, donc deux Pods sont supprimés.

```console
pod "web-65fdcb68bd-2d64z" deleted from default namespace
pod "web-65fdcb68bd-krxsl" deleted from default namespace
NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-65fdcb68bd   3         3         3       59s

NAME                       READY   STATUS    RESTARTS   AGE
pod/web-65fdcb68bd-vkwp6   1/1     Running   0          59s
```

Il reste un Pod, et personne n'en crée d'autre. La colonne `CURRENT` du ReplicaSet affirme
encore 3 : c'est la dernière observation du contrôleur avant son arrêt. Remets le manifeste
en place et laisse une minute au kubelet pour relancer le programme.

```bash
docker exec kb-arch-control-plane mv /root/kube-controller-manager.yaml /etc/kubernetes/manifests/
sleep 60
kubectl --kubeconfig kb-arch.kubeconfig get replicaset,pods
```

```console
NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-65fdcb68bd   3         3         3       119s

NAME                       READY   STATUS    RESTARTS   AGE
pod/web-65fdcb68bd-mvghc   1/1     Running   0          40s
pod/web-65fdcb68bd-tplcp   1/1     Running   0          40s
pod/web-65fdcb68bd-vkwp6   1/1     Running   0          119s
```

Les deux Pods manquants sont revenus. Lis les événements du contrôleur de ReplicaSets pour
voir à quel moment il a agi.

```bash
kubectl --kubeconfig kb-arch.kubeconfig get events --field-selector reportingComponent=replicaset-controller \
  --sort-by=.metadata.resourceVersion -o custom-columns=HEURE:.lastTimestamp,MESSAGE:.message
```

- `--field-selector reportingComponent=replicaset-controller` : ne garde que les événements
  émis par ce contrôleur.
- `--sort-by=.metadata.resourceVersion` : trie dans l'ordre d'enregistrement dans l'API.
- `-o custom-columns=...` : n'affiche que l'heure et le message de chaque événement.

```console
HEURE                  MESSAGE
2026-11-27T21:54:06Z   Created pod: web-65fdcb68bd-htbql
2026-11-27T21:54:06Z   Created pod: web-65fdcb68bd-krxsl
2026-11-27T21:54:06Z   Created pod: web-65fdcb68bd-vkwp6
2026-11-27T21:54:22Z   Created pod: web-65fdcb68bd-2d64z
2026-11-27T21:55:25Z   Created pod: web-65fdcb68bd-mvghc
2026-11-27T21:55:25Z   Created pod: web-65fdcb68bd-tplcp
```

Les quatre premières lignes sont les trois Pods d'origine et le premier remplaçant. Suit
un silence d'une minute, qui correspond à peu près à la durée de l'arrêt, puis deux
créations à la même seconde. Le contrôleur n'a pas rejoué deux suppressions, il a constaté un écart de deux et
l'a comblé. Supprime le cluster jetable.

```bash
kind delete cluster --name kb-arch
rm kb-arch.kubeconfig
```

## Idée reçue

« Un contrôleur réagit aux événements, donc un événement perdu est une action perdue. »
L'expérience montre le contraire : deux suppressions ont eu lieu sans témoin, et elles ont
été réparées. Les règles d'écriture des contrôleurs du projet le formulent ainsi : si un
objet apparaît avec une valeur à vrai, tu ne peux pas compter sur le fait de l'avoir vu
passer de faux à vrai, seulement sur le fait de l'observer à vrai maintenant.

## Relances probables

- **Le contrôleur interroge-t-il l'API en boucle pour connaître l'état ?** Non. Il liste
  les objets une fois, puis garde une connexion ouverte par laquelle l'API server lui
  pousse les changements, et il travaille sur une copie locale. Le projet décrit ces
  mécanismes comme de simples optimisations de la boucle. Voir [[arch-watch]].
- **Pourquoi une réconciliation doit-elle être idempotente ?** Parce que le même objet
  repasse dans la boucle après une erreur, un redémarrage ou une resynchronisation
  périodique. Une réconciliation qui créerait un Pod à chaque passage, au lieu de viser un
  nombre, en créerait sans fin. Ce qui protège un contrôleur écrit à la main contre ces
  passages répétés est détaillé dans [[ext-controleur-garanties]].
- **Comment savoir si le contrôleur a traité ta dernière modification ?** Certains objets
  exposent `status.observedGeneration`, la génération du `spec` que le contrôleur a prise
  en compte. Tant qu'elle est inférieure à `metadata.generation`, le `status` décrit une
  demande plus ancienne. Voir [[arch-concurrence-optimiste]].
- **Qui lance toutes ces boucles ?** Les contrôleurs fournis avec Kubernetes tournent dans
  un seul processus, `kube-controller-manager`, présenté dans [[arch-composants]]. Un
  opérateur est un contrôleur de plus, écrit par quelqu'un d'autre et déployé comme un Pod.

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/controller/ — Controllers : la boucle de contrôle, l'analogie du thermostat, l'état voulu et l'état courant, et les contrôleurs intégrés à kube-controller-manager.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-api-machinery/controllers.md — Writing Controllers, guide du projet Kubernetes : la boucle en trois lignes, « Watches, etc, are all merely optimizations of this logic », la règle « Level driven, not edge driven », la resynchronisation périodique et `observedGeneration`.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#spec-and-status — API Conventions, section « Spec and Status » : le comportement du système est « level-based rather than edge-based », avec l'exemple de la valeur qui passe de 2 à 5 puis à 3.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/#object-spec-and-status — Objects In Kubernetes, section « Object spec and status » : le `spec` porte l'état voulu, le `status` l'état courant écrit par le système.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/ — Create static Pods : le kubelet surveille un dossier de manifestes, lance les Pods qui y sont décrits et les arrête quand le fichier disparaît.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/field-selectors/#list-of-supported-fields — Field Selectors, section « List of supported fields » : `reportingComponent` fait partie des champs filtrables d'un Event.
