---
id: nat-ports-epuises
titre: "Épuisement des ports source derrière un NAT : quels symptômes, et quels remèdes ?"
niveau: 3
tags: [nat, ports, conntrack, cloud]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury cherche à savoir si tu comprends ce qui limite un NAT : pas le débit, mais le
nombre de ports disponibles par destination. Il attend la notion de 5-tuple, le symptôme
précis, et des remèdes chiffrés. La réponse qui inquiète propose d'agrandir la plage
éphémère des clients, alors que le goulot est sur la passerelle.

## Réponse en 30 secondes

Une connexion est identifiée par son 5-tuple : protocole, adresse et port source, adresse
et port destination. Derrière un NAT, toutes les connexions sortent avec la même adresse
source ; vers une même destination, seul le port source les distingue. Une adresse publique
porte donc au plus quelques dizaines de milliers de connexions simultanées vers un même
couple adresse et port, 55 000 sur une passerelle NAT d'AWS. Au-delà, les nouvelles
connexions échouent par expiration pendant que les autres continuent, et le compteur
`insert_failed` de conntrack ou la métrique `ErrorPortAllocation` d'AWS monte. Les remèdes :
ajouter des adresses publiques, répartir sur plusieurs passerelles, réutiliser les
connexions côté application, et raccourcir les délais qui gardent des entrées mortes.

## Comprendre

Le cas typique : une flotte d'instances dans un sous-réseau privé appelle une seule API
externe, toujours la même adresse sur le port 443, à travers une passerelle NAT. Chaque
appel ouvre une connexion neuve. La passerelle doit donner à chacune un port source
distinct sur son unique adresse publique, sinon les réponses seraient indiscernables. Le
nombre de ports libres devient le plafond du nombre de connexions simultanées.

```diagram
type: blocks
caption: Vers une même destination, seul le port source distingue les flux traduits ; quand la plage est pleine, le flux suivant n'a pas de tuple libre et son SYN est jeté.
nodes:
  - {id: a1, label: sb-a1, sub: "3 connexions vers :80", at: [1, 1]}
  - {id: gw, label: sb-gw, sub: "plage limitée à 1024-1025", at: [2, 1], style: accent}
  - {id: inet, label: sb-inet, sub: "203.0.113.10:80", at: [3, 1], style: ext}
  - {id: k, label: SYN jeté, sub: "insert_failed, drop", at: [2, 2], style: muted}
  - {id: alt, label: "sb-inet:8080", sub: "autre destination : passe", at: [3, 2], style: ext}
edges:
  - a1 -> gw
  - gw => inet: ports 1024 et 1025
  - gw -> k: 3e connexion
  - gw -> alt: port 1024 ou 1025 réutilisé
```

La limite se calcule par destination. Le noyau Linux cherche un port tel que le tuple
retour complet, adresse et port de la destination compris, soit unique. Le même port
public peut donc servir en même temps vers deux destinations différentes. C'est ce que
précise AWS : 55 000 connexions simultanées par adresse et par destination unique,
identifiée par l'adresse, le port et le protocole. Une flotte qui parle à des milliers de
destinations ne s'épuise pas ; une flotte qui martèle une seule API s'épuise vite.

Le symptôme se confond avec une panne réseau. Les connexions existantes vivent, les
nouvelles expirent sans message d'erreur clair, et le phénomène suit la charge. Sur Linux,
la passerelle jette le premier paquet et incrémente `insert_failed` et `drop` dans
`conntrack -S`. Sur AWS, la métrique `ErrorPortAllocation` compte les fois où la passerelle
n'a pas trouvé de port source.

Le temps de vie des entrées aggrave le problème. Une connexion fermée garde son entrée en
TIME_WAIT pendant 120 secondes, et une connexion abandonnée sans fermeture propre reste
établie jusqu'au délai d'inactivité de l'intermédiaire, 350 secondes sur une passerelle
NAT d'AWS. Des milliers de connexions courtes par seconde occupent donc des ports bien
après leur fin.

