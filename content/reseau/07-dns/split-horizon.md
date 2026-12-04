---
id: dns-split-horizon
titre: "Le même nom doit répondre une adresse privée à l'intérieur et une adresse publique dehors : comment fais-tu, et quels sont les pièges ?"
niveau: 3
tags: [dns, split-horizon, vpc, route53]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà opéré un DNS en deux vues, sur site ou dans un VPC. Il
attend le mécanisme, la vue choisie selon qui pose la question, et surtout le piège
principal : la zone privée masque toute la zone publique du même nom. La réponse qui
inquiète : « je crée une zone privée avec le seul enregistrement à surcharger ».

## Réponse en 30 secondes

On parle de DNS en vues séparées, ou split horizon : le serveur choisit la réponse selon
l'origine de la question. Sur site, BIND le fait avec des vues ; dans le cloud, on crée une
zone privée de même nom que la zone publique et on l'associe au VPC. Le piège est que le
résolveur interne se croit alors seul maître de tout le domaine. Un nom présent seulement
dans la zone publique reçoit NXDOMAIN à l'intérieur, car Route 53 ne retente pas la zone
publique, sauf option de repli explicite. Il faut donc recopier dans la zone privée tous
les noms utiles, ou n'en déléguer qu'un sous-domaine. Second piège : un poste en VPN qui
garde un résolveur public voit l'adresse publique.

## Comprendre

Sur le banc du chapitre, la zone publique `example.test` dit que `www` vaut 10.7.0.80 et
que `mail` vaut 10.7.0.25. On veut que les clients internes, ceux qui utilisent le récursif
10.7.0.53, voient `www` à 10.7.0.180, une adresse « privée ». On déclare sur le récursif une
zone locale `example.test` avec ce seul enregistrement. `www` répond bien 10.7.0.180, mais
`mail` répond désormais NXDOMAIN, alors que le serveur public le connaît toujours.

```diagram
type: blocks
caption: Le récursif interne répond lui-même pour toute la zone déclarée localement. Un nom absent de cette zone locale n'est plus cherché dans la zone publique.
nodes:
  - {id: cli, label: client interne, sub: "10.7.0.100", at: [1, 1], style: ext}
  - {id: rec, label: "récursif interne", sub: "zone locale example.test", at: [2, 1], style: accent}
  - {id: priv, label: "www → 10.7.0.180", sub: "seul nom local", at: [2, 2], style: store}
  - {id: pub, label: "autoritaire public", sub: "www .80, mail .25", at: [3, 1]}
edges:
  - cli -> rec: www ? mail ?
  - rec -> priv: www trouvé
  - rec --> pub: jamais consulté pour la zone
```

Le mécanisme est toujours le même : un serveur fait autorité, ou se comporte comme tel,
pour une zone, et la réponse dépend de qui demande. BIND choisit une vue selon l'adresse
source du client. dnsmasq, le serveur du laboratoire de référence, déclare une zone locale
avec `--local=/lab.test/` : il répond lui-même pour tout `lab.test`, avec le drapeau `aa`,
et ne transmet jamais un nom de ce domaine vers l'extérieur. Unbound, sur le banc, le fait
avec `local-zone`.

Le type de zone locale décide du piège. Avec `static`, Unbound répond NXDOMAIN pour tout nom
de la zone qu'il ne connaît pas : c'est le comportement d'une zone privée de VPC. Avec
`transparent`, il sert ses noms locaux et résout normalement les autres. La documentation
de Route 53 décrit le premier comportement : si une zone privée associée au VPC correspond
au nom demandé, le résolveur cherche dans cette zone seulement, et renvoie NXDOMAIN si le
nom n'y est pas, sans consulter le DNS public. AWS propose désormais une option de repli
vers le DNS public, à activer zone par zone.

Les autres pièges viennent du client. Un poste en télétravail qui interroge un résolveur
public reçoit l'adresse publique, ou rien si le service n'existe qu'en interne : c'est
pourquoi les VPN poussent leur propre serveur DNS, ou seulement le domaine interne à un
résolveur choisi. À l'inverse, des noms internes qui fuient vers des résolveurs publics
révèlent l'organisation du réseau. Enfin, deux vues signifient deux zones à tenir à jour :
un enregistrement ajouté à la zone publique et oublié dans la privée devient invisible de
l'intérieur.

Dans un VPC, le résolveur fourni par AWS, à la base du bloc d'adresses plus deux, applique
ces règles pour toutes les instances : voir [[cld-dns-vpc]].

## Vérifie-le toi-même

Le serveur du laboratoire de référence répond en autorité pour sa zone locale. Regarde le
drapeau `aa`.

```bash
sudo ip netns exec sb-a1 dig @10.2.0.53 www.lab.test
```

- `ip netns exec sb-a1` : exécute dans le netns de l'hôte `sb-a1` du laboratoire.
- `@10.2.0.53` : interroge le serveur dnsmasq de `sb-dns`.

