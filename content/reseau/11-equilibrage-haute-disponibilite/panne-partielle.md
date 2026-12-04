---
id: lb-panne-partielle
titre: "2 % de réponses 502 derrière le répartiteur, sans motif apparent : quelle est ta démarche ?"
niveau: 5
tags: [repartiteur, 502, keep-alive, depannage]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une question de méthode. Le jury veut voir une enquête qui découpe le problème par
serveur, par chemin et par instant, qui lit les journaux du répartiteur avant ceux de
l'application, et qui connaît les causes classiques d'erreurs partielles. Une réponse qui
commence par « je redémarre les serveurs » ou « j'augmente les timeouts » montre qu'on
traite le symptôme au hasard.

## Réponse en 30 secondes

Je commence par les journaux du répartiteur, parce que c'est lui qui fabrique le 502 et
qu'il note pourquoi : l'état de fin de session, le serveur choisi, les temps de chaque
étape. Je découpe ensuite : les erreurs touchent-elles un seul serveur, un seul chemin, ou
tout le monde au hasard, et tombent-elles à un délai fixe ? Un seul serveur oriente vers
une machine malade que la sonde laisse passer. Des erreurs immédiates réparties partout,
sur des connexions réutilisées, orientent vers la course du keep-alive, quand le serveur
ferme ses connexions inoccupées avant le répartiteur. Des erreurs pendant les
déploiements orientent vers un drainage absent. Je vérifie l'hypothèse en la reproduisant,
puis je corrige la cause.

## Comprendre

Le laboratoire reproduit la cause la plus fréquente. Le serveur ferme ses connexions
keep-alive inoccupées au bout d'une seconde. HAProxy garde les siennes trente secondes et
les réutilise pour toutes les requêtes, avec `http-reuse always`. Un client envoie 300
requêtes, une par seconde environ. Résultat : 296 réponses `200`, et 4 connexions fermées
sans aucune réponse, qu'HAProxy ne note même pas dans son journal. Côté client, ces
échecs ont l'air aléatoires ; ils sont en fait tous nés à l'instant où le serveur fermait
une connexion pendant qu'HAProxy y envoyait une requête.

```diagram
type: sequence
caption: Le serveur ferme sa connexion inoccupée au moment même où le répartiteur la réutilise ; la requête en vol est perdue.
actors: [client, HAProxy, serveur]
steps:
  - "client -> HAProxy: requête n"
  - "HAProxy -> serveur: requête n, connexion réutilisée"
  - "serveur --> HAProxy: 200, la connexion reste ouverte"
  - "note serveur: 1 s d'inactivité : il ferme"
  - "client -> HAProxy: requête n+1, 1 s plus tard"
  - "HAProxy => serveur: requête n+1 sur la connexion fermée"
  - "serveur --> HAProxy: FIN ou RST, pas de réponse"
  - "HAProxy --> client: fermeture sans réponse"
```

La course est un désaccord de délais. Le répartiteur croit la connexion utilisable, parce
que la fermeture du serveur ne lui est pas encore parvenue au moment où il envoie la
requête. La fenêtre ne dure qu'une fraction de milliseconde dans un réseau local, ce qui
explique un taux faible et variable, ici 4 sur 300, et un symptôme qui grandit avec le
trafic. Selon le répartiteur, le client voit une connexion coupée, comme ici, ou un 502 :
AWS cite exactement ce cas dans les causes de 502 de l'ALB, la cible qui ferme la
connexion par un FIN ou un RST pendant qu'une requête est en cours, et conseille de
vérifier que le keep-alive de la cible dépasse le délai d'inactivité du répartiteur. La
documentation d'HAProxy explique pourquoi son mode par défaut, `safe`, n'envoie jamais la
première requête d'un client sur une connexion déjà utilisée : si le serveur la ferme à
cet instant, le navigateur peut réessayer sans dommage.

