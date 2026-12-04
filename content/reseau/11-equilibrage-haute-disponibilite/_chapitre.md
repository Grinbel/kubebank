---
titre: "Équilibrage de charge et haute disponibilité"
resume: >-
  Comment un répartiteur choisit un serveur, détecte une panne, transmet l'adresse du
  client et bascule sans couper personne, du HAProxy local jusqu'à l'anycast et au DNS
  global.
objectifs:
  - dire ce que voit un répartiteur L4 et un répartiteur L7, et choisir un algorithme de répartition ;
  - régler des sondes de santé et des timeouts qui ne fabriquent ni fausses pannes ni erreurs 502 ;
  - retrouver l'adresse du client derrière un mandataire avec `X-Forwarded-For` ou le PROXY protocol ;
  - faire basculer une adresse virtuelle avec VRRP et retirer un serveur sans couper de requête ;
  - expliquer ECMP, le hachage cohérent, l'anycast et la répartition par DNS, et enquêter sur des erreurs partielles.
---

Un répartiteur de charge est la pièce par laquelle passe tout le trafic d'un service, et
le jury le sait : quand il se trompe, tout le monde le voit. Les questions de ce chapitre
partent d'un symptôme de production, des erreurs 502 par vagues, des journaux qui ne
montrent qu'une seule adresse, un déploiement qui coupe des requêtes, et elles vérifient
que tu sais quelle décision le répartiteur a prise et pourquoi.

Trois idées traversent le chapitre. La première est qu'un répartiteur ne décide qu'avec
ce qu'il voit : des adresses et des ports au niveau 4, des requêtes HTTP au niveau 7, et
son choix de serveur en dépend. La deuxième est que la haute disponibilité repose sur des
détections, sondes de santé, annonces VRRP, retrait de route, qui ont toutes un délai et
un seuil, donc une fenêtre pendant laquelle le trafic part encore au mauvais endroit. La
troisième est que chaque maillon d'une chaîne de connexions a ses propres timeouts, et
que les erreurs intermittentes naissent presque toujours de leur désaccord.

Les manipulations utilisent de vrais logiciels de production, HAProxy et keepalived,
lancés dans des namespaces réseau Linux créés pour ce chapitre. Les questions sur
l'anycast, la répartition globale par DNS et la limitation de débit s'appuient sur les
RFC et la documentation des fournisseurs, parce qu'elles demandent Internet ou un nuage
pour être rejouées.
