---
id: adr-vlsm
titre: "Comment découpes-tu un /22 pour quatre réseaux de tailles différentes ?"
niveau: 2
tags: [ipv4, vlsm, cidr, sous-reseau]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est un exercice au tableau. Le jury regarde si tu alloues du plus grand au plus petit, si
chaque bloc commence sur une frontière de sa taille, et si tu sais dire ce qui reste libre
à la fin. Un découpage où un /23 commence en 10.20.1.0 est l'erreur qui fait échouer
l'exercice.

## Réponse en 30 secondes

Je prends les besoins du plus grand au plus petit et je donne à chacun la plus petite
puissance de deux qui couvre ses hôtes plus deux adresses. Pour 500, 200, 60 et 2 hôtes dans
10.20.0.0/22, cela fait un /23, un /24, un /26 et un /30. Le /23 prend 10.20.0.0, le /24
10.20.2.0, le /26 10.20.3.0 et le /30 10.20.3.64. Chaque bloc commence sur un multiple de sa
taille, sinon ce n'est pas un préfixe valide. Il reste un /25, un /27, un /28, un /29 et un
/30 libres, contigus, pour la croissance. Ce découpage à tailles variables s'appelle VLSM.

## Comprendre

VLSM, Variable Length Subnet Masking, veut dire qu'un même bloc est découpé en sous-réseaux
de masques différents, chacun taillé pour son besoin. Avant lui, toutes les parties d'un
réseau avaient le même masque, ce qui gaspillait un /24 entier pour un lien de deux
routeurs. CIDR a généralisé l'idée à Internet entier.

Prends le cas posé : 10.20.0.0/22, soit 1 024 adresses, pour une application de 500 hôtes,
une base de 200, un réseau d'administration de 60 et un lien de transit entre deux
routeurs. La première étape transforme chaque besoin en préfixe. On ajoute deux adresses,
le réseau et la diffusion, puis on prend la puissance de deux immédiatement supérieure. 502
adresses demandent 512, donc un /23. 202 demandent 256, donc un /24. 62 tiennent dans 64, un
/26, et 4 dans 4, un /30.

La deuxième étape place les blocs, du plus grand au plus petit, et c'est là que l'ordre
compte. Un bloc de taille 2ʰ doit commencer sur une adresse multiple de 2ʰ, parce que sa
partie hôte doit pouvoir valoir zéro. Le /23 ne peut donc commencer qu'en 10.20.0.0 ou en
10.20.2.0, jamais en 10.20.1.0. En plaçant d'abord les grands blocs, chaque bloc suivant
tombe naturellement sur une frontière libre. Dans l'ordre inverse, des petits blocs
posés au hasard morcellent l'espace libre, qui ne contient bientôt plus aucun grand bloc aligné.

```diagram
type: blocks
caption: Le /22 découpé du plus grand au plus petit. Chaque bloc commence sur un multiple de sa taille, et l'espace libre reste groupé à la fin.
nodes:
  - {id: all, label: "10.20.0.0/22", sub: "1 024 adresses", at: [1, 1], w: 4, style: muted}
  - {id: app, label: "app 10.20.0.0/23", sub: "500 hôtes : 512 adresses", at: [1, 2], w: 2, style: accent}
  - {id: db, label: "db 10.20.2.0/24", sub: "200 hôtes : 256", at: [3, 2]}
  - {id: adm, label: "admin 10.20.3.0/26", sub: "60 hôtes : 64", at: [4, 2]}
  - {id: tr, label: "transit 10.20.3.64/30", sub: "2 hôtes : 4", at: [4, 3]}
  - {id: free, label: "libre 10.20.3.68 à .255", sub: "/30, /29, /28, /27, /25", at: [4, 4], style: ext}
edges:
  - adm -- tr
  - tr -- free
```

La troisième étape compte ce qui reste. Une fois les quatre blocs posés, l'espace libre de
10.20.3.68 à 10.20.3.255 se décrit par cinq préfixes alignés : un /30, un /29, un /28, un
/27 et un /25. Un /25 libre permet encore un réseau de 126 hôtes. C'est l'argument
d'entretien qui compte : un plan d'adressage garde de la place groupée, parce qu'on ne peut
pas agrandir un sous-réseau existant sans le recréer.

Ce calcul se fait de tête en entretien, mais en production on le confie à un outil. Le
module `ipaddress` de Python refuse un préfixe mal aligné, ce qui attrape l'erreur de
frontière avant qu'elle n'arrive dans un fichier Terraform.

## Vérifie-le toi-même

