---
id: cou-modeles-osi-tcpip
titre: "À quoi servent les modèles OSI et TCP/IP, et lequel utilises-tu vraiment ?"
niveau: 1
tags: [couches, osi, tcp-ip, methode]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais faire correspondre les deux modèles et, surtout, à quoi ils
te servent dans le travail réel. Une liste de sept noms récitée sans exemple inquiète ; un
candidat qui dit « un répartiteur L4 ne lit pas l'URL, parce qu'il s'arrête à la couche
transport » rassure.

## Réponse en 30 secondes

Le modèle OSI de l'ISO découpe la communication en sept couches ; la suite TCP/IP, celle
qu'Internet utilise réellement, en compte quatre : lien, internet, transport et
application. La couche application de TCP/IP regroupe les trois couches hautes d'OSI. On
garde pourtant la numérotation OSI dans le vocabulaire : « L2 » désigne Ethernet, « L3 »
IP, « L4 » TCP ou UDP et « L7 » le protocole applicatif comme HTTP. Au quotidien, je
m'en sers pour localiser une panne et pour dire ce qu'un équipement sait lire : un
répartiteur L4 voit des adresses et des ports, un répartiteur L7 voit l'URL et les en-têtes.

## Comprendre

Prends un cas concret. Un collègue te dit : « le répartiteur de charge envoie tout sur le
même serveur alors que je veux router selon le chemin de l'URL ». Si ce répartiteur
travaille en L4, il ne regarde que les adresses IP et les ports TCP, donc il ne peut pas
voir le chemin `/api`, qui n'existe qu'à l'intérieur du flux HTTP. La phrase « c'est un
L4 » suffit à expliquer la panne. Le modèle en couches sert d'abord à cela : un langage
commun pour dire où se trouve une information et qui peut la lire.

Le modèle OSI, pour Open Systems Interconnection, a été publié par l'ISO, l'organisme
international de normalisation. Il découpe la communication en sept couches : physique,
liaison de données, réseau, transport, session, présentation et application. Chaque couche
offre un service à celle du dessus et masque la façon dont elle le rend. Les protocoles
conçus pour OSI n'ont presque pas survécu, mais le découpage et ses numéros sont restés
dans le vocabulaire.

La suite TCP/IP, décrite par la RFC 1122, est celle que tes machines parlent vraiment. Elle
compte quatre couches. La couche lien transporte une trame sur un seul segment de réseau,
par exemple Ethernet. La couche internet, c'est-à-dire IP, achemine un paquet d'une
machine source à une machine destination à travers des routeurs, sans garantie de
livraison. La couche transport, TCP ou UDP, relie deux programmes, et c'est TCP qui ajoute
la fiabilité et l'ordre. La couche application regroupe tout le reste : la RFC précise
qu'elle combine les rôles des couches présentation et application d'OSI, et le chiffrement
TLS ou le format JSON y vivent sans couche dédiée.

```diagram
type: blocks
caption: Les quatre couches de TCP/IP couvrent les sept couches d'OSI ; les numéros OSI restent dans le vocabulaire courant.
nodes:
  - {id: o7, label: "7 application", sub: "5 session, 6 présentation", at: [1, 1]}
  - {id: o4, label: "4 transport", at: [1, 2]}
  - {id: o3, label: "3 réseau", at: [1, 3]}
  - {id: o2, label: "2 liaison, 1 physique", at: [1, 4]}
  - {id: t4, label: application, sub: "HTTP, DNS, TLS", at: [3, 1], style: accent}
  - {id: t3, label: transport, sub: "TCP, UDP : ports", at: [3, 2]}
  - {id: t2, label: internet, sub: "IP : adresses, routage", at: [3, 3]}
  - {id: t1, label: lien, sub: "Ethernet : adresses MAC", at: [3, 4]}
groups:
  - {label: "OSI (ISO)", from: [1, 1], to: [1, 4]}
  - {label: "TCP/IP (RFC 1122)", from: [3, 1], to: [3, 4]}
edges:
  - o7 -- t4: « L7 »
  - o4 -- t3: « L4 »
  - o3 -- t2: « L3 »
  - o2 -- t1: « L2 »
```

Le modèle te donne aussi un ordre de recherche. Une panne se trouve plus vite en remontant
les couches, parce que chaque couche dépend de celle du dessous : un nom DNS ne se résout
pas si le paquet UDP n'arrive pas, et le paquet n'arrive pas si la carte réseau est
débranchée. Tu vérifies donc le lien, puis l'adresse et la route, puis le port, puis
l'application. Ce raisonnement est développé dans [[cou-ou-casse-t-on]].

Le modèle reste une simplification. Certains protocoles se placent mal : ARP sert à IP
mais voyage directement dans des trames Ethernet, et un tunnel comme WireGuard transporte
des paquets IP dans de l'UDP, donc une couche 3 au-dessus d'une couche 4. Ce n'est pas un
défaut du modèle : l'encapsulation peut s'empiler autant de fois que nécessaire.

## Idée reçue

« Internet suit le modèle OSI. » Internet suit la suite TCP/IP, dont la RFC 1122 décrit
quatre couches et non sept. Ce qui vient d'OSI, c'est le vocabulaire : les numéros de
couche et des expressions comme « commutation de niveau 2 ». Quand quelqu'un parle de L5 ou
de L6, demande-lui quel protocole il a en tête : la réponse est presque toujours TLS ou un
format de données, qui vivent dans la couche application de TCP/IP.

## Relances probables

- **À quelle couche se trouve TLS ?** Dans la couche application de TCP/IP, au-dessus de
  TCP. On le range parfois en L5 ou L6 dans le vocabulaire OSI, mais aucun en-tête de
  session ou de présentation ne lui correspond dans un paquet réel.
- **Quelle différence entre un répartiteur L4 et un répartiteur L7 ?** Le L4 décide avec
  les adresses et les ports, sans lire le contenu, donc il peut relayer du TLS sans le
  déchiffrer. Le L7 termine la connexion, lit la requête HTTP et peut router selon l'hôte
  ou le chemin.
- **Que devient une requête HTTP quand elle descend la pile ?** Voir
  [[cou-encapsulation]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1122.html#page-8 — RFC 1122, page 8, section 1.1.3 « Internet Protocol Suite » : les quatre couches application, transport, internet et lien, et la couche application qui combine présentation et application d'OSI.
- #link https://learn.microsoft.com/en-us/windows-hardware/drivers/network/windows-network-architecture-and-the-osi-model — Windows Network Architecture and the OSI Model : le modèle OSI de l'ISO, ses sept couches et le principe d'un service offert à la couche du dessus.
