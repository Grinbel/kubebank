---
id: cld-ebpf-datapath
titre: "Qu'est-ce qui change quand le plan de données passe à eBPF ?"
niveau: 4
tags: [ebpf, cilium, xdp, kube-proxy]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais où s'accrochent les programmes eBPF dans la pile réseau, ce
qu'ils remplacent concrètement et ce qu'ils coûtent. La réponse qui inquiète est « eBPF
c'est plus rapide qu'iptables », sans dire pourquoi, ni ce que l'équipe perd en outils de
diagnostic familiers.

## Réponse en 30 secondes

eBPF permet de charger dans le noyau de petits programmes vérifiés, attachés à des points
précis de la pile réseau. Un plan de données eBPF comme celui de Cilium place ces
programmes sur XDP, à la réception dans le pilote, et sur tc, en entrée et en sortie de
chaque interface, notamment le côté hôte des paires veth des Pods. Les Services et les
politiques ne sont plus des chaînes de règles iptables parcourues ligne à ligne, mais des
tables de hachage, les maps, consultées en une recherche. On gagne en tenue à grande
échelle et en visibilité, avec Hubble. On perd les outils habituels : `iptables-save` ne
montre plus rien d'utile, il faut apprendre ceux de Cilium.

## Comprendre

Prends un nœud qui sert 5 000 Services avec kube-proxy en mode iptables. Chaque Service
devient des règles dans la table `nat`, et une nouvelle connexion vers un Service parcourt
ces chaînes jusqu'à trouver la bonne. Chaque changement d'un Endpoint réécrit des règles.
Cilium décrit précisément ce problème : des tables de répartition et de filtrage de
centaines de milliers de règles, à mettre à jour de plus en plus souvent parce que les
adresses des conteneurs changent sans cesse.

```diagram
type: blocks
caption: Les programmes eBPF s'accrochent à XDP, à tc et aux sockets ; ils lisent des maps que l'agent tient à jour depuis l'espace utilisateur.
nodes:
  - {id: nic, label: carte réseau, sub: "XDP : filtrage, répartition", at: [1, 1], style: ext}
  - {id: tc, label: tc ingress et egress, sub: "politiques, redirection", at: [2, 1], style: accent}
  - {id: veth, label: veth côté hôte, sub: "trafic de chaque Pod", at: [3, 1]}
  - {id: pod, label: Pod, sub: "socket : connect()", at: [4, 1]}
  - {id: maps, label: maps eBPF, sub: "Services, identités, politiques", at: [2, 2], style: store}
  - {id: agent, label: agent Cilium, sub: "espace utilisateur", at: [3, 2]}
edges:
  - nic -> tc
  - tc -> veth
  - veth -> pod
  - tc -- maps
  - agent -> maps: met à jour
```

Le premier changement est le point d'accroche. Un programme XDP s'exécute au plus tôt,
dans le pilote, avant toute autre opération sur le paquet : c'est l'endroit pour jeter du
trafic indésirable ou répartir un service exposé, au meilleur coût. Un programme tc
s'exécute un peu plus tard, avec davantage de métadonnées, avant la couche IP. Cilium y
applique les politiques et redirige les paquets vers les Pods ; attaché au côté hôte de la
veth d'un Pod, il voit tout ce qui en sort. D'autres programmes s'accrochent aux sockets :
pour le trafic est-ouest, Cilium traduit l'adresse d'un Service au moment du `connect()`,
une fois par connexion, au lieu de réécrire chaque paquet.

Le deuxième changement est la structure de données. Une map eBPF est un stockage typé,
table de hachage, tableau ou autre, partagé entre le noyau et l'espace utilisateur. Le
programme y cherche le Service ou l'identité du Pod en une recherche, quel que soit le
nombre d'entrées, et l'agent en espace utilisateur met la map à jour sans recharger de
règles. C'est ce qui permet de remplacer entièrement kube-proxy.

Le troisième changement est la visibilité. Puisque chaque paquet passe par des programmes
que l'on contrôle, on peut en extraire des événements : Hubble, construit sur Cilium,
montre les flux entre services, les refus de politique et des informations de couche 7,
avec un surcoût réduit.

Ce qu'on perd compte en entretien. Les règles iptables d'un nœud ne racontent plus le
chemin du paquet : la logique est dans des programmes et des maps, qu'il faut lire avec les
outils de Cilium, et l'équipe d'astreinte doit les connaître. Enfin, eBPF n'est pas le seul
remède : kube-proxy a un mode nftables, que la documentation de Kubernetes présente comme
plus performant que les modes iptables et IPVS, sans changer de modèle.

## Idée reçue

« eBPF remplace netfilter. » Un plan de données eBPF peut se passer d'iptables pour les
Services et les politiques, mais le noyau, sa pile IP, ses routes et souvent conntrack
restent là. eBPF ajoute des points d'accroche programmables dans la même pile ; ce n'est
pas une autre pile réseau.

## Relances probables

- **Que fait kube-proxy, exactement, qu'eBPF remplace ?** Il traduit l'adresse d'un
  Service vers un Pod, voir [[svc-kube-proxy]].
- **Où se place eBPF par rapport au plugin CNI ?** Le plugin branche le Pod, l'agent tient
  les maps à jour, voir [[svc-modele-reseau-cni]].
- **eBPF dispense-t-il de choisir entre overlay et routage natif ?** Non, c'est une
  question distincte, voir [[cld-overlay-vs-routage-natif]].

## Ce qui distingue une réponse senior

Un senior relie le choix à une douleur mesurée : des mises à jour de règles qui prennent
des secondes, une latence de connexion qui croît avec le nombre de Services, ou un besoin
de visibilité réseau que rien d'autre ne donne. Il sait qu'une migration vers un plan de
données eBPF touche le noyau des nœuds, les outils d'astreinte et les procédures de
dépannage, et il prévoit la formation de l'équipe avant la bascule. Il garde une porte de
sortie : un cluster de test avec kube-proxy en mode nftables, pour comparer à charge égale.

## Sources

- #link https://docs.cilium.io/en/stable/network/ebpf/intro/ — Cilium, eBPF Datapath Introduction : les points d'accroche XDP, tc ingress et egress, socket operations et send/recv, et leur rôle, dont la veth côté hôte.
- #link https://docs.kernel.org/bpf/maps.html — BPF maps : un stockage générique, hachage, tableau et autres, partagé entre le noyau et l'espace utilisateur.
- #link https://docs.cilium.io/en/stable/overview/intro/ — Introduction to Cilium & Hubble : répartition en eBPF sur des tables de hachage, traduction au `connect()` qui remplace kube-proxy, XDP pour le nord-sud, Hubble pour la visibilité, et le problème des règles iptables à grande échelle.
- #link https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/ — Kubernetes Without kube-proxy : Cilium remplace entièrement kube-proxy.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies, section « nftables proxy mode » : le mode nftables remplace les modes iptables et IPVS, avec de meilleures performances.
