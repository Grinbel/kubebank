---
id: cld-endpoints-privatelink
titre: "Comment joindre S3 ou une API sans passer par Internet ?"
niveau: 3
tags: [vpc, endpoints, privatelink, dns]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury attend les deux familles d'endpoints et ce qui les distingue : une route d'un côté,
une interface réseau et un nom DNS de l'autre. Il écoute aussi le coût et les limites de
portée. La réponse qui inquiète est « on crée un endpoint » sans savoir lequel, ni pourquoi
le trafic d'un VPC appairé ne l'emprunte pas.

## Réponse en 30 secondes

Sans endpoint, une instance privée joint S3 par la passerelle NAT et la passerelle
Internet, et chaque gigaoctet passe par la facture NAT. Un endpoint de passerelle, pour S3
et DynamoDB seulement, ajoute aux tables de routage une route dont la destination est la
liste des préfixes du service : le trafic part directement vers le service, sans frais
supplémentaires. Un endpoint d'interface, fondé sur PrivateLink, crée dans tes
sous-réseaux des interfaces réseau avec des adresses privées ; avec le DNS privé activé,
le nom public du service se résout vers ces adresses. Il marche pour la plupart des
services AWS et pour les services d'autres comptes, mais se paie à l'heure par zone et au
gigaoctet.

## Comprendre

Prends une instance privée en 10.0.2.15 qui lit des objets dans un bucket S3 de sa région.
Sa table de routage n'a que la route locale et 0.0.0.0/0 vers une passerelle NAT. Le nom
du service se résout vers des adresses publiques d'AWS, donc le trafic suit la route par
défaut : passerelle NAT, passerelle Internet, puis le point d'entrée public de S3. Rien ne
sort vraiment du réseau d'AWS, mais tout passe par la passerelle NAT, payée au gigaoctet.

```diagram
type: blocks
caption: L'endpoint de passerelle agit par une route, l'endpoint d'interface par une adresse privée et un nom DNS.
nodes:
  - {id: vm, label: instance privée, sub: "10.0.2.15", at: [1, 2], style: accent}
  - {id: rt, label: table de routage, sub: "pl-xxxx vers vpce", at: [2, 1]}
  - {id: gw, label: endpoint de passerelle, sub: "S3, DynamoDB", at: [3, 1]}
  - {id: s3, label: S3, sub: "même région", at: [4, 1], style: ext}
  - {id: eni, label: endpoint d'interface, sub: "ENI 10.0.2.40", at: [2, 3]}
  - {id: dns, label: zone privée cachée, sub: "nom du service = 10.0.2.40", at: [1, 3], style: store}
  - {id: api, label: service AWS ou partenaire, sub: "derrière PrivateLink", at: [4, 3], style: ext}
edges:
  - vm -> rt
  - rt -> gw
  - gw -> s3
  - vm -> eni
  - dns -- vm
  - eni -> api
```

L'endpoint de passerelle agit au niveau du routage. À sa création, tu choisis les tables
de routage concernées, et AWS y ajoute une route dont la destination est une liste de
préfixes gérée, celle des adresses du service dans la région, et dont la cible est
l'endpoint. La règle du plus long préfixe fait le reste : ces préfixes sont plus précis
que 0.0.0.0/0, donc le trafic vers S3 prend l'endpoint. Il ne coûte rien de plus. Ses
limites découlent de son mécanisme : il ne sert que S3 et DynamoDB, que dans la même
région, parce que la liste de préfixes est régionale, et seulement pour le trafic qui
consulte cette table, donc pas pour un VPC appairé ni pour le réseau sur site.

L'endpoint d'interface agit au niveau du DNS. Il crée une interface réseau élastique, une
ENI, dans chaque sous-réseau choisi, avec une adresse privée et un groupe de sécurité.
Si le VPC a la résolution et les noms DNS activés, le DNS privé crée une zone hébergée
privée cachée : le nom régional habituel du service se résout alors vers les adresses des
ENI. Les SDK et les applications n'ont rien à changer. Comme ce sont de simples adresses
du VPC, elles sont joignables par peering, par Transit Gateway ou depuis le site, à
condition que la résolution DNS suive, ce que règlent les Resolver endpoints.

PrivateLink sert aussi entre comptes. Un fournisseur place son service derrière un
répartiteur de charge et publie un endpoint service ; le consommateur crée un endpoint
d'interface vers lui. Le trafic ne va que du consommateur vers le service, et les deux
VPC peuvent avoir des plages qui se chevauchent, puisque aucune route ne les relie.

Le coût oriente le choix. L'endpoint de passerelle est gratuit, l'endpoint d'interface se
facture à l'heure dans chaque zone et au gigaoctet traité. Dans une organisation à
nombreux VPC, AWS décrit le regroupement des endpoints d'interface dans un VPC central
partagé par Transit Gateway, pour ne pas les payer dans chaque VPC.

## Idée reçue

« Avec un endpoint de passerelle S3, mes VPC appairés et mon site passent aussi par
lui. » L'endpoint de passerelle n'est qu'une route dans les tables du VPC qui l'a créé.
AWS l'écrit sans détour : les ressources situées de l'autre côté d'un VPN, d'un peering,
d'une Transit Gateway ou de Direct Connect ne peuvent pas l'utiliser. Pour un accès privé depuis l'extérieur du VPC, il faut un endpoint
d'interface.

## Relances probables

- **Les deux familles peuvent-elles coexister ?** Oui : un même VPC peut avoir un endpoint
  de passerelle S3 pour son propre trafic et un endpoint d'interface S3 pour le site.
- **Pourquoi mon application résout-elle toujours l'adresse publique ?** Le DNS privé
  n'est pas activé, ou le VPC n'a pas la résolution et les noms DNS activés, voir
  [[cld-dns-vpc]].
- **Quel gain sur la facture NAT ?** Tout le volume vers S3 et DynamoDB quitte la
  passerelle NAT, voir [[cld-nat-gateway]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html — Gateway endpoints : S3 et DynamoDB seulement, route vers une liste de préfixes du service dans les tables choisies, sans frais supplémentaires, régionale.
- #link https://docs.aws.amazon.com/vpc/latest/privatelink/privatelink-access-aws-services.html — Access AWS services through AWS PrivateLink : interfaces réseau dans les sous-réseaux, DNS privé par zone hébergée privée cachée, facturation horaire par zone et au gigaoctet.
- #link https://docs.aws.amazon.com/vpc/latest/privatelink/vpc-endpoints-s3.html — Gateway endpoints for Amazon S3 : pas d'accès depuis le site, un VPC appairé ou une Transit Gateway, car la connexion de l'endpoint ne s'étend pas hors du VPC.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/aws-privatelink.html — Livre blanc AWS multi-VPC, AWS PrivateLink : seuls les clients du VPC consommateur ouvrent les connexions, et les deux VPC peuvent avoir des plages qui se chevauchent.
- #link https://docs.aws.amazon.com/vpc/latest/privatelink/concepts.html — AWS PrivateLink concepts : un fournisseur publie un endpoint service derrière un répartiteur de charge, le consommateur s'y connecte par un endpoint.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/centralized-access-to-vpc-private-endpoints.html — Livre blanc AWS multi-VPC, Centralized access to VPC private endpoints : endpoints de passerelle gratuits, endpoints d'interface payants, regroupés dans un VPC central partagé par Transit Gateway.
