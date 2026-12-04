---
id: rte-ospf-bgp
titre: "Routage dynamique : à quoi servent OSPF et BGP, et lequel choisis-tu dans un datacenter ?"
niveau: 4
tags: [routage, ospf, bgp, datacenter]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu situes chaque protocole : OSPF à l'intérieur d'un domaine, BGP
entre domaines, et que tu sais pourquoi ils fonctionnent différemment, état de liens
contre vecteur de chemins. Il attend surtout que tu justifies le choix de BGP dans les
grands datacenters modernes. « BGP c'est pour Internet, OSPF pour le reste » sans nuance
ne suffit pas à ce niveau.

## Réponse en 30 secondes

Un protocole de routage dynamique remplit les tables automatiquement et les corrige
quand un lien tombe. OSPF est un protocole intérieur à état de liens : chaque routeur
diffuse l'état de ses liens, tous construisent la même carte du domaine et calculent les
plus courts chemins avec l'algorithme de Dijkstra. Il converge vite, mais il est fait pour
un seul domaine administratif. BGP est le protocole entre systèmes autonomes : chaque
routeur annonce des préfixes avec la liste des AS traversés, et choisit selon des
politiques. Dans un grand datacenter, la RFC 7938 recommande BGP seul, en eBGP entre
étages, pour sa simplicité, son contrôle fin et sa robustesse à grande échelle.

## Comprendre

Pars d'une situation concrète : un datacenter en Clos, avec des commutateurs de rack en
bas, des commutateurs dorsaux au-dessus, chaque rack relié à chaque dorsal. Un lien
tombe. Il faut que, en moins d'une seconde, tous les commutateurs cessent d'envoyer du
trafic vers ce lien. Écrire des routes statiques à la main est impossible : il faut un
protocole qui découvre et propage.

```diagram
type: blocks
caption: Chaque rack a son propre AS, les dorsaux en partagent un, et chaque lien porte une session eBGP ; chaque rack annonce ses préfixes, et les dorsaux les redistribuent en ECMP.
nodes:
  - {id: s1, label: dorsal 1, sub: "AS 65000", at: [1, 1], style: accent}
  - {id: s2, label: dorsal 2, sub: "AS 65000", at: [3, 1]}
  - {id: t1, label: rack 1, sub: "AS 65101, 10.10.1.0/24", at: [1, 2]}
  - {id: t2, label: rack 2, sub: "AS 65102, 10.10.2.0/24", at: [2, 2]}
  - {id: t3, label: rack 3, sub: "AS 65103, 10.10.3.0/24", at: [3, 2]}
edges:
  - t1 -- s1: eBGP
  - t1 -- s2
  - t2 -- s1
  - t2 -- s2
  - t3 -- s1
  - t3 -- s2: eBGP
```

OSPF, Open Shortest Path First, défini pour IPv4 par la RFC 2328, est un protocole à état
de liens. Chaque routeur découvre ses voisins par des messages Hello, puis diffuse à tout
le domaine une annonce décrivant ses liens et leur coût. Tous les routeurs d'une même
aire possèdent donc la même base, une carte complète du réseau, et chacun y calcule
l'arbre des plus courts chemins par l'algorithme de Dijkstra. OSPF passe directement sur
IP, sans TCP. Pour tenir à grande échelle, il découpe le domaine en aires reliées par une
aire dorsale, l'aire 0 : le détail d'une aire reste invisible des autres, ce qui réduit
les calculs.

BGP, Border Gateway Protocol, en version 4 selon la RFC 4271, fonctionne autrement. Deux
routeurs ouvrent une session TCP sur le port 179 et s'échangent des préfixes accompagnés
d'attributs, dont `AS_PATH`, la liste des systèmes autonomes traversés. Un système
autonome, ou AS, est un réseau sous une même administration, identifié par un numéro.
Chaque routeur ne connaît pas la carte du réseau, seulement ce que ses voisins lui
annoncent ; il écarte toute route dont l'`AS_PATH` contient déjà son propre AS, ce qui
empêche les boucles. On parle de vecteur de chemins. Le choix entre plusieurs routes
suit des politiques locales, ce qui permet de dire « je préfère cet opérateur » ou « je
n'annonce pas ce préfixe à ce voisin ».

La différence de fond est donc là : OSPF optimise un coût dans un domaine où tous se font
confiance, BGP applique des politiques entre domaines qui ne se font pas confiance. eBGP
désigne une session entre deux AS différents, iBGP une session à l'intérieur d'un même AS.

