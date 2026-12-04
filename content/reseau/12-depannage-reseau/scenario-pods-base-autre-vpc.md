---
id: dep-entretien-scenario
titre: "Les Pods d'un seul nœud ne joignent plus la base de données d'un autre VPC : comment mènes-tu l'enquête ?"
niveau: 5
tags: [depannage, cloud, kubernetes, vpc]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est un scénario de synthèse. Le jury écoute l'ordre de tes tests et surtout ta façon
d'exploiter l'indice « un seul nœud ». Il attend que tu traverses les couches : Pod, nœud,
traduction d'adresse, sous-réseau, tables de routage, peering, groupes de sécurité, DNS,
conntrack, MTU. La réponse qui inquiète déroule une liste de causes sans les trier, ou
commence par redémarrer la base.

## Réponse en 30 secondes

L'indice décisif est « un seul nœud » : tout ce qui est commun à tous les nœuds, le peering,
le DNS du cluster, la base elle-même, devient peu probable. Je cherche ce qui sépare ce
nœud des autres. Je reproduis depuis un Pod de ce nœud et depuis le nœud, par une
connexion au port de la base. Ensuite je compare le nœud fautif à un
nœud sain : son sous-réseau et sa table de routage, qui doit avoir la route vers le VPC
pair, son groupe de sécurité, et l'adresse que la base voit arriver. Sur EKS, le trafic vers
un autre VPC sort avec l'adresse du nœud, donc le groupe de sécurité de la base doit
autoriser ce nœud. Je finis par conntrack et la MTU.

## Comprendre

Pose le décor. Un cluster EKS tourne dans le VPC A, une base de données dans le VPC B, et
les deux sont reliés par un peering, une liaison privée entre deux VPC. Les Pods du nœud
`n3` reçoivent un délai dépassé sur le port 5432 ; ceux des nœuds `n1` et `n2` travaillent
normalement. Le diagnostic commence par cette asymétrie, qui élimine d'emblée les causes
partagées.

```diagram
type: blocks
caption: Le trajet d'un Pod vers la base ; ce qui est propre au nœud n3 est en haut.
nodes:
  - {id: pod, label: Pod sur n3, sub: "IP du VPC A", at: [1, 1], style: ext}
  - {id: noeud, label: nœud n3, sub: "SNAT, conntrack, MTU", at: [2, 1], style: accent}
  - {id: rt, label: table de routage, sub: "du sous-réseau de n3", at: [3, 1]}
  - {id: pcx, label: peering, sub: "commun à tous", at: [3, 2], style: muted}
  - {id: sg, label: SG et NACL de la base, sub: "autorisent l'IP du nœud ?", at: [2, 2]}
  - {id: db, label: base, sub: "VPC B, port 5432", at: [1, 2], style: store}
edges:
  - pod -> noeud
  - noeud -> rt: source = IP du nœud
  - rt -> pcx: route ?
  - pcx -> sg
  - sg -> db
```

La première étape reproduit au bon niveau. Depuis un Pod de `n3`, une connexion TCP au port
5432 de la base, puis la même depuis le nœud lui-même. Si le nœud échoue aussi, le problème
est sous Kubernetes, dans le réseau du nœud ou du cloud. Si le nœud passe et le Pod échoue,
on regarde ce qui est propre aux Pods : politique réseau, règles du plugin réseau, traduction
d'adresse. Le ping ne sert à rien ici, puisque les groupes de sécurité laissent rarement
passer ICMP.

La deuxième étape compare `n3` à un nœud sain. Un nœud ajouté par l'autoscaler dans un
sous-réseau neuf hérite souvent d'une table de routage sans la route vers le VPC B : le
peering exige une route dans la table de chaque sous-réseau concerné, des deux côtés. La
traduction d'adresse compte ensuite. Par défaut, le plugin réseau d'EKS remplace l'adresse
du Pod par l'adresse principale du nœud dès que la destination sort des blocs du VPC, ce qui
est le cas d'un VPC pair. La base voit donc arriver l'adresse de `n3`. Si son groupe de
sécurité autorise seulement les anciens sous-réseaux, le nouveau nœud est refusé. Les
journaux de flux du VPC, qui relèvent chaque flux accepté ou rejeté par interface, montrent
alors des lignes `REJECT` pour l'adresse de `n3`. Reachability Analyzer, l'outil d'analyse
de configuration d'AWS, désigne directement le composant qui bloque.

