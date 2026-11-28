---
id: pod-static
titre: "Qu'est-ce qu'un static Pod, et à quoi sert son mirror Pod ?"
niveau: 4
tags: [pod, kubelet, static-pod, control-plane]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais comment un cluster démarre son propre control plane, et qui
pilote réellement les Pods `kube-apiserver` et `etcd`. La réponse qui l'inquiète est
« je redémarre l'API server avec `kubectl delete pod` » : la commande réussit et ne
redémarre rien.

## Réponse en 30 secondes

Un static Pod est un Pod que le kubelet d'un nœud lance à partir d'un fichier local, sans
passer par l'API server ni par le scheduler. Le kubelet surveille un dossier, par défaut
`/etc/kubernetes/manifests` avec kubeadm, l'outil d'installation officiel : un manifeste qui y apparaît est lancé, un
manifeste qui disparaît est arrêté. C'est ainsi que tournent l'API server, etcd, le
scheduler et le controller manager, puisqu'ils doivent démarrer avant que l'API existe.
Pour que ces Pods soient visibles, le kubelet crée dans l'API un mirror Pod, une copie
en lecture seule dont le nom finit par celui du nœud. Supprimer ou modifier ce miroir ne
change rien au Pod réel : la source de vérité est le fichier.

## Comprendre

Sur le cluster jetable de la démonstration, le dossier `/etc/kubernetes/manifests` du
nœud contient quatre fichiers : `etcd.yaml`, `kube-apiserver.yaml`,
`kube-controller-manager.yaml` et `kube-scheduler.yaml`. Dans l'API, les quatre Pods
correspondants ont un propriétaire de type `Node`, là où CoreDNS appartient à un
ReplicaSet, l'objet qui maintient un nombre fixe de copies d'un Pod, et kube-proxy à un
DaemonSet, l'objet qui place une copie d'un Pod sur chaque nœud. Personne n'a créé ces quatre Pods par l'API :
c'est le kubelet du nœud qui les a lancés en lisant les fichiers, puis qui les a déclarés.

```diagram
type: blocks
caption: Le fichier commande, le kubelet exécute, et l'API ne reçoit qu'un reflet. kubectl agit sur le reflet, jamais sur le conteneur.
nodes:
  - {id: kubectl, label: kubectl, sub: "get, delete", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "mirror Pod static-web-kb-pod-control-plane", at: [2, 1], w: 2}
  - {id: file, label: static-web.yaml, sub: "/etc/kubernetes/manifests", at: [1, 2], style: store}
  - {id: kubelet, label: kubelet, sub: "surveille le dossier", at: [2, 2], style: accent}
  - {id: cri, label: conteneur web, sub: "tourne sans l'API", at: [3, 2]}
groups:
  - {label: "nœud", from: [1, 2], to: [3, 2]}
edges:
  - kubectl -> api: voit le miroir
  - file -> kubelet: lit
  - kubelet -> cri: lance, relance
  - kubelet --> api: crée le miroir
```

Un Pod ordinaire suit le chemin décrit dans [[arch-apply-au-conteneur]] : il est
enregistré dans l'API, placé par le scheduler, puis découvert par le kubelet. Ce chemin
suppose un API server en marche. Or l'API server est lui-même un conteneur qu'il faut
bien que quelqu'un lance. Le static Pod résout ce cercle : le kubelet, l'agent qui fait tourner les Pods sur le
nœud et qui est démarré par systemd, lit le champ `staticPodPath` de sa configuration, parcourt le dossier et lance
chaque manifeste qu'il y trouve. Il n'a besoin pour cela que du container runtime.

Le kubelet reste le seul responsable de ces Pods. Il relance leurs conteneurs s'ils
plantent, il relit le dossier périodiquement, toutes les vingt secondes par défaut
d'après le champ `fileCheckFrequency` de sa configuration, et il réagit aux changements :
un fichier ajouté démarre un Pod, un fichier supprimé l'arrête, un fichier modifié le
remplace. Mettre à jour un composant du control plane revient donc à modifier son
fichier.

Le **mirror Pod** existe pour l'observation. Sans lui, `kubectl get pods` ignorerait les
Pods les plus importants du cluster. Dès que l'API server répond, le kubelet y crée un
objet Pod qui reflète le static Pod, avec une annotation `kubernetes.io/config.mirror`
et un nom suffixé par celui du nœud. Tu peux le lister, lire ses logs et sélectionner ses
labels. Tu ne peux pas le piloter : si tu le supprimes, le kubelet le recrée et le
conteneur n'est jamais arrêté. Dans la démonstration, l'identifiant du conteneur est le
même avant et après la suppression.

