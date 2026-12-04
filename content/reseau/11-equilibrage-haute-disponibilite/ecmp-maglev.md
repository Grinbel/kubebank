---
id: lb-ecmp-maglev
titre: "Comment un fournisseur de nuage répartit-il la charge à très grande échelle, avec ECMP et un hachage cohérent ?"
niveau: 4
tags: [ecmp, hachage, maglev, routage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais passer d'un répartiteur unique à une flotte de répartiteurs
sans point unique de panne. Il attend ECMP pour étaler le trafic, le hachage par flux pour
qu'une connexion TCP reste sur la même machine, et la conséquence d'un retrait sur les
autres flux. Une réponse qui s'arrête à « on met plusieurs répartiteurs derrière un DNS »
ne tient pas la relance sur les connexions coupées.

## Réponse en 30 secondes

Les routeurs du bord annoncent la même adresse de service vers plusieurs répartiteurs à
coût égal, c'est ECMP, le routage multichemin à coût égal. Chaque routeur hache les champs
d'un flux, adresses, protocole et ports, pour qu'un même flux suive toujours le même
chemin, sans aucun état partagé. Le hachage classique, dit hash-threshold, découpe
l'espace des hachages en tranches : quand un chemin disparaît, les tranches se recalculent
et des flux qui passaient par des chemins sains changent aussi de machine, ce qui casse
leurs connexions. D'où les groupes résilients du noyau, ou le hachage de Maglev côté
répartiteur, qui ne déplacent que les flux du chemin perdu.

## Comprendre

Le laboratoire en montre l'effet sur une seule machine. Le client `ch11-c` a une route
vers 198.51.100.0/24 avec trois prochains sauts à coût égal, .11, .12 et .3. On lui
demande, pour seize ports source différents, quel saut le noyau choisirait. Avec la
politique de hachage par défaut, tous les flux vers une même adresse prennent le même
chemin, parce que seules les adresses entrent dans le calcul. Avec
`fib_multipath_hash_policy=1`, les ports entrent dans le calcul et les seize flux se
répartissent sur les trois sauts.

```diagram
type: blocks
caption: Retirer le saut .11 d'une route multichemin classique déplace aussi des flux qui passaient par .12 ; un groupe résilient ne déplace que ceux de .11.
nodes:
  - {id: f, label: "16 flux TCP", sub: "ports source 40001 à 40016", at: [1, 2], style: ext}
  - {id: ht, label: "hash-threshold", sub: "tranches recalculées", at: [2, 1]}
  - {id: rs, label: "groupe résilient", sub: "64 seaux attribués aux sauts", at: [2, 3], style: accent}
  - {id: rht, label: "3 flux de .12 déplacés", sub: "connexions cassées", at: [3, 1]}
  - {id: rrs, label: "0 flux sain déplacé", sub: "seuls les flux de .11 bougent", at: [3, 3]}
edges:
  - f -> ht
  - f -> rs
  - ht -> rht: "retrait de .11"
  - rs => rrs: "retrait de .11"
```

On retire ensuite le saut .11. Avec la route multichemin classique, les flux de .11 partent
ailleurs, ce qui est inévitable, mais trois flux qui passaient par .12 basculent aussi
vers .3. C'est l'algorithme hash-threshold, décrit par la RFC 2992 : chaque saut reçoit
une tranche contiguë de l'espace des hachages, et quand un saut disparaît, les tranches
des survivants s'élargissent et se décalent. Pour un routeur qui envoie vers des
répartiteurs avec état, chaque flux déplacé arrive sur une machine qui ne connaît pas sa
connexion TCP et la rejette.

Le noyau Linux propose des groupes de prochains sauts résilients.
L'espace des hachages y est découpé en seaux, 64 ici, attribués aux sauts. Quand un saut
disparaît, seuls ses seaux sont réattribués, et les autres ne bougent pas. Dans le
laboratoire, le même retrait de .11 ne déplace que les trois flux qui passaient par lui ;
les treize autres gardent leur chemin. La sortie de `ip nexthop show` confirme le groupe
réduit à 2/3, avec ses 64 seaux.

Les grands répartiteurs logiciels appliquent la même idée un étage plus loin. Maglev, décrit
par Google dans un article auquel renvoie la documentation de Cilium, est une table de
correspondance remplie de sorte que chaque répartiteur de la
flotte choisisse le même serveur pour un même flux, sans se concerter, et que le retrait
d'un serveur ne touche presque que ses propres flux. Cilium en implémente une variante
pour les Services Kubernetes et annonce au plus 1 % de réaffectations parasites quand un
serveur disparaît. Ensemble, ECMP sans état au bord et hachage cohérent dans les
répartiteurs donnent une flotte où chaque machine est remplaçable. La même famille
d'algorithmes existe dans HAProxy, voir [[lb-algorithmes]].

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. Les prochains sauts n'ont pas besoin d'exister : `ip route get` demande au
noyau sa décision sans rien envoyer. Écris un petit script qui affiche le dernier octet du
saut choisi pour seize ports source, puis crée la route multichemin.

```bash
cat > /tmp/ch11-ecmp.sh <<'EOF'
#!/bin/bash
# Pour 16 ports source, le dernier octet du prochain saut choisi.
for sp in $(seq 40001 40016); do
  ip route get 198.51.100.7 ipproto tcp sport $sp dport 443 | awk '{printf "%s ", substr($3, 9)}'
done
echo
EOF
sudo ip netns exec ch11-c sysctl net.ipv4.fib_multipath_hash_policy
sudo ip netns exec ch11-c sysctl -w net.ipv4.fib_multipath_hash_policy=1
sudo ip -n ch11-c route add 198.51.100.0/24 nexthop via 10.11.0.11 nexthop via 10.11.0.12 nexthop via 10.11.0.3
sudo ip netns exec ch11-c bash /tmp/ch11-ecmp.sh
```

- `ip route get 198.51.100.7 ipproto tcp sport $sp dport 443` : la route que prendrait un
  segment TCP de ce port source vers le port 443, sans rien envoyer.
- `awk '{printf "%s ", substr($3, 9)}'` : garde le troisième champ, l'adresse du saut, à
  partir de son neuvième caractère, donc le dernier octet.
- `sysctl net.ipv4.fib_multipath_hash_policy` : lit la politique de hachage du netns.
- `sysctl -w …=1` : la passe à 1, qui inclut les ports dans le hachage.
- `ip -n ch11-c` : exécute la commande `ip` dans le netns `ch11-c`.
- `nexthop via … nexthop via …` : une route multichemin, un saut par mot-clé `nexthop`.

```console
net.ipv4.fib_multipath_hash_policy = 0
net.ipv4.fib_multipath_hash_policy = 1
11  12  11  12  12  3  12  3  3  11  11  11  3  3  12  12  
```

Note les positions de `12`. Prédis lesquelles changeront quand on retire .11 de la route.

```bash
sudo ip -n ch11-c route replace 198.51.100.0/24 nexthop via 10.11.0.12 nexthop via 10.11.0.3
sudo ip netns exec ch11-c bash /tmp/ch11-ecmp.sh
```

- `route replace` : remplace la route existante par celle-ci, sans le saut .11.

```console
12  12  12  12  12  3  3  3  3  12  12  12  3  3  3  3  
```

Les positions 7, 15 et 16 passaient par .12 et partent maintenant vers .3. Refais
l'expérience avec un groupe résilient.

```bash
sudo ip -n ch11-c route del 198.51.100.0/24
sudo ip -n ch11-c nexthop add id 1 via 10.11.0.11 dev eth0
sudo ip -n ch11-c nexthop add id 2 via 10.11.0.12 dev eth0
sudo ip -n ch11-c nexthop add id 3 via 10.11.0.3 dev eth0
sudo ip -n ch11-c nexthop add id 10 group 1/2/3 type resilient buckets 64
sudo ip -n ch11-c route add 198.51.100.0/24 nhid 10
sudo ip netns exec ch11-c bash /tmp/ch11-ecmp.sh
```

- `nexthop add id 1 via 10.11.0.11 dev eth0` : déclare un prochain saut comme un objet
  numéroté.
- `group 1/2/3` : un groupe qui contient les sauts 1, 2 et 3.
- `type resilient buckets 64` : groupe résilient, l'espace des hachages découpé en 64 seaux.
- `route add … nhid 10` : la route utilise le groupe numéro 10.

```console
11  12  11  12  12  12  3  3  12  3  11  3  3  3  3  3  
```

```bash
sudo ip -n ch11-c nexthop del id 1
sudo ip netns exec ch11-c bash /tmp/ch11-ecmp.sh
sudo ip -n ch11-c nexthop show id 10
```

- `nexthop del id 1` : supprime le saut .11, qui disparaît du groupe.
- `nexthop show id 10` : affiche le groupe et ses paramètres.

```console
3  12  3  12  12  12  3  3  12  3  3  3  3  3  3  3  
id 10 group 2/3 type resilient buckets 64 idle_timer 120 unbalanced_timer 0 unbalanced_time 0
```

Seules les positions 1, 3 et 11, celles de .11, ont changé. La répartition initiale
diffère de celle de la route classique parce que les deux mécanismes ne découpent pas
l'espace des hachages de la même façon. La dernière commande de [[lb-l4-l7]] démonte le
décor.

## Idée reçue

« ECMP équilibre les paquets entre les chemins. » ECMP équilibre des flux, pas des
paquets ni des octets. Un seul gros transfert reste sur un seul chemin quelle que soit sa
taille, et la politique de hachage par défaut de Linux, limitée aux adresses, met même
tous les flux entre deux machines sur le même chemin.

## Relances probables

- **Pourquoi ne pas répartir paquet par paquet ?** Parce que les paquets d'un même flux
  arriveraient dans le désordre par des chemins de latences différentes, ce que TCP
  interprète comme des pertes, et parce qu'un répartiteur avec état doit voir toute la
  connexion.
- **Quel champ ajouter au hachage pour du trafic encapsulé ?** La politique 2 de Linux
  hache les adresses de l'en-tête interne quand il y en a un, sans quoi tout un tunnel
  suit un seul chemin.
- **Comment une adresse annoncée en ECMP survit-elle à la perte d'un site entier ?** Par
  l'anycast, la même adresse annoncée depuis plusieurs sites, voir [[lb-anycast]].

## Ce qui distingue une réponse senior

Un senior relie l'algorithme au coût d'un retrait : avec hash-threshold et N chemins,
retirer un chemin peut déplacer des flux sains en plus du Nième qui disparaît, et chaque
flux déplacé devient une connexion cassée vers un répartiteur avec état. Il cite la parade
à chaque étage : groupes résilients dans le noyau, hachage cohérent façon Maglev dans les
répartiteurs, ou répartiteurs sans état qui retrouvent le serveur par le hachage. Il sait
aussi qu'un déploiement retire volontairement des chemins, et qu'un retrait par vagues
lentes limite les dégâts.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2992.html — RFC 2992 : l'algorithme hash-threshold, des régions contiguës de l'espace des hachages par prochain saut, et la perturbation causée par un changement de l'ensemble des sauts.
- #link https://docs.kernel.org/networking/nexthop-group-resilient.html — Documentation du noyau, Resilient Next-hop Groups : seuls les seaux du saut retiré sont réattribués, contrairement au hash-threshold.
- #link https://docs.kernel.org/networking/ip-sysctl.html — Documentation du noyau, ip-sysctl, `fib_multipath_hash_policy` : 0 couche 3 par défaut, 1 couche 4, 2 couche 3 interne si présente.
- #link https://man7.org/linux/man-pages/man8/ip-nexthop.8.html — Page de manuel ip-nexthop(8) : objets prochain saut, groupes, `type resilient` et `buckets`.
- #link https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/#maglev-consistent-hashing — Cilium, Maglev Consistent Hashing : choix cohérent du serveur sans synchronisation entre nœuds, au plus 1 % de réaffectations pour les serveurs non concernés.
