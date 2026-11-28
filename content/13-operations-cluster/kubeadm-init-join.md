---
id: ops-kubeadm-init-join
titre: "Que fait kubeadm init, phase par phase, et que fait kubeadm join ?"
niveau: 2
tags: [kubeadm, installation, bootstrap-token]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà regardé sous le capot d'une installation, ou si tu as
seulement recopié deux commandes. La réponse qui l'inquiète est « `init` installe
Kubernetes et `join` ajoute un nœud » : elle ne dit ni ce qui est écrit sur le disque, ni
comment un nouveau nœud et le cluster apprennent à se faire confiance.

## Réponse en 30 secondes

`kubeadm init` transforme une machine déjà équipée d'un container runtime et d'un kubelet
en premier nœud du control plane. Il contrôle la machine, génère les autorités de
certification et les certificats, écrit un kubeconfig par composant, puis dépose les
manifestes de l'API server, du controller manager, du scheduler et d'etcd dans un dossier
que le kubelet surveille. Le kubelet lance ces quatre Pods. Quand l'API répond, kubeadm
pose le taint du control plane, crée un bootstrap token et installe CoreDNS et kube-proxy.
`kubeadm join` s'exécute sur une autre machine : il vérifie l'identité du cluster avec le
token et l'empreinte de l'autorité, puis laisse le kubelet demander son certificat.
kubeadm n'installe ni le runtime ni le réseau des Pods.

## Comprendre

Sur le nœud `kubebank-control-plane` du laboratoire, le dossier `/etc/kubernetes` contient
un sous-dossier `pki`, cinq fichiers `.conf` et un sous-dossier `manifests` avec quatre
fichiers YAML. Tout ce contenu a été écrit par `kubeadm init`, et chaque élément correspond
à une phase. Une **phase** est une étape nommée de la commande, que tu peux aussi lancer
seule avec `kubeadm init phase <nom>`. La liste ordonnée s'affiche en tête de
`kubeadm init --help`.

| Phase | Ce qu'elle fait | Où le constater |
|---|---|---|
| `preflight` | contrôle la machine : noyau, runtime, ports libres, swap | rien n'est écrit |
| `certs` | crée trois autorités de certification et les certificats signés | `/etc/kubernetes/pki` |
| `kubeconfig` | écrit l'identité de chaque composant et celle de l'administrateur | `/etc/kubernetes/*.conf` |
| `etcd`, `control-plane` | écrivent les manifestes des quatre Pods du control plane | `/etc/kubernetes/manifests` |
| `kubelet-start` | écrit la configuration du kubelet et le démarre | `/var/lib/kubelet/config.yaml` |
| `wait-control-plane` | attend que l'API server réponde | rien n'est écrit |
| `upload-config` | enregistre la configuration dans le cluster | ConfigMaps `kubeadm-config` et `kubelet-config` |
| `mark-control-plane` | pose le label et le taint du control plane sur le nœud | `kubectl describe node` |
| `bootstrap-token` | crée le token d'adhésion et les droits associés | `kubeadm token list` |
| `addon` | installe CoreDNS et kube-proxy | namespace `kube-system` |

L'ordre a une logique. Les quatre premières phases n'ont besoin d'aucun cluster : elles
écrivent des fichiers. Le control plane démarre ensuite sans API, parce que le kubelet lit
les manifestes du dossier `manifests` et lance lui-même ces Pods, appelés static Pods. Les
phases suivantes parlent à l'API server qui vient de naître. Les phases `upload-certs` et
`kubelet-finalize`, absentes du tableau, servent à la haute disponibilité et à la rotation
du certificat du kubelet.

`kubeadm join` doit résoudre un problème de confiance dans les deux sens. La nouvelle
machine ne connaît pas encore l'autorité de certification du cluster, et le cluster ne
connaît pas la machine. Le **bootstrap token** règle les deux. C'est un secret court, de
la forme `abcdef.0123456789abcdef`, valable vingt-quatre heures par défaut et stocké comme
Secret dans `kube-system`.

