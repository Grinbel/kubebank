---
titre: "Adressage IPv4 et IPv6, masques et sous-réseaux"
resume: >-
  Lire une adresse et son préfixe, découper un bloc, faire vivre IPv4 et IPv6 côte à côte, et
  planifier les adresses d'un VPC sans se piéger pour dix ans.
objectifs:
  - lire une adresse avec son préfixe et dire ce que le noyau en déduit, en IPv4 comme en IPv6 ;
  - calculer un sous-réseau, un découpage VLSM et un agrégat sans erreur d'alignement ;
  - dérouler comment un hôte obtient son adresse, par DHCP en IPv4 et par SLAAC en IPv6 ;
  - repérer les pièges de la double pile et d'un plan d'adressage cloud qui se recouvre ou s'épuise.
---

Les questions d'adressage ont l'air scolaires, et c'est pour cela qu'un jury les pose : une
erreur de masque, un VPC qui recouvre celui d'un partenaire ou un sous-réseau trop petit pour
les Pods sont des pannes réelles, et coûteuses à corriger après coup. Le jury écoute si tu
calcules juste, et surtout si tu relies le calcul à la décision que prend le système.

Le chapitre tient sur trois idées. La première est que le préfixe se traduit en route : le
noyau compare chaque destination aux préfixes de sa table et choisit le plus long, ce qui
explique aussi bien la route connectée d'un hôte que l'agrégat d'un routeur. La deuxième est
qu'une adresse s'obtient par un protocole, DHCP en IPv4, annonces de routeur et SLAAC en
IPv6, et que chacun a ses messages, ses délais et ses pannes. La troisième est qu'un plan
d'adressage est une décision d'architecture : il se choisit pour ne jamais recouvrir les
réseaux qu'on reliera un jour, et pour ne pas s'épuiser quand les Pods prennent chacun une
adresse du sous-réseau.

Chaque calcul se vérifie avec le module `ipaddress` de Python, et chaque comportement du
noyau dans des namespaces réseau jetables, avec les sorties recopiées telles quelles.
