---
id: nat-ordre-regles
titre: "Pourquoi l'ordre des règles compte-t-il, et que fait la politique par défaut ?"
niveau: 2
tags: [pare-feu, nftables, ordre, politique]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais lire une chaîne de règles comme le noyau la lit : de haut en bas,
et la première décision terminale l'emporte. Il attend aussi la politique par défaut et le
réflexe de lire les compteurs. La réponse qui inquiète suppose que la règle « la plus
précise » gagne, comme une route.

## Réponse en 30 secondes

Le noyau évalue les règles d'une chaîne dans l'ordre, de la première à la dernière. Dès
qu'une règle correspond et rend un verdict terminal, accept ou drop, l'évaluation de la
chaîne s'arrête. Une règle large placée avant une règle précise rend donc la seconde
inutile : elle ne voit jamais un paquet, et son compteur reste à zéro. La politique par
défaut est le verdict appliqué au paquet qu'aucune règle n'a tranché. Avec une politique
drop, on écrit des exceptions qui acceptent, de la plus spécifique à la plus générale, et
tout le reste est refusé. Pour vérifier un jeu de règles, je lis les compteurs de chaque
règle après un test.

## Comprendre

Le routeur `sb-r1` sert le réseau 10.1.0.0/24. On veut que tout ce réseau puisse sortir,
sauf `sb-a2` (10.1.0.11), qu'on veut isoler. Un administrateur pressé écrit les règles dans
l'ordre où il y pense : d'abord « le réseau 10.1.0.0/24 est accepté », puis « 10.1.0.11
est jeté ». Pour lui, la seconde règle est une exception de la première. Pour le noyau,
c'est une règle qui ne sera jamais atteinte, parce que 10.1.0.11 appartient à 10.1.0.0/24
et que la première règle a déjà accepté le paquet.

Cette logique s'appelle la première correspondance. Elle diffère du routage, où la route
au préfixe le plus long gagne quelle que soit sa position dans la table. Dans netfilter,
seule la position compte. Les verdicts `accept` et `drop` sont terminaux pour la chaîne ;
`counter` ou `log`, au contraire, n'arrêtent rien et le paquet continue vers la règle
suivante. Les instructions de NAT comme `dnat` ou `masquerade` se comportent aussi comme
un `accept`.

Le compteur est l'outil de preuve. Une règle dont le compteur reste à zéro pendant que le
trafic qu'elle vise passe est une règle masquée par une autre plus haut. Il suffit d'un
test et d'un `nft -a list chain` pour le voir, sans capture réseau.

La politique par défaut s'applique en fin de chaîne de base, quand aucune règle n'a rendu
de verdict. Elle vaut `accept` si on ne précise rien, ce qui transforme un oubli en
ouverture. Une politique `drop` fait l'inverse : un oubli devient un refus, visible tout de
suite par celui qui teste. C'est le choix de toute conception sérieuse, à une condition :
accepter d'abord les flux établis, sinon les réponses sont jetées aussi.

Une politique `drop` posée à distance sur la chaîne `input` d'une machine, avant la règle
qui accepte SSH, coupe ta propre session au moment même où tu tapes la commande. On écrit
donc d'abord les règles d'acceptation, la session SSH comprise, et la politique en dernier.

## Vérifie-le toi-même

Ce test suppose le serveur web de `sb-b1` lancé, comme dans [[nat-stateful]]. Pose dans
`sb-r1` la chaîne et les trois règles dans l'ordre fautif.

```bash
sudo ip netns exec sb-r1 nft add table inet filtre
sudo ip netns exec sb-r1 nft add chain inet filtre forward '{ type filter hook forward priority filter; policy drop; }'
sudo ip netns exec sb-r1 nft add rule inet filtre forward ct state established,related accept
sudo ip netns exec sb-r1 nft add rule inet filtre forward ip saddr 10.1.0.0/24 counter accept
sudo ip netns exec sb-r1 nft add rule inet filtre forward ip saddr 10.1.0.11 counter drop
```

- `add table inet filtre` : une table `filtre` pour IPv4 et IPv6.
- `type filter hook forward priority filter` : chaîne de filtrage des paquets transités, priorité standard 0.
- `policy drop` : jette ce qu'aucune règle n'accepte.
- `ct state established,related accept` : accepte les réponses des flux déjà suivis.
- `ip saddr 10.1.0.0/24` : source dans le réseau A.
- `counter` : compte les correspondances.
- `accept`, `drop` : les deux verdicts terminaux.

