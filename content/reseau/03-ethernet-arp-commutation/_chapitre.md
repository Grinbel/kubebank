---
titre: "Ethernet, ARP et commutation"
resume: >-
  Ce qui se passe sous l'adresse IP : la trame, le commutateur qui apprend, ARP qui traduit
  une adresse IP en adresse MAC, et les pannes de couche 2 qu'aucun traceroute ne montre.
objectifs:
  - lire une trame Ethernet capturée et dire ce que le commutateur fait de chaque champ ;
  - dérouler une résolution ARP de mémoire, avec le cache et ses états, et dire pour quelle adresse un hôte la lance ;
  - expliquer ce que coupent un commutateur, un VLAN et un routeur, et faire communiquer deux VLAN ;
  - reconnaître une boucle, un ARP gratuit, un proxy ARP, un flux ARP ou une MAC qui saute, et les diagnostiquer avec `tcpdump -e` et `bridge fdb`.
---

Le jury descend souvent d'une couche quand tu as bien répondu sur le routage. La question
devient : comment le paquet trouve-t-il la machine suivante sur le câble ? Une bonne part
des pannes « le ping marche une fois sur deux » ou « la bascule de l'adresse virtuelle ne
prend pas » vivent ici, et elles sont invisibles pour `ip route` comme pour `traceroute`.

Le chapitre tient sur trois idées. La première est qu'un commutateur ne lit que la couche 2 :
il apprend sur quel port se trouve chaque adresse MAC source, transmet vers le bon port
quand il connaît la destination, et inonde tous les ports sinon. La deuxième est qu'ARP
fait le pont entre IP et Ethernet : un hôte demande toujours la MAC du prochain saut, donc
de sa passerelle pour toute destination hors de son réseau, et il garde la réponse dans un
cache qui vieillit. La troisième est que la diffusion est le point faible de la couche 2 :
elle traverse tout le domaine, une boucle la multiplie sans fin, et c'est pour la contenir
qu'existent les VLAN, le Spanning Tree et les réseaux cloud qui n'ont pas de diffusion du
tout.

Chaque comportement se vérifie dans des namespaces réseau jetables, préfixés `ch03-`, avec
un pont Linux comme commutateur ; les sorties sont recopiées telles quelles, avec les
adresses MAC tirées au hasard à chaque montage.
