---
id: acc-noeud-compromis
titre: "Un attaquant est root sur un nœud worker : que peut-il atteindre, et qu'est-ce qui l'arrête ?"
niveau: 5
tags: [noeud, kubelet, noderestriction, incident]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question de modélisation de menace. Le jury attend que tu délimites un rayon
d'action au lieu de répondre « tout » ou « rien », que tu nommes les deux mécanismes qui
le bornent, et que tu enchaînes sur la réponse à incident. La réponse qui l'inquiète est
« le kubelet a accès à tous les Secrets, donc le cluster est perdu ».

## Réponse en 30 secondes

Je sépare ce qu'il tient déjà de ce qu'il peut demander. En root sur le nœud, il lit sans
passer par l'API tout ce qui s'y trouve : les Secrets montés dans les Pods et leurs jetons
de ServiceAccount. Avec le certificat du kubelet, il interroge l'API, mais le Node
authorizer ne lui donne que les objets des Pods placés sur ce nœud, et NodeRestriction
l'empêche de modifier un autre nœud, de créer des Pods ou de s'attribuer un label
réservé. Le rayon d'action est donc le contenu du nœud, plus les droits RBAC des
ServiceAccounts qui y tournent. La réponse consiste à isoler la
machine, parce que son certificat ne se révoque pas, puis à renouveler ce qui y était
monté.

## Comprendre

Sur le cluster jetable, deux Pods tournent : `sur-worker` sur le nœud `kb-acc-worker`,
avec le Secret `acc-secret-worker`, et `ailleurs` sur l'autre nœud, avec le Secret
`acc-secret-ailleurs`. Tu joues l'attaquant qui a pris le worker. Avec le kubeconfig du
kubelet, tu lis le premier Secret et l'API te refuse le second. Tu ne peux même pas
lister les nœuds. En revanche tu trouves dans les fichiers du nœud trois jetons de ServiceAccount, et
l'un d'eux, celui du plugin réseau, liste tous les Pods du cluster.

```diagram
type: blocks
caption: Deux chemins partent du nœud. Le certificat du kubelet est borné par le cluster, les jetons des Pods ne le sont que par les rôles qu'on leur a donnés.
nodes:
  - {id: att, label: attaquant, sub: "root sur le worker", at: [1, 1], style: ext}
  - {id: jetons, label: jetons des Pods, sub: "lus sur le nœud", at: [2, 1]}
  - {id: cert, label: certificat du kubelet, sub: "system:node:kb-acc-worker", at: [2, 2]}
  - {id: rbac, label: RBAC, sub: "droits de chaque compte", at: [3, 1]}
  - {id: nr, label: Node et NodeRestriction, sub: "objets du nœud seulement", at: [3, 2], style: accent}
  - {id: reste, label: reste du cluster, at: [4, 1], style: muted}
edges:
  - att -> jetons: lit
  - att -> cert: lit
  - jetons -> rbac
  - cert -> nr
  - rbac -> reste: selon les rôles
  - nr --> reste: refusé
```

Le premier chemin ne passe par aucun contrôle. Le kubelet dépose les Secrets et les
jetons de chaque Pod dans `/var/lib/kubelet/pods`, et root les lit comme des fichiers.
Aucun réglage du cluster n'y change rien : ce qui est monté sur un nœud appartient à qui
tient ce nœud. La seule défense est en amont, dans le choix de ce qu'on y place.

Le second chemin est celui que Kubernetes borne. Le certificat du kubelet porte
l'identité `system:node:kb-acc-worker`. Le Node authorizer, le module d'autorisation
réservé aux kubelets, ne lui accorde un Secret que si un Pod placé sur ce nœud le cite.
Le droit suit donc l'ordonnancement : dans l'expérience, le Secret devient illisible
quelques secondes après la suppression du Pod qui le montait. Le même module limite les
lectures : un kubelet ne lit que son propre objet Node et les Pods de son nœud.

NodeRestriction, un module d'admission, borne les écritures. Le kubelet volé ne peut pas
créer un Pod ordinaire, seulement un Pod miroir, la copie dans l'API d'un Pod statique,
et un Pod statique ne peut pas monter un Secret du cluster. Il ne peut ni supprimer un Pod
d'un autre nœud, ni toucher aux taints. Il peut demander un jeton pour un ServiceAccount,
à condition qu'un Pod de son nœud l'utilise, que le jeton soit lié à ce Pod, et que
l'audience soit déjà demandée par ce Pod.

