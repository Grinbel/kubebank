---
id: lb-drain
titre: "Comment retires-tu un serveur de la rotation sans couper une seule requête ?"
niveau: 3
tags: [repartiteur, drainage, deploiement, haproxy]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre l'ordre des opérations d'un retrait propre : d'abord ne plus rien
envoyer, ensuite laisser finir, enfin arrêter. La réponse qui inquiète arrête le processus
puis compte sur la sonde de santé pour le retirer, ce qui coupe les requêtes en cours et
envoie encore du trafic pendant tout le délai de détection.

## Réponse en 30 secondes

On draine le serveur : le répartiteur cesse de lui confier de nouvelles requêtes, mais il
laisse les requêtes et connexions en cours se terminer. On attend qu'il n'ait plus de
connexion active, ou qu'un délai maximal soit écoulé, puis on arrête le processus. Côté
serveur, l'application doit finir ses requêtes avant de quitter, et fermer ses connexions
keep-alive au lieu de les garder ouvertes. Sur HAProxy, c'est l'état `drain` d'un serveur.
Sur AWS, c'est le délai de désinscription d'un groupe de cibles, 300 secondes par défaut,
pendant lequel la cible est dans l'état `draining`.

## Comprendre

Dans le laboratoire, `s1` et `s2` répondent à `/lent` en quatre secondes. Une requête
longue part vers `s1`. Une seconde plus tard, on passe `s1` à l'état `drain` par
l'interface d'administration d'HAProxy. Les statistiques affichent alors `s1` en `DRAIN`
avec une connexion en cours, la requête longue. Les trois requêtes suivantes partent
toutes vers `s2`. Trois secondes plus tard, la requête longue se termine normalement chez
`s1`, avec un code `200`.

```diagram
type: sequence
caption: En drain, s1 ne reçoit plus rien de neuf, mais il termine ce qu'il avait commencé ; on ne l'arrête qu'après.
actors: [client, HAProxy, s1, s2]
steps:
  - "client -> HAProxy: GET /lent"
  - "HAProxy -> s1: GET /lent, 4 s de travail"
  - "note HAProxy: set server app/s1 state drain"
  - "client -> HAProxy: GET /, trois fois"
  - "HAProxy => s2: toutes les nouvelles requêtes"
  - "s2 --> client: 200"
  - "s1 --> client: 200, la requête longue aboutit"
  - "note s1: plus aucune connexion : on peut l'arrêter"
```

HAProxy distingue trois états d'administration. `ready` est le service normal. `drain`
retire le serveur de la répartition, mais continue de le sonder et laisse finir ce qui est
en cours ; il accepte même encore les clients que la persistance y rattache. `maint` coupe
tout le trafic et les sondes. Le retrait propre utilise `drain`, attend que le nombre de
connexions en cours, la colonne `scur`, tombe à zéro, puis passe à `maint`. S'il reste des
connexions qui ne finissent jamais, `shutdown sessions server` les coupe explicitement, à
un moment que tu choisis.

Le keep-alive complique le tableau. Une connexion HTTP persistante entre le répartiteur et
le serveur peut rester ouverte et inoccupée longtemps après la dernière requête. Si le
serveur s'arrête brutalement à ce moment, une requête envoyée sur cette connexion juste
avant la fermeture échoue. C'est pourquoi un serveur qui va s'arrêter doit répondre avec
`Connection: close`, qui annonce la fermeture de la connexion après la réponse, et fermer
ses connexions inoccupées, au lieu de les laisser au hasard des délais. Les applications le
font en traitant le signal d'arrêt, `SIGTERM`, au lieu de mourir dessus.

Le délai de désinscription d'AWS applique la même idée à un répartiteur géré : la cible
désinscrite passe à `draining`, ne reçoit plus de requêtes, et le répartiteur attend la
fin des requêtes en cours dans la limite du délai. Le choisir, c'est dire combien de temps
dure ta requête la plus longue légitime. Trop court, on coupe des téléchargements ; trop
long, chaque déploiement attend cinq minutes par vague. Le domaine Kubernetes montre le
même enchaînement pour un Pod dans [[pod-arret-sans-perte]].

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. Lance une seconde instance du serveur de test dans chaque serveur, sur le
port 8090, avec un délai de quatre secondes pour `/lent`, puis HAProxy dans `ch11-lb2`.

```bash
for s in s1 s2; do
  sudo ip netns exec ch11-$s python3 /tmp/ch11-web.py $s 8090 4 > /dev/null 2>&1 &
done
cat > /tmp/ch11-drain.cfg <<'EOF'
global
    stats socket /tmp/ch11-lb2.sock level admin
defaults
    mode http
    timeout connect 2s
    timeout client 30s
    timeout server 30s

frontend web
    bind 10.11.0.3:80
    default_backend app

backend app
    balance roundrobin
    server s1 10.11.0.11:8090 check
    server s2 10.11.0.12:8090 check
EOF
sudo ip netns pids ch11-lb2 | xargs -r sudo kill
sudo ip netns exec ch11-lb2 haproxy -D -f /tmp/ch11-drain.cfg
```

