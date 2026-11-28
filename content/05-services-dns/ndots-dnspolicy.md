---
id: svc-ndots
titre: "À quoi sert `ndots:5` dans le `resolv.conf` d'un Pod, et que coûte-t-il ?"
niveau: 3
tags: [dns, ndots, dnspolicy, performance]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a déjà regardé le trafic DNS d'un cluster. Il attend la
règle exacte, un chiffre, et un remède qui ne casse rien. La réponse qui inquiète est
« il suffit de mettre `ndots:1` », sans mesurer ce que cela change pour les noms internes.

## Réponse en 30 secondes

`ndots:5` dit au résolveur du Pod qu'un nom de moins de cinq points est d'abord essayé avec
chaque domaine de la liste `search`, et seulement ensuite tel quel. C'est ce qui permet
d'écrire `web` ou `web.autre-namespace` sans le suffixe du cluster. Le coût porte sur les
noms extérieurs : `kubernetes.io` n'a qu'un point, donc le résolveur essaie d'abord les
trois domaines du cluster, en A et en AAAA. Cela fait six requêtes en échec avant les deux
utiles, soit quatre fois le trafic DNS nécessaire. Les remèdes sont d'écrire les noms
extérieurs avec un point final, ou de baisser `ndots` par `dnsConfig` sur les Pods qui
appellent beaucoup l'extérieur, après avoir vérifié que leurs noms internes se résolvent
encore.

## Comprendre

Dans le laboratoire, un Pod doté du `resolv.conf` habituel d'un cluster résout
`kubernetes.io`. Un serveur DNS placé en coupure enregistre ce que le Pod envoie
réellement : huit requêtes, dont six reçoivent `NXDOMAIN`, la réponse « ce nom n'existe
pas ».

```diagram
type: sequence
caption: Avec ndots:5, un nom extérieur parcourt toute la liste search avant d'être essayé tel quel. Chaque flèche compte double, une requête A et une requête AAAA.
actors: [application, résolveur du Pod, CoreDNS]
steps:
  - "application -> résolveur du Pod: kubernetes.io ?"
  - "note résolveur du Pod: un seul point, moins que 5"
  - "résolveur du Pod -> CoreDNS: kubernetes.io.demo-svc.svc.cluster.local ?"
  - "CoreDNS --> résolveur du Pod: NXDOMAIN"
  - "résolveur du Pod -> CoreDNS: kubernetes.io.svc.cluster.local ?"
  - "CoreDNS --> résolveur du Pod: NXDOMAIN"
  - "résolveur du Pod -> CoreDNS: kubernetes.io.cluster.local ?"
  - "CoreDNS --> résolveur du Pod: NXDOMAIN"
  - "résolveur du Pod => CoreDNS: kubernetes.io. ?"
  - "CoreDNS --> résolveur du Pod: les adresses"
```

La règle vient du résolveur, la bibliothèque qui traduit les noms dans chaque processus.
Il compte les points du nom demandé. S'il y en a moins que `ndots`, il ajoute tour à tour
chaque domaine de la ligne `search`, et n'essaie le nom seul qu'en dernier. S'il y en a
autant ou plus, il essaie le nom seul en premier. Un nom terminé par un point est dit
absolu : il n'est jamais complété.

La valeur par défaut d'un système Linux est 1. Kubernetes écrit 5 pour que toutes les
formes abrégées d'un nom interne passent par la liste, jusqu'à la plus longue, celle d'un
enregistrement SRV comme `_http._tcp.web.demo-svc.svc`, qui contient quatre points. Le prix
est payé par tous les autres noms. Voici ce que le laboratoire a mesuré, avec les trois
domaines de recherche du cluster :

| `ndots` | Nom demandé | Requêtes émises | Dont en échec |
|---|---|---|---|
| 5 | `kubernetes.io` | 8 | 6 |
| 5 | `kubernetes.io.` | 2 | 0 |
| 5 | `web` | 2 | 0 |
| 5 | `web.demo-svc.svc.cluster.local` | 8 | 6 |
| 1 | `kubernetes.io` | 2 | 0 |

