---
id: svc-dns-timeouts
titre: "Des résolutions DNS prennent parfois exactement cinq secondes : d'où cela vient-il, et que fais-tu ?"
niveau: 5
tags: [dns, conntrack, nodelocal, latence]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury décrit un incident que beaucoup d'équipes ont vécu : une latence intermittente de
cinq secondes, impossible à reproduire à la demande. Il attend que tu expliques le chiffre
avant la cause, que tu saches confirmer l'hypothèse par une mesure, puis que tu compares
les remèdes. La réponse qui inquiète est « il faut ajouter des réplicas à CoreDNS ».

## Réponse en 30 secondes

Cinq secondes, c'est le délai par défaut du résolveur avant de renvoyer une requête DNS
restée sans réponse. Le symptôme signifie donc qu'un paquet UDP a été perdu, pas que le
serveur est lent. Dans un cluster, la perte typique vient du noyau : le résolveur envoie
les requêtes A et AAAA au même instant depuis le même port, toutes deux traversent la
traduction d'adresse vers CoreDNS, et une course dans le suivi de connexions en fait jeter
une. Je le confirme avec le compteur `insert_failed` de `conntrack -S` sur les nœuds. Le
remède de fond est NodeLocal DNSCache : un cache DNS sur chaque nœud, joint sans traduction
d'adresse, qui parle à CoreDNS en TCP. En attendant, je réduis le nombre de requêtes et
j'ajuste les options du résolveur.

## Comprendre

Dans le laboratoire, un Pod résout vingt fois de suite un nom du cluster, et chaque
résolution prend moins d'une seconde. On injecte ensuite, avec `tc netem`, l'outil Linux
qui simule des défauts réseau, la perte d'un quart des paquets DNS du Pod : le laboratoire
imite la conséquence de la course décrite plus bas, pas la course elle-même. Onze
résolutions restent immédiates, et les neuf autres durent 5, 10, 15 ou 20 secondes, jamais
3 ni 7. Ce palier est la signature du problème.

Le chiffre vient du résolveur. Une requête DNS part en UDP, un protocole sans accusé de
réception : si le paquet se perd, personne ne le signale. Le résolveur attend donc un
délai fixe avant de réessayer, et ce délai vaut cinq secondes par défaut. Une latence de
cinq secondes pile, ou d'un multiple, désigne donc un paquet perdu et une attente arrivée
à son terme, pas un serveur qui met du temps à répondre.

Il reste à expliquer la perte. Sur un cluster, le coupable habituel n'est ni le réseau ni
CoreDNS, mais le noyau d'un nœud que la requête traverse.

```diagram
type: sequence
caption: Les requêtes A et AAAA partent ensemble du même port. La traduction vers CoreDNS crée deux entrées conntrack en même temps, l'une échoue et son paquet est jeté.
actors: [résolveur du Pod, noyau du nœud, CoreDNS]
steps:
  - "résolveur du Pod -> noyau du nœud: requête A vers 10.96.0.10"
  - "résolveur du Pod -> noyau du nœud: requête AAAA, même port source"
  - "note noyau du nœud: DNAT : deux insertions conntrack en course"
  - "noyau du nœud -> CoreDNS: requête A"
  - "note noyau du nœud: requête AAAA jetée, insert_failed + 1"
  - "CoreDNS --> résolveur du Pod: réponse A"
  - "== 5 secondes sans réponse AAAA =="
  - "résolveur du Pod => noyau du nœud: renvoie la requête"
  - "CoreDNS --> résolveur du Pod: réponse AAAA"
```

L'adresse du DNS, `10.96.0.10`, est une ClusterIP. Chaque requête passe donc par les
règles de kube-proxy, qui remplacent la destination par l'adresse d'un Pod CoreDNS, et le
noyau enregistre cette traduction dans sa table de suivi de connexions, conntrack. Or la
glibc envoie les requêtes A et AAAA en parallèle, depuis la même socket, donc avec la même
adresse et le même port source. Les deux paquets arrivent presque en même temps dans le
suivi de connexions, qui doit enregistrer leur traduction au même instant. C'est une
situation de course : quand elle tourne mal, le noyau jette l'un des deux paquets. Il
compte ces échecs d'insertion dans `insert_failed`.