- `python3 /tmp/ch11-web.py $s 8090 4` : le serveur de test sur le port 8090, `/lent`
  répond en quatre secondes.
- `stats socket /tmp/ch11-lb2.sock level admin` : interface d'administration sur ce
  fichier.
- `check` : sonde chaque serveur, ce qui continue en drain.
- `ip netns pids ch11-lb2 | xargs -r sudo kill` : arrête ce qui tournait dans `ch11-lb2` ;
  `-r` ne lance rien si la liste est vide.
- `-D` : arrière-plan ; `-f` : le fichier de configuration.

Prédis le serveur des trois requêtes courtes et le code final de la requête longue, puis
lance le scénario.

```bash
sudo ip netns exec ch11-c curl -s -w "longue : %{http_code}\n" http://10.11.0.3/lent & longue=$!
sleep 1
echo "set server app/s1 state drain" | sudo socat stdio /tmp/ch11-lb2.sock
echo "show stat" | sudo socat stdio /tmp/ch11-lb2.sock | cut -d, -f1,2,5,18 | grep -E '^(# |app,s)'
for i in 1 2 3; do sudo ip netns exec ch11-c curl -s http://10.11.0.3/; done
wait $longue
```

- `curl -s -w "longue : %{http_code}\n"` : `-s` masque la progression, `-w` affiche le
  code de statut après la réponse.
- `& longue=$!` puis `wait $longue` : la requête longue tourne en arrière-plan, `$!` garde
  son numéro de processus, et `wait` n'attend qu'elle ; un `wait` seul attendrait aussi les
  serveurs de test lancés en arrière-plan depuis le même shell, et ne rendrait jamais la main.
- `set server app/s1 state drain` : passe `s1` à l'état de drainage.
- `socat stdio /tmp/ch11-lb2.sock` : envoie la commande à HAProxy.
- `grep -E '^(# |app,s)'` : `-E` active les expressions étendues ; garde l'en-tête et les
  lignes des serveurs.
- `cut -d, -f1,2,5,18` : garde le backend, le serveur, les connexions en cours `scur` et
  l'état.

```console
# pxname,svname,scur,status
app,s1,1,DRAIN
app,s2,0,UP
s2 vu depuis 10.11.0.3 XFF=None
s2 vu depuis 10.11.0.3 XFF=None
s2 vu depuis 10.11.0.3 XFF=None
s1 vu depuis 10.11.0.3 XFF=None
longue : 200
```

La requête longue apparaît en dernier : elle tournait encore chez `s1` pendant que les
trois autres passaient chez `s2`, et elle a abouti. `s1` peut maintenant passer en
`maint` et être arrêté. Garde le décor pour la suite.

## Idée reçue

« La sonde de santé suffit : j'arrête le serveur et le répartiteur le retirera. » La sonde
met plusieurs secondes à voir la panne, pendant lesquelles une partie des nouvelles
requêtes part vers un serveur mort. Les requêtes en cours, elles, sont coupées net. La
sonde sert à détecter l'imprévu ; un retrait prévu se fait par le drainage.

## Relances probables

- **Comment choisis-tu le délai de désinscription ?** D'après la durée de la plus longue
  requête légitime, mesurée dans les journaux, avec une marge. Pour des WebSockets qui
  durent des heures, on prévient plutôt les clients de se reconnecter.
- **Que fait le serveur drainé de ses connexions keep-alive ?** Il doit les fermer, avec
  `Connection: close` sur la dernière réponse, sinon la course décrite dans
  [[lb-timeouts]] produit des erreurs au moment de l'arrêt.
- **Et dans Kubernetes, qui draine ?** Le Pod sort des EndpointSlices quand il passe à
  `Terminating`, pendant que le conteneur reçoit `SIGTERM` ; tout l'enjeu est l'ordre des
  deux, voir [[pod-arret-sans-perte]].

## Sources

- #link https://docs.haproxy.org/2.8/management.html#9.3-set%20server — HAProxy 2.8, guide de gestion, « set server … state » : `drain` retire le serveur de la répartition en gardant les sondes et les connexions persistantes, `maint` coupe tout.
- #link https://docs.haproxy.org/2.8/management.html#9.3-shutdown%20sessions%20server — HAProxy 2.8, « shutdown sessions server » : couper les sessions restantes d'un serveur.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html — AWS, attributs d'un groupe de cibles : délai de désinscription de 300 secondes par défaut, état initial `draining`.
- #link https://www.rfc-editor.org/rfc/rfc9112.html#section-9.6 — RFC 9112, section 9.6 : l'option `close` annonce que la connexion sera fermée après la réponse.