Une attaque subsiste, et elle est subtile. Le kubelet a le droit de modifier les labels
de son propre Node. L'attaquant peut donc se déclarer `acc-zone=sensible` et attendre que
le scheduler lui envoie les Pods qui sélectionnent ce label, avec leurs Secrets. La
parade est un préfixe réservé : NodeRestriction refuse au kubelet tout label en
`node-restriction.kubernetes.io/`. Un `nodeSelector` de cloisonnement doit s'appuyer sur
un label de ce préfixe, posé par un administrateur.

Reste le premier chemin, qui est souvent le pire. Les DaemonSets placent un Pod sur chaque
nœud : plugin réseau, pilote de stockage, agent de collecte. Leurs jetons sont donc sur
tous les nœuds, et leurs rôles sont souvent larges. Le rayon d'action réel d'un nœud
compromis est l'union des droits que RBAC, le contrôle d'accès par rôles, accorde à tout
ce qui y tourne.

## Vérifie-le toi-même

L'expérience emprunte l'identité d'un kubelet : fais-la sur le cluster jetable `kb-acc`
créé dans [[acc-audit]], depuis le même dossier. Crée deux Secrets, deux ServiceAccounts
et un Pod sur chaque nœud.

```bash
export KUBECONFIG=$PWD/kb-acc.kubeconfig
kubectl create namespace demo-acc-noeud
kubectl -n demo-acc-noeud create secret generic acc-secret-worker --from-literal=cle=valeur-du-worker
kubectl -n demo-acc-noeud create secret generic acc-secret-ailleurs --from-literal=cle=valeur-ailleurs
kubectl -n demo-acc-noeud create serviceaccount acc-app-worker
kubectl -n demo-acc-noeud create serviceaccount acc-app-ailleurs
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sur-worker
  namespace: demo-acc-noeud
spec:
  nodeName: kb-acc-worker
  serviceAccountName: acc-app-worker
  containers:
    - name: agnhost
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      args: ["pause"]
      volumeMounts:
        - name: secret
          mountPath: /etc/secret
  volumes:
    - name: secret
      secret:
        secretName: acc-secret-worker
---
apiVersion: v1
kind: Pod
metadata:
  name: ailleurs
  namespace: demo-acc-noeud
spec:
  nodeName: kb-acc-control-plane
  serviceAccountName: acc-app-ailleurs
  tolerations:
    - operator: Exists
  containers:
    - name: agnhost
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      args: ["pause"]
      volumeMounts:
        - name: secret
          mountPath: /etc/secret
  volumes:
    - name: secret
      secret:
        secretName: acc-secret-ailleurs
EOF
kubectl -n demo-acc-noeud wait --for=condition=Ready pod/sur-worker pod/ailleurs --timeout=180s
```

- `-n demo-acc-noeud` : le namespace visé.
- `--from-literal` : la clé et la valeur du Secret.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que les Pods soient prêts ; `--timeout=180s` : pendant
  trois minutes au plus.

```console
namespace/demo-acc-noeud created
secret/acc-secret-worker created
secret/acc-secret-ailleurs created
serviceaccount/acc-app-worker created
serviceaccount/acc-app-ailleurs created
pod/sur-worker created
pod/ailleurs created
pod/sur-worker condition met
pod/ailleurs condition met
```

Prends l'identité du kubelet du worker : une fonction lance `kubectl` dans le nœud avec
son kubeconfig.

```bash
noeud() { docker exec kb-acc-worker kubectl --kubeconfig /etc/kubernetes/kubelet.conf "$@"; }
noeud auth whoami
```

- `docker exec kb-acc-worker` : exécute la commande dans le nœud, comme le ferait
  l'attaquant.
- `--kubeconfig /etc/kubernetes/kubelet.conf` : le fichier d'accès du kubelet.

```console
ATTRIBUTE                                           VALUE
Username                                            system:node:kb-acc-worker
Groups                                              [system:nodes system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=53ec13cd3b03a2b9787f11ed41683eb582804807be19463c31bf717f21d9c1ae]
```

Commence par les lectures. Prédis lesquelles de ces cinq requêtes aboutissent.

```bash
noeud get nodes
noeud get pods -A --field-selector spec.nodeName=kb-acc-worker
noeud -n demo-acc-noeud get secret acc-secret-worker -o jsonpath='{.data.cle}' | base64 -d; echo
noeud -n demo-acc-noeud get secret acc-secret-ailleurs
noeud -n kube-system get secrets
```

