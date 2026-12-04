---
id: nat-conception-filtrage
titre: "Comment conçois-tu le filtrage d'une application à trois niveaux, et comment prouves-tu qu'il est juste ?"
niveau: 5
tags: [pare-feu, conception, nftables, tests]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une question de conception : le jury veut une méthode, pas une liste de ports. Il
attend le moindre privilège, le refus par défaut, des règles qui désignent des rôles plutôt
que des adresses, et surtout une preuve. Un candidat senior parle de tests positifs et
négatifs rejoués à chaque changement. La réponse qui inquiète s'arrête à « j'ouvre ce qui
est nécessaire ».

## Réponse en 30 secondes

Je pars de la matrice des flux : qui parle à qui, sur quel port, dans quel sens. Pour une
application à trois niveaux, Internet joint le frontal web sur 443 ou 80, seul le web
joint la base sur son port, et seuls les postes d'administration joignent SSH. Chaque
niveau reçoit un filtrage avec état, refus par défaut, et des règles qui désignent des
groupes : un ensemble « web », un ensemble « admins », ou des groupes de sécurité dans le
cloud. La preuve est un jeu de tests écrit à partir de la même matrice : chaque flux
autorisé doit passer, et pour chaque niveau au moins un flux interdit doit échouer. Ils se
rejouent à chaque modification : une règle trop large ne se voit que dans un test négatif.

## Comprendre

Le laboratoire fournit les trois niveaux. Le frontal est publié sur 203.0.113.1:80 par le
DNAT de `sb-gw`, vers le serveur web `sb-b1`. La base de données est jouée par `sb-dns`,
où un faux service écoute sur le port 5432. Le poste d'administration est `sb-a1`,
l'utilisateur ordinaire `sb-a2`. Avant toute règle, tout est ouvert : `sb-a2` joint la
base, et le serveur web peut se connecter en SSH sur la base.

```diagram
type: blocks
caption: La matrice des flux autorisés ; tout ce qui n'y figure pas est refusé par défaut sur chaque niveau, et les tests négatifs le prouvent.
nodes:
  - {id: inet, label: Internet, sub: "sb-inet", at: [1, 1], style: ext}
  - {id: web, label: web, sub: "sb-b1, ensemble @web", at: [2, 1], style: accent}
  - {id: db, label: base, sub: "sb-dns :5432", at: [3, 1], style: store}
  - {id: adm, label: admin, sub: "sb-a1, @admins", at: [3, 2]}
  - {id: usr, label: utilisateur, sub: "sb-a2", at: [1, 2], style: muted}
edges:
  - inet -> web: TCP 80 via DNAT
  - web => db: TCP 5432
  - adm -> web: TCP 22
  - adm -> db: TCP 22
  - usr -> web: TCP 80
```

La matrice vient en premier, parce que les règles et les tests en dérivent tous deux. On
l'écrit sous forme de couples rôle source, rôle destination, port. Tout ce qui n'y figure
pas est interdit, ce qui correspond à une politique `drop` sur chaque niveau, précédée de
l'acceptation des flux établis et du rejet des paquets invalides.

Les règles désignent des rôles. Un ensemble nftables nommé `web` contient l'adresse du
serveur web, un ensemble `admins` celles des postes d'administration. Quand un deuxième
serveur web arrive, on l'ajoute à l'ensemble, et la règle de la base ne change pas. Dans
le cloud, la même idée prend la forme d'une règle de groupe de sécurité qui référence un
autre groupe.

Le filtrage est posé sur chaque machine, à l'entrée, comme le fait un groupe de sécurité
attaché à l'interface. Un filtrage seulement au routeur laisse passer tout ce qui circule à
l'intérieur d'un même réseau : ici, `sb-b1` et `sb-dns` partagent le réseau B, et aucun
routeur ne verrait leurs échanges.

La preuve repose sur deux familles de tests. Les tests positifs vérifient que l'application
marche : Internet joint le web, le web joint la base, l'admin joint SSH. Les tests négatifs
vérifient que la politique tient : l'utilisateur ne joint pas la base, ni le SSH du web, et
le web ne joint pas le SSH de la base. Un jeu de tests sans tests négatifs passe aussi avec
un pare-feu vide. Le compteur de la dernière règle confirme enfin que les refus attendus
ont bien eu lieu chez celui qui devait refuser.

## Vérifie-le toi-même

On part de l'état laissé par [[nat-dnat-port]] : le DNAT de `sb-gw` et le serveur web de
`sb-b1` en place. Lance trois faux services avec `nc`.