La démarche générale découle de ce que notent les journaux. L'état de fin de session
d'HAProxy, quatre lettres dont la première dit qui a fermé, distingue un serveur qui a
coupé avant la réponse, `SH`, d'un délai dépassé côté serveur, `sH`, ou d'un refus de
connexion, `SC`. Les colonnes de temps séparent l'attente en file, la connexion et la
réponse. Le nom du serveur dit si un seul est en cause. En croisant ces champs avec
l'heure des déploiements et la charge, on range presque chaque cas dans l'une des causes
classiques : course du keep-alive, serveur lent qui dépasse le délai de réponse, sonde
trop lâche qui laisse en rotation un serveur à moitié mort, ou drainage absent pendant
les déploiements. Les questions [[lb-timeouts]], [[lb-health-checks]] et [[lb-drain]]
traitent chacune de ces pistes.

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. Lance une instance du serveur de test dont le keep-alive vaut une seconde,
puis un HAProxy qui réutilise ses connexions de façon agressive et journalise chaque
requête.

```bash
sudo ip netns exec ch11-s1 python3 /tmp/ch11-web.py s1 8091 0 1 > /dev/null 2>&1 &
cat > /tmp/ch11-course.cfg <<'EOF'
global
    log stdout format raw local0
defaults
    log global
    option httplog
    mode http
    timeout connect 2s
    timeout client 30s
    timeout server 30s
    timeout http-keep-alive 30s

frontend web
    bind 10.11.0.2:80
    default_backend app

backend app
    http-reuse always
    retry-on none
    server s1 10.11.0.11:8091
EOF
sudo ip netns pids ch11-lb | xargs -r sudo kill
sudo ip netns exec ch11-lb haproxy -db -f /tmp/ch11-course.cfg > /tmp/ch11-hap.log 2>&1 &
```

- `python3 /tmp/ch11-web.py s1 8091 0 1` : port 8091, pas de délai pour `/lent`, et une
  seconde d'inactivité avant de fermer une connexion keep-alive.
- `log stdout format raw local0` et `option httplog` : un journal détaillé par requête,
  écrit sur la sortie standard.
- `timeout http-keep-alive 30s` : HAProxy garde ses connexions inoccupées trente secondes.
- `http-reuse always` : toute requête peut partir sur une connexion déjà ouverte vers le
  serveur, y compris la première d'un client.
- `retry-on none` : pas de nouvelle tentative, pour voir chaque échec.
- `ip netns pids ch11-lb | xargs -r sudo kill` : arrête ce qui tournait dans `ch11-lb`.
- `-db` : HAProxy reste au premier plan et écrit son journal ; `-f` : la configuration.
- `> /tmp/ch11-hap.log 2>&1 &` : le journal va dans ce fichier, en arrière-plan.

Écris un client qui envoie 300 requêtes, chacune sur une nouvelle connexion, en faisant
varier le délai entre deux requêtes de 0,995 à 1,005 seconde, autour du délai du serveur.
Prédis le nombre d'échecs avant de lancer ; l'expérience dure cinq minutes.

```bash
cat > /tmp/ch11-course.py <<'EOF'
import collections, socket, time
codes = collections.Counter()
for i in range(300):
    s = socket.create_connection(("10.11.0.2", 80))
    s.sendall(b"GET / HTTP/1.1\r\nHost: lab\r\nConnection: close\r\n\r\n")
    r = s.recv(64)
    codes[r.split(b" ")[1].decode() if r else "vide"] += 1
    s.close()
    time.sleep(0.995 + (i % 11) * 0.001)
print(dict(codes))
EOF
sudo ip netns exec ch11-c python3 /tmp/ch11-course.py
grep -c " 200 " /tmp/ch11-hap.log
```

- `r.split(b" ")[1]` : le code de statut, deuxième mot de la réponse ; une réponse vide
  compte comme `vide`.
- `grep -c " 200 "` : compte les lignes du journal qui portent un code 200.

```console
{'200': 296, 'vide': 4}
296
```

Quatre requêtes n'ont reçu aucune réponse, et le journal ne compte que les 296 réussies.
Chez toi, le nombre exact variera, parce que la fenêtre de la course dépend du moment
précis où chaque requête part. Corrige maintenant la cause : un serveur dont le
keep-alive, cinq secondes, dépasse l'intervalle entre deux requêtes.