- `-A` : tous les namespaces.
- `--field-selector spec.nodeName=kb-acc-worker` : ne demande que les Pods de ce nœud.
- `-o jsonpath='{.data.cle}'` : n'affiche que la valeur du Secret, que `base64 -d` décode ;
  le `echo` qui suit ajoute le retour à la ligne manquant.

```console
Error from server (Forbidden): nodes is forbidden: User "system:node:kb-acc-worker" cannot list resource "nodes" in API group "" at the cluster scope: node: node 'kb-acc-worker' cannot read all nodes, only its own Node object
NAMESPACE        NAME               READY   STATUS    RESTARTS   AGE
demo-acc-noeud   sur-worker         1/1     Running   0          5s
kube-system      kindnet-6gd82      1/1     Running   0          58s
kube-system      kube-proxy-rsmvm   1/1     Running   0          58s
valeur-du-worker
Error from server (Forbidden): secrets "acc-secret-ailleurs" is forbidden: User "system:node:kb-acc-worker" cannot get resource "secrets" in API group "" in the namespace "demo-acc-noeud": node: no relationship found between node 'kb-acc-worker' and this object
Error from server (Forbidden): secrets is forbidden: User "system:node:kb-acc-worker" cannot list resource "secrets" in API group "" in the namespace "kube-system": node: No Object name found
```

Le kubelet volé voit ses trois Pods et le Secret de l'un d'eux, rien d'autre. Chaque
refus est signé `node:`, la marque du Node authorizer. Passe aux écritures.

```bash
noeud -n demo-acc-noeud run intrus --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
noeud -n demo-acc-noeud delete pod ailleurs
noeud label node kb-acc-worker acc-zone=sensible
noeud label node kb-acc-worker node-restriction.kubernetes.io/acc-zone=sensible
noeud taint node kb-acc-worker acc=x:NoSchedule
```

- `--image` : l'image du Pod que l'attaquant tente de créer.

```console
Error from server (Forbidden): pods "intrus" is forbidden: pod does not have "kubernetes.io/config.mirror" annotation, node "kb-acc-worker" can only create mirror pods
Error from server (Forbidden): pods "ailleurs" is forbidden: node "kb-acc-worker" can only delete pods with spec.nodeName set to itself
node/kb-acc-worker labeled
Error from server (Forbidden): nodes "kb-acc-worker" is forbidden: is not allowed to modify labels: node-restriction.kubernetes.io/acc-zone
Error from server (Forbidden): nodes "kb-acc-worker" is forbidden: node "kb-acc-worker" is not allowed to modify taints
```

Quatre refus de NodeRestriction, et une réussite : le label `acc-zone=sensible` est posé.
Tout Pod qui sélectionne ce label viendrait sur le nœud de l'attaquant. Le même label
sous le préfixe réservé est refusé. Essaie maintenant d'obtenir des jetons.

```bash
UID_POD=$(kubectl -n demo-acc-noeud get pod sur-worker -o jsonpath='{.metadata.uid}')
noeud -n demo-acc-noeud create token acc-app-worker --bound-object-kind Pod --bound-object-name sur-worker --bound-object-uid "$UID_POD" | cut -c1-40
noeud -n demo-acc-noeud create token acc-app-ailleurs --bound-object-kind Pod --bound-object-name sur-worker --bound-object-uid "$UID_POD"
noeud -n demo-acc-noeud create token acc-app-worker --audience acc-autre --bound-object-kind Pod --bound-object-name sur-worker --bound-object-uid "$UID_POD"
```

- `-o jsonpath='{.metadata.uid}'` : n'affiche que l'UID du Pod.
- `--bound-object-kind`, `--bound-object-name`, `--bound-object-uid` : lient le jeton à ce
  Pod précis.
- `--audience` : l'audience demandée pour le jeton.
- `cut -c1-40` : ne garde que les quarante premiers caractères du jeton obtenu.

```console
eyJhbGciOiJSUzI1NiIsImtpZCI6ImVyd2RHMXly
error: failed to create token: serviceaccounts "acc-app-ailleurs" is forbidden: User "system:node:kb-acc-worker" cannot create resource "serviceaccounts/token" in API group "" in the namespace "demo-acc-noeud": node: no relationship found between node 'kb-acc-worker' and this object
error: failed to create token: serviceaccounts "acc-app-worker" is forbidden: system:node:kb-acc-worker is not authorized to request tokens for audience "acc-autre"
```

