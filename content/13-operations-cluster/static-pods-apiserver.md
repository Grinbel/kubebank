---
id: ops-static-pods-apiserver
titre: "Comment modifies-tu une option de l'API server sur un cluster kubeadm ?"
niveau: 3
tags: [static-pod, kube-apiserver, kubelet, kubeadm]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais où vit vraiment l'API server, et ce que tu fais quand il ne
répond plus. La réponse qui l'inquiète est « je fais un `kubectl edit` du Pod
kube-apiserver » : ce Pod n'est qu'un reflet, et le modifier ne change rien.

## Réponse en 30 secondes

Sur un cluster kubeadm, l'API server est un static Pod : le kubelet du nœud le lance à
partir du fichier `/etc/kubernetes/manifests/kube-apiserver.yaml`, sans passer par l'API.
Pour changer une option, on modifie ce fichier sur le nœud. Le kubelet voit le
changement, arrête l'ancien Pod et démarre le nouveau ; sur un seul nœud, l'API est
coupée le temps du redémarrage. Le Pod visible avec `kubectl` est un mirror Pod, un reflet
en lecture seule. Si l'option est fausse, l'API server ne démarre plus, et on diagnostique
avec `crictl` sur le nœud. Enfin, on reporte la modification dans la configuration
kubeadm, sinon la prochaine mise à jour l'efface.

## Comprendre

Sur un laboratoire jetable, la ligne `--event-ttl=30m` est ajoutée au manifeste de l'API
server. Huit secondes plus tard, `kubectl` reçoit `Unable to connect to the server`.
Quarante-huit secondes après la modification, l'API répond de nouveau, avec un Pod d'un
autre identifiant et l'option dans sa ligne de commande. Une seconde modification, avec
une faute de frappe, laisse l'API muette jusqu'à la correction.

```diagram
type: sequence
caption: Le kubelet suit le fichier, pas l'API ; le Pod vu dans l'API n'est qu'un reflet.
actors: [toi, manifests, kubelet, containerd, kube-apiserver]
steps:
  - toi => manifests: modifie kube-apiserver.yaml
  - kubelet -> manifests: relit le dossier
  - note kubelet: le contenu a changé
  - kubelet -> containerd: arrête l'ancien conteneur
  - kubelet -> containerd: démarre le nouveau
  - kubelet -> kube-apiserver: recrée le mirror Pod
```

Un **static Pod** est un Pod que le kubelet lance de lui-même, parce que son manifeste se
trouve dans un dossier qu'il surveille : `staticPodPath`, qui vaut
`/etc/kubernetes/manifests` sur le laboratoire. Ce mécanisme résout le problème de la
poule et de l'œuf du control plane. L'API server ne peut pas être créé par l'API, puisqu'il
est l'API. Le kubelet relit le dossier périodiquement, toutes les vingt secondes par défaut.

Pour chaque static Pod, le kubelet publie dans l'API un **mirror Pod**, qui porte
l'annotation `kubernetes.io/config.mirror` et dont le propriétaire est l'objet Node. Ce
reflet sert à voir le Pod avec `kubectl`. Le supprimer ne fait rien : le kubelet le
recrée, et le conteneur n'a jamais été arrêté. Le modifier ne fait rien non plus.

Changer le fichier change son empreinte, que le kubelet range dans l'annotation
`kubernetes.io/config.hash`. Une nouvelle empreinte veut dire un nouveau Pod : le kubelet
arrête l'ancien conteneur puis lance le nouveau. Sur un seul nœud, l'API est donc coupée
pendant ce temps. Avec trois nœuds de control plane derrière un load balancer, on modifie
un nœud à la fois, et l'API reste servie par les deux autres.

Une option inconnue empêche le processus de démarrer. `kubectl` ne sert plus à rien,
puisque c'est l'API qui manque. Le diagnostic se fait sur le nœud, avec `crictl`, le
client de containerd : `crictl ps -a` montre le conteneur sorti en erreur, `crictl logs`
affiche son message.

