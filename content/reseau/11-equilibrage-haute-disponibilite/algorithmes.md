---
id: lb-algorithmes
titre: "Tourniquet, moindres connexions, hachage cohérent : lequel choisis-tu, et pourquoi ?"
niveau: 2
tags: [repartiteur, haproxy, hachage, algorithme]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre un algorithme relié à un type de trafic : requêtes courtes, sessions
longues, cache à garder chaud. La réponse qui inquiète récite trois noms sans dire ce qui
se passe quand un serveur arrive ou disparaît, alors que c'est là que les algorithmes se
distinguent.

## Réponse en 30 secondes

Le tourniquet, ou round robin, donne chaque nouvelle requête au serveur suivant : c'est le
bon défaut pour des requêtes courtes et homogènes. Les moindres connexions envoient au
serveur qui en a le moins en cours, ce qui convient aux sessions longues comme une base de
données ou des WebSockets. Le hachage calcule le serveur à partir d'une clé, l'adresse
source ou l'URL, pour qu'un même client ou un même objet retombe toujours au même endroit.
S'il est cohérent, l'ajout ou le retrait d'un serveur ne déplace que les clés de ce
serveur. Un hachage simple par modulo, lui, redistribue presque tout, ce qui vide les
caches.

## Comprendre

Mets HAProxy devant deux serveurs `s1` et `s2`, avec un troisième, `s3`, déclaré mais
désactivé. Vingt clients, d'adresses 10.11.0.101 à 10.11.0.120, interrogent deux backends
qui hachent tous deux l'adresse source : l'un par modulo, `hash-type map-based`, l'autre
par hachage cohérent, `hash-type consistent`. Puis on active `s3`. Avec le modulo, 13
clients sur 20 changent de serveur, dont 6 qui passent simplement de `s1` à `s2` ou
l'inverse. Avec le hachage cohérent, 6 clients changent, et tous partent vers `s3`.

```diagram
type: blocks
caption: Quand s3 arrive, le modulo rebat presque toutes les cartes ; le hachage cohérent ne prend à s1 et s2 que la part qui revient à s3.
nodes:
  - {id: k, label: "20 adresses source", sub: "10.11.0.101 à .120", at: [1, 1], style: ext}
  - {id: m, label: "map-based (modulo)", sub: "hachage rapporté au poids total", at: [2, 1]}
  - {id: c, label: "consistent (anneau)", sub: "point le plus proche", at: [2, 2], style: accent}
  - {id: rm, label: "13 clients déplacés", sub: "dont 6 entre s1 et s2", at: [3, 1]}
  - {id: rc, label: "6 clients déplacés", sub: "tous vers s3", at: [3, 2]}
edges:
  - k -> m
  - k -> c
  - m -> rm: "ajout de s3"
  - c => rc: "ajout de s3"
```

Le hachage par table, `map-based`, rapporte le hachage de la clé au poids total des
serveurs actifs, un calcul de type modulo. Quand ce total passe de 2 à 3, le reste de la division change pour la plupart des clés, donc la plupart
des clients changent de serveur, même ceux dont le serveur n'a pas bougé. Le hachage
cohérent place au contraire chaque serveur en de nombreux points d'un anneau de valeurs, et
chaque clé va au serveur le plus proche de son propre point. Ajouter `s3`, c'est ajouter
ses points sur l'anneau : seules les clés qui tombent désormais plus près d'un point de
`s3` changent de serveur, et elles vont toutes vers `s3`. La documentation d'HAProxy le dit
en une phrase : quand un serveur arrive ou part, seules ses associations bougent.

Ce comportement compte dès que le serveur garde un état lié à la clé. Pour un cache, un
client qui change de serveur trouve un cache froid et repart vers la base. Pour une
session stockée en mémoire, il est déconnecté. Le hachage cohérent garde aussi la même
répartition sur plusieurs répartiteurs sans qu'ils se parlent, à condition qu'ils
connaissent les mêmes serveurs avec les mêmes identifiants, ce qui prépare l'idée de
[[lb-ecmp-maglev]]. Son défaut est une répartition moins régulière : ici, 12 clients sur
20 allaient chez `s1` avant l'arrivée de `s3`.