Prédis d'abord les quatre blocs, puis fais faire l'allocation par Python. Le programme
choisit pour chaque besoin le plus petit bloc libre qui le contient, en prend le premier
sous-bloc aligné, et remet le reste dans la liste libre.

```bash
python3 - <<'EOF'
import ipaddress as i, math
libre = [i.ip_network('10.20.0.0/22')]
for nom, hotes in [('app', 500), ('db', 200), ('admin', 60), ('transit', 2)]:
    p = 32 - math.ceil(math.log2(hotes + 2))
    bloc = max((b for b in libre if b.prefixlen <= p), key=lambda b: b.prefixlen)
    n = next(bloc.subnets(new_prefix=p))
    libre.remove(bloc); libre += bloc.address_exclude(n)
    print(f'{nom:8} {hotes:4} hôtes -> /{p} -> {n}  ({n.num_addresses - 2} utilisables)')
print('libre :', ', '.join(map(str, sorted(libre))))
EOF
```

- `python3 -` : lit le programme sur l'entrée standard, ici le texte entre les deux `EOF`.
- `subnets(new_prefix=p)` : découpe un bloc en sous-blocs alignés de préfixe `p`.
- `address_exclude(n)` : rend le bloc privé de `n`, sous forme de préfixes alignés.

```console
app       500 hôtes -> /23 -> 10.20.0.0/23  (510 utilisables)
db        200 hôtes -> /24 -> 10.20.2.0/24  (254 utilisables)
admin      60 hôtes -> /26 -> 10.20.3.0/26  (62 utilisables)
transit     2 hôtes -> /30 -> 10.20.3.64/30  (2 utilisables)
libre : 10.20.3.68/30, 10.20.3.72/29, 10.20.3.80/28, 10.20.3.96/27, 10.20.3.128/25
```

Essaie maintenant le /23 mal placé. Prédis la réaction de Python.

```bash
python3 -c "import ipaddress as i; i.ip_network('10.20.1.0/23')"
```

- `python3 -c` : exécute le programme donné entre guillemets.
- `ip_network` : construit un réseau et refuse par défaut une adresse dont les bits hôtes ne
  sont pas nuls.

```console
Traceback (most recent call last):
  File "<string>", line 1, in <module>
  File "/usr/lib/python3.12/ipaddress.py", line 74, in ip_network
    return IPv4Network(address, strict)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  File "/usr/lib/python3.12/ipaddress.py", line 1544, in __init__
    raise ValueError('%s has host bits set' % self)
ValueError: 10.20.1.0/23 has host bits set
```

10.20.1.0 a le bit de valeur 1 du troisième octet à 1, or ce bit appartient à la partie
hôte d'un /23. Ce n'est donc pas le début d'un bloc.

## Idée reçue

« Il reste 160 adresses libres, donc un réseau de 100 hôtes y tient. » Le nombre ne suffit
pas, il faut un bloc aligné. Dans 192.0.2.0/24 où un /26 occupe 192.0.2.64 et un /27
occupe 192.0.2.160, l'espace libre fait bien 160 adresses, mais il se compose de
192.0.2.0/26, 192.0.2.128/27 et 192.0.2.192/26. Aucun /25 n'y est entièrement libre, donc
les 100 hôtes, qui demandent un /25, ne tiennent pas. Placer les grands blocs d'abord et
garder l'espace libre groupé évite cette fragmentation.

## Relances probables

- **Pourquoi ajouter deux adresses au besoin ?** Parce que l'adresse du réseau et celle de
  diffusion ne sont pas attribuables, comme l'explique [[adr-calcul-sous-reseau]]. Dans un
  VPC AWS, il faut en ajouter cinq.
- **Ces quatre réseaux peuvent-ils être annoncés en une seule route ?** Oui, 10.20.0.0/22
  les couvre tous. C'est l'agrégation, et ses pièges sont dans [[adr-agregation]].
- **Comment laisser de la place à la croissance ?** En réservant des blocs alignés de la
  même taille à côté de chaque réseau qui risque de grandir, et en choisissant un bloc de
  départ plus grand que le besoin du jour, comme dans [[adr-plan-adressage-cloud]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-3.1 — RFC 4632, section 3.1 « Basic Concept and Prefix Notation » : un préfixe désigne un bloc aligné de 2 puissance (32 − n) adresses.
- #link https://www.rfc-editor.org/rfc/rfc1878.html — RFC 1878, « Variable Length Subnet Table For IPv4 », au statut historique : la table des masques de sous-réseau de longueur variable et le nombre d'hôtes de chacun.