La course est rare pour une requête donnée, et c'est ce qui la rend pénible : elle touche
une faible part des résolutions, au hasard. Tout ce qui multiplie les requêtes multiplie
les occasions, à commencer par `ndots:5`, qui en fait envoyer huit pour un nom extérieur.

Les remèdes se rangent par profondeur.

| Remède | Ce qu'il change | Sa limite |
|---|---|---|
| NodeLocal DNSCache | un cache par nœud, joint sans DNAT ni conntrack, et relié à CoreDNS en TCP pour les noms du cluster | un composant de plus sur chaque nœud |
| Option `single-request-reopen` ou `single-request` | A et AAAA ne partent plus ensemble du même port | propre à la glibc, sans effet sur les autres résolveurs |
| Option `use-vc` | le résolveur parle en TCP, qui retransmet seul | plus lourd qu'un échange UDP, et propre à la glibc |
| Option `timeout:1` | la perte coûte une seconde au lieu de cinq | le paquet est toujours perdu |
| Moins de requêtes : point final, `ndots` plus bas | moins d'occasions de course | ne supprime pas la cause |

NodeLocal DNSCache traite la cause. C'est un DaemonSet qui fait tourner un cache DNS sur
chaque nœud, à l'écoute d'une adresse locale au nœud. Les Pods l'interrogent directement,
sans passer par une traduction d'adresse, donc sans entrée conntrack et sans course. Pour
les noms du cluster qu'il n'a pas en cache, l'agent interroge CoreDNS en TCP, avec l'option
`force_tcp` du manifeste fourni par le projet ; les noms extérieurs partent directement vers
les serveurs DNS en amont. TCP retransmet lui-même un segment perdu, et l'entrée conntrack d'une connexion TCP disparaît à sa fermeture, alors
que celle d'un échange UDP attend une expiration, trente secondes par défaut. Le cache
retient aussi les réponses négatives, ce qui réduit le nombre de requêtes envoyées à
CoreDNS.

## Vérifie-le toi-même

Le laboratoire ne reproduit pas la course du noyau, qui ne se déclenche pas à la demande.
Il reproduit seulement sa conséquence, un paquet DNS perdu, en faisant jeter exprès des
paquets par `tc netem` dans le Pod du lecteur. Les délais que tu vas mesurer viennent donc
de cette perte injectée, et pas de conntrack. Le Pod contient un conteneur Debian, qui résout avec la glibc, et un conteneur autorisé à régler le réseau du
Pod, qui servira à jeter des paquets.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: lent
spec:
  containers:
    - name: glibc
      image: registry.k8s.io/e2e-test-images/jessie-dnsutils:1.7
      command: ["sleep", "3600"]
    - name: filtre
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      command: ["/agnhost", "pause"]
      securityContext:
        capabilities:
          add: ["NET_ADMIN"]
EOF
kubectl -n demo-svc wait --for=condition=Ready pod/lent --timeout=120s
```

- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `--timeout=120s` : laisse deux minutes, le temps de tirer l'image Debian.

Mesure vingt résolutions d'un nom du cluster, écrit avec son point final pour n'émettre
que les requêtes A et AAAA. La boucle affiche la durée de chacune, arrondie à la seconde
inférieure, puis les compte.

```bash
kubectl -n demo-svc exec lent -c glibc -- bash -c 'for i in $(seq 20); do s=$(date +%s%N); getent ahosts kubernetes.default.svc.cluster.local. > /dev/null; e=$(date +%s%N); echo "$(( (e-s)/1000000000 )) s"; done | sort | uniq -c'
```

- `-c glibc` (de `kubectl exec`) : choisit le conteneur Debian du Pod.
- `-c` (de `bash`) : exécute la chaîne qui suit comme un script.
- `+%s%N` (de `date`) : l'heure en nanosecondes, relevée avant et après la résolution.
- `-c` (de `uniq`) : préfixe chaque durée distincte par son nombre d'occurrences.

```console
     20 0 s
