---
id: arch-panne-control-plane
titre: "Le control plane tombe en panne : que deviennent les applications qui tournent ?"
niveau: 3
tags: [architecture, control-plane, disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu as compris la séparation entre décider et exécuter. La mauvaise
réponse est « tout s'arrête ». La bonne distingue ce qui continue, ce qui se fige, et ce
qui finira par casser si la panne dure.

## Réponse en 30 secondes

Les applications continuent de tourner et de servir du trafic. Les conteneurs sont
supervisés par le kubelet de chaque nœud, et les règles réseau des Services sont déjà
programmées dans le noyau des nœuds : ni l'un ni l'autre n'a besoin de l'API server pour
fonctionner à l'instant présent. En revanche le cluster est figé. Plus de `kubectl`, plus
de déploiement, plus de mise à l'échelle, et surtout plus de réparation : un Pod supprimé
ou un nœud perdu n'est pas remplacé, et un Service continue d'envoyer du trafic vers un Pod
mort. Le kubelet redémarre encore un conteneur qui plante sur son nœud, mais rien ne
replace un Pod ailleurs.

## Comprendre

Dans le laboratoire, un Pod `web`, le groupe de conteneurs qui fait tourner l'application,
tourne sur le nœud `kubebank-worker`. Devant lui se trouve un Service, une adresse virtuelle
stable, ici `10.96.239.11`, qui renvoie le trafic vers les Pods de l'application. Si tu figes le nœud du control plane, donc l'API server, etcd, le
scheduler et le controller manager d'un coup, une requête envoyée à cette adresse depuis un
autre nœud reçoit toujours sa réponse. Elle la reçoit parce que rien, sur son trajet, ne
passe par le control plane.

Le trafic emprunte ce qu'on appelle le data plane, le plan de données. Sur chaque nœud,
`kube-proxy` a traduit le Service en règles dans le noyau Linux au moment où le Service a
été créé. Ces règles restent en place. De même, le conteneur tourne sous la surveillance
du kubelet et du container runtime de son nœud, qui sont des processus locaux. Le control
plane a servi à mettre tout cela en place, puis il n'est plus sur le chemin.

| Pendant la panne | Ce qui se passe | Pourquoi |
|---|---|---|
| Trafic vers les Pods existants | continue | les règles des Services sont déjà dans le noyau des nœuds |
| Conteneur qui plante | redémarré sur place | le kubelet applique la politique de redémarrage du Pod, `restartPolicy`, sans l'API server |
| `kubectl`, CI, opérateurs | échouent | toute lecture ou écriture passe par l'API server |
| Pod supprimé ou nœud perdu | pas remplacé | les contrôleurs et le scheduler sont arrêtés |
| Pod qui devient non prêt | reçoit encore du trafic | la liste des adresses d'un Service n'est plus mise à jour |
| Autoscaling, CronJobs, renouvellement de certificats | à l'arrêt | ce sont des boucles du control plane |

Le tableau montre que le risque grandit avec la durée. Dans la première minute, presque
rien ne se voit. Ensuite, chaque événement qui demande une décision reste sans réponse :
un nœud qui meurt emporte ses Pods et personne ne les recrée, un Pod qui échoue à sa sonde
de disponibilité reste dans la rotation du Service. Le cluster ne tombe pas, il cesse de se
réparer.

Il faut distinguer deux pannes que la question mélange volontiers. Si l'API server, le
scheduler ou le controller manager s'arrêtent, tu perds de la disponibilité de pilotage,
et tout reprend à leur redémarrage puisqu'ils ne gardent aucun état. Si etcd perd ses
données, tu perds la description du cluster elle-même. C'est pour cette raison qu'un
control plane de production comporte trois nœuds ou plus, et que la sauvegarde d'etcd est
la seule qui contienne l'état du cluster.

Au retour, les composants relisent l'état dans l'API et reprennent là où le cluster en
est. Le kubelet rapporte ce qui s'est passé pendant son isolement : dans l'expérience
ci-dessous, le compteur de redémarrages du Pod passe à 1 dès que l'API server répond.

## Vérifie-le toi-même

L'expérience fige le conteneur Docker qui tient lieu de nœud du control plane, puis le
relance. Fais-la seulement sur ton cluster de laboratoire, où tu es seul, jamais sur un
cluster partagé : pendant la pause, personne ne peut plus rien y déployer. Crée d'abord
un Deployment `web` d'un seul Pod, l'objet qui fait tourner l'application, dans un
namespace à part que tu supprimeras à la fin.

```bash
kubectl create namespace demo-arch
kubectl -n demo-arch create deployment web --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch rollout status deployment/web
```

- `-n demo-arch` : travaille dans le namespace `demo-arch`.
- `--replicas=1` : un seul Pod, pour savoir sur quel nœud il tourne.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `rollout status` : attend que le Pod soit prêt avant de rendre la main.

Relève le nœud du Pod, puis crée le Service et note son adresse.

```bash
kubectl -n demo-arch get pods -o 'custom-columns=POD:.metadata.name,OWNER:.metadata.ownerReferences[0].kind,NODE:.spec.nodeName'
kubectl -n demo-arch expose deployment web --port=80 --target-port=8080
kubectl -n demo-arch get service web -o jsonpath='{.spec.clusterIP}{"\n"}'
```

- `-o 'custom-columns=...'` : affiche le nom du Pod, le type de son propriétaire et le
  nœud qui l'exécute ; les apostrophes protègent les crochets du shell.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du conteneur visé.
- `-o jsonpath='{.spec.clusterIP}{"\n"}'` : n'affiche que l'adresse du Service, suivie
  d'un retour à la ligne.

```console
POD                    OWNER        NODE
web-65fdcb68bd-pmkr9   ReplicaSet   kubebank-worker
service/web exposed
10.96.239.11
```

Fige maintenant le control plane, puis tente une commande `kubectl`. Remplace l'adresse
par celle que tu as obtenue. Dans notre relevé le Pod tourne sur `kubebank-worker`, et la
requête part donc d'un autre nœud, `kubebank-worker2`. Si ta colonne `NODE` donne un
autre nœud, échange les deux noms dans les
commandes qui suivent.

```bash
docker pause kubebank-control-plane
kubectl get nodes --request-timeout=5s
docker exec kubebank-worker2 curl -s --max-time 3 http://10.96.239.11/hostname
```

- `docker pause` : suspend tous les processus du conteneur, ici le nœud entier du control plane.
- `--request-timeout=5s` : fait abandonner `kubectl` après cinq secondes plutôt que d'attendre.
- `docker exec kubebank-worker2` : exécute la commande depuis un autre nœud du cluster.
- `-s` : curl n'affiche pas sa barre de progression ; `--max-time 3` : il abandonne après
  trois secondes.

```console
kubebank-control-plane
Unable to connect to the server: context deadline exceeded
web-65fdcb68bd-pmkr9
```

`kubectl` échoue, et le Pod répond toujours à travers son Service. Le texte de l'erreur
varie d'un essai à l'autre, par exemple `request canceled while waiting for connection`,
mais il signale toujours un délai dépassé. Tue à présent le processus du conteneur, comme
le ferait un plantage, et regarde ce que fait le kubelet seul.

```bash
docker exec kubebank-worker pkill -f 'agnhost netexec'
docker exec kubebank-worker crictl ps --name agnhost
```

- `pkill -f` : tue les processus dont la ligne de commande complète contient le motif.
- `crictl ps --name agnhost` : interroge directement le container runtime du nœud et
  liste les conteneurs dont le nom contient `agnhost`. Si la liste est vide, relance la
  commande : le kubelet met une ou deux secondes à recréer le conteneur.

```console
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID              POD                    NAMESPACE
0839a50cf3851       b3167efc68942       5 seconds ago       Running             agnhost             1                   77e78dea17657       web-65fdcb68bd-pmkr9   demo-arch
```

La colonne `ATTEMPT` vaut 1 : le kubelet a relancé le conteneur sans aucun control plane.
Relance le nœud figé et constate que l'API apprend l'incident après coup.

```bash
docker unpause kubebank-control-plane
kubectl -n demo-arch get pods
```

- `docker unpause` : reprend l'exécution des processus du conteneur.

```console
NAME                   READY   STATUS    RESTARTS      AGE
web-65fdcb68bd-pmkr9   1/1     Running   1 (14s ago)   44s
```

Le compteur `RESTARTS` vaut 1 : le kubelet a rapporté le redémarrage dès que l'API server
a répondu. Supprime le namespace.

```bash
kubectl delete namespace demo-arch
```

## Idée reçue

« Sans control plane, les Pods sont évincés au bout de cinq minutes. » C'est l'inverse.
Les cinq minutes concernent un nœud devenu injoignable. Le contrôleur de nœuds, qui fait
partie du control plane, pose sur ce nœud un taint `unreachable`, une marque qui repousse
les Pods sauf ceux qui déclarent la tolérer, après 50 secondes sans
nouvelles, et chaque Pod porte par défaut une tolérance de 300 secondes envers ce taint :
c'est à son expiration que le Pod est évincé. Quand c'est le control plane qui est
arrêté, plus personne ne peut évincer quoi que ce soit : les Pods restent où ils sont.

## Relances probables

- **La résolution DNS interne continue-t-elle ?** Tant que les Pods CoreDNS tournent, oui,
  à partir de ce qu'ils ont en mémoire. Dans notre laboratoire ils sont placés sur le nœud
  du control plane, donc figer ce nœud coupe aussi le DNS : en production on les répartit
  sur plusieurs nœuds.
- **Combien de nœuds de control plane faut-il ?** Un nombre impair, trois le plus souvent.
  etcd exige une majorité de membres pour accepter une écriture : trois membres tolèrent
  la perte d'un seul, cinq en tolèrent deux. Le choix entre etcd empilé et externe est
  traité dans [[ops-ha-control-plane]].
- **Que fait un kubelet qui redémarre pendant la panne ?** Il ne peut plus lire la liste de
  ses Pods dans l'API. Sur le laboratoire, les conteneurs déjà lancés continuent de tourner
  et de servir, mais le kubelet ne les supervise plus : un conteneur qui plante à ce
  moment-là reste arrêté jusqu'au retour de l'API server. Seuls les Pods statiques, décrits
  dans des fichiers locaux, restent gérés.

## Ce qui distingue une réponse senior

Une réponse senior chiffre le risque au lieu de le décrire. Elle rappelle que la panne
d'un control plane managé se traduit d'abord par des pipelines de déploiement bloqués et
un autoscaling muet, donc par une incapacité à absorber un pic de charge. Elle sépare la
perte définitive de la majorité des membres d'etcd, qui exige une restauration, de la perte
d'un API server derrière un load balancer, qui est invisible. Elle cite enfin ce qui
dépend en silence de l'API server au fil de l'eau : les webhooks d'admission, les
opérateurs, le renouvellement des jetons de comptes de service projetés dans les Pods.

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/self-healing/ — Kubernetes Self-Healing : le kubelet redémarre les conteneurs qui échouent, les contrôleurs de workloads remplacent les Pods.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy — Pod Lifecycle, section « Container restarts » : la politique de redémarrage appliquée par le kubelet.
- #link https://kubernetes.io/docs/concepts/architecture/nodes/#node-controller — Nodes, section « Node controller » : le contrôleur de nœuds attend cinq minutes par défaut avant de demander l'éviction des Pods d'un nœud injoignable.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : Kubernetes ajoute à chaque Pod une tolérance de 300 secondes envers les taints `not-ready` et `unreachable`, d'où les cinq minutes avant l'éviction.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-monitor-grace-period` vaut 50 s par défaut, le délai sans nouvelles avant que le nœud soit marqué injoignable.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies : kube-proxy programme sur chaque nœud les règles qui réalisent les Services.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/ha-topology/ — Options for Highly Available Topology : les topologies de control plane à plusieurs nœuds, avec etcd empilé ou externe.
- #link https://etcd.io/docs/v3.7/faq/#what-is-failure-tolerance — etcd FAQ, « What is failure tolerance? » : le nombre impair de membres recommandé et le tableau de la tolérance aux pannes, une pour trois membres, deux pour cinq.
- #link https://kubernetes.io/docs/concepts/workloads/pods/static-pods/ — Static Pods : les Pods gérés directement par le kubelet d'un nœud, sans que l'API server les observe ; kubeadm s'en sert pour lancer `kube-apiserver`, `kube-controller-manager`, `kube-scheduler` et etcd.