La quatrième ligne surprend : le nom complet d'un Service, écrit sans point final, coûte
quatre fois plus cher que son nom court. Il contient quatre points, donc moins que cinq,
et il parcourt lui aussi toute la liste. Sur un vrai cluster, la liste `search` contient
en plus les domaines du nœud, ce qui ajoute deux requêtes par domaine.

Ces requêtes en trop sont rapides une à une. Leur coût est ailleurs : elles multiplient la
charge de CoreDNS et le nombre de paquets UDP, donc l'exposition aux pertes qui produisent
des délais de plusieurs secondes.

Deux champs du Pod règlent ce comportement. Le champ `dnsPolicy` choisit la base du
fichier :

| `dnsPolicy` | Contenu du `resolv.conf` |
|---|---|
| `ClusterFirst` | le DNS du cluster, la liste `search` du cluster et `ndots:5` ; c'est la valeur par défaut |
| `Default` | celui du nœud, donc sans les noms du cluster |
| `ClusterFirstWithHostNet` | celui du cluster, pour un Pod en `hostNetwork`, qui recevrait sinon celui du nœud |
| `None` | rien : tout vient de `dnsConfig` |

Le champ `dnsConfig` ajoute des serveurs, des domaines et des options à cette base. C'est
lui qui permet de garder `ClusterFirst` et de ne changer que `ndots`.

Baisser `ndots` a un piège, que le laboratoire montre. Avec `ndots:1`, le nom
`web.demo-svc` contient un point, donc il est essayé seul en premier, et il échoue. La
suite dépend de la bibliothèque. Le `curl` de l'image, qui résout avec c-ares, essaie
ensuite la liste `search` et trouve le Service. La glibc, la bibliothèque C de Debian et
d'Ubuntu, fait de même : c'est le comportement que décrit la page de manuel. La libc musl
de la même image, celle d'Alpine, s'arrête à l'échec : le nom ne se résout plus.

## Vérifie-le toi-même

Crée un Service `web`, puis un serveur DNS qui journalise chaque requête et la transmet au
DNS du cluster. Son adresse est fixée à `10.96.0.53` pour pouvoir l'écrire dans les Pods.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc create deployment web \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc expose deployment web --port=80 --target-port=8080
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: dns-journal
data:
  Corefile: |
    .:53 {
        log . "{type} {name} {rcode}"
        forward . 10.96.0.10
    }
---
apiVersion: v1
kind: Pod
metadata:
  name: dns-journal
  labels:
    app: dns-journal
spec:
  containers:
    - name: coredns
      image: registry.k8s.io/coredns/coredns:v1.14.6
      args: ["-conf", "/etc/coredns/Corefile"]
      volumeMounts:
        - name: conf
          mountPath: /etc/coredns
  volumes:
    - name: conf
      configMap:
        name: dns-journal
---
apiVersion: v1
kind: Service
metadata:
  name: dns-journal
spec:
  clusterIP: 10.96.0.53
  selector:
    app: dns-journal
  ports:
    - name: dns
      port: 53
      protocol: UDP
    - name: dns-tcp
      port: 53
      protocol: TCP
EOF
```

- `-n demo-svc` : le namespace de travail.
- `--image=...` : l'image de test agnhost et son serveur HTTP `netexec`.
- `--` : sépare les options de `kubectl` de la commande du conteneur.
- `--http-port=8080` : le port d'écoute du serveur.
- `--port=80` : le port du Service.
- `--target-port=8080` : le port des Pods.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-conf` (dans le manifeste) : le fichier de configuration que CoreDNS doit lire. Sa ligne
  `log` écrit pour chaque requête son type, son nom et le code de la réponse.

Crée deux Pods sondes qui utilisent ce serveur, avec la liste `search` d'un Pod du
namespace, l'un en `ndots:5`, l'autre en `ndots:1`.

