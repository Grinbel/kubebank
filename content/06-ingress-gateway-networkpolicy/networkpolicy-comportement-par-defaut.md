---
id: net-networkpolicy-defaut
titre: "Sans NetworkPolicy, qui peut parler à qui dans un cluster, et que change la première politique ?"
niveau: 2
tags: [networkpolicy, cni, isolation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie trois choses : que tu sais que tout est ouvert par défaut, que tu comprends
le basculement d'un Pod vers l'isolation, et que tu sais qui applique réellement la règle.
La réponse qui l'inquiète est « j'ai créé la NetworkPolicy, donc le trafic est filtré »,
dite sans avoir vérifié que le plugin réseau du cluster la met en œuvre.

## Réponse en 30 secondes

Par défaut, tout Pod peut joindre tout autre Pod du cluster, quel que soit le namespace :
rien n'est filtré. Une NetworkPolicy est une liste d'autorisations qui vise des Pods par
leurs labels. Dès qu'une politique sélectionne un Pod pour un sens, l'entrée ou la sortie,
ce Pod devient isolé dans ce sens : seul passe ce qu'une politique autorise, et les
autorisations de plusieurs politiques s'additionnent. Il n'existe pas de règle de refus.
L'API server ne fait qu'enregistrer l'objet. C'est le plugin réseau du cluster qui filtre
les paquets sur chaque nœud, et avec un plugin qui n'implémente pas les NetworkPolicy,
l'objet est accepté sans produire aucun effet.

## Comprendre

Dans le laboratoire, un Pod `api` écoute sur le port 8080 et deux autres Pods du même
namespace l'appellent : `front`, qui porte le label `role=front`, et `batch`, qui porte
`role=batch`. Tant qu'aucune NetworkPolicy n'existe, les deux obtiennent une réponse, et un
Pod de n'importe quel autre namespace l'obtiendrait aussi. Le modèle réseau de Kubernetes
est plat : le namespace range des objets, il ne cloisonne pas le réseau.

Tu crées ensuite une politique qui sélectionne les Pods `app=api` et autorise l'entrée
depuis les Pods `role=front`, sur le port TCP 8080. Le schéma montre le résultat relevé.

```diagram
type: blocks
caption: Une fois le Pod api sélectionné par une politique d'entrée, seuls la source autorisée et le nœud du Pod l'atteignent encore.
nodes:
  - {id: front, label: Pod front, sub: "role=front", at: [1, 1]}
  - {id: batch, label: Pod batch, sub: "role=batch", at: [1, 2]}
  - {id: node, label: "nœud du Pod api", sub: "kubelet, sondes", at: [1, 3], style: ext}
  - {id: api, label: Pod api, sub: "app=api, isolé en entrée", at: [3, 2], style: accent}
  - {id: ext, label: API server, sub: "sortie non isolée", at: [4, 2], style: muted}
edges:
  - front -> api: autorisé
  - batch --> api: délai dépassé
  - node -> api: toujours autorisé
  - api -> ext: libre
```

Le mot qui compte est **isolé**. Un Pod n'est pas isolé tant qu'aucune politique ne le
sélectionne. Il le devient pour l'entrée dès qu'une politique le sélectionne avec `Ingress`
dans `policyTypes`, et pour la sortie dès qu'une politique le sélectionne avec `Egress`.
Les deux sens sont indépendants : dans l'expérience, `api` n'accepte plus que `front`, mais
il appelle encore l'API server sans restriction, parce qu'aucune politique ne l'isole en
sortie.

Une politique ne contient que des autorisations. Quand plusieurs politiques sélectionnent
le même Pod, ce qui passe est l'union de ce qu'elles autorisent, donc l'ordre de création
n'a aucune importance et deux politiques ne peuvent pas se contredire. Pour qu'une
connexion entre deux Pods aboutisse, il faut que la sortie de la source et l'entrée de la
destination l'autorisent toutes les deux. Les paquets de réponse d'une connexion autorisée
passent sans règle supplémentaire.

Deux exceptions sont inscrites dans la documentation. Le trafic venu du nœud qui héberge le
Pod est toujours accepté. La documentation n'en donne pas la raison, mais la conséquence
est utile : le kubelet, qui envoie les sondes de santé depuis le nœud, n'est jamais
bloqué. Et un Pod ne peut pas se bloquer lui-même. L'expérience confirme la première :
depuis le nœud `kubebank-worker2`, qui porte `api`, la requête passe, alors que depuis un autre nœud elle
expire.

Reste la question de savoir qui filtre. L'API server valide et enregistre la NetworkPolicy,
rien de plus. Le filtrage est fait par le plugin réseau, souvent appelé CNI du nom de
l'interface Container Network Interface par laquelle le container runtime lui demande de
brancher chaque Pod. Ce plugin observe les politiques et programme le noyau de chaque nœud. Dans ce
laboratoire, c'est kindnet : depuis kind v0.24, il embarque le projet
`kube-network-policies` du SIG Network, et tu verras sur le nœud une table nftables nommée
`kindnet-network-policies` qui contient l'adresse du Pod `api`. Avec un plugin qui ne
s'occupe que de connectivité, comme le binaire `flanneld` employé seul, la même politique
serait acceptée par l'API et ignorée par le réseau, sans aucun message d'erreur.

## Vérifie-le toi-même

Crée le serveur `api`, son Service et les deux clients, puis appelle `api` depuis chacun.
Le chemin `/hostname` du serveur renvoie le nom du Pod qui a répondu.

```bash
kubectl create namespace demo-net-pol
kubectl -n demo-net-pol create deployment api --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-net-pol expose deployment api --port=80 --target-port=8080
kubectl -n demo-net-pol run front --labels=role=front \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
kubectl -n demo-net-pol run batch --labels=role=batch \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
kubectl -n demo-net-pol wait --for=condition=Ready pod --all --timeout=60s
kubectl -n demo-net-pol get pods -o wide
```

- `-n demo-net-pol` : le namespace de l'expérience.
- `--replicas=1` : un seul Pod serveur.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP et `pause` ne fait qu'attendre.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du Pod visé.
- `--labels=role=front` : pose ce label sur le Pod créé.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : rend la main quand la condition est vraie ; `--all` : pour tous
  les Pods du namespace ; `--timeout=60s` : abandonne après une minute.
- `-o wide` : ajoute les colonnes de l'adresse IP et du nœud.

```console
NAME                  READY   STATUS    RESTARTS   AGE   IP            NODE
api-c4994b678-29xdm   1/1     Running   0          0s    10.244.1.57   kubebank-worker2
batch                 1/1     Running   0          0s    10.244.1.58   kubebank-worker2
front                 1/1     Running   0          0s    10.244.2.56   kubebank-worker
```

```bash
kubectl -n demo-net-pol exec front -- curl -s -m 3 http://api/hostname
kubectl -n demo-net-pol exec batch -- curl -s -m 3 http://api/hostname
```

- `-s` : curl n'affiche pas sa barre de progression.
- `-m 3` : curl abandonne après trois secondes.

```console
api-c4994b678-29xdm
api-c4994b678-29xdm
```

Aucune politique n'existe, donc les deux clients passent. Prédis maintenant ce que chacun
obtiendra une fois cette politique appliquée, puis rejoue les deux appels.

```bash
kubectl apply -n demo-net-pol -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-depuis-front
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              role: front
      ports:
        - protocol: TCP
          port: 8080
EOF
kubectl -n demo-net-pol exec front -- curl -s -m 3 http://api/hostname
kubectl -n demo-net-pol exec batch -- curl -s -m 3 http://api/hostname
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
networkpolicy.networking.k8s.io/api-depuis-front created
api-c4994b678-29xdm
command terminated with exit code 28
```

Le code 28 de curl signifie « délai dépassé » : le paquet de `batch` est jeté en silence,
il n'y a pas de refus explicite. Remarque que la politique nomme le port 8080, celui du
Pod, et non le port 80 du Service : le filtrage s'applique au paquet tel qu'il arrive au
Pod. Vérifie ensuite que `api` n'est isolé que dans un sens, en lui faisant appeler
l'API server.

```bash
kubectl -n demo-net-pol exec deploy/api -- \
  curl -s -m 3 -k -o /dev/null -w '%{http_code}\n' https://kubernetes.default.svc/version
```

- `deploy/api` : exécute la commande dans un Pod du Deployment `api`.
- `-k` : curl ne vérifie pas le certificat du serveur.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{http_code}\n'` : affiche seulement le code HTTP.

```console
200
```

Compare maintenant le nœud qui héberge le Pod et un autre nœud. Remplace l'adresse par
celle de ton Pod `api`.

```bash
docker exec kubebank-worker2 curl -s -m 3 http://10.244.1.57:8080/hostname
docker exec kubebank-worker curl -s -m 3 http://10.244.1.57:8080/hostname
```

- `docker exec kubebank-worker2` : avec kind, chaque nœud est un conteneur Docker ; la
  commande s'exécute dans le nœud nommé.

```console
api-c4994b678-29xdm
```

Seul le nœud du Pod reçoit une réponse, le second appel expire sans rien afficher. Il reste
à voir que l'identité utilisée par la politique est le label, rien d'autre.

```bash
kubectl -n demo-net-pol label pod batch role=front --overwrite
kubectl -n demo-net-pol exec batch -- curl -s -m 3 http://api/hostname
```

- `--overwrite` : remplace la valeur d'un label qui existe déjà.

```console
pod/batch labeled
api-c4994b678-29xdm
```

Regarde enfin sur le nœud ce que le plugin réseau a programmé. La seconde commande demande
si l'adresse du Pod `api` figure dans l'ensemble des Pods à filtrer.

```bash
docker exec kubebank-worker2 nft list tables
docker exec kubebank-worker2 nft get element inet kindnet-network-policies podips-v4 '{ 10.244.1.57 }'
```

- `nft list tables` : liste les tables nftables du noyau du nœud.
- `nft get element inet kindnet-network-policies podips-v4 '{ ... }'` : cherche une adresse
  dans l'ensemble `podips-v4` de la table `kindnet-network-policies`, de la famille `inet`.

```console
table ip nat
table ip mangle
table ip filter
table ip6 mangle
table ip6 nat
table ip6 filter
table inet kindnet-network-policies
table inet kindnet-network-policies {
	set podips-v4 {
		type ipv4_addr
		elements = { 10.244.1.57 }
	}
}
```

La même recherche avec l'adresse de `batch`, que la politique ne sélectionne pas, échoue.

```bash
kubectl delete namespace demo-net-pol
```

## Idée reçue

« Une NetworkPolicy est une règle de pare-feu : je l'applique et le flux est coupé. » Deux
erreurs. D'abord, la politique ne contient aucun refus : c'est le fait de sélectionner le
Pod qui l'isole, et les règles ne font que rouvrir. Une politique sans aucune règle
`ingress` coupe donc toute l'entrée du Pod. Ensuite, l'objet seul ne coupe rien. Si le
plugin réseau n'implémente pas les NetworkPolicy, `kubectl apply` répond `created` et le
trafic continue de passer, ce qui donne une fausse impression de sécurité. La seule preuve
est un test de connexion, comme celui de `batch` ci-dessus.

## Relances probables

- **Comment fermer tout un namespace d'un coup ?** Avec une politique dont le `podSelector`
  est vide, qui sélectionne donc tous les Pods, et qui ne contient aucune règle. C'est le
  sujet de [[net-default-deny-dns]], avec le piège du DNS.
- **Une politique du namespace A peut-elle protéger les Pods du namespace B ?** Non. Une
  NetworkPolicy est un objet de namespace et son `podSelector` ne voit que les Pods de son
  propre namespace. Elle peut en revanche autoriser des sources d'autres namespaces, ce que
  détaille [[net-networkpolicy-selecteurs]].
- **Que devient une connexion déjà ouverte quand la politique arrive ?** La documentation
  laisse ce point à l'implémentation : selon le plugin, la connexion existante est coupée
  ou continue. Elle précise aussi qu'aucun champ de l'API n'indique à quel moment une
  politique est réellement appliquée.

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#the-two-sorts-of-pod-isolation — Network Policies, section « The two sorts of pod isolation » : un Pod est non isolé par défaut, devient isolé dans un sens dès qu'une politique le sélectionne pour ce sens, et les politiques s'additionnent.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#prerequisites — Network Policies, section « Prerequisites » : les politiques sont mises en œuvre par le plugin réseau, et créer l'objet sans implémentation n'a aucun effet.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#networkpolicy-s-impact-on-existing-connections — Network Policies, section « NetworkPolicy's impact on existing connections » : le sort des connexions déjà établies dépend de l'implémentation.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#pod-lifecycle — Network Policies, section « Pod lifecycle » : l'API ne permet pas de savoir quand une politique est effectivement appliquée.
- #link https://github.com/kubernetes-sigs/kind/releases/tag/v0.24.0 — Notes de version de kind v0.24.0 : kindnet prend en charge les NetworkPolicy grâce au projet kube-network-policies.
- #link https://github.com/flannel-io/flannel — Dépôt de Flannel, README : le binaire `flanneld` n'applique pas lui-même les NetworkPolicy, il faut lui adjoindre un contrôleur.