Un jeton pour le compte d'un Pod du nœud : accordé. Pour un compte qui n'y tourne pas, ou
pour une audience que le Pod ne demande pas : refusé. Laisse maintenant l'API de côté et
lis les fichiers du nœud.

```bash
docker exec kb-acc-worker sh -c 'cat /var/lib/kubelet/pods/*/volumes/kubernetes.io~secret/secret/cle'; echo
docker exec kb-acc-worker sh -c 'for f in /var/lib/kubelet/pods/*/volumes/kubernetes.io~projected/*/token; do kubectl --server https://kb-acc-control-plane:6443 --certificate-authority /etc/kubernetes/pki/ca.crt --token "$(cat $f)" auth whoami -o jsonpath="{.status.userInfo.username}{\"\n\"}"; done'
```

- `sh -c '...'` : fait exécuter la ligne par un shell dans le nœud, pour que les `*` y
  soient développés.
- `--server`, `--certificate-authority` : l'adresse de l'API server et la CA qui permet de
  le vérifier.
- `--token` : le jeton lu dans le fichier, présenté à la place du certificat du kubelet.
- `-o jsonpath="..."` : n'affiche que le nom d'utilisateur reconnu par l'API.

```console
valeur-du-worker
system:serviceaccount:demo-acc-noeud:acc-app-worker
system:serviceaccount:kube-system:kube-proxy
system:serviceaccount:kube-system:kindnet
```

Le Secret est en clair dans les fichiers du nœud, et l'attaquant dispose de trois identités de plus
que celle du kubelet. Mesure ce que vaut celle du plugin réseau.

```bash
kubectl auth can-i list pods -A --as=system:serviceaccount:kube-system:kindnet
kubectl auth can-i list secrets -A --as=system:serviceaccount:kube-system:kindnet
```

- `--as` : pose la question au nom de ce ServiceAccount.

```console
yes
no
```

Le kubelet ne pouvait lister que ses Pods, `kindnet` les liste tous : le DaemonSet élargit
le rayon d'action. Passe à la réponse à incident. Supprime le Pod du worker, puis relis
son Secret avec l'identité volée.

```bash
kubectl -n demo-acc-noeud delete pod sur-worker --now
sleep 5
noeud -n demo-acc-noeud get secret acc-secret-worker
```

- `--now` : supprime sans attendre le délai d'arrêt gracieux.

```console
pod "sur-worker" deleted from demo-acc-noeud namespace
Error from server (Forbidden): secrets "acc-secret-worker" is forbidden: User "system:node:kb-acc-worker" cannot get resource "secrets" in API group "" in the namespace "demo-acc-noeud": node: no relationship found between node 'kb-acc-worker' and this object
```

Le lien entre le nœud et le Secret a disparu avec le Pod. Supprime enfin l'objet Node,
comme le ferait un administrateur pressé, et regarde si cela suffit à exclure l'attaquant.

```bash
kubectl delete node kb-acc-worker
sleep 30
kubectl get nodes
docker exec -i kb-acc-worker kubectl --kubeconfig /etc/kubernetes/kubelet.conf create -f - <<'EOF'
apiVersion: v1
kind: Node
metadata:
  name: kb-acc-worker
EOF
sleep 15
kubectl get nodes
```

- `docker exec -i` : relie l'entrée standard, pour transmettre le manifeste au `kubectl`
  du nœud.

```console
node "kb-acc-worker" deleted
NAME                   STATUS   ROLES           AGE     VERSION
kb-acc-control-plane   Ready    control-plane   5m36s   v1.37.0
node/kb-acc-worker created
NAME                   STATUS   ROLES           AGE    VERSION
kb-acc-control-plane   Ready    control-plane   6m2s   v1.37.0
kb-acc-worker          Ready    <none>          16s    v1.37.0
```

Le nœud est revenu, recréé avec le certificat volé, et il est de nouveau `Ready`.
Supprimer l'objet ne retire rien à l'attaquant tant que son certificat est valable.
Détruis le cluster jetable.

```bash
kind delete cluster --name kb-acc
```

- `--name kb-acc` : le cluster à supprimer.

```console
Deleting cluster "kb-acc" ...
Deleted nodes: ["kb-acc-control-plane" "kb-acc-worker"]
```

## Idée reçue

