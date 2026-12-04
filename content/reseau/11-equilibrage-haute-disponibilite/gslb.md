---
id: lb-gslb
titre: "Répartir le trafic entre régions par le DNS : quelles sont les forces et les limites de cette approche ?"
niveau: 4
tags: [dns, gslb, route53, multi-region]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais ce que le DNS contrôle vraiment : une réponse, que des
caches garderont un temps donné, et rien de plus. Il attend les politiques usuelles, la
mécanique de la bascule, et le chiffre du délai réel. Une réponse qui promet une bascule
« instantanée » par le DNS montre qu'on n'a jamais attendu la fin d'un TTL pendant un
incident.

## Réponse en 30 secondes

La répartition globale par DNS, ou GSLB pour Global Server Load Balancing, consiste à
répondre à la même question DNS par des adresses différentes selon le client et l'état
des sites : la région la plus proche en latence, une répartition pondérée, ou un site de
secours quand le principal échoue à ses sondes. Route 53 sait faire tout cela. La force
est la simplicité, sans équipement sur le chemin des données. La limite est que le DNS ne
décide qu'au moment de la résolution : les réponses restent en cache le temps du TTL, et
parfois plus, et le serveur DNS voit le résolveur, pas le client. Une bascule prend donc
au minimum le temps de détection plus le TTL.

## Comprendre

Prends `www.example.com` servi par deux régions, avec une politique de bascule sur Route
53 : la région principale répond tant que sa sonde de santé est bonne, la secondaire sinon.
Les sondes de Route 53 partent de plusieurs centres de données, toutes les 30 secondes en
mode standard ou toutes les 10 secondes en mode rapide, et un point de terminaison est jugé
sain si plus de 18 % des sondeurs le voient sain. Supposons un TTL de 60 secondes. À 10 h
00, la région principale tombe. Les sondes constatent l'échec après le nombre d'échecs
consécutifs configuré, et Route 53 commence à répondre avec l'adresse de secours.

```diagram
type: sequence
caption: Route 53 change sa réponse dès que la sonde échoue, mais le client garde l'ancienne tant que le cache de son résolveur n'a pas expiré.
actors: [client, résolveur, Route 53, région 1]
steps:
  - "client -> résolveur: www.example.com ?"
  - "résolveur -> Route 53: www.example.com ?"
  - "Route 53 --> résolveur: région 1, TTL 60"
  - "note région 1: panne à 10 h 00"
  - "Route 53 -> région 1: sondes en échec"
  - "note Route 53: répond désormais région 2"
  - "client => résolveur: même question, cache valide"
  - "résolveur --> client: encore région 1"
```

Le délai vu par l'utilisateur additionne plusieurs étages. La détection d'abord :
l'intervalle des sondes multiplié par le seuil d'échecs. Le cache ensuite : un résolveur
qui a reçu la réponse juste avant le changement la garde jusqu'à 60 secondes. Puis le
client lui-même, système d'exploitation, navigateur ou machine virtuelle d'un langage,
qui peut garder l'adresse plus longtemps encore, et ses connexions déjà ouvertes, qui ne
consultent plus le DNS du tout. Enfin, la RFC 8767 autorise un résolveur à servir une
réponse expirée quand il n'arrive plus à joindre le serveur faisant autorité, ce qui
prolonge le cache au moment précis où tout va mal.

Le deuxième défaut est la question de savoir qui pose la question. Le serveur faisant
autorité ne voit que l'adresse du résolveur. Pour un client qui utilise un résolveur
public lointain, la réponse « la plus proche » peut être fausse. Route 53 utilise
l'extension EDNS Client Subnet quand le résolveur l'envoie, qui transmet une version
tronquée de l'adresse du client ; sinon, il se fonde sur l'adresse du résolveur. La
politique de latence repose, elle, sur des mesures entre les utilisateurs et les régions
AWS prises dans la durée, qui peuvent changer d'une semaine à l'autre.

Le GSLB reste le bon outil pour choisir une région et pour les bascules de site, à
condition d'accepter une minute ou plus de transition et de garder des TTL courts sur
les noms concernés. Pour une bascule plus rapide, on le combine avec l'anycast, qui fait
porter le choix par le routage, voir [[lb-anycast]], ou avec des clients qui réessaient
sur une autre adresse. La mécanique de la résolution elle-même, cache et TTL compris, est
présentée dans la chaîne « Du nom à l'adresse : la résolution DNS, de l'application au
serveur autoritaire », dans la page Chaînes de ce domaine.

## Idée reçue

« Avec un TTL de 60 secondes, la bascule prend une minute. » Le TTL borne seulement le
cache des résolveurs qui le respectent. Il faut y ajouter la détection, les caches des
clients et les connexions existantes, et compter avec les résolveurs qui servent des
réponses expirées. En pratique, une petite partie du trafic continue d'arriver sur
l'ancienne adresse bien après la bascule, ce qui oblige à garder l'ancien site capable de
répondre, ou au moins de rediriger, pendant un moment.

## Relances probables

- **Pourquoi ne pas mettre un TTL de 5 secondes partout ?** Parce que chaque expiration
  renvoie une requête vers les serveurs faisant autorité, ce qui ajoute de la latence aux
  clients et du coût. Route 53 facture les requêtes et rappelle qu'un TTL long réduit les
  appels.
- **Que renvoie la politique à réponses multiples ?** Jusqu'à huit enregistrements sains
  choisis au hasard ; le client essaie alors une autre adresse si la première ne répond
  pas, ce qui améliore la disponibilité sans remplacer un répartiteur.
- **Comment tester la bascule sans attendre un incident ?** En inversant la sonde, par
  exemple une sonde calculée ou un drapeau qui force l'échec, pendant une fenêtre
  annoncée, et en mesurant le temps jusqu'à ce que le trafic ait réellement migré.

## Ce qui distingue une réponse senior

Un senior chiffre la bascule de bout en bout : détection, TTL, caches clients, connexions
longues, et il sait qu'une queue de trafic arrive encore sur l'ancien site des minutes plus
tard. Il garde le DNS pour le choix de région, met l'équilibrage fin dans les répartiteurs,
et fait vérifier la bascule par un exercice régulier. Il signale aussi que la sonde DNS
doit tester ce que voit l'utilisateur, la région entière, et pas un seul serveur.

## Sources

- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html — Route 53, Choosing a routing policy : bascule, géolocalisation, latence, pondération, réponses multiples avec jusqu'à huit enregistrements sains.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover-determining-health-of-endpoints.html — Route 53, santé des points de terminaison : sondes toutes les 30 ou 10 secondes depuis plusieurs centres, seuil de 18 % de sondeurs sains.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-edns0.html — Route 53 et EDNS0 : sans edns-client-subnet, l'adresse du résolveur sert à estimer la position de l'utilisateur.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-latency.html — Route 53, routage par latence : des mesures prises dans la durée, qui peuvent changer d'une semaine à l'autre.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resource-record-sets-values-basic.html#rrsets-values-basic-ttl — Route 53, valeur TTL : un TTL long réduit les appels, mais retarde la prise en compte d'un changement.
- #link https://www.rfc-editor.org/rfc/rfc8767.html — RFC 8767, Serving Stale Data : un résolveur peut servir des données expirées quand le serveur faisant autorité est injoignable.