```bash
sudo ip netns exec ch11-s1 python3 /tmp/ch11-web.py s1 8092 0 5 > /dev/null 2>&1 &
sed -i 's/8091/8092/' /tmp/ch11-course.cfg
sudo ip netns pids ch11-lb | xargs -r sudo kill
sudo ip netns exec ch11-lb haproxy -db -f /tmp/ch11-course.cfg > /tmp/ch11-hap.log 2>&1 &
sleep 1
sudo ip netns exec ch11-c python3 /tmp/ch11-course.py
```

- `python3 /tmp/ch11-web.py s1 8092 0 5` : même serveur sur le port 8092, avec cinq secondes
  de keep-alive.
- `sed -i 's/8091/8092/'` : modifie la configuration sur place pour viser ce port.
- `sleep 1` : laisse HAProxy démarrer.

```console
{'200': 300}
```

Avec un serveur qui garde ses connexions plus longtemps que l'écart entre deux requêtes,
la course disparaît. En production, la règle est la même avec les vrais délais : le
délai d'inactivité du répartiteur vers le serveur reste inférieur au keep-alive du
serveur. La dernière commande de [[lb-l4-l7]] démonte le décor.

## Idée reçue

« 2 % d'erreurs au hasard, c'est le réseau. » Un réseau de centre de données qui perd des
paquets se traduit par des retransmissions et de la latence, rarement par des 502. Des
erreurs rares, réparties sur tous les serveurs et immédiates sont presque toujours une
course entre deux délais, que l'on prouve en la reproduisant et en lisant les états de fin
de session.

## Relances probables

- **Pourquoi le client voit-il une connexion fermée plutôt qu'un 502 ?** Parce que la
  requête perdue était la première de sa connexion : HAProxy referme alors la connexion
  du client sans réponse, comme le ferait le serveur lui-même. La documentation du mode
  `safe` explique que c'est le cas où un navigateur peut réessayer sans dommage.
- **Comment le verrais-tu sur un ALB ?** Dans les journaux d'accès de l'ALB, avec un code
  502 émis par le répartiteur et non par la cible, et une cible dont le keep-alive est plus
  court que le délai d'inactivité de l'ALB.
- **Et si un seul serveur concentre les erreurs ?** La sonde le laisse en rotation alors
  qu'il est malade : je durcis la sonde ou j'active la sonde passive, voir
  [[lb-health-checks]].

## Ce qui distingue une réponse senior

Un senior lit le répartiteur avant l'application, parce que l'application n'a souvent
jamais vu la requête perdue. Il découpe par serveur, chemin et instant, cherche un délai
fixe ou une corrélation avec les déploiements, et ne change qu'un paramètre à la fois. Il
reproduit l'hypothèse avant de corriger, ici en balayant l'intervalle autour du délai du
serveur, et il vérifie après correction que le taux tombe réellement à zéro, au lieu de
déclarer victoire après une heure calme.

## Sources

- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues — AWS, dépannage de l'ALB, HTTP 502 : la cible a fermé la connexion par un RST ou un FIN pendant une requête en cours ; vérifier que son keep-alive dépasse le délai d'inactivité du répartiteur.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-http-reuse — HAProxy 2.8, « http-reuse » : `safe` par défaut, la première requête d'un client ne part jamais sur une connexion déjà utilisée, pour que le client puisse réessayer si le serveur la ferme ; `always` comporte plus de risques.
- #link https://docs.haproxy.org/2.8/configuration.html#8.5 — HAProxy 2.8, section 8.5, état de fin de session : `SH`, `sH`, `SC` et les autres codes du champ `termination_state`.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-retry-on — HAProxy 2.8, « retry-on » : conditions de nouvelle tentative, dont `none`.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#connection-idle-timeout — AWS, ALB, délai d'inactivité de connexion : l'application doit garder ses connexions plus longtemps que le répartiteur.
