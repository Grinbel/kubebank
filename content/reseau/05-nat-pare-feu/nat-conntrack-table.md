---
id: nat-conntrack-table
titre: "Que contient la table conntrack, et que se passe-t-il quand elle est pleine ?"
niveau: 3
tags: [conntrack, nat, sysctl, capacite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà lu une entrée conntrack et si tu connais la panne de
capacité qui va avec. Il attend les deux tuples, les délais d'expiration, la limite
`nf_conntrack_max` et le message du noyau quand elle est atteinte. La réponse qui inquiète
ignore que chaque flux qui traverse un NAT ou un pare-feu avec état coûte une entrée.

## Réponse en 30 secondes

La table conntrack garde une entrée par flux suivi : le protocole, l'état, le temps restant
avant expiration, le tuple aller vu par le noyau et le tuple retour attendu. L'écart entre
les deux tuples est la traduction NAT. Chaque entrée vit selon un délai propre au protocole
et à l'état : cinq jours pour une connexion TCP établie, 30 secondes pour un flux UDP vu
dans un seul sens. Quand le nombre d'entrées atteint `nf_conntrack_max`, le noyau tente
d'évincer un flux qui n'a pas encore vu de trafic dans les deux sens ; s'il n'en trouve pas,
il jette le nouveau paquet et écrit « nf_conntrack: table full, dropping packet ». Les
nouvelles connexions échouent alors au hasard, pendant que les anciennes continuent.

## Comprendre

Sur la passerelle `sb-gw`, après un `curl` et un `ping` de `sb-a1` vers `sb-inet`, la table
contient deux entrées. Celle du flux TCP se lit de gauche à droite. `tcp 6` donne le
protocole et son numéro. `119` est le nombre de secondes avant que l'entrée disparaisse.
`TIME_WAIT` est l'état TCP vu par conntrack. Viennent ensuite le tuple aller, tel que le
client l'a envoyé, puis le tuple retour, tel que le serveur doit répondre. `[ASSURED]`
signale qu'on a vu du trafic dans les deux sens, et `use=1` compte les références internes.

```diagram
type: blocks
caption: Un premier paquet crée une entrée ; table pleine, le noyau évince un flux non ASSURED ou, à défaut, jette le paquet.
nodes:
  - {id: pkt, label: premier paquet, sub: "flux inconnu", at: [1, 1], style: ext}
  - {id: full, label: "compte > max ?", sub: "nf_conntrack_max", at: [2, 1], style: accent}
  - {id: ins, label: nouvelle entrée, sub: "tuples aller et retour", at: [3, 1], style: store}
  - {id: early, label: early_drop, sub: "évince un non ASSURED", at: [2, 2]}
  - {id: drop, label: paquet jeté, sub: "table full, dropping packet", at: [3, 2], style: muted}
edges:
  - pkt -> full
  - full -> ins: non
  - full -> early: oui
  - early -> drop: rien à évincer
```

Chaque entrée a un délai, remis à zéro par chaque paquet du flux. Les valeurs par défaut se
lisent dans `/proc/sys/net/netfilter/`. Une connexion TCP établie reste 432 000 secondes,
soit cinq jours, ce qui permet à une longue session inactive de survivre. Un flux UDP vu
dans un seul sens expire en 30 secondes, et en 120 secondes dès qu'il est vu dans les deux
sens. Un état TIME_WAIT dure 120 secondes, d'où le `119` de l'entrée relevée.

La taille est bornée par `nf_conntrack_max`. Par défaut, elle vaut le nombre de cases de la
table de hachage, `nf_conntrack_buckets`, calculé d'après la mémoire de la machine et
plafonné à 262 144 ; la machine du labo atteint ce plafond. Quand le compte dépasse la
limite, le noyau cherche dans la même zone de la table un flux sans `[ASSURED]`, l'évince et
fait de la place. Les flux marqués `[ASSURED]` ne sont jamais évincés par ce mécanisme. Si aucun candidat n'existe, le
nouveau paquet est jeté et le message, limité en fréquence, apparaît dans le journal du
noyau.

Le symptôme est trompeur. Les connexions établies continuent, donc la supervision des
sessions longues reste verte. Ce sont les nouvelles connexions qui échouent, au hasard, par
expiration. Les causes typiques sont un pic de trafic UDP comme le DNS, un balayage de
ports, ou une application qui ouvre une connexion par requête. La correction est
d'augmenter la limite, de réduire les délais trop longs ou d'exclure du suivi le trafic qui
n'en a pas besoin.

Dans un netns, `nf_conntrack_max` est en lecture seule : la limite est un réglage global de
l'hôte, alors que chaque netns compte ses propres entrées contre elle. Un conteneur ne peut
donc ni la relever ni s'en protéger seul.

## Vérifie-le toi-même

Crée deux flux à travers la passerelle, puis lis la table. Prédis le délai affiché pour le
flux ICMP.

```bash
sudo ip netns exec sb-gw conntrack -F
sudo ip netns exec sb-a1 curl -s -o /dev/null http://203.0.113.10/
sudo ip netns exec sb-a1 ping -c1 -q 203.0.113.10
sudo ip netns exec sb-gw conntrack -L
```

- `conntrack -F` : vide la table.
- `curl -s -o /dev/null` : fait la requête sans rien afficher ; le serveur de `sb-inet` est celui de [[nat-pourquoi]].
- `ping -c1 -q` : une requête, résumé seul.
- `conntrack -L` : liste toutes les entrées.

```console
conntrack v1.4.8 (conntrack-tools): connection tracking table has been emptied.
conntrack v1.4.8 (conntrack-tools): 2 flow entries have been shown.
icmp     1 29 src=10.1.0.10 dst=203.0.113.10 type=8 code=0 id=3526 src=203.0.113.10 dst=203.0.113.1 type=0 code=0 id=3526 mark=0 use=1
tcp      6 119 TIME_WAIT src=10.1.0.10 dst=203.0.113.10 sport=55486 dport=80 src=203.0.113.10 dst=203.0.113.1 sport=80 dport=55486 [ASSURED] mark=0 use=1
```

L'entrée ICMP garde la requête `type=8` à l'aller, la réponse `type=0` au retour, et
l'identifiant du ping tient lieu de port. Lis maintenant la limite, l'occupation et un délai.

```bash
sudo ip netns exec sb-gw sysctl net.netfilter.nf_conntrack_max net.netfilter.nf_conntrack_buckets net.netfilter.nf_conntrack_count net.netfilter.nf_conntrack_tcp_timeout_established
```

- `sysctl` suivi de noms : affiche la valeur de chaque réglage du noyau, vue depuis le netns.

```console
net.netfilter.nf_conntrack_max = 262144
net.netfilter.nf_conntrack_buckets = 262144
net.netfilter.nf_conntrack_count = 2
net.netfilter.nf_conntrack_tcp_timeout_established = 432000
```

Les deux premières valeurs dépendent de la mémoire de ta machine. Essaie de baisser la
limite depuis le netns.

```bash
sudo ip netns exec sb-gw sysctl -w net.netfilter.nf_conntrack_max=1000
```

- `-w` : écrit une nouvelle valeur.

```console
sysctl: setting key "net.netfilter.nf_conntrack_max": Operation not permitted
```

Le refus confirme que la limite appartient à l'hôte. Les statistiques par processeur
complètent le tableau : ce sont elles qu'on surveille.

```bash
sudo ip netns exec sb-gw conntrack -S
```

- `-S` : affiche les compteurs internes de conntrack, une ligne par processeur.

```console
cpu=0   	found=0 invalid=0 insert=0 insert_failed=0 drop=0 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
cpu=1   	found=0 invalid=0 insert=0 insert_failed=0 drop=0 early_drop=0 error=0 search_restart=0 clash_resolve=0 chaintoolong=0 
[…]
```

`drop` et `early_drop` qui montent signalent une table saturée ; `insert_failed` signale
une entrée impossible à créer, par exemple faute de port libre pour le NAT, comme dans
[[nat-ports-epuises]].

## Idée reçue

« Si la table est pleine, il suffit de mettre `nf_conntrack_max` au maximum. » Chaque entrée
occupe de la mémoire noyau, et une table plus grande que sa table de hachage allonge les
recherches. Relever la limite traite le symptôme ; il faut aussi comprendre qui crée autant
d'entrées et raccourcir les délais qui les gardent inutilement.

## Relances probables

- **Pourquoi le DNS remplit-il si vite la table ?** Chaque requête UDP crée une entrée qui
  vit 30 secondes au moins, même pour un échange d'un aller-retour. Le cas Kubernetes, avec
  ses requêtes perdues, est traité dans [[svc-dns-timeouts]].
- **Comment évites-tu le suivi pour un trafic donné ?** Par une règle `notrack` dans une
  chaîne de priorité `raw`, qui s'exécute avant conntrack. Ce trafic perd alors l'état et
  le NAT.
- **Une longue connexion inactive peut-elle disparaître ?** Oui, si un intermédiaire a un
  délai plus court que l'application. Une passerelle NAT d'AWS ferme une connexion inactive
  après 350 secondes, voir [[nat-ports-epuises]].

## Sources

- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack sysctl : `nf_conntrack_max` vaut par défaut `nf_conntrack_buckets`, lui-même calculé d'après la mémoire et compris entre 1024 et 262 144 ; délais par défaut 432 000 s en TCP établi, 120 s en TIME_WAIT, 30 s et 120 s en UDP.
- #link https://github.com/torvalds/linux/blob/v6.8/net/netfilter/nf_conntrack_core.c — Source du noyau 6.8, `__nf_conntrack_alloc` et `early_drop_list` : au-delà de `nf_conntrack_max`, éviction d'un flux non ASSURED, sinon message « nf_conntrack: table full, dropping packet » et paquet jeté.
- #link https://conntrack-tools.netfilter.org/manual.html#conntrack — Manuel des conntrack-tools, « Using conntrack » : lister la table et lire ses entrées.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : la priorité standard `raw` (-300) et l'instruction `notrack`.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html — Troubleshoot NAT gateways, « Internet connection drops after 350 seconds » et « Cannot initiate more connections » : une connexion inactive 350 secondes expire et reçoit un RST ; la limite de connexions simultanées bloque les nouvelles.
