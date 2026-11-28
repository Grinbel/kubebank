---
titre: Services et DNS
resume: >-
  Comment un client trouve un groupe de Pods qui changent sans cesse, et par où passe
  réellement le paquet entre le nom qu'il tape et le conteneur qui répond.
objectifs:
  - expliquer ce qu'un Service apporte à des Pods éphémères, et choisir entre ClusterIP, NodePort, LoadBalancer, ExternalName et headless ;
  - suivre un paquet du client jusqu'au Pod, à travers le DNS du cluster, l'adresse virtuelle du Service et les règles posées par kube-proxy ;
  - relier la readiness d'un Pod, les EndpointSlices et le trafic qu'il reçoit ;
  - lire le `/etc/resolv.conf` d'un Pod et chiffrer ce que coûte `ndots:5` ;
  - diagnostiquer une répartition de charge déséquilibrée, une adresse source perdue ou un délai DNS de cinq secondes.
---

Presque toutes les pannes applicatives d'un cluster se présentent d'abord comme un problème
de réseau : un nom qui ne se résout pas, une connexion refusée, une latence qui apparaît
sans raison. Le jury le sait, et ce chapitre est celui où il descend le plus volontiers d'un
étage. Il part d'une question simple, « qu'est-ce qu'un Service », puis il demande ce qui se
passe réellement quand un Pod ouvre une connexion vers `web`. Ta réponse montre si tu
utilises les Services ou si tu sais les dépanner.

Trois idées structurent le chapitre. La première est qu'un Service n'est pas un programme
qui tourne : c'est un objet de l'API, traduit sur chaque nœud en règles du noyau par
kube-proxy. Son adresse est virtuelle, aucune machine ne la porte, et la répartition se fait
par connexion, ce qui explique à la fois sa robustesse et ses surprises avec HTTP/2. La
deuxième est que la liste des Pods derrière un Service est un objet à part entière,
l'EndpointSlice, tenu à jour à partir des labels et de la readiness. La plupart des
diagnostics commencent par sa lecture.

La troisième idée est que le DNS du cluster est une convention de nommage servie par
CoreDNS, complétée par une liste de domaines de recherche écrite dans chaque Pod. Cette
liste rend les noms courts pratiques et multiplie en silence les requêtes vers l'extérieur.
Les dernières questions du chapitre montent vers ce qu'un senior doit savoir arbitrer : la
conservation de l'adresse source, le routage par zone, et les délais DNS intermittents qui
viennent du suivi de connexions du noyau.