Le fichier n'est pas la source de vérité de kubeadm. La configuration du cluster est
rangée dans le ConfigMap `kubeadm-config`, et `kubeadm upgrade` réécrit les manifestes à
partir d'elle. Une option ajoutée seulement dans le fichier disparaît à la mise à jour
suivante. Il faut la reporter dans les `extraArgs` de la section `apiServer`, ou dans un
patch kubeadm conservé sur le nœud.

## Vérifie-le toi-même

Cette expérience coupe l'API server. Joue-la sur un laboratoire que tu peux casser et
recréer avec `sh lab/down.sh && sh lab/up.sh`. Commence par regarder le reflet, en lecture
seule.

```bash
kubectl -n kube-system get pod kube-apiserver-kubebank-control-plane -o jsonpath='{.metadata.annotations.kubernetes\.io/config\.source}{" "}{.metadata.annotations.kubernetes\.io/config\.mirror}{"\n"}{.metadata.ownerReferences[0].kind}{"/"}{.metadata.ownerReferences[0].name}{"\n"}'
```

- `-n kube-system` : le namespace des composants du control plane.
- `-o jsonpath='…'` : affiche la source du Pod, son annotation de mirror Pod et son
  propriétaire. Les points du nom d'annotation sont protégés par `\`.

```console
file 2b798cef7e05eb23c954e0004421baa1
Node/kubebank-control-plane
```

La source est `file`, et le propriétaire est le nœud, pas un contrôleur. La valeur de
`config.mirror` est l'empreinte du manifeste. Note l'empreinte et l'identifiant du Pod
avant la modification.

```bash
kubectl -n kube-system get pod kube-apiserver-kubebank-control-plane -o jsonpath='{.metadata.annotations.kubernetes\.io/config\.hash}{"  "}{.metadata.uid}{"\n"}'
```

```console
2b798cef7e05eb23c954e0004421baa1  318f97f3-9ad4-4a4c-9b51-48ee39060d99
```

Ajoute l'option après la ligne des plugins d'admission, puis interroge l'API toutes les
huit secondes. Prédis combien de temps elle reste muette.

```bash
docker exec kubebank-control-plane sed -i '/--enable-admission-plugins/a\    - --event-ttl=30m' /etc/kubernetes/manifests/kube-apiserver.yaml
for i in 1 2 3 4 5 6 7 8; do sleep 8; date -u +%T; kubectl get --raw /readyz 2>&1 | head -1; done
```

- `sed -i` : modifie le fichier sur place.
- `'/--enable-admission-plugins/a\…'` : ajoute une ligne après celle qui contient ce motif.
- `--event-ttl=30m` : garde les Events trente minutes au lieu d'une heure.
- `date -u +%T` : affiche l'heure UTC.
- `--raw /readyz` : interroge le point de santé de l'API server.
- `2>&1 | head -1` : garde la première ligne, erreur comprise.

```console
22:29:42
Unable to connect to the server: EOF
22:29:50
Unable to connect to the server: EOF
22:29:58
Unable to connect to the server: EOF
22:30:06
Unable to connect to the server: EOF
22:30:22
ok
```

La modification a eu lieu à 22:29:34. La sortie est raccourcie d'un passage à 22:30:14,
où l'API répondait sans être encore prête. Regarde ce qui a changé.

```bash
kubectl -n kube-system get pod kube-apiserver-kubebank-control-plane -o jsonpath='{.metadata.annotations.kubernetes\.io/config\.hash}{"  "}{.metadata.uid}{"\n"}'
docker exec kubebank-control-plane ps -o args= -C kube-apiserver | tr ' ' '\n' | grep event-ttl
```

- `ps -o args= -C kube-apiserver` : la ligne de commande du processus `kube-apiserver`.
- `tr ' ' '\n'` : met une option par ligne.

```console
bd4f9c628b37b32af1077689e5600d45  c8de6be3-9f4c-4973-9a53-bb8ed8e6804e
--event-ttl=30m
```