```

Fais maintenant perdre au Pod un quart de ses paquets UDP à destination du port 53.

```bash
kubectl -n demo-svc exec lent -c filtre -- sh -c 'tc qdisc add dev eth0 root handle 1: prio && tc qdisc add dev eth0 parent 1:3 handle 30: netem loss 25% && tc filter add dev eth0 parent 1:0 protocol ip u32 match ip protocol 17 0xff match ip dport 53 0xffff flowid 1:3'
```

- `-c filtre` : choisit le conteneur qui possède la capacité `NET_ADMIN`.
- `tc qdisc add ... prio` : installe sur l'interface du Pod une file à trois classes.
- `netem loss 25%` : attache à la troisième classe une discipline qui jette un paquet sur
  quatre.
- `tc filter add ... u32` : envoie dans cette classe les paquets de protocole 17, donc UDP,
  dont le port de destination est 53.

Prédis les durées que tu vas obtenir, puis relance exactement la même mesure.

```bash
kubectl -n demo-svc exec lent -c glibc -- bash -c 'for i in $(seq 20); do s=$(date +%s%N); getent ahosts kubernetes.default.svc.cluster.local. > /dev/null; e=$(date +%s%N); echo "$(( (e-s)/1000000000 )) s"; done | sort | uniq -c'
```

```console
     11 0 s
      2 10 s
      1 15 s
      3 20 s
      3 5 s
```

Toutes les durées sont des multiples de cinq secondes : une attente par paquet perdu.
Relance la mesure en demandant au résolveur de passer par TCP, par l'option `use-vc`. La
variable `RES_OPTIONS` ajoute une option du `resolv.conf` pour ce seul processus.

```bash
kubectl -n demo-svc exec lent -c glibc -- bash -c 'export RES_OPTIONS=use-vc; for i in $(seq 20); do s=$(date +%s%N); getent ahosts kubernetes.default.svc.cluster.local. > /dev/null; e=$(date +%s%N); echo "$(( (e-s)/1000000000 )) s"; done | sort | uniq -c'
```

```console
     20 0 s
```

Le filtre jette toujours les paquets UDP, et plus rien n'est lent. Essaie enfin de
raccourcir le délai au lieu de changer de protocole.

```bash
kubectl -n demo-svc exec lent -c glibc -- bash -c 'export RES_OPTIONS=timeout:1; for i in $(seq 20); do s=$(date +%s%N); getent ahosts kubernetes.default.svc.cluster.local. > /dev/null; e=$(date +%s%N); echo "$(( (e-s)/1000000000 )) s"; done | sort | uniq -c'
```

```console
      7 0 s
     10 1 s
      3 2 s
