---
id: pod-definition
titre: "Qu'est-ce qu'un Pod, et pourquoi Kubernetes ne lance-t-il pas directement des conteneurs ?"
niveau: 1
tags: [pod, namespaces, pause]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'un Pod ajoute à un conteneur, au-delà de la formule
« la plus petite unité déployable ». La réponse qui l'inquiète est « un Pod, c'est un
conteneur », parce qu'elle n'explique ni l'adresse IP unique ni les conteneurs auxiliaires.

## Réponse en 30 secondes

Un Pod est la plus petite unité que Kubernetes sait placer et faire tourner : un ou
plusieurs conteneurs qui partagent le même namespace réseau, donc la même adresse IP et le
même `localhost`, et qui peuvent partager des volumes. Kubernetes ne manipule pas les
conteneurs un par un parce qu'il lui faut une unité qui se place sur un nœud en un bloc,
reçoit une seule adresse et disparaît d'un bloc. Ce contexte partagé est porté par un
conteneur caché, `pause`, créé en premier : il occupe le namespace réseau, et les
conteneurs applicatifs le rejoignent. Un conteneur peut donc redémarrer sans que le Pod
change d'adresse. En pratique un Pod contient le plus souvent un seul conteneur
applicatif, accompagné au besoin de conteneurs auxiliaires.

## Comprendre

Dans le laboratoire, le Pod `duo` contient deux conteneurs : `web`, un serveur HTTP qui
écoute sur le port 8080, et `voisin`, qui ne fait rien. Depuis `voisin`, la commande
`curl http://localhost:8080/hostname` obtient une réponse de `web`. Avec deux conteneurs
Docker ordinaires, cette requête échouerait, parce que chacun aurait son propre
`localhost`. Elle réussit ici parce que les deux conteneurs voient la même pile réseau.

Un conteneur Linux est un processus auquel le noyau donne une vue privée de certaines
ressources. Chaque vue privée s'appelle un namespace : le namespace réseau contient les
interfaces, les adresses et les ports ; le namespace PID contient l'arbre des processus ;
le namespace de montage contient les systèmes de fichiers visibles. Un conteneur isolé
possède un exemplaire de chacun. Un Pod choisit lesquels mettre en commun.

```diagram
type: blocks
caption: Les trois processus du Pod duo occupent le même namespace réseau. Chacun garde son système de fichiers et son arbre de processus.
nodes:
  - {id: net, label: namespace réseau du Pod, sub: "eth0 10.244.2.12, localhost, ports", at: [1, 1], w: 3, style: accent}
  - {id: pause, label: pause, sub: "créé en premier", at: [1, 2], style: muted}
  - {id: web, label: conteneur web, sub: "écoute sur 8080", at: [2, 2]}
  - {id: voisin, label: conteneur voisin, sub: "curl localhost:8080", at: [3, 2]}
groups:
  - {label: "Pod duo", from: [1, 1], to: [3, 2]}
edges:
  - pause -> net: l'occupe en permanence
  - web -> net: le rejoint
  - voisin -> net: le rejoint
```

Sur le nœud, le Pod `duo` compte trois processus et non deux. Le troisième exécute le
programme `/pause`, qui ne fait que dormir. Le container runtime le démarre avant tout le
reste, dans ce qu'on appelle le sandbox du Pod, c'est-à-dire l'enveloppe isolée qui
accueillera les conteneurs. Le runtime prépare le namespace réseau du Pod et y place ce
processus, puis chaque conteneur applicatif est lancé avec la consigne de rejoindre ce
namespace au lieu d'en créer un. La commande `lsns` du laboratoire le montre : le
namespace réseau, le namespace IPC des communications entre processus et le namespace
UTS du nom d'hôte comptent trois processus, alors que les namespaces de montage et de PID
n'en comptent qu'un.

Ce processus immobile explique une propriété que tu utilises tous les jours. Quand le
conteneur `web` plante et redémarre, `pause` ne bouge pas : le namespace réseau reste en
place, et le Pod garde son adresse `10.244.2.12`. Si l'adresse appartenait au conteneur
applicatif, chaque redémarrage la changerait, et tout ce qui pointe vers le Pod serait à
mettre à jour.

