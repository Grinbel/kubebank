---
id: lb-health-checks
titre: "Sondes de santé actives et passives : comment les régler, et quel est le piège du « tout est sain » ?"
niveau: 2
tags: [repartiteur, haproxy, sonde, disponibilite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir comment le répartiteur apprend qu'un serveur va mal, en combien de
temps, et ce qui se passe quand la sonde ment. La réponse qui inquiète est une sonde qui
vérifie la base de données sur chaque serveur : le jour où la base tousse, tous les
serveurs sortent en même temps.

## Réponse en 30 secondes

Une sonde active est une requête que le répartiteur envoie lui-même à chaque serveur, à
intervalle régulier, sur un chemin dédié comme `/sante`. Après un nombre donné d'échecs
consécutifs, le serveur sort de la rotation ; après un nombre donné de succès, il revient.
Une sonde passive observe le vrai trafic et réagit aux erreurs des réponses. Le réglage est
un compromis entre détecter vite et ne pas exclure un serveur pour un hoquet. Le piège est
une sonde qui teste une dépendance partagée : elle échoue partout à la fois, et le
répartiteur se retrouve sans aucun serveur. C'est pourquoi certains répartiteurs, comme
ceux d'AWS, envoient alors le trafic à tous les serveurs, ce qu'on appelle fail open.

## Comprendre

Configure HAProxy pour interroger `GET /sante` sur `s1` et `s2` toutes les secondes, avec
`fall 3` et `rise 2`. Le serveur de test renvoie `503` sur `/sante` dès qu'un fichier
témoin existe. Crée le témoin de `s2` : environ trois secondes plus tard, `s2` passe à
`DOWN` avec le motif `L7STS`, c'est-à-dire un mauvais code de statut HTTP, et tout le
trafic part vers `s1`. Crée ensuite celui de `s1` : les deux serveurs sont exclus, et le
client reçoit un `503` produit par HAProxy lui-même, alors que les deux serveurs
répondraient encore très bien aux vraies requêtes.

```diagram
type: sequence
caption: Trois sondes ratées d'affilée font sortir s2 ; il faudra deux sondes réussies pour qu'il revienne.
actors: [client, HAProxy, s1, s2]
steps:
  - "HAProxy -> s2: GET /sante"
  - "s2 --> HAProxy: 200, UP"
  - "note s2: le témoin /tmp/ch11-s2.ko apparaît"
  - "HAProxy -> s2: GET /sante, toutes les 1 s"
  - "s2 --> HAProxy: 503, trois fois de suite"
  - "note HAProxy: fall 3 atteint : s2 DOWN"
  - "client -> HAProxy: GET /"
  - "HAProxy => s1: seul serveur restant"
  - "s1 --> client: 200"
```

Le délai de détection se calcule : il vaut à peu près `inter` multiplié par `fall`, ici
trois secondes, plus le délai d'expiration d'une sonde quand le serveur ne répond plus du
tout. Pendant cette fenêtre, une requête sur deux part encore vers le serveur malade. Un
`inter` plus court détecte plus vite mais multiplie les sondes : cent répartiteurs qui
sondent mille serveurs chaque seconde font cent mille requêtes par seconde de pur contrôle.
Un `fall` trop bas fait sortir un serveur pour une pause de ramasse-miettes. Par défaut,
HAProxy sonde toutes les 2 secondes, avec `fall 3` et `rise 2`.

Le chemin sondé décide de ce que la sonde prouve. `/` peut renvoyer `200` depuis un cache
alors que l'application est bloquée. Un `/sante` qui vérifie la base, le cache et deux API
voisines prouve trop : il transforme la panne d'une dépendance commune en panne de tous les
serveurs, exactement le cas du laboratoire. La bonne sonde de répartiteur répond à une
seule question, « ce processus peut-il servir une requête ? », et laisse les dépendances
à la supervision. Les dépendances propres à un serveur, son disque ou sa connexion locale,
peuvent y figurer, puisque leur panne ne touche que lui.

La sonde passive complète l'active. Avec `observe layer7`, HAProxy compte les réponses en
erreur du vrai trafic et, par défaut, simule un échec de sonde quand elles s'enchaînent, ce
qui accélère la détection d'un serveur qui répond `200` à `/sante` mais `500` aux clients.
Quand tout est exclu, HAProxy renvoie `503`. Les répartiteurs d'AWS font le choix
inverse : si aucune cible n'est saine, ils envoient le trafic à toutes. Kubernetes sépare
les mêmes idées entre sonde de disponibilité et sonde de vie, voir [[pod-probes]].

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. Arrête tout HAProxy qui tournerait encore dans `ch11-lb`, puis écris la
configuration des sondes.

```bash
sudo ip netns pids ch11-lb | xargs -r sudo kill
```

- `ip netns pids ch11-lb` : les processus du netns `ch11-lb`.
- `xargs -r sudo kill` : les arrête ; `-r` ne lance rien si la liste est vide.

```bash
cat > /tmp/ch11-sante.cfg <<'EOF'
global
    stats socket /tmp/ch11-lb.sock level admin
defaults
    mode http
    timeout connect 2s
    timeout client 30s
    timeout server 30s

frontend web
    bind 10.11.0.2:80
    default_backend app

backend app
    balance roundrobin
    option httpchk GET /sante
    http-check expect status 200
    default-server check inter 1s fall 3 rise 2
    server s1 10.11.0.11:8080
    server s2 10.11.0.12:8080
EOF
sudo ip netns exec ch11-lb haproxy -D -f /tmp/ch11-sante.cfg
```

- `option httpchk GET /sante` : la sonde est une requête HTTP sur `/sante`.
- `http-check expect status 200` : seule une réponse `200` compte comme succès.
- `default-server check inter 1s fall 3 rise 2` : sonde chaque serveur toutes les secondes,
  le sort après trois échecs, le remet après deux succès.
- `stats socket … level admin` : interface d'administration sur ce fichier.
- `-D` : arrière-plan ; `-f` : le fichier de configuration.

Attends deux secondes que les premières sondes passent, puis lis l'état des serveurs dans
les statistiques d'HAProxy ; lancée trop tôt, la commande affiche encore `INI`, la sonde
initiale pas encore faite.

```bash
echo "show stat" | sudo socat stdio /tmp/ch11-lb.sock | cut -d, -f1,2,18,37,38 | grep -E '^(# |app,s)'
```

- `show stat` : les statistiques au format CSV, une ligne par serveur.
- `socat stdio /tmp/ch11-lb.sock` : envoie la commande sur la socket et affiche la réponse.
- `cut -d, -f1,2,18,37,38` : garde le backend, le serveur, l'état, le motif et le code de
  la dernière sonde.
- `grep -E '^(# |app,s)'` : garde l'en-tête et les lignes des serveurs.

```console
# pxname,svname,status,check_status,check_code
app,s1,UP,L7OK,200
app,s2,UP,L7OK,200
```

Rends `s2` malade, attends quatre secondes, relis l'état, puis envoie trois requêtes. Prédis l'état de `s2` et les serveurs qui répondront.

```bash
touch /tmp/ch11-s2.ko; sleep 4
echo "show stat" | sudo socat stdio /tmp/ch11-lb.sock | cut -d, -f1,2,18,37,38 | grep -E '^(# |app,s)'
for i in 1 2 3; do sudo ip netns exec ch11-c curl -s http://10.11.0.2/; done
```

- `touch` : crée le fichier témoin ; `sleep 4` : laisse passer trois sondes.
- `curl -s` : `-s` masque la barre de progression.

```console
# pxname,svname,status,check_status,check_code
app,s1,UP,L7OK,200
app,s2,DOWN,L7STS,503
s1 vu depuis 10.11.0.2 XFF=None
s1 vu depuis 10.11.0.2 XFF=None
s1 vu depuis 10.11.0.2 XFF=None
```

Rends maintenant `s1` malade à son tour, relis l'état, et regarde la première ligne de la
réponse.

```bash
touch /tmp/ch11-s1.ko; sleep 4
echo "show stat" | sudo socat stdio /tmp/ch11-lb.sock | cut -d, -f1,2,18,37,38 | grep -E '^(# |app,s)'
sudo ip netns exec ch11-c curl -si http://10.11.0.2/ | head -1
rm /tmp/ch11-s1.ko /tmp/ch11-s2.ko
```

- `curl -si` : `-s` masque la progression, `-i` affiche aussi la ligne de statut et les
  en-têtes de la réponse.
- `head -1` : garde la ligne de statut.
- `rm` : supprime les témoins ; les serveurs reviendront après deux sondes réussies.

```console
# pxname,svname,status,check_status,check_code
app,s1,DOWN,L7STS,503
app,s2,DOWN,L7STS,503
HTTP/1.1 503 Service Unavailable
```

Les deux serveurs répondaient encore à `/`, mais la sonde les a exclus, et c'est HAProxy
qui a répondu `503`. Garde le décor pour la suite.

## Idée reçue

« Plus la sonde vérifie de choses, plus elle est fiable. » Une sonde qui vérifie une
dépendance partagée corrèle les pannes : elle fait tomber ensemble des serveurs qui
auraient pu servir une partie des requêtes, par exemple les pages en cache. La sonde du
répartiteur doit vérifier ce qui distingue un serveur des autres, pas ce qu'ils ont en
commun.

## Relances probables

- **Que se passe-t-il pour les connexions en cours quand un serveur passe à `DOWN` ?**
  Par défaut, HAProxy n'envoie plus de nouvelles requêtes mais laisse finir les
  connexions ouvertes. L'option `on-marked-down shutdown-sessions` les coupe aussitôt.
- **Comment retirer un serveur exprès, sans attendre la sonde ?** Par le drainage, voir
  [[lb-drain]].
- **Une sonde passe et pourtant 2 % des requêtes échouent : que regardes-tu ?** Les
  journaux du répartiteur et les timeouts de chaque maillon, voir [[lb-panne-partielle]].

## Sources

- #link https://docs.haproxy.org/2.8/configuration.html#4.2-option%20httpchk — HAProxy 2.8, « option httpchk » : la sonde active envoie une requête HTTP au serveur.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-inter — HAProxy 2.8, « inter » : intervalle entre deux sondes, 2000 ms par défaut.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-fall — HAProxy 2.8, « fall » : nombre d'échecs consécutifs avant de déclarer le serveur mort, 3 par défaut ; « rise » vaut 2 par défaut.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-observe — HAProxy 2.8, « observe » : sonde passive qui juge le serveur sur le vrai trafic ; « on-error » simule par défaut un échec de sonde.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-on-marked-down — HAProxy 2.8, « on-marked-down shutdown-sessions » : couper les connexions d'un serveur déclaré mort.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html — AWS, Health checks for Application Load Balancer target groups : si toutes les cibles sont malades, le répartiteur envoie les requêtes à toutes.