La troisième étape regarde le nœud lui-même. conntrack, le suivi de connexions du noyau, a
une table de taille bornée : quand `nf_conntrack_count` atteint `nf_conntrack_max`, les
nouvelles connexions de ce seul nœud ne peuvent plus être suivies, et les compteurs `drop`
et `early_drop` de `conntrack -S` augmentent. Une MTU trop grande pour le chemin coupe les gros paquets : AWS limite à
8500 octets le trafic d'un peering entre régions, et une poignée de main réussie suivie
d'un blocage sur la première grosse réponse doit y faire penser.

Le DNS vient en dernier, parce qu'il serait commun à tous les nœuds, sauf si les Pods de
`n3` utilisent un cache DNS local au nœud. Le DNS du cluster et sa configuration sont
traités dans [[svc-ndots]] et [[svc-dns-timeouts]], le modèle réseau des Pods dans
[[svc-modele-reseau-cni]], les politiques réseau dans [[net-default-deny-dns]]. Côté cloud,
les VPC sont présentés dans [[cld-vpc]], les groupes de sécurité et ACL dans
[[cld-sg-nacl]], et le chemin de retour dans [[rte-retour]].

## Idée reçue

« Le groupe de sécurité de la base autorise le bloc des Pods, donc les Pods passent. » Sur
EKS, le trafic vers une adresse hors du VPC du cluster sort par défaut avec l'adresse du
nœud. La règle doit viser les nœuds, ou la traduction doit être désactivée pour ce bloc.

## Relances probables

- **Comment éviter la traduction vers l'adresse du nœud ?** Le plugin réseau d'EKS permet
  d'exclure des blocs de la traduction ; les Pods arrivent alors avec leur propre adresse,
  et la règle du groupe de sécurité peut viser les Pods. Il faut alors que la table de
  routage du VPC B sache revenir vers ces adresses.
- **Le peering peut-il servir de transit vers un troisième VPC ?** Non, le peering n'est
  pas transitif, et deux VPC aux blocs qui se chevauchent ne peuvent pas être reliés par un
  peering. Une passerelle de transit répond à ces besoins.
- **Pourquoi pas un ping depuis le Pod ?** Parce qu'un échec du ping ne prouverait rien :
  ICMP est rarement autorisé, voir [[dep-ping-limites]]. Le test pertinent est une connexion
  au port 5432.

## Ce qui distingue une réponse senior

Une réponse senior part du différentiel « ce nœud contre les autres » et le traite comme
une expérience de contrôle. Elle pense aux changements récents de capacité, puisqu'un nœud
neuf dans un sous-réseau neuf est la cause la plus fréquente de ce motif, et elle vérifie
la configuration avant de capturer. Elle sait que les journaux de flux et Reachability
Analyzer coûtent quelques minutes, contre des heures de captures. Elle propose enfin une
prévention : des groupes de sécurité qui référencent le groupe des nœuds plutôt que des
blocs d'adresses, et un test de connexion synthétique depuis chaque nouveau nœud.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-routing.html — Update your route tables for a VPC peering connection : une route vers le bloc du VPC pair est nécessaire dans les tables des sous-réseaux des deux côtés.
- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html — VPC peering basics : pas de peering entre blocs qui se chevauchent, pas de peering transitif.
- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-security-groups.html — Update your security groups to reference peer security groups : un groupe de sécurité peut référencer un groupe du VPC pair.
- #link https://docs.aws.amazon.com/eks/latest/userguide/external-snat.html — Enable outbound internet access for Pods : vers une adresse hors des blocs du VPC, le plugin réseau d'EKS traduit l'adresse du Pod en adresse principale du nœud ; cette traduction peut être désactivée.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html — VPC Flow Logs : relevé des flux IP par interface, avec l'action `ACCEPT` ou `REJECT`.
- #link https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html — What is Reachability Analyzer : test de connectivité par analyse de configuration, qui désigne le composant bloquant.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/network_mtu.html — Network MTU for your EC2 instance : 8500 octets au plus sur un peering entre régions, 1500 vers Internet.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html — Security groups for your VPC : les groupes de sécurité sont avec état.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack-sysctl : `nf_conntrack_count`, nombre d'entrées allouées, et `nf_conntrack_max`, nombre maximal d'entrées de suivi.
