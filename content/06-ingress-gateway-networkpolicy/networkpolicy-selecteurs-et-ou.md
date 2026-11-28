---
id: net-networkpolicy-selecteurs
titre: "Dans une règle de NetworkPolicy, quand podSelector et namespaceSelector se combinent-ils par ET, et quand par OU ?"
niveau: 3
tags: [networkpolicy, selecteurs, ipblock, egress]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est la question piège classique sur les NetworkPolicy : un seul tiret YAML change le sens
de la règle, et l'erreur ouvre un service à tout un namespace sans que personne le voie. Le
jury attend que tu saches lire la structure de la liste `from`, que tu connaisses la portée
de chaque sélecteur, et que tu saches à quoi sert `ipBlock`.

## Réponse en 30 secondes

`from` et `to` sont des listes. Les éléments de la liste se combinent par OU : il suffit
que la source corresponde à l'un d'eux. À l'intérieur d'un même élément, un
`namespaceSelector` et un `podSelector` se combinent par ET : la source doit être un Pod
portant ces labels, dans un namespace portant ces labels. Un `podSelector` seul ne regarde
que le namespace de la politique, et un `namespaceSelector` seul autorise tous les Pods des
namespaces choisis. Pour ce qui n'est pas un Pod, on utilise `ipBlock`, une plage CIDR avec
des exceptions éventuelles, prévue pour des adresses extérieures au cluster. En cas de
doute, `kubectl describe networkpolicy` affiche la règle telle que Kubernetes l'a comprise.

## Comprendre

Dans le laboratoire, le Pod `api` du namespace `demo-net-sel` est appelé par quatre
clients : un Pod `front` et un Pod `autre` dans son propre namespace, et un `front` et un
`autre` dans le namespace `demo-net-part`, qui porte le label `equipe=partenaire`.
L'intention est d'ouvrir `api` aux seuls Pods `front` de l'équipe partenaire. Voici deux
écritures qui ne diffèrent que par un tiret.

```text
# Deux éléments dans la liste : OU      # Un seul élément : ET
ingress:                                ingress:
  - from:                                 - from:
      - namespaceSelector:                    - namespaceSelector:
          matchLabels:                            matchLabels:
            equipe: partenaire                      equipe: partenaire
      - podSelector:                            podSelector:
          matchLabels:                            matchLabels:
            role: front                             role: front
```

À gauche, le tiret devant `podSelector` ouvre un second élément dans la liste. La règle se
lit alors « tout Pod d'un namespace partenaire, ou tout Pod `front` de mon namespace ». À
droite, les deux sélecteurs appartiennent au même élément et la règle se lit « les Pods
`front` des namespaces partenaires ». Les résultats relevés sur le cluster sont les
suivants.

| Source | Sans politique | Deux éléments (OU) | Un élément (ET) |
|---|---|---|---|
| `demo-net-sel/front` | 200 | 200 | bloqué |
| `demo-net-sel/autre` | 200 | bloqué | bloqué |
| `demo-net-part/front` | 200 | 200 | 200 |
| `demo-net-part/autre` | 200 | 200 | bloqué |

La version OU laisse entrer `demo-net-part/autre`, que personne ne voulait autoriser. La
version ET réserve une autre surprise : le `front` du namespace local est bloqué, parce
que son namespace ne porte pas le label `equipe=partenaire`. Chaque sélecteur a une portée
précise. Un `podSelector` seul ne cherche que dans le namespace de la politique. Un
`namespaceSelector` seul prend tous les Pods des namespaces qu'il désigne. Les deux
ensemble prennent les Pods désignés dans les namespaces désignés. Un namespace ne se
désigne jamais par son nom dans un champ : on passe par ses labels, dont le label
`kubernetes.io/metadata.name` que le control plane pose sur chaque namespace.

La même logique vaut à l'étage du dessus. Dans une règle, `from` et `ports` se combinent
par ET : la source doit correspondre et le port aussi. Les règles de la liste `ingress`
entre elles, comme les politiques entre elles, se combinent par OU.

Le troisième type de source ou de destination est `ipBlock`, une plage d'adresses en
notation CIDR dont le champ `except` retire des sous-plages. La documentation le destine
aux adresses extérieures au cluster, parce que l'adresse d'un Pod change à chaque
recréation. Dans l'expérience, une politique de sortie autorise le Pod `sonde` à joindre le
réseau des nœuds, `172.20.0.0/16`, sauf le nœud `172.20.0.5`.

Cette expérience montre aussi une zone grise. L'adresse du Service `kubernetes`,
`10.96.0.1`, n'est pas dans la plage autorisée, et pourtant l'appel passe : ici, le plugin
réseau évalue la politique après la traduction d'adresse du Service, quand la destination
est devenue `172.20.0.2`. La documentation prévient que ce comportement n'est pas défini et
varie selon le plugin, le fournisseur de cloud et l'implémentation des Services. Une règle
`ipBlock` qui dépend de cet ordre doit donc être testée sur le cluster cible.