```console
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 39981
;; flags: qr aa rd ra; QUERY: 1, ANSWER: 2, AUTHORITY: 0, ADDITIONAL: 1
[…]
;; ANSWER SECTION:
www.lab.test.		0	IN	CNAME	web.lab.test.
web.lab.test.		0	IN	A	10.2.0.10
```

Monte ensuite le banc décrit dans l'introduction du chapitre et déclare la zone locale sur
le récursif, en mode `static`, avec un seul nom.

```bash
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf local_zone example.test. static
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf local_data 'www.example.test. 300 IN A 10.7.0.180'
```

- `unbound-control -c` : `-c` donne le fichier de configuration du récursif, où se trouve
  sa socket de contrôle.
- `local_zone example.test. static` : déclare la zone locale ; `static` répond NXDOMAIN pour
  les noms inconnus de la zone.
- `local_data` : ajoute un enregistrement à cette zone.

Prédis la réponse pour `mail.example.test`, qui existe dans la zone publique.

```bash
sudo ip netns exec ch07-cli dig +short www.example.test
sudo ip netns exec ch07-cli dig @10.7.0.3 +short www.example.test
sudo ip netns exec ch07-cli dig mail.example.test
```

- `+short` : n'affiche que les valeurs de la réponse.
- `@10.7.0.3` : interroge le serveur public de la zone, pour comparer.

```console
10.7.0.180
10.7.0.80
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 56875
```

La vue interne a masqué `mail`. Remplace la zone par une zone `transparent`.

```bash
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf local_zone_remove example.test.
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf local_zone example.test. transparent
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf local_data 'www.example.test. 300 IN A 10.7.0.180'
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf flush_zone example.test
sudo ip netns exec ch07-cli dig +short www.example.test
sudo ip netns exec ch07-cli dig +short mail.example.test
```

- `local_zone_remove` : retire la zone locale et ses données.
- `transparent` : sert les noms locaux et résout normalement les autres.
- `flush_zone` : vide le cache de tout ce qui se trouve sous ce nom. C'est une précaution :
  les réponses d'une zone locale ne passent pas par le cache, si bien qu'Unbound n'a ici
  rien à retirer ; sur un récursif en service, des réponses publiques gardées avant la
  déclaration de la zone seraient effacées.

```console
ok
ok
ok
ok removed 0 rrsets, 0 messages and 0 key entries
10.7.0.180
10.7.0.25
```

## Idée reçue

« Je crée une zone privée avec seulement l'enregistrement à changer, le reste viendra du
public. » Un résolveur qui possède une zone en répond seul : les noms absents reçoivent
NXDOMAIN, comme le montre le banc en mode `static` et comme le documente Route 53 pour les
zones privées. Il faut recopier tous les noms nécessaires, activer explicitement un repli
quand il existe, ou ne créer en privé qu'un sous-domaine dédié, comme `interne.example.com`.

## Relances probables

- **Comment éviter la double maintenance ?** En réservant un sous-domaine aux noms internes,
  qui n'existe qu'en privé, plutôt qu'en dupliquant la zone publique.
- **Un poste en VPN voit l'adresse publique : pourquoi ?** Il interroge encore son résolveur
  habituel ; le VPN doit pousser son serveur DNS, ou au moins celui du domaine interne.
- **Et dans Kubernetes ?** CoreDNS sert `cluster.local` en propre et transmet le reste : voir
  [[svc-dns-noms]].

## Sources

- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zone-private-considerations.html#hosted-zone-private-considerations-public-private-overlapping — Route 53, « Considerations when working with a private hosted zone », zones publiques et privées qui se recouvrent : si le nom n'existe pas dans la zone privée correspondante, le résolveur renvoie NXDOMAIN sans retenter le DNS public, sauf repli activé.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zone-private-considerations.html#hosted-zone-private-considerations-split-view-dns — même page, « Split-view DNS » : zones publique et privée de même nom.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zone-private-public-dns-fallback.html — Route 53, « Public DNS fallback for private hosted zones » : l'option de repli vers le DNS public.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-local-zone-type-static — unbound.conf(5), types de `local-zone` : `static` répond NXDOMAIN ou NODATA hors des données locales, `transparent` résout normalement les autres noms.
- #link https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html — dnsmasq(8), option `--server` et son synonyme `--local` : un domaine donné sans adresse est local, dnsmasq y répond depuis ses données et ne transmet jamais ses questions.
- #link https://kb.isc.org/docs/aa-00851 — ISC, « Understanding views in BIND 9 » : la vue est choisie selon l'adresse source du client (`match-clients`) ou l'adresse de destination.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/AmazonDNS-concepts.html — Amazon VPC, « Amazon DNS server » : le résolveur du VPC répond à la base du bloc IPv4 principal plus deux.
