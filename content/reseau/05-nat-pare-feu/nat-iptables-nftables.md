---
id: nat-iptables-nftables
titre: "iptables, iptables-nft, nftables : qui fait quoi aujourd'hui ?"
niveau: 3
tags: [iptables, nftables, netfilter, migration]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui tourne réellement sur une machine récente quand on tape
`iptables`. Il attend la distinction entre la commande et le moteur noyau, et le piège des
deux moteurs qui cohabitent. La réponse qui inquiète oppose iptables et nftables comme deux
pare-feu différents.

## Réponse en 30 secondes

Les trois écrivent dans netfilter, le cadre de filtrage du noyau, et s'accrochent aux mêmes
cinq crochets. La différence est le moteur de règles. L'ancien `iptables`, appelé
aujourd'hui iptables-legacy, écrit dans les tables x_tables. `nft` écrit dans nf_tables,
le moteur actuel, avec une syntaxe unique pour IPv4, IPv6 et ARP, des ensembles et des
modifications atomiques. Entre les deux, iptables-nft garde la syntaxe d'iptables mais écrit
dans nf_tables : c'est la commande `iptables` de la plupart des distributions récentes, et
`iptables -V` affiche alors `(nf_tables)`. Le vrai piège est la cohabitation : des règles
legacy et des règles nf_tables s'appliquent toutes, mais aucun outil ne les montre toutes à
la fois.

## Comprendre

Sur la machine du laboratoire, la commande `iptables -V` répond
`iptables v1.8.10 (nf_tables)`. La mention entre parenthèses dit tout : cette commande
`iptables` est en réalité iptables-nft. Elle comprend la syntaxe historique, `-A INPUT -p
tcp --dport 22 -j ACCEPT`, mais elle la traduit en règles nf_tables. Une règle ajoutée avec
elle apparaît donc dans `nft list ruleset`, dans une table `ip filter` et une chaîne
`INPUT` créées pour imiter l'ancienne structure.

```diagram
type: blocks
caption: Trois commandes, deux moteurs dans le noyau, les mêmes crochets netfilter. iptables-nft et nft partagent nf_tables ; iptables-legacy écrit à côté, dans x_tables.
nodes:
  - {id: legacy, label: iptables-legacy, sub: "syntaxe iptables", at: [1, 1], style: muted}
  - {id: ipnft, label: iptables-nft, sub: "syntaxe iptables", at: [2, 1]}
  - {id: nft, label: nft, sub: "syntaxe nftables", at: [3, 1]}
  - {id: xt, label: x_tables, sub: "moteur historique", at: [1, 2], style: store}
  - {id: nft_k, label: nf_tables, sub: "moteur actuel", at: [2, 2], w: 2, style: accent}
  - {id: hooks, label: crochets netfilter, sub: "prerouting … postrouting", at: [1, 3], w: 3}
groups:
  - {label: "noyau", from: [1, 2], to: [3, 3]}
edges:
  - legacy -> xt
  - ipnft -> nft_k
  - nft -> nft_k
  - xt -> hooks
  - nft_k -> hooks
```

nftables n'est pas une simple nouvelle syntaxe. Une seule commande gère toutes les familles
d'adresses, et la famille `inet` couvre IPv4 et IPv6 dans une même table, là où il fallait
`iptables` et `ip6tables`. Les ensembles et les dictionnaires remplacent des centaines de
règles linéaires par une recherche en une étape. Le noyau applique les changements par
transaction : iptables-nft ajoute une règle sans relire puis recharger toute la table,
contrairement à iptables-legacy.

La cohabitation pose le vrai problème. Le noyau accepte en même temps des tables x_tables et
des tables nf_tables, et un paquet traverse les deux. Si un vieux script charge des règles
avec iptables-legacy pendant que le reste du système utilise nft, `nft list ruleset` ne
montre pas les règles legacy. La commande `iptables` récente se contente d'un avertissement :
« iptables-legacy tables present ». Un paquet jeté par une règle invisible est la pire panne
à diagnostiquer.

La migration se fait par traduction. `iptables-translate` convertit une règle iptables en
commande nft, et `iptables-restore-translate` fait de même pour un fichier entier. Le
résultat se relit avant usage : il reproduit la logique de la règle, pas une conception
nftables idiomatique avec ensembles et famille `inet`.

Dans un cluster Kubernetes, ce choix a un effet direct. kube-proxy écrit ses règles avec
une variante donnée ; si elle diffère de celle qu'utilise l'administrateur, chacun applique
des règles que l'autre ne voit pas dans ses listes.

## Vérifie-le toi-même

Travaille dans un netns neuf, vide de toute règle, que tu supprimeras à la fin.

```bash
sudo ip netns add essai
sudo ip netns exec essai iptables -V
sudo ip netns exec essai iptables -A INPUT -p tcp --dport 22 -j ACCEPT
sudo ip netns exec essai nft list ruleset
```