Pourquoi BGP dans un datacenter ? La RFC 7938 répond à partir de l'expérience des grands
opérateurs. Un seul protocole remplace l'IGP et BGP. Une session eBGP par lien physique,
avec un numéro d'AS privé par commutateur de rack, garde une configuration simple à
dépanner. BGP inonde moins qu'un protocole à état de liens : chaque routeur ne propage que
son meilleur chemin, donc une panne est masquée dès qu'un chemin de secours existe, alors
qu'un changement d'état de lien se propage à toute l'aire. Enfin, ECMP s'obtient naturellement en acceptant plusieurs routes égales.

## Relances probables

- **Comment BGP choisit-il entre deux routes vers le même préfixe ?** Par un processus de
  décision en étapes fixes, de la préférence locale à l'adresse du voisin ; voir
  [[rte-bgp-attributs]].
- **Pourquoi pas iBGP partout ?** iBGP ne réannonce pas à un pair iBGP ce qu'il a appris
  d'un autre pair iBGP, donc il exige un maillage complet des sessions ou des réflecteurs
  de routes, et un IGP pour joindre les relais. eBGP n'a pas ces contraintes.
- **Quels numéros d'AS utiliser en interne ?** Les plages privées : 64512 à 65534 en
  deux octets, et 4200000000 à 4294967294 en quatre octets.
- **Comment la panne d'un lien se propage-t-elle aux tables ?** Le démon retire la route
  et le noyau recalcule la répartition ECMP, voir [[rte-ecmp]].

## Ce qui distingue une réponse senior

Un senior sait que la convergence de BGP dépend surtout de la détection de panne : une
session qui attend l'expiration de son temporisateur réagit en secondes, alors qu'une
interface qui tombe ou BFD, Bidirectional Forwarding Detection, réagit beaucoup plus vite.
Il connaît le piège des micro-boucles pendant la convergence et la parade des routes de
rejet résumées. Il nomme les implémentations sous Linux, FRR ou BIRD, et rappelle que
leur rôle est de remplir la table du noyau, qui seule transmet. Enfin, il sait que des
plugins réseau de Kubernetes comme Calico peuvent annoncer les adresses des Pods en
BGP vers les commutateurs, ce qui évite un réseau superposé.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2328.html#section-16 — RFC 2328 (OSPFv2), section 16.1 : chaque routeur calcule l'arbre des plus courts chemins de l'aire par l'algorithme de Dijkstra sur la base d'état de liens.
- #link https://www.rfc-editor.org/rfc/rfc2328.html#section-3 — RFC 2328, section 3 « Splitting the AS into Areas » et 3.1 : aires, topologie invisible de l'extérieur, aire dorsale 0.
- #link https://www.rfc-editor.org/rfc/rfc2328.html#appendix-A.1 — RFC 2328, annexe A.1 : OSPF passe directement sur IP.
- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-3 — RFC 4271 (BGP-4), section 3 « Summary of Operation » : BGP utilise TCP et écoute sur le port 179.
- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-9.1.2 — RFC 4271, section 9.1.2 : une route dont l'AS_PATH contient une boucle d'AS est exclue de la sélection.
- #link https://www.rfc-editor.org/rfc/rfc7938.html#section-5.1 — RFC 7938, section 5.1 « Choosing EBGP as the Routing Protocol » et 5.2 : eBGP seul, inondation moindre que dans un protocole à état de liens, une session par lien, AS privés.
- #link https://www.rfc-editor.org/rfc/rfc7938.html#section-7.1 — RFC 7938, section 7.1 « Fault Detection Timing » : détection par l'état du lien ou BFD plutôt que par les temporisateurs de session.
- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-9.2 — RFC 4271, section 9.2 : une route apprise d'un pair interne n'est pas redistribuée aux autres pairs internes, sauf réflecteur de routes.
- #link https://www.rfc-editor.org/rfc/rfc4456.html — RFC 4456 : la réflexion de routes, alternative au maillage complet iBGP.
- #link https://www.rfc-editor.org/rfc/rfc6996.html — RFC 6996 : plages d'AS privés 64512 à 65534 et 4200000000 à 4294967294.
- #link https://docs.tigera.io/calico/latest/networking/configuring/bgp — Calico, « Configure BGP peering » : Calico annonce les routes des Pods en BGP vers l'infrastructure réseau.