```bash
sudo ip netns exec sb-dns nc -lk 10.2.0.53 5432 &
sudo ip netns exec sb-dns nc -lk 10.2.0.53 22 &
sudo ip netns exec sb-b1 nc -lk 10.2.0.10 22 &
```

- `nc -l` : écoute au lieu de se connecter.
- `-k` : continue d'écouter après chaque connexion.
- `10.2.0.53 5432` : l'adresse et le port d'écoute.
- `&` : en arrière-plan.

Écris le jeu de tests. Chaque ligne dit d'où l'on teste, vers quoi, et ce qu'on attend.

```bash
cat > /tmp/tests.sh <<'EOF'
#!/bin/bash
# Chaque ligne : netns source, adresse, port, résultat attendu.
t() {
  if sudo ip netns exec "sb-$1" nc -z -w 2 "$2" "$3" 2>/dev/null; then r=ouvert; else r=ferme; fi
  [ "$r" = "$4" ] && v=OK || v=ECHEC
  printf '%-5s %-4s -> %s:%s attendu %s, obtenu %s\n' "$v" "$1" "$2" "$3" "$4" "$r"
}
t inet 203.0.113.1 80   ouvert
t a2   10.2.0.10   80   ouvert
t b1   10.2.0.53   5432 ouvert
t a1   10.2.0.10   22   ouvert
t a1   10.2.0.53   22   ouvert
t a2   10.2.0.53   5432 ferme
t a2   10.2.0.10   22   ferme
t b1   10.2.0.53   22   ferme
EOF
chmod +x /tmp/tests.sh
```

- `cat > /tmp/tests.sh <<'EOF'` : écrit le script, le texte entre les deux `EOF`.
- `nc -z` : tente la connexion sans envoyer de données, le code de retour dit si elle a réussi.
- `-w 2` : abandonne après deux secondes.
- `printf '%-5s …'` : aligne le verdict sur cinq caractères.
- `chmod +x` : rend le script exécutable.

Lance les tests avant de poser la moindre règle et prédis lesquels échouent.

```bash
/tmp/tests.sh
```

```console
OK    inet -> 203.0.113.1:80 attendu ouvert, obtenu ouvert
OK    a2   -> 10.2.0.10:80 attendu ouvert, obtenu ouvert
OK    b1   -> 10.2.0.53:5432 attendu ouvert, obtenu ouvert
OK    a1   -> 10.2.0.10:22 attendu ouvert, obtenu ouvert
OK    a1   -> 10.2.0.53:22 attendu ouvert, obtenu ouvert
ECHEC a2   -> 10.2.0.53:5432 attendu ferme, obtenu ouvert
ECHEC a2   -> 10.2.0.10:22 attendu ferme, obtenu ouvert
ECHEC b1   -> 10.2.0.53:22 attendu ferme, obtenu ouvert
```

Les tests positifs passent déjà : seuls les tests négatifs révèlent l'absence de politique.
Écris maintenant le filtrage du serveur web et celui de la base.

```bash
cat > /tmp/web.nft <<'EOF'
table inet filtre {
  set admins { type ipv4_addr; elements = { 10.1.0.10 } }
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    tcp dport 80 accept
    tcp dport 22 ip saddr @admins accept
    icmp type echo-request accept
    counter comment "refus"
  }
}
EOF
cat > /tmp/db.nft <<'EOF'
table inet filtre {
  set admins { type ipv4_addr; elements = { 10.1.0.10 } }
  set web { type ipv4_addr; elements = { 10.2.0.10 } }
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    tcp dport 5432 ip saddr @web accept
    tcp dport 22 ip saddr @admins accept
    meta l4proto { tcp, udp } th dport 53 accept
    counter comment "refus"
  }
}
EOF
```

- `set admins { type ipv4_addr; elements = { … } }` : un ensemble nommé d'adresses IPv4.
- `hook input` : le trafic destiné à la machine elle-même, comme un groupe de sécurité.
- `policy drop` : refus par défaut.
- `ct state invalid drop` : jette les paquets que conntrack ne rattache à aucun flux cohérent.
- `iif lo accept` : laisse passer le trafic local de la machine vers elle-même.
- `ip saddr @admins` : la source appartient à l'ensemble `admins`.
- `icmp type echo-request` : laisse répondre au ping, utile au diagnostic.
- `meta l4proto { tcp, udp } th dport 53` : garde le DNS du labo, que `sb-dns` sert aussi.
- `counter comment "refus"` : compte ce qui arrive jusqu'à la politique, donc ce qui sera jeté.