Cette indépendance a un coût. Un static Pod ne peut référencer aucun objet de l'API : ni
ConfigMap, qui porte une configuration, ni Secret, qui porte un mot de passe ou une clé,
ni ServiceAccount, l'identité d'un Pod auprès de l'API. Le kubelet refuse un tel manifeste, avec le
message « static pods may not reference configmaps » relevé dans son journal. Sa
configuration passe donc par des fichiers du nœud, montés en `hostPath`, un volume qui
expose dans le conteneur un dossier du nœud. Il n'a pas non
plus de contrôleur : pas de réplicas, pas de rolling update, pas de retour arrière.

C'est pour cela que le static Pod est réservé à l'amorçage. Pour faire tourner un agent
sur chaque nœud, l'objet prévu est le DaemonSet, que le control plane sait déployer et
mettre à jour.

## Vérifie-le toi-même

L'expérience arrête l'API server : fais-la sur un cluster jetable d'un seul nœud, créé
depuis la racine du dépôt, et non sur un cluster que d'autres utilisent.

```bash
source lab/versions.env
kind create cluster --name kb-pod --image "$NODE_IMAGE" --kubeconfig lab/kubeconfig-pod
export KUBECONFIG=$PWD/lab/kubeconfig-pod
kubectl wait --for=condition=Ready node/kb-pod-control-plane --timeout=120s
```

