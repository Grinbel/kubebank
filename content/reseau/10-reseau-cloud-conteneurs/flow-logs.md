---
id: cld-flow-logs
titre: "Comment prouver qu'un groupe de sécurité ou une NACL bloque, avec les flow logs ?"
niveau: 3
tags: [vpc, flow-logs, diagnostic, pare-feu]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais lire un enregistrement de flow log et en déduire quel filtre
bloque. Il attend aussi les angles morts : ce que les flow logs ne voient pas, et le délai
avant qu'ils montrent quelque chose. La réponse qui inquiète est « les flow logs montrent
tous les paquets », qui fait chercher au mauvais endroit.

## Réponse en 30 secondes

Un flow log enregistre, par interface réseau, les flux IP agrégés sur un intervalle :
adresses, ports, protocole, paquets, octets, et une action, ACCEPT ou REJECT. REJECT veut
dire qu'un groupe de sécurité ou une NACL a refusé le trafic. L'astuce vient de l'état :
si l'aller est en ACCEPT et le retour en REJECT, c'est la NACL, parce qu'un groupe de
sécurité laisse toujours passer la réponse d'un trafic accepté. Un seul REJECT à l'aller
désigne l'un ou l'autre. Les flow logs ne voient ni le DNS vers le résolveur d'Amazon, ni
les métadonnées, ni DHCP, ni ARP, et ils arrivent avec jusqu'à dix minutes d'agrégation.

## Comprendre

La documentation d'AWS donne un cas qui vaut démonstration. Un poste en 203.0.113.12 envoie
un ping à une instance dont l'interface a l'adresse 172.31.16.139. Le groupe de sécurité
autorise l'ICMP entrant, et pas l'ICMP sortant. La NACL autorise l'ICMP entrant, et pas
l'ICMP sortant. Le flow log contient deux lignes :

```text
2 123456789010 eni-1235b8ca123456789 203.0.113.12 172.31.16.139 0 0 1 4 336 1432917027 1432917142 ACCEPT OK
2 123456789010 eni-1235b8ca123456789 172.31.16.139 203.0.113.12 0 0 1 4 336 1432917094 1432917142 REJECT OK
```

Dans le format par défaut, les champs sont la version, le compte, l'interface, l'adresse
source, l'adresse de destination, le port source, le port de destination, le protocole, ici
1 pour ICMP, le nombre de paquets, le nombre d'octets, le début et la fin de l'intervalle,
l'action et l'état de journalisation.

```diagram
type: sequence
caption: L'aller est accepté par les deux filtres ; la réponse, autorisée par l'état du groupe de sécurité, est refusée par la NACL.
actors: [poste 203.0.113.12, NACL, groupe de sécurité, instance]
steps:
  - poste 203.0.113.12 -> NACL: echo request
  - NACL -> groupe de sécurité: entrée ICMP autorisée
  - groupe de sécurité -> instance: entrée ICMP autorisée
  - note instance: ligne 1 ACCEPT
  - instance --> groupe de sécurité: echo reply
  - groupe de sécurité --> NACL: passe, réponse d'un flux accepté
  - NACL => NACL: sortie ICMP non autorisée
  - note NACL: ligne 2 REJECT
```

La lecture suit l'état des filtres. La réponse a été autorisée par le groupe de sécurité
alors qu'aucune règle sortante ne la permettait, parce qu'il a un état : il se souvient du
ping accepté. La NACL n'en a pas, elle évalue la réponse comme un flux neuf et la refuse
faute de règle sortante. Une paire ACCEPT puis REJECT dans l'autre sens désigne donc la
NACL. Si c'était le groupe de sécurité qui refusait l'entrée, on ne verrait qu'une ligne
REJECT, et la réponse n'existerait pas. Ce motif d'une seule ligne REJECT ne permet pas, à
lui seul, de dire si c'est la NACL ou le groupe de sécurité : il faut alors lire les deux.

Trois limites changent le diagnostic. D'abord, l'agrégation : un enregistrement couvre au
plus dix minutes par défaut, une minute si on le demande, et toujours une minute ou moins
sur une instance Nitro ; un test lancé à l'instant n'apparaît pas tout de suite. Ensuite,
les flux absents : le trafic vers le serveur DNS d'Amazon, vers 169.254.169.254 pour les
métadonnées, vers 169.254.169.123 pour l'heure, le DHCP, l'ARP et le trafic vers l'adresse
réservée du routeur du VPC ne sont pas journalisés. Un problème de DNS ne se voit donc pas
dans les flow logs. Enfin, REJECT couvre aussi des paquets arrivés après la fermeture d'une
connexion, ce qui produit des lignes refusées sans qu'aucune règle soit en cause.

Un flow log se crée sur une interface, un sous-réseau ou un VPC entier, et s'envoie vers
CloudWatch Logs, S3 ou Firehose. Le format personnalisé ajoute des champs utiles au
diagnostic, comme les drapeaux TCP, l'identifiant du sous-réseau ou le chemin emprunté.

## Idée reçue

« Pas de ligne REJECT, donc ce n'est pas le réseau. » Les flow logs ne journalisent ni le
DNS vers le résolveur d'Amazon, ni l'ARP, ni le DHCP, et ils arrivent avec un délai
d'agrégation. Une route manquante ne produit pas de REJECT non plus : un paquet qui n'a
nulle part où aller n'est pas refusé par un filtre.

## Relances probables

- **Pourquoi la NACL refuse-t-elle seulement certaines réponses ?** Parce que sa règle de
  retour ne couvre pas tous les ports éphémères, voir [[cld-sg-nacl]].
- **Le DNS échoue et les flow logs sont vides : que regardes-tu ?** Le résolveur du VPC et
  ses limites, voir [[cld-dns-vpc]].
- **Comment faire l'équivalent sur une machine Linux ?** Avec les compteurs des règles
  nftables et la table conntrack, comme dans [[cld-nat-gateway]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-records-examples.html — Flow log record examples, section « Security group and network ACL rules » : le ping accepté puis la réponse refusée par une NACL sans état, avec les deux enregistrements.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-log-records.html — Flow log records : format par défaut, action ACCEPT ou REJECT, et intervalle d'agrégation de dix minutes par défaut, une minute en option, une minute ou moins sur Nitro.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-limitations.html — Flow log limitations : trafic non journalisé (DNS d'Amazon, métadonnées, Time Sync, DHCP, ARP, adresse réservée du routeur).
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html — VPC Flow Logs : publication vers CloudWatch Logs, S3 ou Data Firehose.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-basics.html — Flow logs basics : un flow log se crée pour un VPC, un sous-réseau ou une interface réseau.
