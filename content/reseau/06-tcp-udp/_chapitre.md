---
titre: "TCP et UDP : ports, poignée de main, états, débit"
resume: >-
  Ce que la couche transport garantit, comment une connexion TCP naît, vit et meurt, et
  pourquoi un transfert plafonne, se coupe ou reçoit un RST.
objectifs:
  - dire ce que TCP garantit et UDP non, et pourquoi DNS, QUIC et WireGuard choisissent UDP ;
  - lire une capture `tcpdump` de poignée de main et de fermeture, numéros de séquence compris ;
  - lire les états et les files d'une socket avec `ss`, et en tirer un diagnostic ;
  - expliquer un débit plafonné par le produit débit × délai ou par la congestion ;
  - mener l'enquête sur un « connection refused », un « timed out » ou un RST intermittent.
---

Les questions de transport reviennent dans tous les entretiens d'ingénieur cloud, parce
qu'elles séparent ceux qui ont lu un schéma en sept couches de ceux qui ont déjà lu une
capture. Un jury pose « TCP ou UDP ? » pour vérifier le vocabulaire, puis enchaîne sur un
« connection refused », une file de connexions qui déborde ou un transfert entre régions
qui plafonne à 50 Mbit/s : là, seule une compréhension du mécanisme permet de répondre.

Le chapitre s'appuie sur une seule expérience, rejouable par tout lecteur : deux espaces de
noms réseau Linux, `ch06-c` le client en 10.6.0.1 et `ch06-s` le serveur en 10.6.0.2, reliés
par une paire veth. Chaque sortie recopiée vient de là, sur un noyau 6.8, et chaque valeur
par défaut citée a été relue dans un espace de noms neuf et dans la documentation du noyau.

Trois idées structurent les réponses. Une connexion TCP est une machine à états des deux
côtés, et `ss` te dit dans quel état chacun se trouve, donc qui a fermé et qui attend. Le
débit d'une connexion est borné par la fenêtre divisée par le délai aller-retour, puis par
la réaction de l'algorithme de congestion aux pertes. Enfin, un paquet jeté sans réponse et
un paquet refusé par un RST laissent des traces opposées : savoir les lire, c'est savoir où
chercher la panne.
