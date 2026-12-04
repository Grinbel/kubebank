---
id: adr-privees-publiques
titre: "Adresses privées, publiques, réservées : lesquelles connais-tu par cœur ?"
niveau: 1
tags: [ipv4, rfc1918, cgnat, iana]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut entendre les trois blocs privés sans hésiter, puis les plages spéciales qu'un
ingénieur cloud croise chaque semaine : 100.64.0.0/10, 169.254.0.0/16, 127.0.0.0/8 et les
plages de documentation. Celui qui croit que « privé » veut dire « sûr », ou qui ignore
d'où viennent ces listes, inquiète.

## Réponse en 30 secondes

La RFC 1918 réserve trois blocs privés : 10.0.0.0/8, 172.16.0.0/12 et 192.168.0.0/16. Ils
ne sont jamais routés sur Internet, donc il faut du NAT pour en sortir. La RFC 6598 ajoute
100.64.0.0/10, l'espace partagé des opérateurs pour le CGNAT, que les clouds proposent aussi
pour les Pods. 169.254.0.0/16 est le link-local : on y trouve le service de métadonnées des
instances. 127.0.0.0/8 est la boucle locale, et 192.0.2.0/24, 198.51.100.0/24 et
203.0.113.0/24 servent à la documentation. La référence qui fait foi est le registre IANA
des adresses à usage spécial.

## Comprendre

Prends une adresse rencontrée dans un journal, 100.64.3.7. Elle n'est pas dans la RFC 1918,
donc beaucoup la croient publique, et pourtant aucun routeur d'Internet ne doit la
transporter. Pour trancher sans deviner, on ouvre le registre IANA IPv4 Special-Purpose
Address Registry. IANA, l'Internet Assigned Numbers Authority, tient les listes officielles
de numéros du réseau. Pour chaque bloc, le registre donne la RFC d'origine et quatre
propriétés : l'adresse peut-elle être une source, une destination, est-elle relayée par un
routeur (Forwardable), est-elle joignable depuis tout Internet (Globally Reachable).

Les trois blocs privés de la RFC 1918 sont relayables mais pas globalement joignables.
Chaque organisation peut les réutiliser chez elle, parce qu'ils ne sont jamais annoncés sur
Internet. Le prix de cette réutilisation est double. Il faut traduire l'adresse, par NAT,
pour sortir. Et deux réseaux privés qui se rejoignent un jour, par une fusion ou un peering
de VPC, risquent d'utiliser les mêmes plages, ce qui interdit de les relier sans traduction.

L'espace partagé 100.64.0.0/10 vient de la RFC 6598, publiée en 2012 pour le CGNAT. CGNAT,
Carrier-Grade NAT, est le NAT d'un opérateur placé devant ses abonnés quand il manque
d'adresses publiques. Il fallait une plage distincte de la RFC 1918 pour que la box de
l'abonné ne recouvre pas le réseau de l'opérateur. Le registre la marque relayable mais non
globalement joignable, comme les blocs privés. AWS conseille aujourd'hui cette plage pour
les Pods d'EKS, parce qu'elle a moins de chances d'être déjà prise dans un réseau
d'entreprise que la RFC 1918.

D'autres blocs ne doivent même pas être relayés. 169.254.0.0/16, le link-local de la
RFC 3927, ne franchit jamais un routeur. C'est pour cela que les clouds y placent leur
service de métadonnées, 169.254.169.254 chez AWS : l'adresse n'a de sens que sur le lien de
l'instance. 127.0.0.0/8 ne doit jamais apparaître sur un câble. 240.0.0.0/4 est réservé, et
255.255.255.255 est la diffusion limitée au lien. Enfin la RFC 5737 réserve trois /24 pour
les exemples, et la RFC 2544 réserve 198.18.0.0/15 aux bancs de mesure : ils ne servent à
personne en production, donc un exemple qui les emploie ne joindra jamais une vraie machine.

Une dernière plage se mémorise par l'expérience. AWS signale que certains de ses services
utilisent 172.17.0.0/16 et conseille de l'éviter pour un VPC. Choisir une plage privée ne
suffit donc pas : il faut aussi qu'elle ne recouvre rien de ce qui tourne autour.

Pour t'entraîner sans terminal, le simulateur réseau du site propose le module « Le binaire et l'adresse IPv4 », exercice « Adresses spéciales ».

## Idée reçue

« Une adresse privée est protégée, puisqu'elle n'est pas joignable depuis Internet. » Le
caractère privé est une convention de routage, pas un contrôle d'accès. Une instance en
10.0.1.5 qui a une IP publique associée, ou qu'un équilibreur expose, reçoit du trafic
d'Internet. Et tout ce qui partage son réseau, une autre machine compromise ou un VPC
appairé, la joint directement. La protection vient des groupes de sécurité et des pare-feu.

## Relances probables

- **Pourquoi 172.16.0.0/12 s'arrête-t-il à 172.31.255.255 ?** Parce qu'un /12 garde
  12 bits de réseau : le deuxième octet n'a que ses 4 bits de tête fixés, donc il va de
  16 à 31. Le calcul de taille est dans [[adr-calcul-sous-reseau]].
- **Peut-on utiliser 100.64.0.0/10 dans son VPC ?** Oui, AWS l'accepte comme bloc
  secondaire et le recommande pour les Pods. La RFC 6598 prévient seulement que cet usage
  peut entrer en collision avec un CGNAT d'opérateur sur le même chemin. Le choix d'un plan
  complet est traité dans [[adr-plan-adressage-cloud]].
- **Et l'équivalent IPv6 ?** Les adresses uniques locales fc00::/7 jouent le rôle du privé,
  et fe80::/10 celui du link-local. Elles sont présentées dans [[adr-ipv6-format]].

## Sources

- #link https://www.iana.org/assignments/iana-ipv4-special-registry — IANA IPv4 Special-Purpose Address Registry : chaque bloc spécial, sa RFC, et les colonnes Forwardable et Globally Reachable citées ici.
- #link https://www.rfc-editor.org/rfc/rfc1918.html#section-3 — RFC 1918, section 3 « Private Address Space » : les trois blocs privés.
- #link https://www.rfc-editor.org/rfc/rfc6598.html#section-4 — RFC 6598, section 4 « Use of Shared CGN Space » : l'usage prévu de 100.64.0.0/10 et le risque d'un autre usage.
- #link https://www.rfc-editor.org/rfc/rfc5737.html#section-3 — RFC 5737, section 3 : les trois blocs de documentation TEST-NET-1, 2 et 3.
- #link https://docs.aws.amazon.com/eks/latest/best-practices/ip-opt.html — Amazon EKS Best Practices, « Optimizing IP Address Utilization », section Custom Networking : la recommandation de 100.64.0.0/10 pour les Pods.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html — Amazon VPC, « VPC CIDR blocks » : l'avertissement sur 172.17.0.0/16, utilisé par certains services AWS.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instancedata-data-retrieval.html — Amazon EC2, « Access instance metadata » : le service de métadonnées à l'adresse 169.254.169.254.
