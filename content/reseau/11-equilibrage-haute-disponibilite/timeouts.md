---
id: lb-timeouts
titre: "Client, répartiteur, serveur : comment alignes-tu les timeouts de la chaîne ?"
niveau: 3
tags: [repartiteur, timeout, keep-alive, http]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais lire un code 502, 503 ou 504 comme un indice sur le maillon
fautif, et si tu connais la règle d'alignement des délais d'inactivité. La réponse qui
inquiète augmente tous les timeouts « pour être tranquille », ce qui cache le problème et
accumule les connexions mortes.

## Réponse en 30 secondes

Chaque maillon a deux sortes de délais : le temps qu'il accorde à une réponse, et le temps
qu'il garde ouverte une connexion inoccupée. Pour les réponses, le délai du répartiteur
vers le serveur doit dépasser la plus longue requête légitime, sinon il renvoie un 504.
Pour l'inactivité, la règle est que celui qui réutilise une connexion doit la fermer avant
celui qui la reçoit. Le serveur garde donc ses connexions keep-alive plus longtemps que le
répartiteur. Dans le cas inverse, le serveur ferme une connexion au moment où le
répartiteur y envoie une requête, et le client reçoit un 502. AWS donne la même règle
pour l'ALB, dont le délai d'inactivité vaut 60 secondes par défaut.

## Comprendre

Dans le laboratoire, HAProxy accorde deux secondes au serveur pour répondre, `timeout
server 2s`, et quatre chemins mènent à quatre situations. `/` répond en une milliseconde :
`200`. `/lent` demande quatre secondes au serveur : au bout de deux secondes exactement,
HAProxy abandonne et répond `504`. `/coupe` mène à un serveur qui accepte la connexion puis
la ferme sans rien répondre : `502`, en deux millisecondes. `/absent` mène à un port où
rien n'écoute : HAProxy retente la connexion, avec une pause d'une seconde entre deux
essais, puis répond `503` au bout de trois secondes.

```diagram
type: sequence
caption: Le code d'erreur dit ce que le répartiteur a constaté chez le serveur ; il ne vient jamais du serveur lui-même.
actors: [client, HAProxy, serveur]
steps:
  - "client -> HAProxy: GET /lent"
  - "HAProxy -> serveur: GET /lent"
  - "note serveur: travaille 4 s"
  - "HAProxy --> client: 504 après timeout server 2s"
  - "== autre cas : /coupe =="
  - "HAProxy -> serveur: GET /coupe"
  - "serveur --> HAProxy: fermeture sans réponse"
  - "HAProxy => client: 502 Bad Gateway"
```

Ces trois codes ont une définition précise dans la RFC 9110, la sémantique d'HTTP. Un 504,
Gateway Timeout, signifie que l'intermédiaire n'a pas reçu de réponse à temps : regarde la
lenteur du serveur ou un délai trop court. Un 502, Bad Gateway, signifie qu'il a reçu une
réponse invalide, ici une connexion fermée sans réponse : regarde un serveur qui plante,
redémarre ou ferme ses connexions. Un 503, Service Unavailable, signifie qu'aucun serveur
n'est disponible : tous exclus par les sondes, ou injoignables. Le délai observé complète
le code. Un 504 tombe exactement à la valeur d'un timeout, un 502 immédiat évoque une
fermeture, un 503 au bout de quelques secondes évoque des tentatives de connexion.

Le délai d'inactivité pose un problème plus sournois. Entre le répartiteur et le serveur,
les connexions keep-alive, qui restent ouvertes pour servir plusieurs requêtes, sont
réutilisées. Chacun des deux côtés a son délai d'inactivité, au bout duquel il ferme une
connexion qui ne sert plus. Si le serveur ferme le premier, il existe un instant où il a
décidé de fermer alors que le répartiteur, qui ne l'a pas encore appris, envoie une
requête sur cette connexion. La requête est perdue, et le client reçoit un 502 ou une
connexion coupée. AWS le décrit pour l'ALB : il recommande un délai d'inactivité de
l'application supérieur à celui du répartiteur, sinon l'ALB peut envoyer une requête sur
une connexion que l'application vient de fermer et répondre 502.

L'ordre à retenir va donc du client vers le serveur, en croissant. Le répartiteur garde
ses connexions inoccupées vers le serveur moins longtemps que le serveur ne les tolère :
60 secondes côté ALB contre, par exemple, 75 secondes, la valeur par défaut de
`keepalive_timeout` dans nginx. Le délai de réponse, lui, se règle sur la requête la plus
longue mesurée, pas sur une valeur ronde. La question [[lb-panne-partielle]] reproduit la
course du keep-alive dans le laboratoire.

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]], et le serveur de test lancé sur le port 8090 avec un délai de quatre
secondes, comme dans [[lb-drain]] :
`sudo ip netns exec ch11-s1 python3 /tmp/ch11-web.py s1 8090 4 > /dev/null 2>&1 &`. Lance
un serveur qui ferme toute connexion sans répondre, puis HAProxy.

