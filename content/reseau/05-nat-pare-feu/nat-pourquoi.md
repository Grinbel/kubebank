---
id: nat-pourquoi
titre: "Qu'est-ce que le NAT, et pourquoi tout le monde en a ?"
niveau: 1
tags: [nat, masquerade, conntrack, pat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues la traduction de la source, pour sortir, de la traduction
de la destination, pour publier un service. Il attend aussi le mot « ports » : sans
traduction de ports, une seule adresse publique ne servirait qu'une machine. La réponse qui
inquiète présente le NAT comme un mécanisme de sécurité.

## Réponse en 30 secondes

Le NAT, la traduction d'adresses réseau, réécrit les adresses d'un paquet quand il traverse
un routeur. Le SNAT réécrit la source : les machines d'un réseau privé sortent sur Internet
avec l'adresse publique de la passerelle, et le masquerade est la variante qui prend
automatiquement l'adresse de l'interface de sortie. Le DNAT réécrit la destination : il
publie un service interne derrière une adresse publique. Pour que des centaines de machines
partagent une seule adresse, la passerelle traduit aussi les ports source, c'est le PAT. Le
noyau garde chaque traduction dans sa table de suivi des connexions, conntrack, pour
appliquer la traduction inverse aux réponses. Tout le monde en a parce que les adresses
IPv4 publiques manquent depuis longtemps.

## Comprendre

Dans le laboratoire, `sb-a1` (10.1.0.10) et `sb-a2` (10.1.0.11) vivent dans un réseau
privé. Les adresses 10.0.0.0/8 sont réservées par la RFC 1918 aux réseaux privés : aucun
routeur d'Internet ne sait les joindre, donc une réponse adressée à 10.1.0.10 n'aurait
aucun chemin de retour. Le serveur `sb-inet` (203.0.113.10) joue Internet et n'a justement
aucune route vers 10.0.0.0/8. Entre les deux, la passerelle `sb-gw` porte une seule règle :
tout ce qui sort par l'interface `to-inet` avec une source en 10.0.0.0/8 est masqué.

```diagram
type: blocks
caption: Deux clients privés sortent avec la même adresse publique ; la passerelle distingue leurs flux par le port source et garde chaque traduction dans conntrack.
nodes:
  - {id: a1, label: sb-a1, sub: "10.1.0.10:40000", at: [1, 1]}
  - {id: a2, label: sb-a2, sub: "10.1.0.11:40000", at: [1, 3]}
  - {id: gw, label: sb-gw masquerade, sub: "sort en 203.0.113.1", at: [2, 2], style: accent}
  - {id: ct, label: conntrack, sub: "une entrée par flux", at: [2, 3], style: store}
  - {id: inet, label: sb-inet, sub: "203.0.113.10:80", at: [3, 2], style: ext}
edges:
  - a1 -> gw: source :40000
  - a2 -> gw: source :40000
  - gw -- ct
  - gw => inet: 203.0.113.1:40000 et :10761
```

Le masquerade est une forme de SNAT, ou traduction de l'adresse source, qui prend toujours
l'adresse de l'interface de sortie au lieu d'une adresse écrite dans la règle. Il convient
donc aux passerelles dont l'adresse publique change, comme une box ou une instance cloud.
Le paquet de `sb-a1` arrive chez `sb-inet` avec la source 203.0.113.1. Le serveur répond à
cette adresse, la passerelle reçoit la réponse et la retraduit vers 10.1.0.10.

Pour retraduire, la passerelle doit se souvenir. C'est le rôle de conntrack, le suivi de
connexion du noyau : chaque flux y a une entrée avec deux tuples, le sens aller tel que le
client l'a envoyé et le sens retour tel que le serveur le renvoie. L'écart entre les deux
est la traduction. Seul le premier paquet d'une connexion parcourt les règles de NAT ; les
suivants appliquent la traduction déjà notée dans l'entrée.

Le cas intéressant arrive quand `sb-a1` et `sb-a2` choisissent le même port source, 40000,
vers le même serveur. Avec la seule adresse 203.0.113.1, les deux réponses seraient
indiscernables. La passerelle garde donc le port 40000 pour le premier flux et en attribue
un autre au second : c'est la traduction de ports, appelée PAT ou NAPT dans la RFC 3022.
Elle multiplie la capacité d'une adresse publique par le nombre de ports disponibles.

Le DNAT, ou traduction de l'adresse destination, fait l'inverse. Un paquet qui arrive sur
l'adresse publique de la passerelle est redirigé vers une machine interne, ce qui publie un
service. Le DNAT se décide avant le routage, puisque la nouvelle destination change la route
à prendre, alors que le SNAT se décide après, juste avant la sortie.

La chaîne « Sortir sur Internet derrière une passerelle NAT » rejoue ce trajet étape par
étape dans le labo, avec la traduction et le retour par conntrack.

## Vérifie-le toi-même

Lance un serveur web sur `sb-inet`, dans un dossier qui ne contient qu'une page.

```bash
mkdir -p /tmp/sb-www-inet && echo "page de inet" > /tmp/sb-www-inet/index.html
sudo ip netns exec sb-inet python3 -m http.server 80 -d /tmp/sb-www-inet &
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-inet` : exécute la commande dans le netns `sb-inet`, avec ses interfaces.
- `-m http.server` : lance le petit serveur HTTP de la bibliothèque standard de Python.
- `80` : le port d'écoute.
- `-d /tmp/sb-www-inet` : le dossier servi.
- `&` : rend la main au shell pendant que le serveur tourne.

Regarde la règle de la passerelle, puis vide sa table de suivi pour partir d'un état propre.

```bash
sudo ip netns exec sb-gw nft list ruleset
sudo ip netns exec sb-gw conntrack -F
```

- `nft list ruleset` : affiche toutes les tables nftables du netns.
- `conntrack -F` : vide la table de suivi des connexions (`-F` pour flush).

```console
table ip nat {
	chain postrouting {
		type nat hook postrouting priority srcnat; policy accept;
		oifname "to-inet" ip saddr 10.0.0.0/8 masquerade
	}
}
conntrack v1.4.8 (conntrack-tools): connection tracking table has been emptied.
```

Fais maintenant deux requêtes avec le même port source, une depuis chaque client. Avant de
lister la table, prédis le port que verra le serveur pour le second client.

```bash
sudo ip netns exec sb-a1 curl -s --local-port 40000 http://203.0.113.10/
sudo ip netns exec sb-a2 curl -s --local-port 40000 http://203.0.113.10/
sudo ip netns exec sb-gw conntrack -L -p tcp
```

- `curl -s` : n'affiche pas la barre de progression.
- `--local-port 40000` : impose le port source 40000 côté client.
- `conntrack -L` : liste les entrées de suivi.
- `-p tcp` : seulement les flux TCP.

```console
page de inet
page de inet
conntrack v1.4.8 (conntrack-tools): 2 flow entries have been shown.
tcp      6 119 TIME_WAIT src=10.1.0.11 dst=203.0.113.10 sport=40000 dport=80 src=203.0.113.10 dst=203.0.113.1 sport=80 dport=10761 [ASSURED] mark=0 use=1
tcp      6 119 TIME_WAIT src=10.1.0.10 dst=203.0.113.10 sport=40000 dport=80 src=203.0.113.10 dst=203.0.113.1 sport=80 dport=40000 [ASSURED] mark=0 use=1
```

Chaque ligne porte deux tuples. Le premier est l'aller vu par la passerelle, source privée.
Le second est le retour attendu : le serveur répond à 203.0.113.1. Pour `sb-a1`, le port
40000 est conservé ; pour `sb-a2`, il devient 10761, choisi par le noyau. Le nombre 119 est
le temps restant de l'entrée en secondes, et `[ASSURED]` signifie que du trafic a été vu
dans les deux sens. Une capture `tcpdump -nn -i eth0` lancée dans `sb-inet` pendant ces
requêtes montre bien deux SYN venant de `203.0.113.1.40000` et `203.0.113.1.10761`.

## Idée reçue

« Le NAT protège mon réseau. » Le NAT jette un paquet entrant non sollicité seulement parce
qu'il ne sait pas à qui le traduire, pas parce qu'une politique l'interdit. Une règle DNAT
ajoutée par erreur, ou un attaquant placé sur le lien extérieur qui route directement vers
10.0.0.0/8, contourne ce faux filtre. La protection vient d'un pare-feu avec état et d'une
politique de refus par défaut, voir [[nat-stateful]].

## Relances probables

- **SNAT ou masquerade, lequel choisis-tu ?** Le SNAT écrit une adresse fixe et coûte un peu
  moins, puisque le noyau ne relit pas l'adresse de l'interface. Le masquerade suit
  l'adresse de l'interface et convient quand elle change, par exemple avec DHCP.
- **Comment publies-tu un service interne ?** Par une règle DNAT sur l'adresse publique,
  plus la règle de filtrage et la route retour qui vont avec, voir [[nat-dnat-port]].
- **Que se passe-t-il quand la passerelle redémarre ?** La table conntrack est en mémoire :
  elle est perdue, et les connexions traduites en cours cassent. Les passerelles redondantes
  synchronisent leur table pour cette raison.
- **Combien de flux une adresse publique peut-elle porter ?** De l'ordre de 64 000 par
  destination et par protocole, puisque c'est le port qui distingue les flux, voir
  [[nat-ports-epuises]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1918.html#section-3 — RFC 1918, section 3 : les trois blocs d'adresses privées, dont 10.0.0.0/8, que les routeurs d'Internet ne transportent pas.
- #link https://www.rfc-editor.org/rfc/rfc3022.html#section-2.2 — RFC 3022, section 2.2 : la traduction d'adresse et de port (NAPT), qui fait partager une adresse publique à plusieurs hôtes en traduisant les ports.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft, « NAT statements » : le masquerade est un SNAT qui prend l'adresse de l'interface de sortie, et seul le premier paquet d'une connexion traverse une chaîne de type nat.
- #link https://conntrack-tools.netfilter.org/manual.html#conntrack — Manuel des conntrack-tools, section « Using conntrack » : lister (`-L`) et vider (`-F`) la table de suivi des connexions.