```diagram
type: sequence
caption: Le token sert deux fois, pour authentifier le cluster auprès du nœud, puis le nœud auprès du cluster.
actors: [kubeadm join, kubelet, kube-apiserver, controller manager]
steps:
  - kubeadm join -> kube-apiserver: lit cluster-info, sans identité
  - note kubeadm join: compare la CA à l'empreinte fournie
  - kubeadm join -> kube-apiserver: lit kubeadm-config, avec le token
  - kubeadm join -> kubelet: écrit bootstrap-kubelet.conf, démarre
  - kubelet => kube-apiserver: CSR, authentifié par le token
  - controller manager -> kube-apiserver: approuve et signe le CSR
  - kube-apiserver --> kubelet: certificat client
  - kubelet -> kube-apiserver: enregistre l'objet Node
```

À l'étape 1, la machine lit le ConfigMap `cluster-info` du namespace `kube-public`, seul
objet lisible sans identité. Elle y trouve le certificat de l'autorité et le compare à
l'empreinte passée par `--discovery-token-ca-cert-hash`. Cette comparaison la protège d'un
faux API server. À l'étape 4, le kubelet envoie une demande de signature de certificat,
ou CSR pour Certificate Signing Request, en s'authentifiant avec le token. Le controller
manager l'approuve et la signe automatiquement, parce que `kubeadm init` a créé les droits
qui l'y autorisent. Le kubelet range alors son certificat dans `/var/lib/kubelet/pki` et
n'utilise plus le token.

## Vérifie-le toi-même

Toutes les commandes sont en lecture seule. Affiche d'abord la liste ordonnée des phases,
telle que la version de kubeadm installée sur le nœud la connaît.

```bash
docker exec kubebank-control-plane kubeadm init --help
```

- `docker exec kubebank-control-plane` : exécute la commande dans le conteneur qui tient
  lieu de nœud du control plane.
- `--help` : affiche l'aide, qui commence par la liste des phases dans leur ordre
  d'exécution.

```console
The "init" command executes the following phases:
preflight                     Run pre-flight checks
certs                         Certificate generation
kubeconfig                    Generate all kubeconfig files necessary to establish the control plane and the admin kubeconfig file
etcd                          Generate static Pod manifest file for local etcd
control-plane                 Generate all static Pod manifest files necessary to establish the control plane
kubelet-start                 Write kubelet settings and (re)start the kubelet
wait-control-plane            Wait for the control plane to start
upload-config                 Upload the kubeadm and kubelet configuration to a ConfigMap
upload-certs                  Upload certificates to kubeadm-certs
mark-control-plane            Mark a node as a control-plane
bootstrap-token               Generates bootstrap tokens used to join a node to a cluster
kubelet-finalize              Updates settings relevant to the kubelet after TLS bootstrap
addon                         Install required addons for passing conformance tests
show-join-command             Show the join command for control-plane and worker node
```

La sortie est raccourcie : les sous-phases et les options ont été retirées. Regarde
maintenant ce que les phases `certs`, `kubeconfig`, `etcd` et `control-plane` ont laissé
sur le disque.

```bash
docker exec kubebank-control-plane ls /etc/kubernetes /etc/kubernetes/manifests
```

```console
/etc/kubernetes:
admin.conf
controller-manager.conf
kubelet.conf
manifests
pki
scheduler.conf
super-admin.conf

/etc/kubernetes/manifests:
etcd.yaml
kube-apiserver.yaml
kube-controller-manager.yaml
kube-scheduler.yaml
```

Les phases suivantes ont écrit dans l'API. Prédis ce que contient le taint avant de lancer
la deuxième commande.

```bash
kubectl -n kube-system get configmaps kubeadm-config kubelet-config
kubectl get node kubebank-control-plane -o jsonpath='{.spec.taints}{"\n"}'
```

- `-n kube-system` : le namespace où kubeadm range sa configuration.
- `-o jsonpath='{.spec.taints}{"\n"}'` : n'affiche que les taints du nœud, suivis d'un
  retour à la ligne.

```console
NAME             DATA   AGE
kubeadm-config   1      91m
kubelet-config   1      91m
[{"effect":"NoSchedule","key":"node-role.kubernetes.io/control-plane"}]
```

Termine par les traces de `kubeadm join`. Le laboratoire a trois workers : compte les
demandes de certificat émises avec le token.

```bash
docker exec kubebank-control-plane kubeadm token list
kubectl get csr
```