- `source lab/versions.env` : charge la variable `NODE_IMAGE`, l'image de nœud du livre.
- `--name kb-pod` : le nom du cluster ; son nœud unique s'appelle `kb-pod-control-plane`.
- `--image "$NODE_IMAGE"` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig lab/kubeconfig-pod` : écrit les accès dans un fichier à part.
- `--for=condition=Ready` : attend que le nœud soit prêt ; `--timeout=120s` : abandonne
  après deux minutes.

Repère d'abord les static Pods qui existent déjà.

```bash
kubectl -n kube-system get pods -o 'custom-columns=NAME:.metadata.name,SOURCE:.metadata.annotations.kubernetes\.io/config\.source,OWNER:.metadata.ownerReferences[0].kind'
docker exec kb-pod-control-plane grep staticPodPath /var/lib/kubelet/config.yaml
docker exec kb-pod-control-plane ls /etc/kubernetes/manifests
```

- `-n kube-system` : le namespace des composants du cluster.
- `-o 'custom-columns=...'` : affiche le nom, l'annotation qui dit d'où le kubelet tient
  le Pod, et le type de son propriétaire.
- `docker exec kb-pod-control-plane` : exécute la commande dans le nœud.

```console
NAME                                           SOURCE   OWNER
coredns-559f6c778d-5dqdj                       <none>   ReplicaSet
coredns-559f6c778d-rqbf2                       <none>   ReplicaSet
etcd-kb-pod-control-plane                      file     Node
kindnet-lzvhr                                  <none>   DaemonSet
kube-apiserver-kb-pod-control-plane            file     Node
kube-controller-manager-kb-pod-control-plane   file     Node
kube-proxy-wdlml                               <none>   DaemonSet
kube-scheduler-kb-pod-control-plane            file     Node
staticPodPath: /etc/kubernetes/manifests
etcd.yaml
kube-apiserver.yaml
kube-controller-manager.yaml
kube-scheduler.yaml
```

Quatre Pods viennent d'un fichier et appartiennent au nœud. Ajoute le tien en écrivant un
manifeste dans le dossier, puis attends trente secondes.

```bash
docker exec -i kb-pod-control-plane tee /etc/kubernetes/manifests/static-web.yaml > /dev/null <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: static-web
spec:
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
EOF
sleep 30
kubectl get pods -o wide
docker exec kb-pod-control-plane crictl ps --name web
```

- `-i` : transmet l'entrée standard à la commande lancée dans le nœud.
- `tee fichier > /dev/null` : écrit dans le fichier ce qui arrive sur l'entrée standard,
  ici le manifeste placé entre les deux `EOF`, sans le réafficher.
- `-o wide` : ajoute l'adresse IP et le nœud.
- `crictl ps --name web` : liste les conteneurs en marche dont le nom contient `web`,
  d'après le container runtime du nœud.

```console
NAME                              READY   STATUS    RESTARTS   AGE   IP           NODE                   NOMINATED NODE   READINESS GATES
static-web-kb-pod-control-plane   1/1     Running   0          30s   10.244.0.2   kb-pod-control-plane   <none>           <none>
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID              POD                               NAMESPACE
cdd7f84167623       b3167efc68942       26 seconds ago      Running             web                 0                   86aa0f1b16ee3       static-web-kb-pod-control-plane   default
```

Aucun `kubectl apply`, et le Pod est dans l'API sous le nom du fichier suivi du nom du
nœud. Supprime-le par l'API. Prédis ce que deviendra le conteneur `cdd7f84167623`.

```bash
kubectl delete pod static-web-kb-pod-control-plane
sleep 5
kubectl get pods
docker exec kb-pod-control-plane crictl ps --name web
```

```console
pod "static-web-kb-pod-control-plane" deleted from default namespace
NAME                              READY   STATUS    RESTARTS   AGE
static-web-kb-pod-control-plane   0/1     Pending   0          5s
CONTAINER           IMAGE               CREATED              STATE               NAME                ATTEMPT             POD ID              POD                               NAMESPACE
cdd7f84167623       b3167efc68942       About a minute ago   Running             web                 0                   86aa0f1b16ee3       static-web-kb-pod-control-plane   default
```

Le miroir a cinq secondes et n'affiche pas encore l'état du conteneur, qui est pourtant
le même qu'avant et n'a jamais cessé de tourner. Lis aussi les tolérances du miroir.

```bash
kubectl get pod static-web-kb-pod-control-plane -o jsonpath='{.spec.tolerations}{"\n"}'
```

- `-o jsonpath='{.spec.tolerations}'` : affiche la liste des tolérances du Pod.

```console
[{"effect":"NoExecute","operator":"Exists"}]
```

Un taint est une marque posée sur un nœud pour en chasser les Pods, et une tolérance
permet à un Pod de l'ignorer. Une tolérance sans clé avec l'opérateur `Exists` couvre
tous les taints de l'effet `NoExecute`, celui qui expulse les Pods déjà en place. Arrête
maintenant l'API server, de la seule façon qui fonctionne : en retirant son manifeste du
dossier.

```bash
docker exec kb-pod-control-plane mv /etc/kubernetes/manifests/kube-apiserver.yaml /etc/kubernetes/
sleep 40
kubectl get pods --request-timeout=5s
```

- `--request-timeout=5s` : fait abandonner `kubectl` après cinq secondes.

```console
context deadline exceeded - error from a previous attempt: EOF
```

L'API ne répond plus. Dépose un second manifeste pendant la panne et interroge le runtime.

```bash
docker exec -i kb-pod-control-plane tee /etc/kubernetes/manifests/static-web-2.yaml > /dev/null <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: static-web-2
spec:
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
EOF
sleep 10
docker exec kb-pod-control-plane crictl ps --name web
```

```console
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID              POD                                 NAMESPACE
5f1e57502a42c       b3167efc68942       9 seconds ago       Running             web                 0                   43a1a4a2dda1a       static-web-2-kb-pod-control-plane   default
cdd7f84167623       b3167efc68942       2 minutes ago       Running             web                 0                   86aa0f1b16ee3       static-web-kb-pod-control-plane     default
```

Le kubelet a lancé un nouveau Pod sans aucun API server. Remets le manifeste à sa place
et attends une minute et demie.

```bash
docker exec kb-pod-control-plane mv /etc/kubernetes/kube-apiserver.yaml /etc/kubernetes/manifests/
sleep 90
kubectl get pods
```

```console
NAME                                READY   STATUS    RESTARTS   AGE
static-web-2-kb-pod-control-plane   1/1     Running   0          12s
static-web-kb-pod-control-plane     1/1     Running   0          2m30s
```

Le miroir de `static-web-2` n'a que 12 secondes alors que son conteneur tourne depuis
plus de deux minutes : l'âge affiché est celui du reflet. Retire tes deux manifestes,
puis essaie un static Pod qui lit un ConfigMap.

```bash
docker exec kb-pod-control-plane rm /etc/kubernetes/manifests/static-web.yaml /etc/kubernetes/manifests/static-web-2.yaml
sleep 10
kubectl get pods
```

```console
No resources found in default namespace.
```

```bash
docker exec -i kb-pod-control-plane tee /etc/kubernetes/manifests/static-cm.yaml > /dev/null <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: static-cm
spec:
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    envFrom:
    - configMapRef:
        name: reglages
