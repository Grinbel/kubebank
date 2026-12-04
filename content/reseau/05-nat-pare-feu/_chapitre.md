---
titre: "NAT et pare-feu (netfilter, nftables, groupes de sécurité)"
resume: >-
  Comment un routeur Linux traduit des adresses et filtre des paquets, de la table de suivi
  des connexions jusqu'aux groupes de sécurité du cloud.
objectifs:
  - expliquer le SNAT, le masquerade, le DNAT et la traduction de ports à partir d'une table conntrack réelle ;
  - placer chaque crochet netfilter sur le trajet d'un paquet local ou transité, et y ranger le NAT et le filtrage ;
  - écrire un jeu de règles nftables avec état, dans le bon ordre, et le prouver par des tests positifs et négatifs ;
  - diagnostiquer un NAT en épingle, une table conntrack pleine ou des ports source épuisés ;
  - comparer le pare-feu Linux aux groupes de sécurité et aux ACL réseau d'un VPC.
---

Le NAT et le pare-feu reviennent dans presque tous les entretiens d'ingénieur cloud, parce
qu'ils expliquent la moitié des pannes « réseau » de production. Une application qui
n'atteint pas sa base, un service publié qui répond depuis Internet mais pas depuis le
bureau, une passerelle NAT qui refuse de nouvelles connexions : chaque fois, la cause est
une règle, une entrée de suivi ou une traduction d'adresse. Le jury écoute si tu sais dire
où le paquet a été modifié ou jeté, et comment tu le prouves.

Trois idées structurent le chapitre. La première est que tout passe par netfilter, le
cadre de filtrage du noyau Linux : iptables et nftables ne sont que deux façons d'y écrire
des règles, accrochées à cinq points fixes du trajet d'un paquet. La deuxième est le suivi
de connexion, conntrack : le noyau mémorise chaque flux, ce qui rend le pare-feu « avec
état » et permet au NAT de traduire les réponses sans règle supplémentaire. La troisième
est que le cloud reprend ces mêmes notions sous d'autres noms : un groupe de sécurité est
un pare-feu avec état posé sur une interface, une ACL réseau un filtre sans état posé sur
un sous-réseau.

Toutes les expériences se font dans le laboratoire réseau. La passerelle `sb-gw` fait déjà
du masquerade vers « Internet », les routeurs `sb-r1` et `sb-r2` reçoivent tes règles de
filtrage, et le serveur web `sb-b1` sert de service à publier. Tu peux tout casser : un
nouveau `up.sh` remet le labo à zéro.