La plage éphémère des clients, `ip_local_port_range`, vaut 32768 à 60999 dans le labo et
limite les ports d'un client vers une destination. Elle ne règle rien côté passerelle,
qui choisit ses propres ports ; une passerelle NAT d'AWS utilise 1024 à 65535.

Les remèdes portent sur chaque terme du calcul. Plus d'adresses publiques multiplient la
capacité : AWS permet jusqu'à huit adresses par passerelle. Plusieurs passerelles, une par
zone ou par sous-réseau, divisent la charge. Côté application, un pool de connexions
réutilisées et le keep-alive HTTP suppriment la cause.

## Vérifie-le toi-même

Pour voir l'épuisement sans ouvrir 60 000 connexions, réduis la plage de ports de la
passerelle à deux. La règle TCP vient en premier, une règle générale garde le reste du
trafic masqué.

```bash
sudo ip netns exec sb-gw nft flush chain ip nat postrouting
sudo ip netns exec sb-gw nft add rule ip nat postrouting oifname to-inet ip saddr 10.0.0.0/8 meta l4proto tcp masquerade to :1024-1025
sudo ip netns exec sb-gw nft add rule ip nat postrouting oifname to-inet ip saddr 10.0.0.0/8 masquerade
sudo ip netns exec sb-gw conntrack -F
```

- `flush chain ip nat postrouting` : vide la chaîne de sortie du NAT.
- `oifname to-inet ip saddr 10.0.0.0/8` : ce qui sort vers Internet depuis le réseau interne.
- `meta l4proto tcp` : seulement le TCP ; nft refuse une plage de ports sans protocole qui en a.
- `masquerade to :1024-1025` : masque avec l'adresse de sortie, ports source 1024 ou 1025 seulement.
- `conntrack -F` : vide la table de suivi.

Ouvre deux connexions qui restent ouvertes trente secondes, puis tente une troisième vers la
même destination. Prédis son sort.

```bash
sudo ip netns exec sb-a1 bash -c 'sleep 30 | nc -N 203.0.113.10 80 >/dev/null &'
sudo ip netns exec sb-a1 bash -c 'sleep 30 | nc -N 203.0.113.10 80 >/dev/null &'
sudo ip netns exec sb-a1 curl -sS -m 3 http://203.0.113.10/
sudo ip netns exec sb-gw conntrack -L -p tcp
```

- `bash -c '…'` : lance la commande entre apostrophes dans un shell du netns.
- `sleep 30 | nc 203.0.113.10 80` : ouvre une connexion TCP et la garde ouverte trente secondes, le temps que `sleep` se termine et ferme l'entrée standard de `nc`.
- `-N` : ferme la connexion côté client quand l'entrée standard se termine ; sans cette option, `nc` resterait connecté après la fin de `sleep`.
- `&` : en arrière-plan.
- `curl -sS -m 3` : la troisième connexion, abandon après trois secondes.
- `conntrack -L -p tcp` : les flux TCP suivis.

```console
curl: (28) Connection timed out after 3002 milliseconds
conntrack v1.4.8 (conntrack-tools): 2 flow entries have been shown.
tcp      6 431995 ESTABLISHED src=10.1.0.10 dst=203.0.113.10 sport=38362 dport=80 src=203.0.113.10 dst=203.0.113.1 sport=80 dport=1024 [ASSURED] mark=0 use=1
tcp      6 431995 ESTABLISHED src=10.1.0.10 dst=203.0.113.10 sport=38370 dport=80 src=203.0.113.10 dst=203.0.113.1 sport=80 dport=1025 [ASSURED] mark=0 use=1
```

Les deux ports sont pris, la troisième connexion n'a pas d'entrée et expire. Les compteurs
le confirment, sur le processeur qui a traité les paquets.

```bash
sudo ip netns exec sb-gw conntrack -S | grep 'insert_failed=[1-9]'
```