```bash
sudo ip netns exec ch11-s2 socat TCP-LISTEN:8081,fork,reuseaddr SYSTEM:true 2> /dev/null &
cat > /tmp/ch11-timeouts.cfg <<'EOF'
defaults
    mode http
    timeout connect 2s
    timeout client 30s
    timeout server 2s

frontend web
    bind 10.11.0.2:80
    use_backend coupe if { path_beg /coupe }
    use_backend absent if { path_beg /absent }
    default_backend app

backend app
    server s1 10.11.0.11:8090

backend coupe
    server s2 10.11.0.12:8081

backend absent
    server s2 10.11.0.12:9999
EOF
sudo ip netns pids ch11-lb | xargs -r sudo kill
sudo ip netns exec ch11-lb haproxy -D -f /tmp/ch11-timeouts.cfg
```

- `socat TCP-LISTEN:8081,fork,reuseaddr` : écoute sur le port 8081 ; `fork` traite chaque
  connexion dans un processus, `reuseaddr` permet de relancer aussitôt.
- `SYSTEM:true` : branche chaque connexion sur la commande `true`, qui se termine aussitôt,
  donc la connexion se ferme sans réponse.
- `2> /dev/null` : jette les messages d'erreur de `socat`.
- `timeout server 2s` : délai maximal d'attente de la réponse du serveur.
- `timeout connect 2s` : délai maximal d'établissement d'une connexion vers le serveur.
- `use_backend … if { path_beg … }` : choisit le backend d'après le début du chemin.
- `ip netns pids ch11-lb | xargs -r sudo kill` : arrête ce qui tournait dans `ch11-lb`.
- `-D` : arrière-plan ; `-f` : le fichier de configuration.

Prédis le code et la durée de chacune des quatre requêtes, puis compare.

```bash
for p in / /lent /coupe /absent; do
  sudo ip netns exec ch11-c curl -s -o /dev/null -w "$p -> %{http_code} en %{time_total} s\n" http://10.11.0.2$p
done
```

- `curl -s` : masque la progression.
- `-o /dev/null` : jette le corps de la réponse.
- `-w "… %{http_code} en %{time_total} s\n"` : affiche le code de statut et la durée totale.

```console
/ -> 200 en 0.011593 s
/lent -> 504 en 2.002938 s
/coupe -> 502 en 0.002271 s
/absent -> 503 en 3.005566 s
```

Le 504 tombe à 2,003 secondes, la valeur de `timeout server`. Le 502 est immédiat. Le 503
arrive au bout de trois secondes de tentatives, une seconde entre chaque. Garde le décor
pour la suite.

## Idée reçue

« Un 502 veut dire que le serveur a renvoyé une erreur. » Un serveur qui renvoie une erreur
renvoie le plus souvent un 500, que le répartiteur transmet tel quel. Le 502 est fabriqué
par le répartiteur : il constate qu'il n'a pas obtenu de réponse HTTP valide. Chercher
l'erreur dans les journaux applicatifs ne donne donc souvent rien, puisque l'application
n'a parfois jamais vu la requête.

## Relances probables

- **Pourquoi ne pas mettre un délai de réponse d'une heure partout ?** Parce qu'un serveur
  bloqué garde alors chaque connexion une heure, que les clients attendent au lieu d'être
  servis ailleurs, et que les ressources du répartiteur s'épuisent.
- **Et les WebSockets ?** Une fois la connexion passée en tunnel, HAProxy applique
  `timeout tunnel` ; il faut un délai long ou des messages de maintien réguliers, sinon le
  répartiteur coupe une connexion simplement silencieuse.
- **Le client aussi a un keep-alive : quelle règle ?** La même, dans l'autre sens : le
  répartiteur garde ses connexions client plus longtemps que le client ne les réutilise.
  Pour l'ALB, la durée maximale de keep-alive avec le client vaut 3600 secondes par
  défaut.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.3 — RFC 9110, section 15.6.3 et suivantes : 502 réponse invalide reçue par l'intermédiaire, 503 service indisponible, 504 pas de réponse à temps.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-timeout%20server — HAProxy 2.8, « timeout server » : délai d'inactivité maximal côté serveur.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-retries — HAProxy 2.8, « retries » : nouvelles tentatives de connexion, avec une pause de min(timeout connect, une seconde) entre deux essais.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-timeout%20tunnel — HAProxy 2.8, « timeout tunnel » : délai d'inactivité d'une connexion passée en tunnel, comme une WebSocket.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#connection-idle-timeout — AWS, ALB, délai d'inactivité : 60 secondes par défaut ; l'application doit avoir un délai plus long, sinon l'ALB peut répondre 502.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#http-client-keep-alive-duration — AWS, ALB, durée de keep-alive avec le client : 3600 secondes par défaut.
- #link https://nginx.org/en/docs/http/ngx_http_core_module.html#keepalive_timeout — nginx, « keepalive_timeout » : 75 secondes par défaut.