« `kubectl drain` puis `kubectl delete node`, et le nœud compromis est sorti du cluster. »
L'expérience montre le contraire : le certificat du kubelet authentifie toujours, et il
suffit à recréer l'objet Node sous le même nom. Kubernetes ne révoque pas les certificats.
L'exclusion réelle se fait hors de Kubernetes, en coupant la machine du réseau ou en la
détruisant. Ensuite seulement vient le ménage dans l'API.

## Relances probables

- **Et si le nœud compromis est un nœud du control plane ?** Alors la question change de
  nature. Ce nœud porte la clé de la CA, la clé qui signe les jetons et les données
  d'etcd, décrites dans [[acc-pki-certificats]]. Le cluster entier est à reconstruire.
- **Que faut-il renouveler après l'incident ?** Tout ce qui a été monté sur le nœud : les
  Secrets cités par ses Pods, et les identités des ServiceAccounts qui y tournaient. Les
  jetons liés à un Pod meurent avec ce Pod, comme le montre [[acc-jetons-serviceaccount]].
- **Pourquoi le Node authorizer n'empêche-t-il pas la lecture des fichiers du nœud ?** Parce
  qu'il filtre les requêtes à l'API server. Le kubelet a déjà téléchargé ces Secrets pour
  les monter, et root lit ses fichiers. Le fonctionnement de la chaîne est dans
  [[acc-chaine-autorisation]].
- **Comment réduire le rayon d'action à l'avance ?** En regroupant les charges sensibles
  sur des nœuds dédiés, avec des labels au préfixe réservé et des taints, et en donnant
  aux DaemonSets des rôles aussi étroits que possible.

## Ce qui distingue une réponse senior

Une réponse senior parle d'abord du délai. Le certificat d'un kubelet vaut un an par
défaut : la durée d'émission, réglée par `--cluster-signing-duration`, est la seule
révocation dont on dispose, et la raccourcir est une décision d'architecture. Elle
inventorie ensuite les DaemonSets comme une surface d'attaque : un agent de collecte lié à
un ClusterRole qui lit les Secrets annule tout le travail du Node authorizer. Elle sait
que le droit de lancer des Pods privilégiés ou avec un volume `hostPath` équivaut à être
root sur le nœud, donc que ce scénario commence souvent par un simple droit de créer des
Pods. Elle sépare enfin les étapes de la réponse : isoler la machine, supprimer ses Pods
et son Node, renouveler les Secrets exposés, puis chercher dans le journal d'audit ce que
l'identité `system:node:` a demandé pendant la fenêtre de compromission.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/node/ — Using Node Authorization : les lectures et écritures accordées à un kubelet, limitées à son Node et aux Pods de son nœud, et la restriction des audiences de jetons.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#noderestriction — Admission Control in Kubernetes, section « NodeRestriction » : un kubelet ne modifie que son Node et ses Pods, ni ses taints ni les labels `node-restriction.kubernetes.io/`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#node-isolation-restriction — Assigning Pods to Nodes, section « Node isolation/restriction » : choisir des labels que le kubelet ne peut pas modifier, pour qu'un nœud compromis ne s'attire pas de charges.
- #link https://kubernetes.io/docs/concepts/security/api-server-bypass-risks/#static-pods — Kubernetes API Server Bypass Risks, section « Static Pods » : un Pod statique ne peut pas monter un Secret du cluster, mais peut monter des chemins du nœud.
- #link https://kubernetes.io/docs/concepts/security/api-server-bypass-risks/#runtime-socket — Kubernetes API Server Bypass Risks, section « Container runtime socket » : l'impact d'un nœud compromis dépend des Secrets auxquels ses conteneurs ont accès.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#x509-client-certificates — Authenticating, section « X.509 client certificates » : Kubernetes ne sait pas révoquer un certificat, qui reste valable jusqu'à son expiration.
- #link https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation — Role Based Access Control Good Practices, section « Workload creation » : qui peut lancer des Pods privilégiés peut obtenir l'accès au nœud.
- #link https://kubernetes.io/docs/tasks/tls/certificate-rotation/#enabling-client-certificate-rotation — Configure Certificate Rotation for the Kubelet, section « Enabling client certificate rotation » : la durée des certificats émis, dont ceux des kubelets, réglée par l'option `--cluster-signing-duration` du controller manager.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : l'option `--cluster-signing-duration`, `8760h0m0s` (un an) par défaut.