## Vérifie-le toi-même

Crée les deux namespaces, le serveur et les quatre clients. La fonction `essai` appelle
`api` depuis chacun et affiche le code HTTP obtenu, ou `000` quand aucune réponse n'arrive.

```bash
kubectl create namespace demo-net-sel
kubectl create namespace demo-net-part
kubectl label namespace demo-net-part equipe=partenaire
kubectl -n demo-net-sel create deployment api --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-net-sel expose deployment api --port=80 --target-port=8080
for ns in demo-net-sel demo-net-part; do for pod in front autre; do
  kubectl -n $ns run $pod --labels=role=$pod \
    --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
done; done
kubectl wait --for=condition=Ready pod --all -n demo-net-sel --timeout=60s
kubectl wait --for=condition=Ready pod --all -n demo-net-part --timeout=60s
```

- `-n demo-net-sel` : le namespace visé, ici celui du serveur.
- `--replicas=1` : un seul Pod serveur.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP et `pause` ne fait qu'attendre.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du Pod visé.
- `--labels=role=$pod` : pose sur chaque client un label `role` égal à son nom.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : rend la main quand la condition est vraie ; `--all` : pour tous
  les Pods du namespace ; `--timeout=60s` : abandonne après une minute.

```bash
essai() {
  for ns in demo-net-sel demo-net-part; do for pod in front autre; do
    kubectl -n $ns exec $pod -- curl -s -m 3 -o /dev/null \
      -w "$ns/$pod : %{http_code}\n" http://api.demo-net-sel/hostname 2>/dev/null
  done; done
}
essai
```

- `-s` : curl n'affiche pas sa barre de progression ; `-m 3` : il abandonne après trois
  secondes.
- `-o /dev/null` : jette le corps de la réponse.
- `-w "... %{http_code}\n"` : affiche le nom de la source suivi du code HTTP.
- `2>/dev/null` : masque le message d'erreur de `kubectl` quand curl échoue.

```console
demo-net-sel/front : 200
demo-net-sel/autre : 200
demo-net-part/front : 200
demo-net-part/autre : 200
```

Applique la version à deux éléments. Prédis les quatre lignes avant de lancer `essai`.

```bash
kubectl apply -n demo-net-sel -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-entree
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes:
    - Ingress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              equipe: partenaire
        - podSelector:
            matchLabels:
              role: front
EOF
essai
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
networkpolicy.networking.k8s.io/api-entree created
demo-net-sel/front : 200
demo-net-sel/autre : 000
demo-net-part/front : 200
demo-net-part/autre : 200
```

Retire maintenant le tiret devant `podSelector`, et refais la prédiction.

```bash
kubectl apply -n demo-net-sel -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-entree
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes:
    - Ingress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              equipe: partenaire
          podSelector:
            matchLabels:
              role: front
EOF
essai
kubectl -n demo-net-sel describe networkpolicy api-entree
```

```console
networkpolicy.networking.k8s.io/api-entree configured
demo-net-sel/front : 000
demo-net-sel/autre : 000
demo-net-part/front : 200
demo-net-part/autre : 000
Name:         api-entree
Namespace:    demo-net-sel
Spec:
  PodSelector:     app=api
  Allowing ingress traffic:
    To Port: <any> (traffic allowed to all ports)
    From:
      NamespaceSelector: equipe=partenaire
      PodSelector: role=front
  Not affecting egress traffic
  Policy Types: Ingress
```

`describe` affiche un seul bloc `From` qui contient les deux sélecteurs. Avec la version
précédente, il affichait deux blocs `From`, un par sélecteur : c'est le moyen de relire une
politique sans se fier à l'indentation.

Passe à `ipBlock`. Relève les adresses des nœuds, puis crée un Pod `sonde` sur le nœud
`kubebank-worker`. La fonction `sorties` appelle l'API server par son adresse de nœud, le
kubelet de deux autres nœuds, puis l'API server par son adresse de Service.

```bash
kubectl get nodes -o 'custom-columns=NODE:.metadata.name,IP:.status.addresses[0].address'
kubectl -n demo-net-sel run sonde --labels=role=sonde \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"kubebank-worker"}}}' \
  --command -- /agnhost pause
kubectl -n demo-net-sel wait --for=condition=Ready pod/sonde --timeout=60s
```

- `-o 'custom-columns=...'` : n'affiche que le nom du nœud et sa première adresse.
- `--overrides='{...}'` : fusionne ce JSON dans le Pod créé, ici un `nodeSelector` qui le
  place sur `kubebank-worker`, pour que les nœuds testés ne soient pas le sien.

```console
NODE                     IP
kubebank-control-plane   172.20.0.2
kubebank-worker          172.20.0.3
kubebank-worker2         172.20.0.5
kubebank-worker3         172.20.0.4
pod/sonde created
pod/sonde condition met
```

