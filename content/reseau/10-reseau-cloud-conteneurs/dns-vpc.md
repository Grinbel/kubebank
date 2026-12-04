---
id: cld-dns-vpc
titre: "Comment fonctionne le DNS dans un VPC, et comment le relier au DNS de l'entreprise ?"
niveau: 3
tags: [dns, vpc, route53, hybride]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où vont les requêtes DNS d'une instance, ce qu'est une zone
privée, et comment le DNS traverse la frontière entre le VPC et le site. La réponse qui
inquiète est « on pointe les serveurs du site vers l'adresse .2 du VPC », qui ne marche
pas parce que ce résolveur ne répond qu'aux ressources du VPC.

## Réponse en 30 secondes

Chaque VPC a un résolveur fourni par AWS, le Route 53 Resolver, joignable à l'adresse de
base du VPC plus deux, par exemple 10.0.0.2, et à 169.254.169.253. Il résout les noms
internes, les zones hébergées privées associées au VPC et les noms publics. Il n'accepte
que les requêtes venues du VPC. Pour le DNS hybride, on ajoute des Resolver endpoints :
un endpoint entrant donne des adresses du VPC que les serveurs du site interrogent, un
endpoint sortant porte les requêtes du VPC vers les serveurs du site, selon des règles de
transfert par domaine.

## Comprendre

Prends un VPC en 10.0.0.0/16. Une instance y reçoit, par les options DHCP par défaut, le
serveur `AmazonProvidedDNS`. Ses requêtes vont au Route 53 Resolver, qui répond à
10.0.0.2, l'adresse de base de la plage principale plus deux, et à l'adresse lien-local
169.254.169.253. Ces requêtes ne traversent pas le réseau visible : AWS les achemine en
privé jusqu'au résolveur, ce qui explique qu'elles n'apparaissent pas dans les flow logs.

Le résolveur répond selon le nom demandé. Les noms d'instances et de répartiteurs du VPC
sont résolus d'office. Les noms des zones hébergées privées, des zones Route 53 que tu
associes à un ou plusieurs VPC, ne sont visibles que de ces VPC : `db.interne.example.com`
peut ainsi pointer vers 10.0.12.40 sans exister sur Internet. Tout le reste est résolu de
façon récursive sur Internet. Deux attributs du VPC commandent ce comportement :
`enableDnsSupport` active le résolveur, `enableDnsHostnames` attribue des noms DNS publics
aux instances qui ont une adresse publique, et les zones hébergées privées exigent les deux.

```diagram
type: sequence
caption: Une instance résout un nom du site par l'endpoint sortant, un serveur du site résout un nom AWS par l'endpoint entrant.
actors: [instance, Resolver 10.0.0.2, endpoint sortant, DNS du site, endpoint entrant]
steps:
  - instance -> Resolver 10.0.0.2: A app.corp.example.com ?
  - note Resolver 10.0.0.2: règle corp.example.com vers le site
  - Resolver 10.0.0.2 -> endpoint sortant: transfert
  - endpoint sortant -> DNS du site: par VPN ou Direct Connect
  - DNS du site --> instance: 192.0.2.25
  - == dans l'autre sens ==
  - DNS du site => endpoint entrant: A db.interne.example.com ?
  - endpoint entrant --> DNS du site: 10.0.12.40, zone privée
```

Le DNS hybride naît d'une contrainte : le résolveur du VPC refuse les requêtes qui ne
viennent pas du VPC. Un serveur du site ne peut donc pas l'interroger directement, même à
travers un VPN. L'endpoint entrant résout ce problème en plaçant des interfaces réseau,
avec des adresses du VPC, que le site peut joindre ; le serveur du site y transfère les
domaines hébergés chez AWS. L'endpoint sortant fait le chemin inverse. Une règle de
transfert dit « pour `corp.example.com`, envoie la requête à ces serveurs du site », et
l'endpoint sortant la porte jusqu'à eux. Les règles s'appliquent à des VPC et se partagent
entre comptes, ce qui permet de centraliser les endpoints dans un compte réseau.

Le résolveur a une limite qui surprend : 1024 paquets par seconde vers les services
lien-local, une somme qui comprend le DNS, le service de métadonnées et la synchronisation
horaire, et que l'on ne peut pas relever. Une application qui résout un nom à chaque
requête, sans cache, peut l'atteindre ; le résolveur rejette alors le trafic en trop.

AWS a renommé le service : la documentation récente parle de « Route 53 VPC Resolver »
pour le résolveur intégré. Le mécanisme reste le même.

## Idée reçue

« Pour que le site résolve mes zones privées, il suffit de transférer vers 10.0.0.2 par le
VPN. » Le résolveur du VPC n'accepte que les requêtes des ressources du VPC. Il faut un
endpoint entrant, dont les adresses appartiennent au VPC et acceptent les requêtes du
site.

## Relances probables

- **Une zone privée peut-elle servir plusieurs VPC et plusieurs comptes ?** Oui : une zone
  hébergée privée s'associe à plusieurs VPC, y compris d'autres comptes et d'autres régions.
- **Pourquoi mon endpoint d'interface ne répond-il pas sous le nom public ?** Le DNS privé
  de l'endpoint exige les deux attributs DNS du VPC, voir [[cld-endpoints-privatelink]].
- **Et le DNS à l'intérieur d'un cluster Kubernetes ?** CoreDNS et ndots, voir
  [[svc-dns-noms]] et [[svc-ndots]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/AmazonDNS-concepts.html — Amazon DNS server : résolveur à 169.254.169.253 et à la base du VPC plus deux, requêtes acheminées en privé, attributs `enableDnsSupport` et `enableDnsHostnames`, limite de 1024 paquets par seconde vers les services lien-local.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html — What is Route 53 VPC Resolver : endpoints entrants et sortants, règles de transfert par domaine partagées entre comptes.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/dns.html — Livre blanc AWS multi-VPC, DNS : le résolveur n'accepte que les requêtes du VPC, et une zone privée s'associe à plusieurs VPC de plusieurs comptes et régions.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-limitations.html — Flow log limitations : le trafic vers le serveur DNS d'Amazon n'est pas journalisé.