EOF
sleep 20
kubectl get pods
docker exec kb-pod-control-plane journalctl -u kubelet --since "-25s" --no-pager | grep static-cm
```

- `journalctl -u kubelet` : lit le journal du service kubelet ; `--since "-25s"` : les
  vingt-cinq dernières secondes ; `--no-pager` : affiche tout sans pagination.

```console
No resources found in default namespace.
Nov 27 22:04:59 kb-pod-control-plane kubelet[796]: E1127 22:04:59.123221     796 file.go:186] "Could not process manifest file" err="static pods may not reference configmaps" path="/etc/kubernetes/manifests/static-cm.yaml"
```

Le kubelet a rejeté le manifeste, et rien ne tourne. Supprime le cluster jetable et
reviens au laboratoire.

```bash
kind delete cluster --name kb-pod
rm lab/kubeconfig-pod
export KUBECONFIG=$PWD/lab/kubeconfig
```

## Idée reçue

« `kubectl delete pod kube-apiserver-…` redémarre l'API server. » La commande supprime le
mirror Pod, que le kubelet recrée aussitôt, et le conteneur continue de tourner sans
interruption. Pour redémarrer réellement un composant du control plane, il faut agir sur
le nœud : retirer puis remettre son manifeste, ou le modifier.

## Relances probables

- **Comment kubeadm met-il à jour le control plane ?** En réécrivant les manifestes du
  dossier, puis en attendant que le kubelet relance les composants dont le fichier a
  changé. Aucun contrôleur n'intervient. Modifier ainsi une option de l'API server, pas à
  pas, est l'objet de [[ops-static-pods-apiserver]].
- **Pourquoi pas un DaemonSet pour le control plane ?** Parce qu'un DaemonSet a besoin
  de l'API server et du controller manager pour créer ses Pods. Le static Pod démarre
  avant eux. Pour tout le reste, le DaemonSet est l'outil recommandé.
- **Que se passe-t-il si je laisse une copie de sauvegarde dans le dossier ?** Le kubelet
  lit tous les fichiers dont le nom ne commence pas par un point, quelle que soit leur
  extension. Une copie `kube-apiserver.yaml.backup` décrit un second Pod du même nom, et
  la documentation qualifie le résultat d'indéfini. La sauvegarde va hors du dossier.
- **Que deviennent les autres Pods pendant que l'API server est arrêté ?** Ils continuent
  de tourner. Voir [[arch-panne-control-plane]].

## Ce qui distingue une réponse senior

Une réponse senior traite le dossier des manifestes comme une surface d'attaque. Écrire
dans ce dossier revient à lancer un conteneur sur le nœud sans passer par l'API server,
donc sans autorisation RBAC ni contrôle d'admission. La documentation précise qu'un
static Pod refusé par l'admission n'est pas enregistré dans l'API mais tourne quand même,
et qu'un static Pod déclaré dans un namespace invalide n'a pas de miroir du tout. Il peut
monter des chemins du nœud en `hostPath`. Les droits sur ce dossier et sur la
configuration du kubelet se protègent et s'auditent comme un accès root.

Elle connaît aussi les conséquences d'exploitation. Le static Pod est lié à un nœud : si
le nœud est perdu, rien ne le recrée ailleurs, et la haute disponibilité du control plane
vient du fait d'avoir plusieurs nœuds qui portent chacun leurs manifestes. Le miroir
porte une tolérance pour tous les taints `NoExecute`, relevée sur le Pod de cette
démonstration, donc le taint posé sur un nœud injoignable ne déclenche pas son éviction.
Enfin l'âge et le compteur de redémarrages affichés par `kubectl` décrivent le miroir :
pour connaître l'histoire réelle d'un composant, on lit `crictl ps` et le journal du kubelet
sur le nœud.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/static-pods/ — Static Pods : gérés directement par le kubelet d'un nœud, usage principal pour le control plane avec kubeadm, et comparaison avec les DaemonSets.
- #link https://kubernetes.io/docs/concepts/workloads/pods/static-pods/#mirror-pods — même page, section « Mirror Pods » : le kubelet crée un mirror Pod visible mais non pilotable, au nom suffixé par celui du nœud, et le recrée s'il est supprimé.
- #link https://kubernetes.io/docs/concepts/workloads/pods/static-pods/#limitations — même page, section « Limitations » : pas de référence à un ServiceAccount, un ConfigMap ou un Secret, pas de conteneurs éphémères.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/#configuration-files — Create static Pods, section « Filesystem-hosted static Pod manifest » : le champ `staticPodPath`, la relecture périodique du dossier, et la mise en garde sur les fichiers de sauvegarde.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/#kubelet-config-k8s-io-v1beta1-KubeletConfiguration — Kubelet Configuration (v1beta1), type « KubeletConfiguration » : le champ `fileCheckFrequency`, intervalle de relecture des fichiers de configuration, vaut 20 secondes par défaut.
- #link https://kubernetes.io/docs/concepts/security/api-server-bypass-risks/#static-pods — Kubernetes API Server Bypass Risks, section « Static Pods » : l'accès en écriture au dossier permet de lancer des Pods hors de l'API, y compris refusés par l'admission ou invisibles.
- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/implementation-details/#generate-static-pod-manifests-for-control-plane-components — Implementation details de kubeadm, section « Generate static Pod manifests for control plane components » : kubeadm écrit les manifestes du control plane dans `/etc/kubernetes/manifests`.
- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/implementation-details/#kubeadm-upgrade-apply — même page, section « kubeadm upgrade apply » : la mise à jour réécrit ces manifestes et attend que le kubelet relance les composants.