```bash
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sonde-5
spec:
  dnsPolicy: None
  dnsConfig:
    nameservers: ["10.96.0.53"]
    searches: ["demo-svc.svc.cluster.local", "svc.cluster.local", "cluster.local"]
    options:
      - name: ndots
        value: "5"
  containers:
    - name: client
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      command: ["/agnhost", "pause"]
---
apiVersion: v1
kind: Pod
metadata:
  name: sonde-1
spec:
  dnsPolicy: None
  dnsConfig:
    nameservers: ["10.96.0.53"]
    searches: ["demo-svc.svc.cluster.local", "svc.cluster.local", "cluster.local"]
    options:
      - name: ndots
        value: "1"
  containers:
    - name: client
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      command: ["/agnhost", "pause"]
EOF
kubectl -n demo-svc wait --for=condition=Ready pod/dns-journal pod/sonde-5 pod/sonde-1 --timeout=90s
kubectl -n demo-svc exec sonde-5 -- cat /etc/resolv.conf
```

- `--for=condition=Ready` : attend que les trois Pods soient prêts.
- `--timeout=90s` : abandonne après quatre-vingt-dix secondes.

```console
search demo-svc.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.53
options ndots:5
```

Résous un nom extérieur depuis `sonde-5`, puis lis aussitôt le journal. Avant de le lire,
prédis le nombre de lignes.

```bash
kubectl -n demo-svc exec sonde-5 -- getent ahosts kubernetes.io > /dev/null
kubectl -n demo-svc logs dns-journal --since=2s
```

- `getent ahosts` : résout un nom avec la bibliothèque C du conteneur, comme le fait une
  application ; la sortie est jetée dans `/dev/null`, seul le journal nous intéresse.
- `--since=2s` : n'affiche que les lignes des deux dernières secondes, donc celles de la
  commande qui précède.

```console
[INFO] AAAA kubernetes.io.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] A kubernetes.io.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] A kubernetes.io.svc.cluster.local. NXDOMAIN
[INFO] AAAA kubernetes.io.svc.cluster.local. NXDOMAIN
[INFO] AAAA kubernetes.io.cluster.local. NXDOMAIN
[INFO] A kubernetes.io.cluster.local. NXDOMAIN
[INFO] AAAA kubernetes.io. NOERROR
[INFO] A kubernetes.io. NOERROR
```

Recommence avec le point final.

```bash
kubectl -n demo-svc exec sonde-5 -- getent ahosts kubernetes.io. > /dev/null
kubectl -n demo-svc logs dns-journal --since=2s
```

```console
[INFO] AAAA kubernetes.io. NOERROR
[INFO] A kubernetes.io. NOERROR
```

Compare maintenant le nom court d'un Service et son nom complet sans point final.

```bash
kubectl -n demo-svc exec sonde-5 -- getent ahosts web > /dev/null
kubectl -n demo-svc logs dns-journal --since=2s
```

```console
[INFO] A web.demo-svc.svc.cluster.local. NOERROR
[INFO] AAAA web.demo-svc.svc.cluster.local. NOERROR
```

```bash
kubectl -n demo-svc exec sonde-5 -- getent ahosts web.demo-svc.svc.cluster.local > /dev/null
kubectl -n demo-svc logs dns-journal --since=2s
```

```console
[INFO] AAAA web.demo-svc.svc.cluster.local.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] A web.demo-svc.svc.cluster.local.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] AAAA web.demo-svc.svc.cluster.local.svc.cluster.local. NXDOMAIN
[INFO] A web.demo-svc.svc.cluster.local.svc.cluster.local. NXDOMAIN
[INFO] AAAA web.demo-svc.svc.cluster.local.cluster.local. NXDOMAIN
[INFO] A web.demo-svc.svc.cluster.local.cluster.local. NXDOMAIN
[INFO] AAAA web.demo-svc.svc.cluster.local. NOERROR
[INFO] A web.demo-svc.svc.cluster.local. NOERROR
```

Passe au Pod en `ndots:1`. Le nom extérieur ne coûte plus que deux requêtes.

```bash
kubectl -n demo-svc exec sonde-1 -- getent ahosts kubernetes.io > /dev/null
kubectl -n demo-svc logs dns-journal --since=2s
```

```console
[INFO] A kubernetes.io. NOERROR
[INFO] AAAA kubernetes.io. NOERROR
```

Essaie maintenant, toujours en `ndots:1`, le nom `web.demo-svc`, d'abord avec la libc,
puis avec `curl`.

```bash
kubectl -n demo-svc exec sonde-1 -- getent ahosts web.demo-svc
kubectl -n demo-svc logs dns-journal --since=2s
```