Le Pod répond aussi à un besoin d'organisation. Certains programmes vont par deux : un
serveur et l'agent qui recharge sa configuration, une application et le proxy qui chiffre
son trafic. Ils doivent atterrir sur le même nœud, démarrer et s'arrêter ensemble, et se
parler sans passer par le réseau du cluster. Le Pod est l'unité qui porte ces garanties :
le scheduler, le composant qui choisit le nœud de chaque Pod, place un Pod entier, le
réseau lui attribue une adresse, et les volumes déclarés dans le Pod, des dossiers de
stockage, se montent dans les conteneurs qui les demandent.

La règle de conception qui en découle est simple. Deux conteneurs vont dans le même Pod
s'ils n'ont aucun sens l'un sans l'autre. Deux réplicas, c'est-à-dire deux copies, de la même application, ou une
application et sa base de données, vont dans des Pods distincts, parce qu'ils se mettent
à l'échelle et tombent en panne séparément.

## Vérifie-le toi-même

Crée un Pod à deux conteneurs. Avant de lancer le `curl`, prédis ce que répondra
`localhost:8080` depuis un conteneur qui n'écoute sur aucun port.

```bash
kubectl create namespace demo-pod
kubectl apply -n demo-pod -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: duo
spec:
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
  - name: voisin
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-pod wait --for=condition=Ready pod/duo --timeout=60s
```

- `-n demo-pod` : le namespace Kubernetes de la démonstration, sans rapport avec les
  namespaces Linux dont parle cette question.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--http-port=8080` : le port d'écoute du serveur `netexec` de l'image agnhost.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.

```bash
kubectl -n demo-pod exec duo -c voisin -- curl -s http://localhost:8080/hostname
kubectl -n demo-pod exec duo -c voisin -- ip -4 -o addr show eth0
kubectl -n demo-pod exec duo -c web -- ip -4 -o addr show eth0
```

- `-c voisin` : choisit le conteneur du Pod dans lequel la commande s'exécute.
- `--` : ce qui suit est la commande à exécuter, plus une option de `kubectl`.
- `-s` : curl n'affiche pas sa barre de progression.
- `-4` : n'affiche que les adresses IPv4 ; `-o` : une interface par ligne.

```console
duo
2: eth0    inet 10.244.2.12/24 brd 10.244.2.255 scope global eth0\       valid_lft forever preferred_lft forever
2: eth0    inet 10.244.2.12/24 brd 10.244.2.255 scope global eth0\       valid_lft forever preferred_lft forever
```

Le serveur de `web` répond à `voisin` sur `localhost`, et les deux conteneurs ont la même
interface avec la même adresse. L'arbre des processus, lui, n'est pas partagé.

```bash
kubectl -n demo-pod exec duo -c voisin -- ps
```

```console
PID   USER     TIME  COMMAND
    1 root      0:00 /agnhost pause
   43 root      0:00 ps
```

`voisin` ne voit pas le processus de `web`. Passe maintenant sur le nœud. La colonne
`NODE` de `kubectl -n demo-pod get pod duo -o wide` donne le nom du nœud, ici
`kubebank-worker`. L'outil `crictl` interroge le container runtime du nœud.

```bash
docker exec kubebank-worker crictl pods --name duo
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud, qui est un conteneur
  Docker dans ce laboratoire.
- `--name duo` : ne liste que les sandboxes dont le nom contient `duo`.

```console
POD ID              CREATED             STATE               NAME                NAMESPACE           ATTEMPT             RUNTIME
8d84246ce302f       5 seconds ago       Ready               duo                 demo-pod            0                   (default)
```

Demande le PID du processus `pause` de ce sandbox, puis les namespaces qu'il occupe.
Remplace l'identifiant et le PID par les tiens.

```bash
docker exec kubebank-worker crictl inspectp -o go-template --template '{{.info.pid}}' 8d84246ce302f
docker exec kubebank-worker lsns -p 3659
```

- `inspectp` : décrit un sandbox de Pod.
- `-o go-template` avec `--template '{{.info.pid}}'` : n'affiche qu'un champ de la
  description, le PID du processus du sandbox.
- `-p 3659` : liste les namespaces dans lesquels se trouve le processus 3659.

