---
titre: Les couches et l'encapsulation
resume: >-
  Ce que devient une requête quand elle descend la pile, traverse des routeurs et remonte
  chez le destinataire : en-têtes, adresses, tailles et endroits où tout cela casse.
objectifs:
  - situer un protocole ou une panne dans le modèle TCP/IP et dire quel outil observe chaque couche ;
  - lire une capture tcpdump octet par octet et retrouver les en-têtes Ethernet, IPv4 et TCP ;
  - expliquer la MTU, le MSS, la fragmentation et la découverte du MTU de chemin, puis reconnaître un trou noir PMTUD ;
  - suivre un paquet dans le noyau Linux, du pilote au socket, et savoir où tcpdump et netfilter le voient ;
  - réduire la recherche d'une panne en remontant les couches, une commande par couche.
---

Un entretien réseau commence presque toujours par les couches. La question paraît scolaire,
mais le jury s'en sert pour savoir si tu raisonnes en mécanismes : un candidat qui récite
« physique, liaison, réseau » sans pouvoir dire quelle adresse change à chaque routeur ne
saura pas non plus dépanner un service injoignable à trois heures du matin.

Trois idées traversent le chapitre. La première est l'encapsulation : chaque couche ajoute
son en-tête devant les données de la couche du dessus, et le destinataire les retire dans
l'ordre inverse. La deuxième est la taille : un lien transporte des trames d'une taille
maximale, la MTU, et tout ce qui dépasse doit être découpé ou refusé, ce qui produit
certaines des pannes les plus trompeuses de la production. La troisième est la méthode : les
couches donnent un ordre de recherche, du lien jusqu'à l'application, et un outil pour
chaque étape.

Toutes les sorties du chapitre ont été relevées dans le laboratoire réseau, des espaces de
noms réseau Linux reliés comme un petit réseau d'entreprise : deux LAN, deux routeurs, une
passerelle NAT. Les expériences qui modifient une MTU, une règle ou une interface ont été
faites dans une copie conforme du labo, mêmes adresses et mêmes noms d'interfaces, dont
les espaces de noms portent le préfixe `ch01-` au lieu de `sb-`. Les adresses MAC, les numéros de séquence et les horodatages sont ceux
obtenus ; chez toi, ils seront différents.