- `ip netns add essai` : crée un netns nommé `essai`.
- `iptables -V` : affiche la version et le moteur utilisé.
- `-A INPUT` : ajoute une règle à la fin de la chaîne `INPUT`.
- `-p tcp --dport 22` : protocole TCP, port de destination 22.
- `-j ACCEPT` : le verdict, accepter.
- `nft list ruleset` : tout ce que contient nf_tables dans ce netns.

```console
iptables v1.8.10 (nf_tables)
table ip filter {
	chain INPUT {
		type filter hook input priority filter; policy accept;
		tcp dport 22 counter packets 0 bytes 0 accept
	}
}
```

La règle ajoutée par `iptables` est lisible par `nft`, avec un compteur ajouté d'office. Ajoute
maintenant une règle par le moteur historique et prédis ce que verra `nft`.

```bash
sudo ip netns exec essai iptables-legacy -A INPUT -p tcp --dport 23 -j DROP
sudo ip netns exec essai nft list ruleset | grep -c dport
sudo ip netns exec essai iptables -L INPUT -n
sudo ip netns exec essai iptables-legacy -L INPUT -n
```

- `iptables-legacy` : la commande qui écrit dans x_tables.
- `grep -c dport` : compte les lignes qui mentionnent un port.
- `-L INPUT` : liste la chaîne `INPUT`.
- `-n` : affiche les adresses en chiffres, sans résolution de noms.

```console
1
# Warning: iptables-legacy tables present, use iptables-legacy to see them
Chain INPUT (policy ACCEPT)
target     prot opt source               destination         
ACCEPT     6    --  0.0.0.0/0            0.0.0.0/0            tcp dpt:22

Chain INPUT (policy ACCEPT)
target     prot opt source               destination         
DROP       6    --  0.0.0.0/0            0.0.0.0/0            tcp dpt:23
```

`nft` ne voit qu'une règle sur deux. La commande `iptables` prévient seulement, et c'est
`iptables-legacy` qui révèle le `DROP` du port 23, pourtant bien actif. Traduis enfin deux
règles typiques en syntaxe nft ; la traduction ne touche pas au noyau.

```bash
iptables-translate -A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables-translate -t nat -A PREROUTING -d 203.0.113.1 -p tcp --dport 80 -j DNAT --to-destination 10.2.0.10
sudo ip netns del essai
```

- `-m conntrack --ctstate ESTABLISHED,RELATED` : le module de suivi de connexion, états établi et lié.
- `-t nat` : la table de NAT.
- `-d 203.0.113.1` : l'adresse de destination.
- `-j DNAT --to-destination 10.2.0.10` : réécrit la destination.
- `ip netns del essai` : supprime le netns et ses règles.

```console
nft 'add rule ip filter FORWARD ct state related,established counter accept'
nft 'add rule ip nat PREROUTING ip daddr 203.0.113.1 tcp dport 80 counter dnat to 10.2.0.10'
```

## Idée reçue

« J'ai vidé iptables, il n'y a plus de règles. » Sur une machine récente, `iptables -F` vide
les règles iptables-nft de la table `filter`, rien d'autre. Les tables écrites directement
avec `nft` sous un autre nom, comme la table `inet filtre` de ce chapitre, et les règles
legacy restent en place. Le seul état
fiable s'obtient avec `nft list ruleset` et `iptables-legacy-save`, lus ensemble.

## Relances probables

- **Comment savoir quel moteur utilise une machine ?** `iptables -V` affiche `(nf_tables)`
  ou `(legacy)`. Une sortie `nft list ruleset` non vide montre qu'au moins un outil écrit en
  nf_tables.
- **Deux chaînes sur le même crochet, l'une de iptables-nft, l'autre de nft : laquelle
  gagne ?** Les deux s'appliquent dans l'ordre de leur priorité. Un `accept` dans la
  première n'empêche pas un `drop` dans la seconde, voir [[nat-ordre-regles]].
- **Que fait kube-proxy de tout ça ?** Il programme le DNAT des Services, avec iptables ou
  nftables selon son mode, voir [[svc-kube-proxy]].

## Sources

- #link https://man7.org/linux/man-pages/man8/xtables-nft.8.html#DIFFERENCES_TO_LEGACY_IPTABLES — xtables-nft(8) : iptables-nft utilise l'API nf_tables, `iptables -V` affiche `(nf_tables)`, et un ajout de règle est atomique et ne recharge pas toute la table.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : les familles d'adresses, dont `inet` pour IPv4 et IPv6, les ensembles, et la commande `list ruleset`.
- #link https://man7.org/linux/man-pages/man8/iptables-extensions.8.html — iptables-extensions(8) : le module `conntrack` et l'option `--ctstate` utilisés dans la règle traduite.