Empreinte et identifiant ont changé : c'est un nouveau Pod, qui porte l'option. Introduis
maintenant une faute de frappe, attends une minute, et essaie l'API.

```bash
docker exec kubebank-control-plane sed -i 's/--event-ttl=30m/--event-tll=30m/' /etc/kubernetes/manifests/kube-apiserver.yaml
kubectl get nodes
```

- `'s/…/…/'` : remplace le premier motif par le second.

```console
Get "https://127.0.0.1:15323/api/v1/nodes?limit=500": EOF - error from a previous attempt: read tcp 127.0.0.1:56052->127.0.0.1:15323: read: connection reset by peer
```

Le port local dépend de ton laboratoire. L'API ne répond plus ; descends sur le nœud.

```bash
docker exec kubebank-control-plane crictl ps -a --name kube-apiserver
docker exec kubebank-control-plane crictl logs 2f9fd32bc5751
```

- `crictl ps -a` : liste aussi les conteneurs arrêtés.
- `--name kube-apiserver` : ne garde que les conteneurs de ce nom.
- `crictl logs` : affiche la sortie du conteneur dont on donne l'identifiant, relevé à la
  ligne précédente.

```console
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID              POD                                   NAMESPACE
2f9fd32bc5751       bec5f0e1e2eeb       5 seconds ago       Exited              kube-apiserver      2                   da895dd071c7a       kube-apiserver-kubebank-control-plane   kube-system
Error: unknown flag: --event-tll
```

Le conteneur sort aussitôt, et le kubelet le relance en boucle. Corrige le fichier et
attends une minute.

```bash
docker exec kubebank-control-plane sed -i 's/--event-tll=30m/--event-ttl=30m/' /etc/kubernetes/manifests/kube-apiserver.yaml
kubectl get --raw /readyz
```

```console
ok
```

## Idée reçue

« Je vais faire `kubectl edit pod kube-apiserver-…` pour ajouter l'option. » Le Pod de
l'API est un mirror Pod : le kubelet n'en tient pas compte et le recrée tel que le
fichier le décrit. Seul le fichier du nœud compte, et seul kubeadm, par sa configuration,
le réécrit lors des mises à jour.

## Relances probables

- **Pourquoi ne pas laisser une copie de sauvegarde du manifeste dans le même dossier ?**
  Parce que le kubelet lit tous les fichiers du dossier, sauf ceux dont le nom commence
  par un point. Une copie `kube-apiserver.yaml.bak` serait lue comme un manifeste de plus.
  Les copies vont ailleurs, par exemple dans `/root`.
- **Comment rendre la modification durable ?** En l'ajoutant aux `extraArgs` de
  `apiServer` dans le ConfigMap `kubeadm-config`, puis en régénérant le manifeste avec
  `kubeadm init phase control-plane apiserver --config <fichier>`, où le fichier reprend
  ce `ClusterConfiguration` à jour, un nœud à la fois.
- **Comment redémarrer un static Pod sans le modifier ?** En sortant son manifeste du
  dossier, en attendant que le conteneur s'arrête, puis en le remettant. C'est le geste
  qu'utilise [[ops-etcd-sauvegarde-restauration]].
- **Où trouver les autres usages des static Pods ?** Le mécanisme général, hors control
  plane, est décrit dans [[pod-static]].

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/ — Create static Pods : le dossier surveillé, les fichiers commençant par un point ignorés, le mirror Pod, la suppression par `kubectl` qui ne supprime pas le Pod.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-reconfigure/ — Reconfiguring a kubeadm cluster : modifier un fichier du dossier `manifests` redémarre le composant, un nœud à la fois, et le `ClusterConfiguration` doit refléter la modification.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/control-plane-flags/ — Customizing components with the kubeadm API : les `extraArgs` de l'API server et les patches.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : `staticPodPath`, et `fileCheckFrequency` de 20 secondes par défaut.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--event-ttl`, d'une heure par défaut.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/crictl/ — Debugging Kubernetes nodes with crictl : `crictl ps -a` et `crictl logs` sur le nœud.