Le tourniquet et les moindres connexions ne gardent aucune affinité. Le tourniquet
alterne strictement, ce qui est équitable quand toutes les requêtes coûtent à peu près
autant. Les moindres connexions regardent la charge réelle, ce qui compte quand une
connexion peut durer des heures. La documentation d'HAProxy les recommande pour LDAP, SQL
ou les sessions de bureau à distance, et les déconseille pour HTTP aux requêtes courtes,
où le nombre de connexions en cours change trop vite pour guider le choix. Entre les deux,
`random(2)` tire deux serveurs au hasard et prend le moins chargé, ce qui évite d'écraser
un serveur qui vient d'arriver.

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]] : le pont, les cinq netns et le serveur `/tmp/ch11-web.py` lancé dans
`ch11-s1` et `ch11-s2`. Arrête d'abord tout HAProxy qui tournerait encore dans `ch11-lb`.

```bash
sudo ip netns pids ch11-lb | xargs -r sudo kill
```

- `ip netns pids ch11-lb` : les processus qui tournent dans le netns `ch11-lb`.
- `xargs -r sudo kill` : les arrête ; `-r` ne lance rien si la liste est vide.

Écris la configuration : un tourniquet sur le port 80, un hachage par modulo sur le 81, un
hachage cohérent sur le 82. Le serveur `s3` tourne dans `ch11-lb2`, qui ne sert pas encore
de répartiteur.

```bash
cat > /tmp/ch11-algo.cfg <<'EOF'
global
    stats socket /tmp/ch11-lb.sock level admin
defaults
    mode http
    timeout connect 2s
    timeout client 30s
    timeout server 30s

frontend tourniquet
    bind 10.11.0.2:80
    default_backend rr

frontend modulo
    bind 10.11.0.2:81
    default_backend map

frontend coherent
    bind 10.11.0.2:82
    default_backend cons

backend rr
    balance roundrobin
    server s1 10.11.0.11:8080
    server s2 10.11.0.12:8080

backend map
    balance source
    hash-type map-based
    server s1 10.11.0.11:8080
    server s2 10.11.0.12:8080
    server s3 10.11.0.3:8080 disabled

backend cons
    balance source
    hash-type consistent
    server s1 10.11.0.11:8080
    server s2 10.11.0.12:8080
    server s3 10.11.0.3:8080 disabled
EOF
sudo ip netns exec ch11-lb2 python3 /tmp/ch11-web.py s3 8080 5 > /dev/null 2>&1 &
sudo ip netns exec ch11-lb haproxy -D -f /tmp/ch11-algo.cfg
```

- `stats socket /tmp/ch11-lb.sock level admin` : ouvre l'interface d'administration
  d'HAProxy sur ce fichier, avec le droit de modifier l'état des serveurs.
- `balance roundrobin` et `balance source` : tourniquet, ou hachage de l'adresse source.
- `hash-type map-based` et `hash-type consistent` : modulo, ou hachage cohérent.
- `disabled` : le serveur est déclaré mais ne reçoit rien.
- `-D` : HAProxy passe en arrière-plan ; `-f` : le fichier de configuration.

Le tourniquet d'abord : quatre requêtes du même client.

```bash
for i in 1 2 3 4; do sudo ip netns exec ch11-c curl -s http://10.11.0.2/; done
```

- `curl -s` : `-s` masque la barre de progression.

```console
s1 vu depuis 10.11.0.2 XFF=None
s2 vu depuis 10.11.0.2 XFF=None
s1 vu depuis 10.11.0.2 XFF=None
s2 vu depuis 10.11.0.2 XFF=None
```

Donne maintenant vingt adresses au client, puis écris un petit script qui affiche, pour
chacune, le numéro du serveur choisi par chaque backend à hachage.

```bash
for i in $(seq 101 120); do sudo ip -n ch11-c addr add 10.11.0.$i/24 dev eth0; done
```

- `ip -n ch11-c addr add 10.11.0.$i/24 dev eth0` : ajoute une adresse à la carte du client.