```

Les paquets sont toujours perdus, mais chaque perte ne coûte plus qu'une seconde. Sur un
vrai incident, c'est sur les nœuds que l'hypothèse de la course se confirme, avec le
compteur `insert_failed` du suivi de connexions.

```bash
docker exec kubebank-worker sh -c 'conntrack -S | head -2'
```

- `-S` : affiche les statistiques du suivi de connexions, une ligne par processeur.
- `-c` (de `sh`) : exécute la chaîne qui suit dans le nœud.

```console
cpu=0   	found=0 invalid=0 insert=0 insert_failed=0 drop=0 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
cpu=1   	found=0 invalid=0 insert=0 insert_failed=0 drop=0 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
```

Sur le laboratoire, tous les compteurs restent à zéro, même `insert`, alors que le nœud
suit plus d'un millier de connexions : dans le conteneur d'un nœud kind, cette commande
montre seulement où lire. Sur un vrai nœud, si `insert_failed` augmente au rythme des
délais observés, la course est en cause. S'il reste stable, la perte est ailleurs.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Cinq secondes de DNS, c'est CoreDNS qui est lent : il faut l'agrandir. » Le palier net à
cinq secondes n'est pas un temps de réponse du serveur. C'est le délai d'attente du client
après un paquet perdu, comme le montre la mesure du laboratoire. Ajouter des Pods CoreDNS
ne retire ni la traduction d'adresse ni la course qui l'accompagne. Il faut retirer la traduction du
chemin, ou cesser d'envoyer deux paquets identiques au même instant.

## Relances probables

- **Pourquoi seulement certaines applications sont-elles touchées ?** Parce que le
  comportement dépend du résolveur de chaque image. Les options `single-request` et
  `use-vc` sont celles de la glibc, et un résolveur intégré à un langage peut ne pas lire
  ces options.
- **Comment NodeLocal DNSCache s'insère-t-il sans reconfigurer les Pods ?** Quand
  kube-proxy est en mode iptables, l'agent écoute à la fois sur son adresse locale et sur
  la ClusterIP du Service DNS, donc les Pods gardent leur `resolv.conf`. En mode IPVS, il
  faut changer l'adresse que le kubelet donne aux Pods.
- **Comment poser une option du résolveur sur un Pod ?** Par le champ `dnsConfig.options`,
  qui s'ajoute au fichier généré : voir [[svc-ndots]].
- **Pourquoi le DNS passe-t-il par une traduction d'adresse ?** Parce que son adresse est
  une ClusterIP comme une autre : voir [[svc-kube-proxy]].

## Ce qui distingue une réponse senior

Une réponse senior part du chiffre : cinq secondes, c'est un délai d'attente, donc une
perte, donc on cherche où un paquet disparaît, pas quel serveur est lent. Elle confirme
avant d'agir, avec `conntrack -S` sur les nœuds et la latence de résolution mesurée côté
client, parce que d'autres causes donnent le même palier. Elle connaît le prix de NodeLocal
DNSCache : si l'agent d'un nœud est tué faute de mémoire, les règles qu'il a posées
restent en place et envoient les requêtes vers un agent absent, donc ce nœud perd le DNS
jusqu'au redémarrage du conteneur. Elle règle donc sa limite mémoire sur une mesure et
surveille ses redémarrages. Elle traite enfin les options du résolveur comme un
pansement, utile en attendant, mais limité aux images dont la bibliothèque les comprend.

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/ — Using NodeLocal DNSCache in Kubernetes Clusters : un agent de cache par nœud, joint sans DNAT ni conntrack, qui réduit les courses conntrack, passe en TCP vers CoreDNS et réactive le cache négatif.
- #link https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/#configuration — NodeLocal DNSCache, section « Configuration » : l'adresse locale d'écoute, l'écoute sur la ClusterIP du DNS en mode iptables, et le changement de `--cluster-dns` en mode IPVS.
- #link https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/#setting-memory-limits — NodeLocal DNSCache, section « Setting memory limits » : un agent tué pour dépassement de mémoire laisse ses règles en place, d'où une coupure DNS brève sur le nœud.
- #link https://github.com/kubernetes/kubernetes/blob/master/cluster/addons/dns/nodelocaldns/nodelocaldns.yaml — Dépôt kubernetes, manifeste de NodeLocal DNSCache : le Corefile transmet les zones du cluster à CoreDNS avec `force_tcp`, et la zone `.` aux serveurs en amont.
- #link https://github.com/kubernetes/kubernetes/issues/56903 — Dépôt kubernetes, issue 56903, « DNS intermittent delays of 5s » : le rapport d'origine, la course conntrack, le diagnostic par `conntrack -S` et `insert_failed`, et le contournement par `single-request-reopen`.
- #link https://man7.org/linux/man-pages/man5/resolv.conf.5.html — resolv.conf(5) : le délai `timeout` de cinq secondes par défaut, les requêtes A et AAAA envoyées en parallèle par la glibc, les options `single-request`, `single-request-reopen` et `use-vc`, et la variable `RES_OPTIONS`.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-dns-config — DNS for Services and Pods, section « Pod's DNS Config » : le champ `dnsConfig.options` pour ajouter une option du résolveur à un Pod.