Les adresses des nœuds dépendent du réseau Docker de ta machine : remplace celles de la
fonction ci-dessous et de la politique qui suit par les tiennes, avec le même rôle pour
chacune.

```bash
sorties() {
  for url in https://172.20.0.2:6443/version https://172.20.0.4:10250/healthz \
             https://172.20.0.5:10250/healthz https://10.96.0.1/version; do
    kubectl -n demo-net-sel exec sonde -- curl -s -k -m 3 -o /dev/null \
      -w "$url : %{http_code}\n" $url 2>/dev/null
  done
}
sorties
```

- `-k` : curl ne vérifie pas le certificat du serveur.

```console
https://172.20.0.2:6443/version : 200
https://172.20.0.4:10250/healthz : 401
https://172.20.0.5:10250/healthz : 401
https://10.96.0.1/version : 200
```

Le code 401 est la réponse du kubelet à un client non authentifié : la connexion aboutit.
Isole maintenant `sonde` en sortie, avec le réseau des nœuds moins un nœud.

```bash
kubectl apply -n demo-net-sel -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: sonde-sortie
spec:
  podSelector:
    matchLabels:
      role: sonde
  policyTypes:
    - Egress
  egress:
    - to:
        - ipBlock:
            cidr: 172.20.0.0/16
            except:
              - 172.20.0.5/32
EOF
sorties
kubectl -n demo-net-sel exec sonde -- curl -sS -m 5 http://api/hostname
```

- `-sS` : curl n'affiche pas sa barre de progression, mais affiche les erreurs.
- `-m 5` : curl abandonne après cinq secondes.

```console
networkpolicy.networking.k8s.io/sonde-sortie created
https://172.20.0.2:6443/version : 200
https://172.20.0.4:10250/healthz : 401
https://172.20.0.5:10250/healthz : 000
https://10.96.0.1/version : 200
curl: (28) Resolving timed out after 5000 milliseconds
command terminated with exit code 28
```

Le nœud exclu par `except` ne répond plus. L'appel à `10.96.0.1` passe, pour la raison
donnée plus haut. Le dernier appel échoue à la résolution du nom : la politique de sortie
n'autorise pas le DNS, qui passe par des Pods et non par le réseau des nœuds.

```bash
kubectl delete namespace demo-net-sel demo-net-part
```

## Idée reçue

« `namespaceSelector: {}` ne sélectionne rien, puisqu'il est vide. » C'est le contraire :
un sélecteur vide correspond à tout. `namespaceSelector: {}` désigne tous les namespaces,
donc tous les Pods du cluster, et `podSelector: {}` désigne tous les Pods du namespace de
la politique. Une règle écrite ainsi pour « ne rien oublier » ouvre le service au cluster
entier. À l'inverse, une liste `ingress` absente ou vide n'autorise rien.

## Relances probables

- **Comment autoriser un namespace précis sans lui ajouter de label ?** En sélectionnant le
  label `kubernetes.io/metadata.name`, posé par le control plane sur chaque namespace avec
  son nom pour valeur. C'est ce que fait la règle DNS de [[net-default-deny-dns]].
- **Peut-on écrire « tout sauf ce Pod » ?** Non. Une NetworkPolicy ne contient que des
  autorisations. Le seul retrait possible est le champ `except` d'un `ipBlock`, qui porte
  sur des adresses. Les refus explicites relèvent d'autres API, présentées dans
  [[net-networkpolicy-limites]].
- **Une politique de sortie peut-elle viser un Service par son nom ?** Non, la
  documentation le range parmi ce que l'API ne sait pas faire. On vise les Pods qui sont
  derrière le Service par leurs labels, comme le fait l'expérience de
  [[net-networkpolicy-defaut]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-to-and-from-selectors — Network Policies, section « Behavior of to and from selectors » : les quatre formes de sélecteur, l'exemple à un élément (ET) et à deux éléments (OU), l'usage d'`ipBlock` pour des adresses extérieures et l'ordre non défini par rapport à la réécriture d'adresses.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#networkpolicy-resource — Network Policies, section « The NetworkPolicy resource » : une règle autorise le trafic qui correspond à la fois à `from` et à `ports`, et un `podSelector` vide sélectionne tous les Pods du namespace.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#targeting-a-namespace-by-its-name — Network Policies, section « Targeting a Namespace by its name » : un namespace ne se désigne que par ses labels, dont `kubernetes.io/metadata.name`.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#what-you-can-t-do-with-network-policies-at-least-not-yet — Network Policies, section « What you can't do with network policies » : pas de refus explicite, pas de ciblage d'un Service par son nom.
- #link https://kubernetes.io/docs/reference/kubernetes-api/networking/network-policy-v1/ — Référence de l'API NetworkPolicy v1 : les champs `ipBlock.cidr` et `ipBlock.except`, et le sens d'un sélecteur vide.