```console
command terminated with exit code 2
[INFO] AAAA web.demo-svc. NXDOMAIN
[INFO] A web.demo-svc. NXDOMAIN
```

```bash
kubectl -n demo-svc exec sonde-1 -- curl -s -m 5 http://web.demo-svc/hostname; echo
kubectl -n demo-svc logs dns-journal --since=2s
```

- `-s` : n'affiche ni progression ni erreur.
- `-m 5` : abandonne après cinq secondes.

```console
web-65fdcb68bd-zbr49
[INFO] AAAA web.demo-svc. NXDOMAIN
[INFO] A web.demo-svc. NXDOMAIN
[INFO] AAAA web.demo-svc.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] A web.demo-svc.demo-svc.svc.cluster.local. NXDOMAIN
[INFO] AAAA web.demo-svc.svc.cluster.local. NOERROR
[INFO] A web.demo-svc.svc.cluster.local. NOERROR
```

La libc de l'image n'a essayé que le nom seul et a échoué. `curl` a poursuivi avec la
liste `search`. Le même réglage donne donc deux résultats selon le programme. Termine par
le réglage le plus courant : garder la politique par défaut et ne changer que `ndots`.

```bash
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: ajuste
spec:
  dnsConfig:
    options:
      - name: ndots
        value: "2"
  containers:
    - name: client
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      command: ["/agnhost", "pause"]
EOF
kubectl -n demo-svc wait --for=condition=Ready pod/ajuste
kubectl -n demo-svc get pod ajuste -o jsonpath='{.spec.dnsPolicy}{"\n"}'
kubectl -n demo-svc exec ajuste -- grep -E 'nameserver|options' /etc/resolv.conf
```

- `-o jsonpath='{.spec.dnsPolicy}{"\n"}'` : n'affiche que la politique DNS du Pod.
- `-E` : active les expressions régulières étendues, pour l'alternative `|`.

```console
ClusterFirst
nameserver 10.96.0.10
options ndots:2
```

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Écrire le nom complet du Service évite les recherches inutiles. » Le nom
`web.demo-svc.svc.cluster.local` contient quatre points, donc moins que cinq, et le
résolveur le fait passer par toute la liste `search` : huit requêtes au lieu de deux. Seul
le point final, `web.demo-svc.svc.cluster.local.`, rend le nom absolu. Pour un Service du
même namespace, le nom court reste le moins coûteux.

## Relances probables

- **Pourquoi cinq, et pas deux ou trois ?** Pour que la forme abrégée la plus longue passe
  encore par la liste `search` : un enregistrement SRV écrit
  `_port._proto.service.namespace.svc` contient quatre points.
- **`Default` est-elle la politique par défaut ?** Non. Sans indication, un Pod reçoit
  `ClusterFirst`. `Default` signifie « hérite du nœud », et le Pod ne résout alors plus les
  noms des Services.
- **Quel est le lien avec les délais DNS de cinq secondes ?** Chaque requête en trop est un
  paquet UDP de plus qui peut être perdu : voir [[svc-dns-timeouts]].
- **D'où vient la liste `search` par défaut ?** Voir [[svc-dns-noms]].

## Sources

- #link https://man7.org/linux/man-pages/man5/resolv.conf.5.html — resolv.conf(5) : la directive `search`, l'option `ndots` et sa valeur par défaut de 1, le seuil à partir duquel un nom est d'abord essayé comme nom absolu, avant que les domaines de la liste lui soient ajoutés.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-s-dns-policy — DNS for Services and Pods, section « Pod's DNS Policy » : les quatre politiques, et la note « Default n'est pas la politique par défaut ».
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-dns-config — DNS for Services and Pods, section « Pod's DNS Config » : les champs `nameservers`, `searches` et `options`, fusionnés avec la base de la politique choisie.
- #link https://github.com/kubernetes/kubernetes/issues/33554 — Dépôt kubernetes, issue 33554, commentaire de thockin du 10 décembre 2016 : un mainteneur du projet déroule le raisonnement qui mène à `ndots:5`, jusqu'aux enregistrements SRV.
- #link https://coredns.io/plugins/log/ — CoreDNS, plugin log : le format de journal personnalisé utilisé par le serveur placé en coupure.