- `conntrack -S` : statistiques par processeur.
- `grep 'insert_failed=[1-9]'` : ne garde que les lignes où ce compteur n'est pas nul.

```console
cpu=2   	found=0 invalid=0 insert=0 insert_failed=3 drop=3 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
cpu=7   	found=0 invalid=0 insert=0 insert_failed=3 drop=3 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
```

Trois échecs par essai : le SYN et ses deux retransmissions. Les compteurs s'additionnent
depuis la création du netns ; ici, la ligne `cpu=2` vient d'un essai précédent, et tu peux
n'en voir qu'une. Vise maintenant une autre destination, le port 8080 du même serveur, en
lançant un second serveur sur `sb-inet` comme dans [[nat-pourquoi]] avec le port `8080`.

```bash
sudo ip netns exec sb-a1 curl -sS -m 3 http://203.0.113.10:8080/
```

- `:8080` : le port de destination change, donc le tuple aussi.

```console
page de inet
```

Un des deux ports déjà pris, 1024 ou 1025, sert à nouveau vers cette autre destination. Remets la règle d'origine.

```bash
sudo ip netns exec sb-gw nft flush chain ip nat postrouting
sudo ip netns exec sb-gw nft add rule ip nat postrouting oifname to-inet ip saddr 10.0.0.0/8 masquerade
```

- Les options sont celles de la première étape, sans la plage de ports.

## Idée reçue

« Il faut élargir `ip_local_port_range` sur les clients. » Ce réglage limite les ports
qu'un client utilise vers une destination, et 28 000 ports par client suffisent presque
toujours. Derrière un NAT, la contrainte est sur la passerelle, qui réécrit les ports
de tous les clients sur sa propre adresse. Le remède est du côté de la passerelle et de
l'application.

## Relances probables

- **Pourquoi le problème touche-t-il surtout l'appel à une API unique ?** Parce que la
  limite s'applique par destination. Mille destinations différentes donnent mille fois la
  plage de ports.
- **Que change le keep-alive HTTP ?** Il réutilise une connexion pour plusieurs requêtes :
  une connexion au lieu de cent, donc un port au lieu de cent, et pas de TIME_WAIT
  entre les requêtes.
- **Et l'UDP ?** Même calcul. Les entrées UDP expirent plus vite, mais un trafic DNS intense
  vers un seul résolveur peut aussi épuiser les ports, voir [[nat-conntrack-table]].

## Ce qui distingue une réponse senior

Un senior raisonne en capacité : connexions par seconde vers la destination la plus
chargée, multipliées par la durée de vie d'une entrée, TIME_WAIT compris. Mille connexions
par seconde gardées 120 secondes demandent 120 000 tuples, soit trois adresses publiques à
55 000. Il surveille `ErrorPortAllocation` ou `insert_failed` comme une alerte de capacité,
et il pousse d'abord la réutilisation des connexions, moins chère qu'une adresse de plus.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html — NAT gateway basics : 55 000 connexions simultanées par adresse IPv4 et par destination unique (adresse, port, protocole), jusqu'à huit adresses par passerelle.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/metrics-dimensions-nat-gateway.html — Métriques des passerelles NAT : `ErrorPortAllocation` compte les échecs d'allocation d'un port source ; une connexion inactive pendant 350 secondes passe à l'état inactif (`IdleTimeoutCount`).
- #link https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports — Custom network ACLs, « Ephemeral ports » : une passerelle NAT utilise les ports 1024 à 65535.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack sysctl : délai TIME_WAIT de 120 secondes par défaut.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft, « NAT statements » : syntaxe `masquerade to :PORT_SPEC` avec une plage de ports.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html — Troubleshoot NAT gateways, « Internet connection drops after 350 seconds » et « Cannot initiate more connections » : une connexion inactive 350 secondes expire et reçoit un RST ; la limite de connexions simultanées bloque les nouvelles.
