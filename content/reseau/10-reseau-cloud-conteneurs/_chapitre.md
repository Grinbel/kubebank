---
titre: "Réseau cloud et conteneurs : VPC, namespaces, veth, overlay"
resume: >-
  Ce que cache une console cloud ou un moteur de conteneurs : des sous-réseaux, des tables
  de routage, des traductions d'adresse et des filtres, les mêmes que sur une machine Linux.
objectifs:
  - décrire un VPC, ses sous-réseaux par zone, ses tables de routage et ses passerelles, et dire ce qui rend un sous-réseau public ;
  - écrire les règles d'un serveur web en groupe de sécurité et en NACL, et expliquer pourquoi la NACL doit ouvrir les ports éphémères ;
  - reconstruire à la main le réseau d'un conteneur avec un namespace, une paire veth, un pont, une route et une traduction d'adresse ;
  - choisir entre peering et Transit Gateway, entre overlay et routage natif, et justifier ce choix par la MTU, l'adressage et le coût ;
  - "concevoir le réseau de dizaines de comptes : plan d'adressage, transit, inspection, DNS partagé et sortie Internet."
---

Un jury cloud pose ces questions pour savoir si tu sais ce qu'il y a derrière les boutons.
Créer un VPC prend deux minutes dans une console ; expliquer pourquoi une instance n'a pas
Internet, pourquoi un Pod perd ses gros paquets ou pourquoi deux VPC appairés ne joignent
pas le troisième demande de voir le mécanisme. Les questions partent donc d'un cas, puis
remontent au principe réseau qui l'explique.

Trois idées portent tout le chapitre. La première est qu'un réseau cloud est fait des
pièces que tu connais déjà : un sous-réseau, une table de routage, une traduction d'adresse,
un filtre avec ou sans état. Chacune se reproduit dans le laboratoire, avec des namespaces
réseau Linux, et c'est ce que font la moitié des questions. La deuxième est que ce qui rend
une ressource joignable ou non est presque toujours une route, avant d'être un filtre. La
troisième est qu'un conteneur n'est qu'un namespace réseau branché par une paire veth :
tout le réseau de Kubernetes se bâtit sur ce geste, et le domaine Kubernetes en reprend la
suite.

Les questions de fournisseur cloud ne se rejouent pas dans un namespace. Elles s'appuient
sur la documentation d'AWS, prise comme exemple parce qu'elle est la plus demandée en
entretien, avec l'équivalent Google Cloud quand il diffère ; l'équivalent Linux est montré
au laboratoire chaque fois qu'il existe.