```console
3659
        NS TYPE   NPROCS   PID USER  COMMAND
4026531837 user       21     1 root  /sbin/init
4026533709 cgroup     16     1 root  /sbin/init
4026533767 time       21     1 root  /sbin/init
4026534207 net         3  3659 65535 /pause
4026534265 mnt         1  3659 65535 /pause
4026534266 uts         3  3659 65535 /pause
4026534267 ipc         3  3659 65535 /pause
4026534268 pid         1  3659 65535 /pause
```

La colonne `NPROCS` donne la réponse : trois processus dans les namespaces `net`, `uts`
et `ipc`, un seul dans `mnt` et `pid`. Tue enfin le serveur de `web` et regarde ce que
devient l'adresse du Pod.

```bash
kubectl -n demo-pod exec duo -c web -- kill 1
kubectl -n demo-pod get pod duo -o wide
```

- `kill 1` : envoie le signal SIGTERM au processus numéro 1 du conteneur, le serveur.
- `-o wide` : ajoute les colonnes de l'adresse IP et du nœud.

```console
NAME   READY   STATUS    RESTARTS     AGE   IP            NODE              NOMINATED NODE   READINESS GATES
duo    2/2     Running   1 (4s ago)   25s   10.244.2.12   kubebank-worker   <none>           <none>
```

Le conteneur a redémarré une fois, et l'adresse est restée `10.244.2.12`.

```bash
kubectl delete namespace demo-pod
```

## Idée reçue

« Les conteneurs d'un Pod partagent tout. » Ils partagent par défaut le réseau, l'IPC et
le nom d'hôte, rien d'autre. Chaque conteneur garde son système de fichiers, issu de son
image, et son arbre de processus : `voisin` ne voit ni les fichiers ni les processus de
`web`. Le partage de fichiers demande un volume monté dans les deux conteneurs, et le
partage des processus demande le champ `shareProcessNamespace`.

## Relances probables

- **Que se passe-t-il si deux conteneurs du Pod écoutent sur le même port ?** Le second
  échoue au démarrage avec une erreur « address already in use », puisqu'ils partagent
  l'espace des ports. Les conteneurs d'un Pod doivent donc se répartir les ports.
- **Un Pod peut-il être déplacé vers un autre nœud ?** Non. Un Pod est placé une seule
  fois ; quand son nœud disparaît, un contrôleur crée un Pod de remplacement, avec un
  autre identifiant et le plus souvent une autre adresse. Vider un nœud pour maintenance
  repose sur ce remplacement, comme le montre [[sched-cordon-drain]].
- **Comment faire partager des fichiers ou des processus ?** Avec un volume `emptyDir` et
  le champ `shareProcessNamespace`. Voir [[pod-partage]].
- **Que fait exactement le runtime pour monter ce sandbox ?** Il crée les namespaces
  partagés autour du processus `pause`, fait configurer l'interface réseau par le plugin
  réseau du cluster, puis lance chaque conteneur dans ce contexte. Le trajet complet,
  champ par champ, est dans [[pod-podspec-linux]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/#what-is-a-pod — Pods, section « What is a Pod? » : le contexte partagé d'un Pod est un ensemble de namespaces Linux et de cgroups ; le modèle à un conteneur par Pod est le plus courant.
- #link https://kubernetes.io/docs/concepts/workloads/pods/#pod-networking — Pods, section « Pod networking » : les conteneurs d'un Pod partagent le namespace réseau, l'adresse IP et les ports, et se joignent par `localhost`.
- #link https://kubernetes.io/docs/concepts/windows/intro/#pause-container — Windows containers in Kubernetes, section « Pause container » : sous Linux, les namespaces d'un Pod ont besoin d'un processus pour continuer d'exister, et le conteneur pause permet aux autres de redémarrer sans perdre la configuration réseau.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-lifetime — Pod Lifecycle, section « Pod lifetime » : un Pod n'est placé qu'une fois et n'est jamais déplacé, il est remplacé par un nouveau Pod d'identifiant différent.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/ — Share Process Namespace between Containers in a Pod : le partage du namespace PID s'active par le champ `shareProcessNamespace` du `spec` du Pod.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/#PodSpec — Pod (référence de l'API), type « PodSpec » : le champ `shareProcessNamespace` vaut `false` par défaut.