```console
TOKEN                     TTL         EXPIRES                USAGES                   DESCRIPTION                                                EXTRA GROUPS
abcdef.0123456789abcdef   22h         2026-11-28T20:30:19Z   authentication,signing   <none>                                                     system:bootstrappers:kubeadm:default-node-token
NAME        AGE   SIGNERNAME                                    REQUESTOR                            REQUESTEDDURATION   CONDITION
csr-59h6z   91m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
csr-bjnvw   91m   kubernetes.io/kube-apiserver-client-kubelet   system:node:kubebank-control-plane   <none>              Approved,Issued
csr-mrhwd   91m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
csr-ptvvq   91m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
```

Trois demandes viennent de l'utilisateur `system:bootstrap:abcdef` : ce sont les trois
workers, authentifiés par le token dont l'identifiant est `abcdef`. La quatrième vient du
kubelet du control plane, qui avait déjà une identité. Si ta liste est vide, c'est normal :
selon la documentation, un contrôleur de nettoyage passe périodiquement et supprime les
demandes approuvées depuis plus d'une heure. Une demande peut donc rester listée au-delà
d'une heure, comme celles-ci, âgées de 91 minutes. Le token de kind est fixe pour
simplifier le laboratoire ; un vrai `kubeadm init` en tire un au hasard.

## Idée reçue

« kubeadm installe un cluster complet. » Non : kubeadm suppose qu'un container runtime et
un kubelet sont déjà installés sur la machine, et il ne pose aucun réseau de Pods. Après
`kubeadm init`, les Pods CoreDNS restent `Pending` tant que tu n'as pas déployé un plugin
CNI, le composant qui donne une adresse aux Pods et les relie entre eux. kubeadm ne
crée pas non plus les machines ni le load balancer : il prépare un nœud à la fois.

## Relances probables

- **Le token a expiré et tu dois ajouter un nœud : que fais-tu ?** Sur un nœud du control
  plane, `kubeadm token create --print-join-command` crée un nouveau token et affiche la
  commande `kubeadm join` complète, avec l'empreinte de l'autorité. Les nœuds déjà membres
  ne sont pas touchés, puisqu'ils utilisent leur certificat et plus le token.
- **Que se passe-t-il si on omet l'empreinte de la CA ?** Il faut alors passer
  `--discovery-token-unsafe-skip-ca-verification`, et la machine fait confiance au premier
  serveur qui connaît le token. Un attaquant qui a volé le token peut se faire passer pour
  l'API server.
- **Comment ajoute-t-on un deuxième nœud de control plane ?** Avec `kubeadm join
  --control-plane`, après avoir partagé les autorités de certification entre les nœuds. La
  topologie est détaillée dans [[ops-ha-control-plane]].
- **D'où le kubelet tire-t-il ensuite son identité ?** D'un certificat client qu'il
  renouvelle seul, sujet de [[ops-kubelet-config-bootstrap]].

## Sources

- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-init/#init-workflow — kubeadm init, section « Init workflow » : les étapes de la commande, des contrôles préalables à l'installation de CoreDNS et kube-proxy.
- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-init/#init-phases — kubeadm init, section « Using init phases with kubeadm » : chaque phase se lance seule, et la liste ordonnée se lit dans l'aide.
- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/implementation-details/ — Implementation details : les fichiers écrits par chaque phase, le token valable 24 heures, les ClusterRoleBindings d'approbation automatique, la découverte par `cluster-info`.
- #link https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-join/#join-workflow — kubeadm join, section « The join workflow » : découverte du cluster, puis TLS bootstrap du kubelet.
- #link https://kubernetes.io/docs/reference/access-authn-authz/bootstrap-tokens/ — Authenticating with Bootstrap Tokens : le format du token et son stockage comme Secret dans `kube-system`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/#request-signing-process — Certificates and Certificate Signing Requests, section « Request signing process » : un contrôleur de nettoyage passe périodiquement et supprime les demandes approuvées depuis plus d'une heure.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/#pod-network — Creating a cluster with kubeadm, section « Installing a Pod network add-on » : le réseau des Pods s'installe après `kubeadm init`, et CoreDNS ne démarre pas avant.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/adding-linux-nodes/ — Adding Linux worker nodes : `kubeadm token create --print-join-command` régénère la commande d'adhésion.