Depuis `sb-a2`, prédis si la requête passe, puis lis les compteurs.

```bash
sudo ip netns exec sb-a2 curl -s -m 3 http://10.2.0.10/
sudo ip netns exec sb-r1 nft -a list chain inet filtre forward
```

- `curl -s -m 3` : sans barre de progression, abandon après trois secondes.
- `nft -a` : affiche le numéro de chaque règle, son handle, en commentaire.

```console
page de b1
table inet filtre {
	chain forward { # handle 1
		type filter hook forward priority filter; policy drop;
		ct state established,related accept # handle 2
		ip saddr 10.1.0.0/24 counter packets 1 bytes 60 accept # handle 3
		ip saddr 10.1.0.11 counter packets 0 bytes 0 drop # handle 4
	}
}
```

La requête est passée. Le SYN de `sb-a2` a été accepté par la règle 3, et la règle 4 n'a
rien vu. Supprime-la et réinsère-la avant la règle 3.

```bash
sudo ip netns exec sb-r1 nft delete rule inet filtre forward handle 4
sudo ip netns exec sb-r1 nft insert rule inet filtre forward handle 3 ip saddr 10.1.0.11 counter drop
```

- `delete rule … handle 4` : supprime la règle de handle 4.
- `insert rule … handle 3` : insère la nouvelle règle juste avant la règle de handle 3.

```bash
sudo ip netns exec sb-a2 curl -sS -m 3 http://10.2.0.10/
sudo ip netns exec sb-a1 curl -s -m 3 http://10.2.0.10/
sudo ip netns exec sb-r1 nft -a list chain inet filtre forward
```

- `-sS` : garde l'affichage des erreurs.

```console
curl: (28) Connection timed out after 3002 milliseconds
page de b1
table inet filtre {
	chain forward { # handle 1
		type filter hook forward priority filter; policy drop;
		ct state established,related accept # handle 2
		ip saddr 10.1.0.11 counter packets 3 bytes 180 drop # handle 5
		ip saddr 10.1.0.0/24 counter packets 2 bytes 120 accept # handle 3
	}
}
```

La nouvelle règle porte le handle 5, un numéro neuf, mais elle est bien placée avant la
règle 3. Elle a jeté le SYN de `sb-a2` et ses deux retransmissions ; `sb-a1` passe
toujours. Nettoie avec `sudo ip netns exec sb-r1 nft delete table inet filtre`.

## Idée reçue

« La règle la plus spécifique l'emporte. » C'est vrai pour une table de routage, pas pour
un pare-feu Linux. netfilter ne compare pas les règles entre elles : il les parcourt dans
l'ordre et s'arrête à la première qui tranche. Les ACL réseau d'AWS suivent la même logique
avec leurs numéros de règle, évalués du plus petit au plus grand.

## Relances probables

- **Une règle `log` arrête-t-elle l'évaluation ?** Non, `log` et `counter` ne rendent pas de
  verdict, le paquet continue. On place donc un `log` juste avant le `drop` qu'on veut
  observer.
- **Que se passe-t-il entre deux chaînes accrochées au même crochet ?** Chacune est évaluée
  dans l'ordre de sa priorité, la plus petite d'abord. C'est ce qui arrive quand iptables-nft
  et nftables cohabitent, voir [[nat-iptables-nftables]].
- **Une règle `drop` dans une chaîne peut-elle être rattrapée plus loin ?** Non. Un `drop`
  arrête toute l'évaluation, alors qu'un `accept` laisse encore une autre chaîne de base du
  même crochet, ou d'un crochet suivant, jeter le paquet.

## Sources

- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : `insert` avec un handle place la règle avant celle-ci, la politique d'une chaîne de base vaut `accept` par défaut, `dnat`, `snat`, `masquerade` émettent un verdict accept, un `accept` laisse les chaînes de base suivantes juger le paquet et un `drop` est définitif.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nacl-rules.html — Amazon VPC, « Network ACL rules » : les règles sont évaluées du plus petit numéro au plus grand, et la première qui correspond s'applique.