```bash
sudo ip netns exec sb-b1 nft -f /tmp/web.nft
sudo ip netns exec sb-dns nft -f /tmp/db.nft
/tmp/tests.sh
sudo ip netns exec sb-dns nft list chain inet filtre input | grep refus
```

- `nft -f` : charge le fichier de règles.
- `grep refus` : ne garde que la ligne du compteur final.

```console
OK    inet -> 203.0.113.1:80 attendu ouvert, obtenu ouvert
OK    a2   -> 10.2.0.10:80 attendu ouvert, obtenu ouvert
OK    b1   -> 10.2.0.53:5432 attendu ouvert, obtenu ouvert
OK    a1   -> 10.2.0.10:22 attendu ouvert, obtenu ouvert
OK    a1   -> 10.2.0.53:22 attendu ouvert, obtenu ouvert
OK    a2   -> 10.2.0.53:5432 attendu ferme, obtenu ferme
OK    a2   -> 10.2.0.10:22 attendu ferme, obtenu ferme
OK    b1   -> 10.2.0.53:22 attendu ferme, obtenu ferme
		counter packets 4 bytes 240 comment "refus"
```

Huit sur huit. Sur la base, quatre paquets ont atteint la politique : deux SYN de `sb-a2`
vers 5432 et deux de `sb-b1` vers 22, chaque fois le SYN et sa retransmission dans les deux
secondes. Simule enfin une régression : un collègue « dépanne » en ouvrant le port 5432 à
tous.

```bash
sudo ip netns exec sb-dns nft insert rule inet filtre input tcp dport 5432 accept
/tmp/tests.sh | grep -v '^OK'
```

- `insert rule` : place la règle en tête de chaîne, avant toutes les autres.
- `grep -v '^OK'` : n'affiche que les tests en échec.

```console
ECHEC a2   -> 10.2.0.53:5432 attendu ferme, obtenu ouvert
```

Le seul test qui casse est un test négatif : aucun test positif n'aurait vu la faute.
Nettoie avec `sudo ip netns exec sb-dns nft delete table inet filtre`, la même commande
dans `sb-b1`, et arrête les `nc` avec `sudo pkill -f 'nc -lk 10.2.0'`, où `-f` compare le
motif à toute la ligne de commande, ou relance `up.sh`.

## Idée reçue

« Si l'application marche, le pare-feu est bon. » Une application qui marche prouve que les
flux autorisés passent, rien de plus. Un pare-feu vide la fait marcher aussi. Seuls des
tests négatifs, qui exigent un échec, prouvent que la politique existe, et ce sont eux qui
attrapent la règle trop large ajoutée un soir d'incident.

## Relances probables

- **Pourquoi filtrer sur chaque machine plutôt qu'au routeur ?** Parce que deux machines
  du même réseau se parlent sans passer par le routeur. Le filtrage par machine suit aussi
  la machine quand elle change de réseau, comme un groupe de sécurité suit l'interface.
- **Comment gères-tu l'ajout d'un serveur web ?** On ajoute son adresse à l'ensemble `web`
  avec `nft add element inet filtre web { … }`, et les tests se rejouent ; aucune règle ne
  change.
- **Et dans le cloud ?** Les mêmes rôles deviennent des groupes de sécurité qui se
  référencent, voir [[nat-groupes-securite]].
- **Et dans Kubernetes ?** Une NetworkPolicy par niveau, refus par défaut et sélecteurs de
  Pods à la place des ensembles, voir [[net-networkpolicy-defaut]].

## Ce qui distingue une réponse senior

Un senior versionne la matrice des flux, les règles et les tests ensemble, et fait tourner
les tests dans la chaîne d'intégration à chaque changement de règle. Il ajoute un compteur
ou un journal sur les refus pour repérer un flux légitime oublié avant qu'un utilisateur ne
le signale. Il accepte un coût : chaque nouveau flux demande une ligne dans la matrice et un
test, ce qui ralentit un peu les changements et évite les règles fourre-tout.

## Sources

- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : ensembles nommés (`set`, `type ipv4_addr`, `elements`), référence `@ensemble`, expression `th dport`, instruction `counter` et commande `add element`.
- #link https://man7.org/linux/man-pages/man8/iptables-extensions.8.html — iptables-extensions(8), module conntrack : l'état INVALID, un paquet associé à aucune connexion connue.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html#security-group-referencing — Security group referencing : une règle qui désigne un groupe suit les instances qui y sont associées.