```bash
cat > /tmp/ch11-tirage.sh <<'EOF'
#!/bin/bash
# Pour chaque adresse source, le serveur choisi, sur une ligne par port.
for port in 81 82; do
  printf "port %s :" $port
  for i in $(seq 101 120); do
    printf " %s" $(curl -s --interface 10.11.0.$i http://10.11.0.2:$port/ | cut -c2)
  done
  echo
done
EOF
sudo ip netns exec ch11-c bash /tmp/ch11-tirage.sh
```

- `curl --interface 10.11.0.$i` : envoie la requête depuis cette adresse source.
- `cut -c2` : garde le deuxième caractère de la réponse, le chiffre du serveur.

```console
port 81 : 2 1 2 1 2 1 2 1 2 1 2 1 2 1 2 1 2 1 2 1
port 82 : 2 2 1 1 1 1 1 1 2 2 2 2 1 1 1 2 1 1 1 2
```

Prédis maintenant, pour chaque ligne, combien de chiffres vont changer quand `s3` sera
activé, puis active-le dans les deux backends par l'interface d'administration.

```bash
for b in map cons; do echo "enable server $b/s3" | sudo socat stdio /tmp/ch11-lb.sock; done
sudo ip netns exec ch11-c bash /tmp/ch11-tirage.sh
```

- `enable server $b/s3` : commande d'administration qui remet `s3` en service.
- `socat stdio /tmp/ch11-lb.sock` : envoie l'entrée standard sur la socket et affiche la
  réponse.

```console
port 81 : 3 1 2 3 1 2 3 1 2 3 1 2 3 1 2 3 1 2 3 1
port 82 : 2 3 3 1 1 1 1 1 3 3 3 3 1 1 1 2 1 1 1 2
```

Sur la ligne du modulo, 13 positions changent, et 6 d'entre elles passent de `1` à `2` ou
de `2` à `1`. Sur la ligne du hachage cohérent, les 6 positions qui changent deviennent
toutes `3`. Garde le décor pour les questions suivantes ; la dernière commande de
[[lb-l4-l7]] le démonte.

## Idée reçue

« Le tourniquet répartit équitablement la charge. » Il répartit équitablement les
requêtes, pas le travail. Si une requête sur dix coûte cent fois plus que les autres, ou
si un client garde une connexion HTTP/2 ouverte pour des milliers de requêtes, le
tourniquet laisse un serveur saturé à côté d'un serveur oisif.

## Relances probables

- **Pourquoi ne pas toujours hacher l'adresse source pour garder les sessions ?** Parce
  que beaucoup de clients partagent une adresse derrière un NAT d'entreprise ou d'opérateur,
  et qu'ils tombent alors tous sur le même serveur. Un cookie de persistance posé par le
  répartiteur cible mieux l'utilisateur.
- **Que fait le tourniquet quand un serveur revient de panne ?** Il le réintègre, et avec
  `slowstart` HAProxy augmente son poids progressivement pour ne pas l'écraser froid. Les
  sondes qui décident de ce retour sont dans [[lb-health-checks]].
- **Et à l'échelle d'un fournisseur de nuage ?** Le même hachage cohérent se fait dans le
  routeur ou le noyau, sans état partagé : [[lb-ecmp-maglev]].

## Sources

- #link https://docs.haproxy.org/2.8/configuration.html#4.2-balance — HAProxy 2.8, « balance » : `roundrobin`, `leastconn` recommandé pour les sessions longues et déconseillé pour HTTP court, `source`, `random(<draws>)`.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-hash-type — HAProxy 2.8, « hash-type » : `map-based` redistribue la plupart des connexions quand le nombre de serveurs change, `consistent` ne déplace que les associations du serveur concerné.
- #link https://docs.haproxy.org/2.8/management.html#9.3-enable%20server — HAProxy 2.8, guide de gestion, « enable server » : remettre un serveur en service par la socket d'administration.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-slowstart — HAProxy 2.8, option de serveur « slowstart » : montée progressive du poids d'un serveur qui revient.
