# Moteur du simulateur réseau (NetSim) — référence de l'API

Ce document décrit tout ce que l'interface et les exercices peuvent utiliser du moteur
`theme/sim/engine.js`. Ce qui n'y figure pas est interne et peut changer. Le moteur ne
touche jamais au DOM : il reçoit une topologie en JSON, simule le trafic et renvoie des
objets JSON (résultats, événements pas à pas, diagnostics). L'affichage est entièrement
du ressort de l'interface.

Le comportement suit le noyau Linux (pile IPv4, netfilter et conntrack, WireGuard, xfrm),
glibc pour la résolution de noms, OpenSSL et curl pour TLS, BIND pour les zones DNS, et
le modèle AWS VPC pour la partie cloud. Chaque écart volontaire est listé à la section
« Simplifications ». Les comportements observables sont rejoués dans de vrais namespaces
réseau par `tools/oracle_netns.py` ; le résultat est dans `verification/oracle-reseau.json`.

## Sommaire

1. Chargement
2. Vue d'ensemble
3. Topologie (schéma JSON)
4. Le réseau construit : `NetSim.build` et la classe `Net`
5. Opérations : ping, traceroute, TCP, UDP, routes, paquets forgés
6. DNS : dig, getent, cache
7. HTTP et TLS : curl, proxys, répartiteurs, sondes de santé
8. Événements pas à pas
9. Diagnostics et indices gradués
10. Lint, objectifs et évaluation d'exercice
11. Cloud (modèle AWS VPC)
12. Modules utilitaires : `ip`, `netfilter`, `dns`, `tls`, `tunnels`, `render`
13. Fidélité : ce qui est modélisé, avec les sources
14. Simplifications
15. Tests et oracle
16. Annexe : catalogue des diagnostics

---

## 1. Chargement

Navigateur : `<script src="theme/sim/engine.js"></script>` expose `window.NetSim`.
Node : `const NetSim = require('./theme/sim/engine.js')`. Le fichier n'a aucune
dépendance. `NetSim.version` vaut `'1.1.0'` (1.0.0 avant les corrections de la vérification adverse du 2026-12-04).

## 2. Vue d'ensemble

| Point d'entrée | Rôle |
|---|---|
| `NetSim.build(topologie, options)` | construit un réseau simulé (`Net`) à partir d'une topologie JSON |
| `net.ping / traceroute / tcp / udp / send` | font circuler des paquets et renvoient un résultat avec ses événements |
| `net.routeGet / routes / arpTable / macTable / conntrack / pmtuCache / counters / wgPeers` | lisent la configuration et l'état (caches, tables) |
| `net.dig / resolve / dnsCache / updateRecord` | DNS : requêtes, résolution glibc, cache du résolveur, modification d'une zone |
| `net.http / health` | HTTP(S) avec curl comme référence, proxys L4/L7, sondes de santé |
| `NetSim.lint(topologie)` | incohérences repérées sans envoyer de trafic, localisées |
| `NetSim.goals.check(net, objectif)`, `NetSim.goals.calc(question, réponse)` | vérifient un objectif d'exercice |
| `NetSim.exercise.evaluate(exercice, réponse)` | évalue un exercice entier (lint puis objectifs) |
| `NetSim.cloud.evaluate(modèle, flux)`, `NetSim.cloud.lint(modèle)` | évaluation d'un flux dans un VPC |
| `NetSim.ip`, `NetSim.netfilter`, `NetSim.dns`, `NetSim.tls`, `NetSim.tunnels` | calculs et analyseurs utilisables seuls |
| `NetSim.render.*` | sorties de terminal (ping, traceroute, ip route get, nc, dig, getent, curl) |
| `NetSim.diag` | catalogue des diagnostics et de leurs trois indices |

Toutes les opérations sont synchrones. Le temps est simulé : `net.now` compte les
secondes écoulées depuis la construction, chaque opération l'avance de sa durée
simulée, et `net.advance(s)` le fait avancer à la main (pour faire expirer un cache ARP,
DNS, PMTU ou une entrée conntrack).

## 3. Topologie (schéma JSON)

Une topologie est un objet `{ nodes, links, pki?, date? }`. Elle n'est jamais modifiée
par le moteur. `NetSim.topology.normalize(t)` renvoie `{ topology, errors }`, une copie
complétée par les valeurs par défaut décrites ci-dessous et la liste des erreurs de forme.

Exemple minimal (deux réseaux reliés par un routeur) :

```json
{
  "nodes": [
    { "id": "h1", "x": 80, "y": 120, "interfaces": [{ "name": "eth0", "addresses": ["10.0.1.10/24"] }],
      "routes": [{ "to": "default", "via": "10.0.1.1" }] },
    { "id": "r1", "type": "router", "x": 260, "y": 120,
      "interfaces": [{ "name": "eth0", "addresses": ["10.0.1.1/24"] }, { "name": "eth1", "addresses": ["10.0.2.1/24"] }] },
    { "id": "h2", "x": 440, "y": 120, "interfaces": [{ "name": "eth0", "addresses": ["10.0.2.10/24"] }],
      "routes": ["default via 10.0.2.1"], "services": [{ "type": "http", "port": 80 }] }
  ],
  "links": [{ "a": "h1:eth0", "b": "r1:eth0" }, { "a": "r1:eth1", "b": "h2:eth0" }]
}
```

### 3.1 Nœuds

| Champ | Défaut | Sens |
|---|---|---|
| `id` | obligatoire | identifiant unique, utilisé partout (événements, diagnostics, `addressOf`) |
| `type` | `'host'` | `host`, `server`, `router`, `firewall` (machines IP) ou `switch` |
| `label` | `id` | nom affiché |
| `x`, `y` | `0` | position pour l'interface ; le moteur les conserve sans les lire |
| `interfaces` | `[]` | voir 3.2 ; une interface `lo` 127.0.0.1/8 est ajoutée si absente |
| `routes` | `[]` | voir 3.3 |
| `ipForward` | `true` pour `router` et `firewall`, sinon `false` | `net.ipv4.ip_forward` |
| `rpFilter` | `0` | `net.ipv4.conf.*.rp_filter` : 0 (aucun), 1 (strict), 2 (lâche) |
| `firewall` | absent (aucune règle, tout passe) | règles iptables, voir 3.5 |
| `services` | `[]` | programmes à l'écoute, voir 3.4 |
| `dns` | voir 3.6 | resolv.conf, hosts, nsswitch du nœud |
| `trust` | `[]` | identifiants des certificats d'autorité de confiance (magasin du client TLS) |
| `ipsec` | absent | SA et politiques xfrm, voir 3.7 |

Un commutateur (`type: 'switch'`) a des `ports` au lieu d'interfaces et `ageing`
(durée de vie des entrées de la table MAC, 300 s par défaut). Chaque port est une
chaîne (son nom) ou `{ name, mode, vlan, vlans, native, mtu }` :

| Champ de port | Défaut | Sens |
|---|---|---|
| `mode` | `'access'` | `access` (un seul VLAN, trames non étiquetées) ou `trunk` (802.1Q) |
| `vlan` | `1` | VLAN d'un port d'accès |
| `vlans` | `'all'` | VLAN autorisés sur un trunk (liste de numéros) |
| `native` | `1` | VLAN natif d'un trunk (trames non étiquetées) ; `null` : aucun |
| `mtu` | `1500` | MTU du port |

### 3.2 Interfaces

Chaque interface est une chaîne (son nom) ou un objet :

| Champ | Défaut | Sens |
|---|---|---|
| `name` | obligatoire | `eth0`, `eth0.10`, `wg0`, `gre1`… |
| `kind` | déduit du nom | `eth`, `lo`, `vlan` (nom `parent.N`), `gre`, `ipip`, `wireguard` |
| `addresses` | `[]` | adresses CIDR (`'10.0.1.10/24'`) ; le préfixe est obligatoire |
| `mtu` | eth 1500, lo 65536, gre 1476, ipip 1480, wireguard 1420, vlan 1500 | MTU |
| `up` | `true` | interface administrativement active |
| `mac` | déterministe (dérivée de nœud et interface, bit « administrée localement ») | adresse MAC |
| `parent`, `vlan` | déduits de `parent.N` | sous-interface 802.1Q |
| `local`, `remote`, `ttl` | — | GRE et IPIP : extrémités du tunnel ; `ttl` 0 = hérité du paquet intérieur |
| `privateKey`, `listenPort`, `peers` | — | WireGuard, voir ci-dessous |

WireGuard : les clés sont des étiquettes. La `publicKey` d'un pair doit être égale à la
`privateKey` de l'interface en face. Chaque pair est
`{ publicKey, endpoint: 'ip:port', allowedIPs: ['cidr', …], persistentKeepalive, name }`.
Comme dans `wg(8)`, AllowedIPs sert dans les deux sens : en sortie, il choisit le pair
(plus long préfixe) ; en entrée, il refuse un paquet déchiffré dont la source n'est pas
dans les AllowedIPs du pair qui l'a envoyé. Un pair sans `endpoint` apprend celui de son
interlocuteur à la première poignée de main reçue (itinérance).

### 3.3 Routes

Une route est un objet `{ to, via, dev, metric, src, type, onlink }` ou une chaîne au
format d'`ip route` : `'10.9.0.0/16 via 10.0.1.254 dev eth0 metric 100'`,
`'default via 10.0.1.1'`, `'blackhole 10.66.0.0/16'`. `to: 'default'` vaut `0.0.0.0/0`.
`type` vaut `unicast` (défaut), `unreachable`, `prohibit` ou `blackhole`.

Les routes connectées (une par adresse, `proto kernel scope link`) sont créées comme par
le noyau ; une adresse en /32 n'en crée pas. Une route statique est refusée avec le
message exact du noyau quand sa passerelle n'est pas joignable sur un lien
(`Error: Nexthop has invalid gateway.`), quand le préfixe a des bits d'hôte
(`Error: Invalid prefix for given prefix length.`) ou quand elle existe déjà
(`RTNETLINK answers: File exists`). Une passerelle égale à l'adresse de diffusion d'un
sous-réseau relié est refusée de la même façon (`Nexthop has invalid gateway`), car la
route vers elle est de type broadcast ; l'adresse de réseau, elle, est acceptée. Avec
`onlink`, une passerelle locale ou de diffusion est refusée aussi. Une route refusée
n'existe pas pour la simulation ; `net.routes(id).erreurs` et `NetSim.lint` la signalent.

Diffusions (Linux 6.8 et 6.17, `ip route show table local`) : seule l'adresse de
diffusion d'un sous-réseau (`préfixe | ~masque`) et la diffusion limitée
`255.255.255.255` sont des diffusions. L'adresse de réseau est une adresse unicast
ordinaire : un ping vers elle attend une réponse ARP qui ne vient pas
(`Destination Host Unreachable`).

### 3.4 Services

Un service est un programme à l'écoute : `{ type, proto, port, bind, name, … }`.
`bind` vaut `'0.0.0.0'` par défaut (toutes les adresses) ; `'127.0.0.1'` restreint
l'écoute à la boucle locale, et un client distant reçoit alors un RST (TCP) ou un
« port unreachable » (UDP), avec le diagnostic `ECOUTE_RESTREINTE`.

| `type` | Comportement | Champs propres |
|---|---|---|
| `generic` (défaut) | TCP : accepte la connexion ; UDP : reçoit sans répondre | — |
| `echo` | renvoie ce qu'il reçoit (UDP ou TCP) | — |
| `http`, `https` | serveur web statique ; `https` = `http` + `tls` | `routes`, `vhosts`, `body`, `tls`, `plain` |
| `proxy` | mandataire inverse ; `mode: 'l7'` (défaut, HTTP) ou `'l4'` (TCP, TLS passe tel quel) | `routes`, `backends`, `healthCheck`, `timeout`, `backendTls`, `backendInsecure`, `tls` |
| `lb` | synonyme de `proxy` en `mode: 'l4'` | idem |
| `dns` | serveur DNS (UDP 53 et son jumeau TCP 53) | `zones`, `recursion`, `roots`, `forwarders`, `allowRecursion` |

Ports par défaut : `dns` 53 ; `http` et `proxy` 80, ou 443 avec `tls`.

HTTP : `routes` est une liste `{ path, host, status, body, redirect }` (le plus long
préfixe de chemin gagne, `host` accepte un joker `*.exemple.com`) ; `vhosts` est une liste
`{ names, routes }` choisie d'après l'en-tête Host (le premier vhost sert par défaut,
comme nginx). Sans `routes`, le service répond 200 avec `body`.

TLS : `tls: { cert, sni: { 'nom': 'idCertificat' }, chain: ['idIntermédiaire'] }`.
Le serveur choisit le certificat d'après le SNI (nom exact, puis joker), sinon `cert`.
`chain` liste les intermédiaires envoyés avec le certificat. Une requête en clair sur
un port TLS reçoit `400` (« The plain HTTP request was sent to HTTPS port », comme
nginx), sauf si `plain: true`.

Proxy : `backends` est une liste `'nœud:port'`, `'ip:port'` ou `{ address, name }` ;
chaque route peut avoir ses propres `backends`. `healthCheck` vaut `{ type: 'tcp' }` par
défaut, ou `{ type: 'http', path, expect: 200, host, timeout, tls }`. Le proxy L7 ajoute
`X-Forwarded-For`, choisit un serveur en tourniquet parmi ceux en service, et répond
`502` (amont qui refuse ou répond mal), `503` (aucun amont en service) ou `504` (amont
muet au-delà de `timeout`, 3 s par défaut).

DNS : `zones` est une liste de fichiers de zone au format BIND (texte avec `$ORIGIN`,
`$TTL`, `@`, parenthèses, commentaires) ou d'objets `{ origin, ttl, records: [{ name,
type, value, ttl }] }`. `recursion: true` en fait un résolveur récursif qui part des
`roots` (`[{ name, ip }]`) ; `forwarders: ['ip', …]` le fait relayer ;
`allowRecursion: ['cidr', …]` limite les clients autorisés (les autres reçoivent
REFUSED). Types gérés : A, AAAA, NS, CNAME, SOA, MX, TXT, PTR, SRV.

### 3.5 Pare-feu (`firewall`)

Une liste de lignes ou un texte, au format `iptables-save` (`*filter`, `:INPUT ACCEPT
[0:0]`, `-A …`, `COMMIT`) ou en commandes (`-t nat -A POSTROUTING -o eth1 -j MASQUERADE`,
`-P FORWARD DROP`, `-N MACHAINE`, avec ou sans `iptables` devant). Tables : raw, mangle,
nat, filter. L'analyse suit `iptables` 1.8 : chaque ligne refusée l'est avec un message
proche de celui d'iptables et son numéro (`NetSim.netfilter.parse(t).errors`).

Correspondances : `-p` (tcp, udp, icmp, all, numéro), `-s`, `-d` (avec `!`), `-i`, `-o`
(avec `+`), `--sport`, `--dport`, `-m multiport --dports/--sports/--ports`,
`-m conntrack --ctstate` et `-m state --state` (NEW, ESTABLISHED, RELATED, INVALID,
UNTRACKED), `--icmp-type` (noms et numéros), `--syn`, `--tcp-flags`, `-m comment`,
`-m policy --dir in|out --pol ipsec|none`, `-m limit` (accepté, sans effet).
Cibles : ACCEPT, DROP, REJECT (`--reject-with` icmp-net/host/port/proto-unreachable,
icmp-net/host-prohibited, icmp-admin-prohibited, tcp-reset), RETURN, LOG, SNAT
(`--to-source`), DNAT (`--to-destination`), MASQUERADE (`--to-ports`), REDIRECT
(`--to-ports`), TCPMSS (`--set-mss`, `--clamp-mss-to-pmtu`), NOTRACK (table raw),
chaînes utilisateur par `-j` et `-g`.

### 3.6 Résolution de noms du nœud (`dns`)

| Champ | Défaut | Équivalent |
|---|---|---|
| `nameservers` | `[]` | lignes `nameserver` de resolv.conf (dans l'ordre) |
| `search` | `[]` | ligne `search` |
| `ndots` | `1` | `options ndots:N` |
| `timeout` | `5` | `options timeout:N` (secondes par essai) |
| `attempts` | `2` | `options attempts:N` (tours de la liste des serveurs) |
| `hosts` | `[]` | /etc/hosts : texte, liste de lignes, ou liste `{ ip, names }` |
| `nsswitch` | `['files', 'dns']` | ligne `hosts:` de /etc/nsswitch.conf |

### 3.7 IPsec (`ipsec`)

`{ states: [...], policies: [...] }`, comme `ip xfrm state` et `ip xfrm policy` :

- un état (SA) est `{ src, dst, proto: 'esp', spi, mode: 'tunnel', aead }` ; `aead`
  vaut `'rfc4106(gcm(aes))'` par défaut (IV 8 octets, bloc 4, ICV 16) ; un algorithme
  contenant `cbc` prend IV 16 et bloc 16 ; `ivLen`, `blockSize`, `icvLen` forcent ces
  valeurs ;
- une politique est `{ dir: 'out'|'in'|'fwd', src, dst, proto, priority, action:
  'allow'|'block', tmpl: { src, dst, proto: 'esp', mode: 'tunnel' } }`. La plus petite
  `priority` gagne. Une politique sortante avec `tmpl` chiffre ; une politique `in` ou
  `fwd` avec `tmpl` exige que le paquet soit arrivé chiffré par une SA correspondante.

### 3.8 Liens, PKI et date

`links` : `{ id, a: 'nœud:interface', b: 'nœud:interface' }` (identifiant `l1`, `l2`…
par défaut). Une interface ne peut appartenir qu'à un lien.

`pki.certificates` : `{ id, subject: 'CN=…', san: ['DNS:www.exemple.com', 'IP:10.0.0.5'],
issuer: 'idÉmetteur', ca: true|false, notBefore, notAfter }`. Un certificat sans
`issuer` (ou dont l'émetteur est lui-même) est auto-signé. Les dates sont en ISO 8601.

`date` : date simulée pour les contrôles de validité TLS (défaut `2026-06-01T12:00:00Z`).
Elle peut aussi être passée à `NetSim.build(t, { date })`.

## 4. Le réseau construit

`const net = NetSim.build(topologie, { now: 0, date: '…' })` (équivalent : `new
NetSim.Net(topologie, options)`).

| Membre | Sens |
|---|---|
| `net.topology` | la topologie normalisée |
| `net.now` | horloge simulée en secondes |
| `net.date` | date simulée (TLS) |
| `net.advance(s)` | avance l'horloge de `s` secondes, renvoie la nouvelle valeur |
| `net.reset()` | vide tout l'état (caches ARP et DNS, table MAC, conntrack, PMTU, sessions WireGuard, compteurs) |
| `net.addressOf(cible)` | adresse d'une cible : une adresse IPv4, `'nœud'` (première adresse hors lo) ou `'nœud:interface'` |
| `net.routes(id)` | `{ routes: [{ to, via, dev, metric, type, proto, src, champ, texte }], erreurs: [{ champ, code, message }] }` ; les routes sont dans l'ordre d'`ip route show` (adresse de réseau croissante, préfixe le plus long d'abord, puis métrique) et `texte` reprend sa ligne : `192.0.2.1 dev eth0 scope link` (route d'hôte sans `/32`), `10.20.0.0/16 dev eth0 scope link src 10.1.1.5`, `10.21.0.0/16 via 10.1.1.1 dev eth0 src 10.1.1.5 metric 7`, `10.7.0.0/16 via 10.8.0.1 dev eth0 onlink` |
| `net.arpTable(id)` | `[{ interface, ip, mac, etat }]` (etat `REACHABLE` pour une entrée confirmée par une réponse, `STALE` pour une entrée apprise d'une requête reçue, comme `arp_process`, `FAILED` après un échec) |
| `net.macTable(id)` | table MAC d'un commutateur : `[{ vlan, mac, port, age }]` (entrées plus vieilles que `ageing` exclues) |
| `net.conntrack(id)` | `[{ proto, etat, assure, origine, retour, snat, dnat, expire_dans }]`, comme `conntrack -L`. TCP : `etat` est l'état du suivi (`SYN_SENT`, `SYN_RECV`, `ESTABLISHED`, `FIN_WAIT`, `CLOSE_WAIT`, `LAST_ACK`, `TIME_WAIT`, `CLOSE`). UDP, ICMP et autres : `UNREPLIED` (aucune réponse), `SEEN_REPLY` (réponse vue, délai court de 30 s), `ASSURED` (UDP encore actif deux secondes après le premier paquet : délai de 120 s). `assure` vaut vrai pour `[ASSURED]` |
| `net.pmtuCache(id)` | `[{ destination, mtu, expire_dans }]`, comme `ip route get` après un « frag needed » |
| `net.counters(id)` | compteurs de paquets, comme `iptables -L -v` : `{ 'table/CHAINE': { regles: [n1, n2, …], politique: n } }` pour chaque chaîne d'une table configurée, même jamais traversée ; `regles[i]` compte les paquets qui ont correspondu à la règle i+1 (zéro s'il n'y en a pas eu) ; `politique` vaut `null` pour une chaîne utilisateur. Une chaîne de base vide de politique ACCEPT n'est pas parcourue et compte zéro (iptables-nft ne la crée qu'à sa première règle) |
| `net.wgPeers(id, interface?)` | `[{ interface, cle, endpoint, session }]`, comme `wg show` |

L'état (caches, conntrack…) persiste d'une opération à l'autre sur le même `net`,
exactement comme sur une vraie machine : un deuxième ping ne refait pas d'ARP.

## 5. Opérations

Chaque opération renvoie un objet avec au moins :

| Champ | Sens |
|---|---|
| `type` | `ping`, `traceroute`, `tcp`, `udp`, `envoi`, `dig`, `A`/`AAAA` (getent), `http` |
| `ok` | l'opération a réussi au sens de l'outil (réponse reçue, connexion établie…) |
| `diagnostic` | `null` si `ok`, sinon le diagnostic principal (section 9) |
| `evenements` | trace pas à pas (section 8) |
| `diagnostics` | tous les diagnostics émis pendant l'opération, dans l'ordre |
| `duree_ms` | durée simulée de l'opération |

### 5.1 `net.ping(de, vers, options)`

`de` est un identifiant de nœud, `vers` une cible (`addressOf`). Options : `count` (1),
`size` (56 octets de données, soit 84 octets IP), `ttl` (64), `pmtudisc`
(`'want'` défaut, `'do'`, `'dont'`, `'probe'` : l'option `-M` de ping), `src` (l'option
`-I` avec une adresse), `broadcast` (l'option `-b` : autorise une destination de
diffusion).

Résultat : `{ de, vers, source, taille, envoyes, recus, reponses, demarrage, errno }`.
`source` reprend l'option `src` (en-tête `PING … from 10.0.0.5 : 56(84) bytes of data.`).
`demarrage` contient le message d'erreur quand ping ne peut même pas démarrer, et
`errno` n'existe que dans ce cas :

| Cause | `demarrage` | `errno` | Diagnostic |
|---|---|---|---|
| pas de route | `ping: connect: Network is unreachable` | `ENETUNREACH` | `PAS_DE_ROUTE` |
| `src` absente des interfaces du nœud | `ping: bind: Cannot assign requested address` | `EADDRNOTAVAIL` | `SOURCE_NON_LOCALE` |
| destination de diffusion sans `broadcast` (dirigée d'un sous-réseau relié, ou `255.255.255.255`) | `ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules` | `EACCES` | `DIFFUSION_SANS_OPTION` |
| route `prohibit` | même message que la ligne précédente (iputils l'affiche pour tout `EACCES`) | `EACCES` | `ROUTE_INTERDITE` |

Avec `broadcast: true`, la requête part en diffusion et les hôtes l'ignorent
(`icmp_echo_ignore_broadcasts = 1`). Chaque élément de `reponses` :

| `statut` | Champs |
|---|---|
| `reponse` | `depuis`, `ttl`, `octets` |
| `erreur-icmp` | `depuis`, `icmp: { type, code, mtu, libelle }` (« Destination Host Unreachable », « Time to live exceeded », « Frag needed and DF set (mtu = 1400) »…) ; `sendmsg` (errno) quand l'ICMP est né sur le nœud lui-même pendant un envoi qui a échoué |
| `erreur-locale` | `errno`, `message`, `mtu` (EMSGSIZE : « ping: local error: message too long, mtu=1400 ») |
| `delai` | aucune réponse |

Ce que ping affiche pour une erreur locale, relevé avec iputils 20240117 (oracle s11,
s12, s14, s21) :

| Cause | `reponses[i]` | Lignes affichées | Compté dans `+N errors` |
|---|---|---|---|
| paquet plus grand que la MTU du chemin avec `-M do` | `erreur-locale`, `EMSGSIZE` | `ping: local error: message too long, mtu=1400` | oui |
| trame trop grande pour la veth d'en face, voisin déjà résolu | `erreur-locale`, `ENOBUFS` | `ping: sendmsg: No buffer space available` | non |
| WireGuard sans pair ou sans endpoint | `erreur-icmp` + `sendmsg: 'ENOKEY'` ou `'EDESTADDRREQ'` | `From <source> icmp_seq=1 Destination Host Unreachable` puis `ping: sendmsg: Required key not available` | oui (l'ICMP) |
| règle OUTPUT `REJECT` | `erreur-icmp` + `sendmsg: 'EPERM'` | `From <source> icmp_seq=1 Destination Port Unreachable` puis `ping: sendmsg: Operation not permitted` | oui (l'ICMP) |
| règle OUTPUT `DROP` | `erreur-locale`, `EPERM` | aucune (la file d'erreurs est vide, iputils se tait) | non |

### 5.2 `net.traceroute(de, vers, options)`

Options : `proto` (`'udp'` défaut, ports 33434 et suivants ; `'icmp'` = `-I` ; `'tcp'` =
`-T`, port 80), `maxHops` (30), `firstTtl` (1), `port`, `src`. Une sonde par saut
(`-q 1`), paquets de 60 octets.

Résultat : `{ proto, sauts: [{ ttl, adresse, annotation, atteint, erreur }], atteint }`.
`adresse` est `null` pour une étoile. `annotation` vaut `!N`, `!H`, `!P`, `!X`, `!F-1400`
ou `!S`, comme traceroute.

### 5.3 `net.tcp(de, vers, port, options)`

Établit une connexion (poignée de main SYN, SYN-ACK, ACK), puis la ferme comme `nc -z`.
Options : `sport` (`nc -p`), `src` (`nc -s`), `timeout` (secondes, 3 par défaut, comme
`nc -w 3`), `envoi: true` (envoie ensuite un segment de taille maximale du client vers
le serveur), `reception: true` (même chose du serveur vers le client), `garder: true`
(laisse la connexion ouverte au lieu de la fermer). `envoi` et `reception` révèlent un
trou noir de MTU : la poignée de main passe, les gros segments non.

Avant tout envoi, la socket se lie comme `inet_bind` : une adresse `src` absente des
interfaces donne `EADDRNOTAVAIL` (`nc: bind failed: Cannot assign requested address`,
diagnostic `SOURCE_NON_LOCALE`) ; un `sport` déjà tenu par un service TCP du nœud à
l'écoute sur une adresse qui recouvre `src` donne `EADDRINUSE` (`nc: bind failed: Address
already in use`, diagnostic `PORT_SOURCE_OCCUPE`), même avec SO_REUSEADDR. Rien ne part.

Fermeture (sans `garder`) : le client envoie FIN-ACK ; le service ferme dès qu'il lit la
fin du flux, et le noyau du serveur joint son FIN à l'ACK (un seul FIN-ACK) ; le client
répond par le dernier ACK. Un pare-feu suivi passe l'entrée en `TIME_WAIT` (120 s) ; sa
règle ESTABLISHED compte 5 paquets en FORWARD (SYN-ACK, ACK, deux FIN-ACK, ACK), comme
mesuré sur Linux 6.8 (`[5:268]`). Une connexion ouverte par `net.http` ou une sonde de
santé n'est pas fermée.

Sans réponse, le SYN est réémis comme le fait le noyau depuis Linux 6.5 : les
`tcp_syn_linear_timeouts = 4` premières réémissions gardent le RTO initial de 1 s, les
suivantes le doublent (1, 2, 3, 4, 5, puis 7 s après le premier), tant que `timeout`
n'est pas atteint (6 réémissions au plus). Les compteurs du pare-feu voient donc 2 SYN
pour `timeout: 2`, 3 pour `timeout: 3`, 5 pour `timeout: 5` (mesuré : `nc -w 3` et `nc -w
5` sur Linux 6.8 et 6.17). Si son SYN-ACK s'est perdu, le serveur le réémet à chaque SYN
réémis (`inet_rtx_syn_ack`). Une erreur d'émission
locale (`EPERM` d'une règle OUTPUT qui jette, `ENOKEY`, `ENOBUFS`) n'interrompt pas
`connect()` : seuls un RST, un ICMP reçu ou le délai concluent. Une erreur qui arrive
après le délai reste rapportée (l'échec ARP prend 3 s : passer `timeout: 5` pour imiter
une vraie attente de 5 s).

Résultat : `{ port, etat, errno, icmp, serveur, source_vue, envoi, reception }`. `port`,
`etat` et `errno` existent toujours ; `serveur` et `source_vue` seulement si la connexion
s'établit, `icmp` seulement si une erreur ICMP l'a fait échouer, `envoi` et `reception`
seulement avec les options du même nom.

| `etat` | Sens |
|---|---|
| `connecte` | connexion établie ; `serveur: { noeud, service, pair_vu, local }`, `source_vue` (adresse vue par le serveur, après NAT) |
| `erreur` | `errno` : `ECONNREFUSED` (RST), `EHOSTUNREACH`, `ENETUNREACH`, `EACCES`… (ICMP ou erreur locale), `EADDRNOTAVAIL` ou `EADDRINUSE` (bind refusé) |
| `delai` | aucune réponse (`ETIMEDOUT`) |
| `bloque` | connexion établie mais `envoi` ou `reception` échoue (trou noir de MTU) |

### 5.4 `net.udp(de, vers, port, options)`

Envoie un datagramme. Options : `sport`, `src`, `taille` (32 octets de données). Une
adresse `src` absente des interfaces est refusée au bind comme pour TCP (`EADDRNOTAVAIL`,
état `erreur`, `nc: bind failed: Cannot assign requested address`).

| `etat` | Sens |
|---|---|
| `reponse` | un service `echo` (ou DNS) a répondu ; `depuis`, `serveur` |
| `delai` | aucune réponse ; `livre` dit si le datagramme est arrivé à un service |
| `refuse` | ICMP « port unreachable » reçu (`errno: 'ECONNREFUSED'`) |
| `injoignable` | autre erreur ICMP |
| `erreur` | erreur locale (pas de route…) |

Pour UDP, `ok` vaut vrai dès que le datagramme est livré au service.

### 5.5 `net.routeGet(noeud, destination, options)`

Équivalent d'`ip route get`. Options : `from` (adresse source), `iif` (interface
d'entrée : décision pour un paquet reçu). Résultat :
`{ noeud, destination, from, route_type, dev, via, src, iif, pmtu, route, champ }` ou
`{ erreur, message, diagnostic? }`. `champ` désigne la route de la topologie utilisée
(`routes[2]`), `null` pour une route connectée. `pmtu: { mtu, expires }` (secondes
restantes) décrit une exception PMTU en cache, en sortie seulement.

Avec `iif`, le moteur suit `ip_route_input_slow` puis `fib_validate_source` :

| Cas | Résultat |
|---|---|
| pas de `from` (source 0.0.0.0), source multicast, de boucle locale ou appartenant au nœud | `RTNETLINK answers: Invalid argument` (`EINVAL`) |
| `ip_forward = 0` et destination non locale | `RTNETLINK answers: No route to host` |
| pas de route | `RTNETLINK answers: Network is unreachable` |
| route `unreachable`, `prohibit`, `blackhole` | `No route to host`, `Permission denied`, `Invalid argument` |
| rp_filter refuse la source (pas de route vers elle ; en mode 1, route par une autre interface) | `RTNETLINK answers: Invalid cross-device link` (`EXDEV`), `diagnostic` `RP_FILTER` |

`NetSim.render.route` reproduit iproute2 6.1 : `10.0.2.10 via 10.0.1.1 dev eth0 src
10.0.1.10` puis `    cache` ; avec `from` : `10.0.2.10 from 10.0.1.10 via 10.0.1.1 dev
eth0` (plus de `src`) ; en entrée : `10.0.2.10 from 10.0.1.10 dev eth1` puis `    cache iif
eth0` ; adresse locale : `local 10.0.1.10 dev lo src 10.0.1.10` puis `    cache <local>` ;
exception PMTU : `    cache expires 599sec mtu 1400`. Diffusion (`route_type:
'broadcast'`) : `broadcast 10.0.1.255 dev eth0 src 10.0.1.10` puis `    cache <local,brd>` ;
`255.255.255.255` sort sans passerelle par l'interface de la route qui la couvre
(souvent la route par défaut), et sans aucune route donne `Network is unreachable` ;
en entrée, une diffusion d'un sous-réseau relié est livrée localement, jamais relayée
(`bc_forwarding = 0`) : `broadcast 10.0.2.255 from 10.0.1.10 dev lo` puis `    cache
<local,brd> iif eth0`. `iif` n'existe dans le résultat qu'avec l'option du même nom. Le `uid` n'est pas affiché, ni
`table local` (iproute2 ne l'ajoute que si des règles `ip rule` personnalisées séparent
la table locale de la table principale).

### 5.6 `net.send(de, paquet)` : paquet forgé

Comme hping3 ou scapy : `{ dst, proto: 'tcp'|'udp'|'icmp', flags: 'S'|'SA'|'A'|'R'|'F'…,
sport, dport, ttl, size, df, src, icmpType, icmpCode }`. Les nœuds traversés réagissent
normalement (RST d'un hôte sans connexion, ICMP, conntrack INVALID…). Résultat :
`{ de, vers, recus: [{ src, proto, resume, paquet }], ok }` où `recus` liste ce qui
revient à l'émetteur (`resume` : `'TCP RST'`, `'Time to live exceeded'`…).

## 6. DNS

### 6.1 `net.dig(de, nom, type, options)`

Requête DNS directe, comme `dig`. Options : `server` (adresse ; défaut : premier
`nameserver` du nœud), `norecurse` (`+norecurse`), `trace` (`+trace` : suit la
délégation depuis la racine), `timeout`, `port`, `reverse` (`-x` : `nom` est une
adresse). Résultat :

`{ question: { nom, type }, serveur, statut, drapeaux, reponse, autorite, additionnel,
etapes, id, taille, depuis }`. `statut` vaut `NOERROR`, `NXDOMAIN`, `SERVFAIL`,
`REFUSED` ou `DELAI`. Une réponse NOERROR sans enregistrement du type demandé est un
NODATA. Les enregistrements sont `{ name, ttl, class, type, data }`. `etapes` détaille la
récursion (`{ serveur, ip, zone, question, resultat }`).

### 6.2 `net.resolve(de, nom, options)`

Ce que fait une application qui appelle glibc. `mode: 'ahostsv4'` (défaut, comme
`getent ahostsv4` : getaddrinfo en IPv4) ou `'hosts'` (comme `getent hosts` : AAAA puis
A). Suit nsswitch (`files` puis `dns`), le fichier hosts, puis l'algorithme de
recherche de resolv.conf (`ndots`, `search`). Résultat : `{ nom, mode, adresses, canon,
alias, source ('files'|'dns'|'litteral'), nom_interroge, essais, serveur, statut }`.
`statut` n'existe qu'en cas d'échec ; `canon` et `alias` qu'en cas de succès par `files`
ou `dns` ; `nom_interroge` et `serveur` qu'en cas de succès par `dns`.
`NetSim.render.getent` affiche, en mode `hosts`, une ligne par adresse avec le nom
canonique et les alias (comme `print_hosts` de getent).

Diagnostic d'un échec : `DNS_RECHERCHE` seulement quand la liste de recherche a choisi
les noms interrogés (le nom tapé a moins de points que `ndots` et pas de point final,
donc il n'a pas été essayé tel quel en premier) ; sinon `DNS_NXDOMAIN` ou `DNS_NODATA`
selon la réponse au nom tel quel.

### 6.3 Cache et zones

`net.dnsCache(id)` : contenu du cache d'un résolveur, `[{ nom, type, negatif, valeurs,
ttl_restant }]`. Les entrées expirent avec `net.advance`. Le TTL négatif suit la
RFC 2308 (minimum du TTL du SOA et de son champ minimum).

`net.updateRecord(id, origine, { name, type, value|values, ttl })` remplace un jeu
d'enregistrements dans une zone du serveur `id`, sans toucher aux caches : c'est ainsi
qu'un exercice montre une réponse périmée servie par un cache.

## 7. HTTP et TLS

### 7.1 `net.http(de, url, options)`

Comme curl. Options : `resolve: { 'hôte': 'ip' }` (`--resolve`), `insecure` (`-k`),
`method`, `connectTimeout`. Résultat :

`{ url, statut, corps, chemin, tls, erreur, serveur, amont, adresse, port, resolution }`.

- `erreur: { code, message }` reprend le code de sortie et le message de curl :
  `(6) Could not resolve host`, `(7) Failed to connect … Connection refused`,
  `(28) … timed out`, `(35)` (TLS sur un port en clair : `wrong version number`),
  `(52) Empty reply from server`, `(60) SSL certificate problem: …`.
- `tls: { certificat, choix, chaine, ancre, erreurs, ok }` : certificat choisi (et
  pourquoi : `SNI …` ou `défaut`), chaîne construite, ancre de confiance.
- `serveur: { noeud, service, source_vue, via }` ; `amont: { serveur, statut,
  source_vue, x_forwarded_for }` quand un proxy L7 a relayé.
- `chemin` : la suite des nœuds applicatifs traversés (client, proxy, serveur).
- `resolution` n'existe que si l'URL contient un nom à résoudre.

`ok` vaut vrai pour un statut inférieur à 400.

### 7.2 `net.health(id)`

Lance les sondes de santé de tous les proxys du nœud : `{ noeud, sondes: [{ service,
route, serveur, ok, raison, diagnostic }], evenements }`.

### 7.3 `NetSim.tls.verify({ certificates, leaf, chain, trust, host, date, partialChain })`

Vérification seule, dans l'ordre d'OpenSSL 3 puis de curl. Résultat `{ ok, erreurs:
[{ code, openssl, message, certificat, profondeur, manquant }], chaine, ancre, nom }`.
`openssl` est le numéro d'erreur X509 d'OpenSSL 3 : 2 (`unable to get issuer
certificate`), 9, 10, 18, 19, 20, 79 (`invalid CA certificate`, qui valait 24 en 1.1.1).
`NetSim.tls.curlMessage(erreur)` donne la ligne que curl afficherait.

La chaîne se construit comme `build_chain` : l'émetteur est cherché d'abord dans `trust`
(le magasin), puis dans `chain` (certificats envoyés par le serveur) ; dès qu'un
certificat vient du magasin, la suite ne se cherche plus que dans le magasin.
`partialChain` (faux par défaut, comme `openssl verify`) : sans lui, la chaîne doit finir
sur un certificat auto-signé du magasin, et un intermédiaire du magasin donne l'erreur 2
(`TLS_ANCRE_NON_RACINE`) à sa profondeur ; avec lui, tout certificat du magasin ancre la
chaîne, feuille comprise. `net.http` active `partialChain` comme curl (depuis 7.68).

## 8. Événements pas à pas

Chaque événement décrit une étape observable, dans l'ordre :

| Champ | Sens |
|---|---|
| `seq` | numéro d'étape (1, 2, …) |
| `t` | instant simulé en millisecondes depuis le début de l'opération |
| `noeud`, `interface` | où l'étape a lieu |
| `type` | voir le tableau ci-dessous |
| `couche` | 2, 3, 4, 7, ou `'tunnel'` pour l'encapsulation (GRE, IPIP, WireGuard, ESP) |
| `sens` | `aller`, `retour`, ou `null` |
| `texte` | phrase en français, prête à afficher |
| `paquet` | instantané du paquet (voir plus bas), si l'étape porte un paquet |
| `decision` | `ACCEPT`, `DROP`, `REJECT`, `ok`, `echec`… pour les étapes de filtrage |
| `regle` | `{ table, chaine, index, texte, ligne }` : la règle iptables qui a décidé |
| `route` | `{ to, via, dev, src, metric, champ }` : la route choisie |
| `lien`, `vers` | pour `emission` : le lien emprunté et `{ noeud, interface }` en face |
| | pour `decapsulation` : `interface` est celle où le paquet intérieur réapparaît, donc où une capture le voit : l'interface du tunnel pour GRE, IPIP et WireGuard, l'interface d'arrivée pour ESP en mode tunnel (xfrm réinjecte le paquet déchiffré) |
| `table_mac` | pour `commutation` et `inondation` : ce que le commutateur a appris |
| `cache_arp` | pour `arp-appris` : `{ ip, mac }` |
| `etape_dns` | pour `dns-etape` : l'étape de récursion |
| `diag` | le diagnostic émis à cette étape (son champ `etape` vaut `seq`) |

Types d'événements :

| Couche | Types |
|---|---|
| 2 | `emission`, `reception`, `commutation`, `inondation`, `filtre-l2`, `arp-requete`, `arp-reponse`, `arp-appris`, `arp-echec`, `arp-conflit`, `ignore` |
| 3 | `envoi`, `route`, `transmission`, `livraison`, `local`, `jete`, `rejete`, `icmp-emis`, `erreur-locale`, `nat`, `nat-regle`, `nf`, `nf-log`, `nf-mangle`, `fragmentation`, `reassemblage`, `pmtu`, `trou-noir` |
| tunnel | `encapsulation`, `decapsulation`, `ipsec`, `wg-poignee`, `wg-echec`, et `jete` quand un tunnel refuse un paquet |
| 4 | `connexion`, `refus` |
| 7 | `resolution`, `dns-requete`, `dns-reponse`, `dns-autorite`, `dns-etape`, `dns-cache`, `dns-refus`, `http`, `tls`, `proxy`, `repartition`, `sante` |
| — | `arret` (simulation interrompue, diagnostic `SIM_LIMITE`) |

Un instantané de paquet est une liste de couches, de l'extérieur vers l'intérieur :
`[{ couche, proto, profondeur, champs }]`. `proto` vaut `Ethernet`, `Ethernet 802.1Q`,
`ARP`, `IPv4`, `ICMP`, `TCP`, `UDP`, `GRE`, `WireGuard`, `ESP`, `DNS`, `HTTP`, `TLS` ou
`Données` ; `profondeur` vaut 0
pour le paquet extérieur et augmente à chaque encapsulation (GRE, IPIP, WireGuard, ESP,
paquet cité dans une erreur ICMP). Les `champs` IPv4 sont `{ src, dst, ttl, protocole,
longueur, id, df, fragments? }` ; avant le choix de la route, `src`, `id` et `df` valent
`null` (l'en-tête n'est pas encore construit).

## 9. Diagnostics et indices gradués

Un diagnostic dit où et pourquoi le trafic échoue, sans donner la correction :

```json
{ "code": "PARE_FEU_DROP", "titre": "Jeté par une règle DROP", "categorie": "filtrage",
  "couche": 3, "noeud": "r1", "interface": "eth0", "champ": "règle 1",
  "chaine": "FORWARD", "table": "filter", "sens": "aller", "etape": 11,
  "constat": "r1 jette le paquet par la règle 1 de filter/FORWARD : -A FORWARD -p icmp -j DROP.",
  "indices": ["…", "…", "…"] }
```

| Champ | Sens |
|---|---|
| `code` | identifiant stable (annexe) |
| `noeud`, `interface`, `champ` | localisation : le nœud, l'interface et le champ de configuration en cause (`routes[0]`, `règle 2`, `services`, `interfaces.eth0.addresses`, `pki.certificates`…) |
| `chaine`, `table` | pour le filtrage |
| `sens` | `aller` ou `retour` : sur quel trajet le problème se trouve |
| `etape` | numéro de l'événement où il a été constaté |
| `constat` | ce qui s'est passé, avec les valeurs observées (adresses, ports) |
| `indices` | trois indices gradués : le premier oriente (quelle couche, quel outil), le deuxième situe (quel nœud, quel mécanisme), le troisième nomme le réglage en cause |

Règle tenue par les tests : un indice ne contient jamais de valeur, ni adresse, ni
préfixe, ni nombre, ni port. Il dit où regarder, jamais quoi écrire. Seul un
emplacement peut porter un numéro : nom de nœud ou d'interface, `règle 2`, `routes[1]`.
Pour `ROUTE_REFUSEE`, le troisième indice suit le refus du noyau (doublon, interface
absente, `src` non locale, passerelle de diffusion, route incomplète). L'interface montre
le constat et le premier indice, puis les suivants à la demande.

`NetSim.diag.catalogue[code]` donne `{ code, couche, categorie, titre, indices }` ;
`NetSim.diag.hints(code, loc)` remplit les indices pour une localisation ;
`NetSim.diag.make(code, loc, constat)` construit un diagnostic (pour un exercice qui
veut son propre constat).

## 10. Lint, objectifs et évaluation d'exercice

### 10.1 `NetSim.lint(topologie | net)`

Renvoie une liste de diagnostics avec en plus `gravite` (`erreur` ou `avertissement`),
sans envoyer de trafic : adresses invalides, adresse de réseau ou de diffusion donnée à
un hôte, adresses IP ou MAC en double, sous-réseaux qui se chevauchent sur un nœud,
routes refusées par le noyau, passerelle locale, routeur sans `ip_forward`, interface
adressée sans lien, MTU différentes sur un lien, VLAN incohérents entre deux
commutateurs, règles iptables refusées ou jamais atteintes (masquées par une règle
précédente), clés et AllowedIPs WireGuard en conflit, politique IPsec sans SA, zones DNS
fautives (CNAME avec d'autres données, NS ou MX vers un alias, colle manquante, nom hors
zone, SOA absent), service lié à une adresse absente, certificats expirés, sans SAN ou à
l'émetteur inconnu.

### 10.2 `NetSim.goals.check(net, objectif)`

Renvoie `{ id, type, ok, constat, diagnostic, resultat }`. Types d'objectif :

| `type` | Champs | Réussi quand |
|---|---|---|
| `ping` | `de`, `vers`, `attendu` (vrai par défaut ; `false` : doit échouer), `options` | la réponse arrive (ou non) |
| `tcp`, `udp` | `de`, `vers`, `port`, `attendu` (`true`, `false`, `'refuse'`), `source` | la connexion aboutit, est bloquée, ou est refusée par RST ; `source` : adresse que le serveur doit voir |
| `source` | `de`, `vers`, `port`, `proto`, `source` | le serveur voit cette adresse source (NAT) |
| `chemin` | `de`, `vers`, `passe_par: ['nœud', …]` | le traceroute traverse ces nœuds dans cet ordre |
| `route` | `noeud`, `destination`, `via`, `dev`, `prefixe` | `ip route get` donne cette passerelle et cette interface ; `via: null` exige une route directe (sans passerelle) ; `prefixe` : longueur de préfixe de la route choisie |
| `route_compte` | `noeud`, `max`, `min` | le nombre de routes statiques acceptées par le noyau reste dans ces bornes (code d'échec `OBJ_ROUTES_EN_TROP`) |
| `regle` | `noeud`, `motif` (expression régulière), `present` (vrai par défaut), `table`, `chaine` | une règle chargée dont le texte iptables-save correspond au motif existe (ou n'existe pas) (code d'échec `OBJ_FORME_REGLE`, localisé sur la ligne fautive) |
| `dns` | `de`, `nom`, `rtype`, `serveur`, `outil`, `attendu` (liste de valeurs, `'NXDOMAIN'` ou `'NODATA'`) | la résolution donne exactement ces valeurs |
| `http` | `de`, `url`, `statut` (200), `corps`, `options` | curl obtient ce statut (et ce corps) |
| `cloud` | `modele`, `flux`, `attendu` | `NetSim.cloud.evaluate` donne ce verdict |
| `lint` | `codes` (facultatif) | aucune erreur de lint ; `codes` ajoute des codes refusés même en avertissement (par exemple `CONFIG_VLAN`) |

Quand un objectif échoue, `diagnostic` vient de la simulation (le vrai point de
panne), ou d'un code d'objectif : `OBJ_DEVRAIT_ETRE_BLOQUE` (localisé sur le filtre qui a
laissé passer le premier paquet de l'aller : la règle ACCEPT, champ `règle n`, ou la
politique ACCEPT, champ `politique` ; sans pare-feu sur le trajet, sur le dernier nœud
atteint à l'aller ; en cloud, sur l'ACL réseau définie qui laisse passer, sinon sur les
groupes de sécurité de l'instance), `OBJ_SOURCE_INATTENDUE`, `OBJ_CHEMIN`, `DNS_MAUVAISE_REPONSE`,
`DNS_HOSTS_PRIORITAIRE`, `DNS_RECHERCHE`, `DNS_CACHE_PERIME`, `HTTP_STATUT`, `OBJ_LINT`,
`OBJ_ROUTES_EN_TROP`, `OBJ_FORME_REGLE`.

Quand un objectif de joignabilité échoue et qu'un nœud du trajet porte une route refusée
par le noyau qui couvrait la destination (à l'aller) ou la source (au retour), et qui aurait
gagné sur la route suivie (préfixe plus long), le diagnostic désigne cette route refusée
(`PASSERELLE_HORS_SOUS_RESEAU`, `CONFIG_PREFIXE_BITS_HOTE`, `ROUTE_REFUSEE`…, champ
`routes[i]`) et garde le symptôme dans le constat. Une règle de pare-feu refusée sur un nœud
du trajet est signalée dans le constat.

### 10.3 `NetSim.goals.calc(question, réponse)`

Questions de calcul : `{ question, entree }` avec `question` parmi `reseau`,
`broadcast`, `premiere`, `derniere`, `masque`, `wildcard`, `nb_hotes`, `binaire`
(`entree.adresse`, avec ou sans préfixe), `prefixe` (`entree.masque`), `categorie`
(IPv4 par `ip.classify`, IPv6 par `ip.classify6`), `appartenance`
(`entree.reseau`, `entree.adresse`), `chevauchement` (`entree.a`, `entree.b`, IPv4 ou
IPv6 ; deux familles différentes ne se chevauchent pas), `ipv6`
(forme compressée de `entree.adresse`). Résultat `{ ok, diagnostic }` ; le diagnostic
(`CALC_*`) nomme le champ faux, jamais la bonne valeur. Une réponse illisible donne
`CALC_SYNTAXE`. Un nombre groupé à la française (« 16 777 214 », espace normale,
insécable ou fine) se lit sans ses espaces (`NetSim.sansGroupes`).

### 10.4 `NetSim.exercise.evaluate(exercice, réponse)`

`exercice = { topologie, date, objectifs: [...] }` ; chaque objectif a un `id` et un
`type` de 10.2, ou `type: 'calcul'` (champs de 10.3), ou `type: 'vlsm'` (`base`,
`besoins: { nom: nbHôtes }` ou `[{ nom, hotes }]`). `réponse = { topologie?, reponses: { idObjectif: valeur } }`
(la topologie de l'apprenant remplace celle de l'exercice ; pour un VLSM, la valeur est
`{ nom: 'cidr' }`). Les objectifs sont vérifiés dans l'ordre sur le même réseau.

Résultat : `{ ok, score, total, objectifs: [{ id, type, ok, constat, diagnostic,
evenements? }], lint }`.

## 11. Cloud (modèle AWS VPC)

`NetSim.cloud.evaluate(modele, { from, to, proto, port })`. `from` et `to` valent
`'internet'`, un identifiant d'instance, ou une adresse (publique ou privée). Le modèle :

```json
{ "vpcs": [{ "id": "vpc-1", "cidr": "10.0.0.0/16" }],
  "igws": [{ "id": "igw-1", "vpc": "vpc-1" }],
  "subnets": [{ "id": "sn-pub", "vpc": "vpc-1", "cidr": "10.0.1.0/24", "routeTable": "rt-pub", "nacl": "acl-pub" }],
  "routeTables": [{ "id": "rt-pub", "routes": [{ "destination": "0.0.0.0/0", "target": "igw-1" }] }],
  "nacls": [{ "id": "acl-pub", "inbound": [{ "rule": 100, "proto": "tcp", "ports": "443", "cidr": "0.0.0.0/0", "action": "allow" }], "outbound": [] }],
  "securityGroups": [{ "id": "sg-web", "inbound": [{ "proto": "tcp", "ports": "443", "source": "0.0.0.0/0" }] }],
  "instances": [{ "id": "web", "subnet": "sn-pub", "ip": "10.0.1.10", "publicIp": "54.0.0.10", "securityGroups": ["sg-web"], "services": [{ "proto": "tcp", "port": 443 }], "os": "linux" }],
  "natGateways": [{ "id": "nat-1", "subnet": "sn-pub", "ip": "10.0.1.5", "publicIp": "54.0.0.99" }] }
```

Règles appliquées : un groupe de sécurité n'a que des règles d'autorisation, qui
s'additionnent, et il a un état (la réponse passe toujours) ; une source peut être un
CIDR ou un autre groupe (`sg-…`) ; sans `outbound`, tout sort. Une ACL réseau n'a pas
d'état : règles par numéro croissant, la première qui correspond décide, la règle `*`
finale refuse ; elle ne s'applique qu'en entrant ou sortant d'un sous-réseau (pas entre
deux instances du même sous-réseau) ; la réponse doit être autorisée vers les ports
éphémères du client (Linux 32768-60999, Windows 49152-65535, Internet et passerelle NAT
1024-65535), et une couverture partielle est signalée comme « échecs intermittents ».
La table de routage choisit le plus long préfixe, la route `local` du VPC gagne à
égalité. Une passerelle Internet ne fait sortir qu'une instance qui a une adresse
publique ; une passerelle NAT doit être dans un sous-réseau dont la table mène à une
passerelle Internet, et n'accepte aucune connexion entrante. Les quatre premières
adresses et la dernière de chaque sous-réseau sont réservées.

Résultat : `{ ok, etapes: [{ composant, id, sens, decision, detail }], diagnostic,
source_vue? }`. `NetSim.cloud.lint(modele)` vérifie les blocs, chevauchements et
adresses réservées. `NetSim.cloud.ephemere` donne les plages de ports éphémères.

## 12. Modules utilitaires

### 12.1 `NetSim.ip`

| Fonction | Résultat |
|---|---|
| `parse4(s)`, `isIPv4(s)`, `toInt(s)`, `format4(n)` | analyse et conversion IPv4 (refuse les zéros en tête, comme `inet_pton`) |
| `parseCidr(s, { strict, requirePrefix })` | `{ ok, ip, prefix, mask, network, broadcast, cidr, … }` ou `{ ok: false, code, message }` |
| `prefixToMask(p)`, `maskToPrefix(m)`, `wildcard(p)` | masques (un masque non contigu est refusé) |
| `network(c)`, `broadcast(c)`, `hostRange(c)` | adresses d'un bloc ; `/31` (RFC 3021) et `/32` sans réseau ni diffusion |
| `contains(c, a)`, `containsNet(c1, c2)`, `overlaps(c1, c2)` | appartenance, inclusion, chevauchement |
| `toBinary(a, p)`, `fromBinary(bits)` | écriture binaire (avec séparation réseau/hôte) |
| `classify(a)`, `isPrivate(a)` | catégorie (privée RFC 1918, CGNAT RFC 6598, boucle, lien local, documentation RFC 5737, multidiffusion, réservée…) |
| `capacity(p, { rfc3021 })`, `prefixForHosts(n, { rfc3021 })`, `subnets(c, p, limite)` | taille et découpage : `capacity` compte les hôtes d'un sous-réseau découpé, 2^(32−p) − 2 ; un /31 en a 0 (2 avec `rfc3021`) et un /32 en a 0, car une adresse seule n'est pas un sous-réseau d'hôtes ; `prefixForHosts(1)` et `prefixForHosts(2)` valent donc 30 (`hostRange` compte, lui, une adresse pour un /32) |
| `vlsm(base, besoins)`, `checkVlsm(base, besoins, proposition)` | découpage VLSM (plus grand besoin d'abord) et correction d'une proposition (`VLSM_*`) ; `besoins` est une liste `[{ nom, hotes }]` ou un objet `{ nom: hôtes }` |
| `aggregate(liste)`, `summarize(liste)` | agrégation de routes |
| `parse6`, `format6` (RFC 5952), `expand6`, `parseCidr6`, `contains6`, `overlaps6`, `classify6`, `version` | IPv6 de base |

### 12.2 `NetSim.netfilter`

`parse(texte | lignes)` → `{ tables, errors: [{ ligne, code, message, table, chaine }] }`
(refus repris d'iptables 1.8.10 et du noyau, entre autres : `REJECT --reject-with
tcp-reset` sans `-p tcp`, que `reject_tg_check` refuse ; un port de traduction hors de
1 à 65535, ``Port `99999' not valid``),
`toIptablesSave(rs)`, `ruleText(règle)`, `tables` (chaînes par table) et `hookOrder`
(ordre de traversée par crochet).

### 12.3 `NetSim.dns`

`parseZone(texte, origine, { ttl })` → `{ origin, records, errors }` ;
`authAnswer(zone, nom, type)` (algorithme de la RFC 1034 §4.3.2) ;
`name`, `isSubdomain`, `reverseName`, `rdataText`, `rrText`, `compileZone`.

### 12.4 `NetSim.tunnels`

`surcout` (`gre` 24, `ipip` 20, `wireguard_ipv4` 60, `wireguard_ipv6` 80),
`mtuParDefaut` (`gre` 1476, `ipip` 1480, `wireguard` 1420),
`wireguard(tailleIntérieure, mtu, 4|6)` → `{ total, pad }` (taille sur le fil et
bourrage, à 16 octets borné par la MTU du tunnel, comme `calculate_skb_padding`) et
`esp(tailleIntérieure, { ivLen, blockSize, icvLen })` → `{ total, bourrage }`.

### 12.5 `NetSim.render`

Chaque fonction prend le résultat d'une opération et renvoie une liste de lignes de
terminal : `ping`, `traceroute` (format `traceroute -n -q 1`), `route` (`ip route get`),
`nc` (`nc -v`), `dig`, `getent`, `curl` (`curl -i`). Les temps (ms) ne sont pas
affichés : la simulation n'en produit pas. `route` renvoie deux lignes, la route puis la
ligne `    cache` (section 5.5).

`NetSim.icmpLabel(type, code, mtu)` donne le libellé de ping pour une erreur ICMP.
`NetSim.parseUrl(url)` découpe une URL `http(s)://hôte[:port][/chemin]` en `{ scheme,
host, port, path }` (port 80 ou 443 par défaut), ou rend `null` ; `net.http` s'en sert.

## 13. Fidélité : ce qui est modélisé

Couche 2. Commutateurs avec apprentissage, inondation, vieillissement de la table MAC,
VLAN en accès et en trunk 802.1Q (VLAN natif, VLAN autorisés), boucle de commutation
détectée. ARP : requête en diffusion, la cible apprend l'émetteur (entrée `STALE`), échec après 3 s
(`Destination Host Unreachable` venant de la propre adresse de l'émetteur), modèle
d'hôte faible (arp_ignore = 0 : une machine répond pour toutes ses adresses sur toutes
ses interfaces). Avant de répondre, la cible route la requête comme un paquet entrant
de l'émetteur (arp_process, ip_route_input_noref) : si rp_filter refuse cette source, ou
si la source est l'une de ses adresses, elle ne répond pas et l'émetteur voit un échec
ARP (`RP_FILTER` sur la cible). Une trame plus grande que la MTU du récepteur plus
4 octets est jetée (is_skb_forwardable, mesuré sur veth) ; si l'émetteur l'envoie
pendant l'appel système (voisin déjà résolu), veth lui rend NET_XMIT_DROP et ping
affiche `ping: sendmsg: No buffer space available` (ENOBUFS) ; une trame qui attendait
la réponse ARP part plus tard et se perd sans message. Seul ping voit ENOBUFS (iputils
pose IP_RECVERR) : udp_send_skb le masque à une socket UDP ordinaire, et tcp_connect
l'ignore.

Couche 3 (noyau Linux). Plus long préfixe puis plus petite métrique ; diffusions comme
la table `local` (adresse de diffusion de chaque sous-réseau et `255.255.255.255`, jamais
l'adresse de réseau ; une diffusion n'est ni relayée ni envoyée à une passerelle) ; routes
`unreachable` (ICMP host unreachable, code 1), `prohibit` (code 13), `blackhole`
(silencieux) ; erreurs locales `ENETUNREACH`, `EHOSTUNREACH`, `EACCES`, `EINVAL`.
Transfert : ip_forward désactivé = paquet ignoré sans message. Ordre dans ip_forward :
contrôle de politique IPsec, TTL (ICMP time exceeded quand le TTL vaut 1), taille et DF
(ICMP fragmentation needed avec la MTU), décrément du TTL, FORWARD, POSTROUTING. La
source d'une erreur ICMP est l'adresse de l'interface de sortie vers l'émetteur
(icmp_errors_use_inbound_ifaddr = 0) ; une erreur ICMP cite au plus 576 octets et n'est
jamais émise pour une autre erreur ICMP, une diffusion ou un fragment non initial.
rp_filter 0, 1, 2 (fib_validate_source : sans route unicast vers la source, ou en
mode 1 par une autre interface, le paquet est jeté ; les paquets déchiffrés par IPsec y
échappent) ; sources martiennes ; DNAT vers 127.0.0.1 depuis l'extérieur rejeté comme
martien (route_localnet = 0). `ip route get … iif` suit les mêmes contrôles et rend
`Invalid cross-device link` ou `Invalid argument` comme le noyau (section 5.5). PMTU :
cache de 600 s, minimum 552 ; modes de ping `-M want/do/dont/probe` ; fragmentation
locale si DF n'est pas posé.

Netfilter. Ordre exact des tables par crochet d'après les priorités du noyau (raw -300,
conntrack -200, mangle -150, nat DNAT -100, filter 0, nat SNAT 100, confirmation en
dernier). Premier appariement, politiques, chaînes utilisateur, RETURN et `-g`.
Conntrack : états NEW, ESTABLISHED, RELATED (erreurs ICMP liées à une connexion),
INVALID (SYN-ACK sans connexion, d'après nf_conntrack_proto_tcp), ramassage d'une
connexion TCP en cours (`nf_conntrack_tcp_loose` = 1). États TCP de la table
`tcp_conntracks`, fermeture comprise (FIN_WAIT, CLOSE_WAIT, LAST_ACK, TIME_WAIT de
120 s) ; ASSURED à la fin de la poignée de main. UDP : délai de 30 s, puis 120 s et
ASSURED seulement si le flux est encore actif deux secondes après son premier paquet
(`nf_conntrack_udp_packet`, `stream_ts`). La table nat n'est consultée que
pour le premier paquet d'une connexion ; les suivants et les réponses sont traduits
d'après l'entrée conntrack. Les erreurs ICMP liées sont traduites dedans et dehors.
Après une traduction OUTPUT, le paquet est re-routé (`ip_route_me_harder`), y compris
quand sa destination d'origine était locale : il quitte alors `lo` par la route de la
nouvelle destination ; après une traduction POSTROUTING,
la politique IPsec est recherchée à nouveau (nf_xfrm_me_harder).

Couche 4. TCP : SYN de 60 octets avec MSS = MTU - 40, ACK de 52, RST de 40 ; RST quand
rien n'écoute ; erreurs ICMP fatales pendant la connexion (table icmp_err_convert) ;
SYN réémis après 1, 2, 3, 4, 5 puis 7 s tant que le délai de connect() court
(`tcp_syn_linear_timeouts = 4`, Linux 6.5 et suivants), SYN-ACK réémis par le serveur à
chaque SYN réémis ; fermeture par FIN-ACK, FIN-ACK, ACK après `nc -z` ; bind refusé pour
une adresse source absente (`EADDRNOTAVAIL`) ou un port source tenu par un service à
l'écoute (`EADDRINUSE`) ; une erreur
d'émission locale (règle OUTPUT qui jette, WireGuard sans pair, ENOBUFS) ne conclut pas
connect() (tcp_connect ne garde que ECONNREFUSED), alors qu'une règle OUTPUT `REJECT` le
conclut par l'ICMP local qu'elle produit (`ECONNREFUSED`) ; réponse venant d'une autre adresse
que celle visée (NAT en épingle sans SNAT) ignorée puis RST. UDP : « port unreachable »
quand rien n'écoute, `EPERM` rendu à l'application par une règle OUTPUT qui jette.
Écoute sur 0.0.0.0 ou sur une adresse précise.

Tunnels. GRE (24 octets) et IPIP (20) : TTL intérieur hérité, DF posé à l'extérieur,
MTU 1476 et 1480. WireGuard : poignée de main (initiation 148 octets, réponse 92),
paquets de données de 32 octets d'en-tête et d'étiquette plus le bourrage à 16 octets,
soit 60 octets de surcoût sur IPv4 et 80 sur IPv6, MTU 1420 par défaut, AllowedIPs dans
les deux sens, itinérance de l'endpoint ; sans pair (ENOKEY) ou sans endpoint
(EDESTADDRREQ), wg_xmit renvoie un ICMP « host unreachable » local avant l'échec de
sendmsg. ESP en mode tunnel (sélecteurs `src`/`dst`/
`proto`, politiques out, in, fwd) avec la taille exacte : en-tête extérieur, SPI et
numéro de séquence, IV, bourrage, longueur et protocole suivant, ICV ; la MTU vue à
l'intérieur suit esp4_get_mtu.

DNS. Réponse d'autorité selon la RFC 1034 §4.3.2 (renvoi avec colle, joker RFC 4592,
nœud vide NODATA RFC 8020) ; sections comme BIND 9.18 avec sa valeur par défaut
`minimal-responses no-auth-recursive` : à une requête récursive (RD = 1), la section
autorité ne sert qu'aux renvois et aux réponses négatives ; à une requête sans récursion
(RD = 0, `dig +norecurse`, ou un résolveur qui itère), une réponse positive porte en plus
les NS de la zone et leur colle. La section additionnelle reçoit les adresses des cibles
NS, MX et SRV de la zone. Un CNAME vers une autre zone fait repartir le résolveur de la
cible, même quand le serveur qui a répondu porte aussi la racine : le statut final est
celui du bout de la chaîne (RFC 6604). Cache positif et
négatif (RFC 2308), suivi des CNAME,
relais, délégation boiteuse, colle manquante. Client glibc : serveurs dans l'ordre,
`attempts` tours, `timeout` par essai, SERVFAIL et REFUSED passent au serveur suivant ;
recherche res_nsearch (ndots et search : NXDOMAIN, NODATA et SERVFAIL font essayer le
suffixe suivant, un délai arrête la liste puis le nom est essayé tel quel) ; nsswitch.

TLS (OpenSSL 3 puis curl). Construction de la chaîne (magasin de confiance d'abord, puis
plus que lui dès qu'il a fourni un certificat), ancre auto-signée exigée sauf chaîne
partielle (erreur 2 sinon ; curl active la chaîne partielle), drapeau d'autorité des
émetteurs (erreur 79), dates de la racine vers la feuille (9 et 10), puis le nom : s'il existe des SAN, seuls ceux du bon type (DNS ou IP) comptent,
sinon le CN ; un joker ne couvre que l'étiquette la plus à gauche, une seule, et exige
au moins deux étiquettes après lui. Pas de SNI pour une adresse IP littérale.

## 14. Simplifications

Chacune est volontaire et ne change pas ce qu'un exercice veut montrer.

- Pas de limitation de débit des erreurs ICMP : ni icmp_ratelimit, ni celle d'ip_error,
  qui ne laisse un routeur émettre qu'une erreur « destination unreachable » par seconde
  et par source après une rafale (seau de jetons partagé avec icmp_ratelimit). Chaque
  sonde reçoit sa réponse. L'oracle met icmp_ratelimit à 0 et attend 1,2 s avant une
  sonde qui provoque une nouvelle erreur de routage chez le même routeur.
- `net.tcp` ne coupe pas la simulation à son délai : une erreur plus tardive est
  rapportée (l'échec ARP, à 3 s, donne `EHOSTUNREACH` même avec `timeout: 2`, là où
  `nc -w 2` afficherait un dépassement de délai).
- Une sonde de traceroute par saut, un seul envoi par ping et par datagramme UDP ; le
  SYN TCP est réémis (section 5.3) mais pas les segments de données ; ping ne refait pas
  ses essais d'ENOBUFS.
- Le serveur TCP ne réémet son SYN-ACK qu'en réponse à un SYN réémis, pas sur sa propre
  minuterie (1 s, puis 3 s…) : quand un pare-feu jette les SYN-ACK, il en compte un de
  moins que le noyau (3 au lieu de 4 pour `nc -w 3`, mesuré).
- Seul `net.tcp` ferme sa connexion ; celles qu'ouvrent `net.http` et les sondes de santé
  restent ESTABLISHED dans le suivi des pare-feu.
- Le bind refuse un port source TCP déjà à l'écoute ; un port source UDP déjà pris n'est
  pas vérifié (SO_REUSEADDR des deux côtés le permettrait selon les programmes). Le délai d'attente est celui de l'outil (`nc -w 3`, ARP 3 s, DNS
  selon resolv.conf).
- Pas de redirection ICMP (send_redirects) : un routeur qui renvoie un paquet par son
  interface d'arrivée ne prévient pas l'émetteur.
- `ip route get` et `ip route show` suivent iproute2 6.1 ; l'ordre des routes est celui
  du noyau pour la table principale seulement (pas de règles `ip rule`).
- Sorties d'outils : ping suit iputils 20240117 (d'autres versions affichent
  `ping: sendmsg: Operation not permitted` pour une règle OUTPUT qui jette), `nc` suit
  netcat-openbsd, `ip route get` omet `uid` et `table local`, les numéros d'erreur X509
  sont ceux d'OpenSSL 3.
- Les fragments IP voyagent comme un seul paquet qui porte la liste de leurs tailles ;
  le réassemblage est immédiat. Un paquet fragmenté est donc perdu ou livré en entier.
- Pas de temps de traversée : les sorties n'affichent pas de durées en millisecondes.
- WireGuard : clés réduites à des étiquettes, une seule tentative de poignée de main
  (5 s), pas de cookie ni de renouvellement de session, réseau porteur IPv4.
- IPsec : SA et politiques statiques (pas d'IKE), mode tunnel ESP seulement, pas de
  numéro de séquence anti-rejeu.
- DNS : pas d'EDNS ni de repli en TCP pour une réponse tronquée ; taille des messages
  calculée sans compression des noms ; une requête sans récursion adressée à un
  résolveur reçoit ce qu'il a en cache ou SERVFAIL ; la temporisation croissante de glibc
  entre deux tours n'est pas modélisée ; les serveurs racine sont donnés par `roots` ;
  le cache garde le TTL du renvoi parent pour les NS d'une zone fille.
- Sondes de santé : une sonde à chaque requête, sans compteurs de montée et de descente
  (rise/fall) ni intervalle.
- Les messages de curl suivent curl 8.5.0 (Ubuntu 24.04, la version de l'oracle). Les
  versions plus récentes changent quelques formulations : curl 8.15.0 (Fedora 43) écrit
  `no alternative certificate subject name matches target hostname 'a.b.exemple.fr'` au
  lieu de `target host name`, et `target ipv4 address '127.0.0.1'` pour une adresse IP.
- IPv6 : calculs d'adresses seulement ; la simulation de trafic est en IPv4.
- La table `security` de netfilter et nftables ne sont pas modélisées ; `-m limit` est
  accepté sans effet.
- Les sorties de terminal reproduisent les lignes utiles des outils, pas leurs en-têtes
  variables (versions, dates, temps).
- Pas d'opération de capture : le harnais de l'oracle reconstitue ce que voit tcpdump à
  partir des événements `emission` et `decapsulation` (section 8).

## 15. Tests et oracle

`node --test tests/sim/` (ou `node --test tests/sim/*.test.js`) lance les tests du
moteur : 203 tests, tous verts. 134 sont ceux de l'auteur, 69 ceux de la vérification
adverse (`adverse-*.test.js`, rapport `.cache/sysbank/verif-moteur.md`, banc netns
indépendant). Ils sont écrits d'après les RFC et les sources citées, domaine par
domaine : `ip`, `l2`, `l3`, `l4`, `netfilter`, `dns`, `app` (HTTP,
TLS, proxys), `tunnel`, `cloud`, `goals` (lint, objectifs, exercices, paquets forgés),
`diag` (catalogue et absence de valeurs dans les indices), `oracle` (rejoue
`verification/oracle-reseau.json` : chaque sonde trouvée identique au noyau doit le
rester, sans root).

L'oracle construit chaque scénario dans de vrais namespaces réseau (veth, ponts avec
filtrage VLAN, iptables, WireGuard, GRE, IPIP, xfrm, BIND, OpenSSL, curl, HAProxy), lance
les vraies commandes, ramène leur sortie et la prédiction du moteur à une même forme
canonique (`tests/sim/oracle-harness.js`) et les compare ligne à ligne :

```
sudo env "PATH=$PATH" python3 tools/oracle_netns.py [--scenarios s01,s07] [--liste]
```

`sudo` est nécessaire pour créer des namespaces ; `env "PATH=$PATH"` garde le PATH de
l'utilisateur (node peut venir de nvm) ; `--scenarios` ne relance que les scénarios dont
l'identifiant commence par l'un des préfixes donnés et garde les autres résultats du
fichier ; `--liste` affiche les scénarios sans rien lancer. Le script supprime tous les
namespaces (préfixe `sbo-`), leurs processus, `/etc/netns/sbo-*` et le dossier de travail
de named, même après une erreur.

Dernier passage, le 2026-12-04 après les corrections de la vérification adverse :
28 scénarios, 176 sondes comparées, 176 identiques, aucune divergence, aucun namespace
restant. Les serveurs BIND de l'oracle tournent avec `minimal-responses
no-auth-recursive`, la valeur par défaut de BIND 9.18 (`no-auth` jusqu'au 2026-12-03).
Machine : le PC Ubuntu 24.04 de développement, pas la VM `work` : noyau
6.8.0-151-generic, iproute2 6.1.0, iptables 1.8.10 (nf_tables), iputils 20240117,
traceroute 2.1.5, tcpdump 4.99.4, conntrack 1.4.8, wireguard-tools
1.0.20210914, netcat-openbsd, BIND 9.18.39, glibc 2.39, curl 8.5.0, OpenSSL 3.0.13,
HAProxy 2.8.30. Une autre version d'un outil peut changer une sortie (section 14).

| Scénario | Ce qui est comparé | Sondes identiques |
|---|---|---|
| `s01-routage` | Deux réseaux et un routeur : routes, ARP, ping, traceroute, TCP, UDP | 19/19 |
| `s02-erreurs-route` | Routes refusées par le noyau et erreurs locales | 7/7 |
| `s03-types-route` | Routes unreachable, prohibit et blackhole, sur le routeur et en local | 13/13 |
| `s04-sans-forwarding` | Routeur avec ip_forward = 0 | 4/4 |
| `s05-arp-echec` | Résolution ARP sans réponse, sur le lien et derrière le routeur | 5/5 |
| `s06-boucle-ttl` | Boucle de routage : TTL épuisé, source des erreurs ICMP | 3/3 |
| `s07a-rp-filter-strict` | Chemin asymétrique et rp_filter = 1 | 3/3 |
| `s07b-rp-filter-lache` | Chemin asymétrique et rp_filter = 2 | 3/3 |
| `s08-nat` | MASQUERADE en sortie, DNAT en entrée, suivi de connexion | 7/7 |
| `s09a-nat-epingle` | DNAT en épingle sans SNAT : la réponse court-circuite le pare-feu | 2/2 |
| `s09b-nat-epingle-snat` | DNAT en épingle avec SNAT : le serveur répond au pare-feu | 2/2 |
| `s10-pare-feu` | Pare-feu à états : ACCEPT, REJECT (quatre variantes), DROP, compteurs | 10/10 |
| `s11-pmtud` | MTU réduite sur le chemin : DF, frag needed, cache PMTU, fragmentation | 7/7 |
| `s12-mtu-plus-4` | MTU différentes sur un lien : le récepteur accepte MTU + 4 octets | 4/4 |
| `s13a-vlan-routeur` | VLAN 802.1Q : accès, trunk, routeur sur un bâton | 5/5 |
| `s13b-vlan-erreur` | VLAN : port d'accès dans le mauvais VLAN | 3/3 |
| `s14-wireguard` | WireGuard : poignée de main, surcoût, AllowedIPs, itinérance | 6/6 |
| `s15a-gre` | Tunnel GRE : encapsulation, TTL hérité, DF, MTU | 3/3 |
| `s15b-ipip` | Tunnel IPIP : encapsulation, TTL hérité, DF, MTU | 3/3 |
| `s16a-ipsec-esp` | IPsec ESP en mode tunnel entre deux passerelles | 3/3 |
| `s16b-ipsec-sans-fwd` | IPsec : politique fwd absente sur une passerelle | 1/1 |
| `s17a-dns-autorite` | DNS faisant autorité : réponse, NXDOMAIN, NODATA, nœud vide, joker, CNAME, renvoi | 10/10 |
| `s17b-dns-recursion` | Résolveur récursif et client glibc : récursion, CNAME, colle manquante, search, hosts | 9/9 |
| `s18-tls-verify` | Vérification de chaîne comme openssl verify : confiance, intermédiaires, dates, rôle d'autorité | 10/10 |
| `s19-tls-curl` | curl face à un serveur TLS : SNI, nom, chaîne, date, mauvais port | 10/10 |
| `s20-repartiteur` | Répartiteur HTTP (HAProxy) : tourniquet, X-Forwarded-For, sondes de santé, 503 | 7/7 |
| `s21-pare-feu-sortie` | Règles OUTPUT : ce que voit l'application quand son propre pare-feu jette ou rejette | 9/9 |
| `s22-trois-routeurs` | Trois routeurs : préfixe le plus long, métrique, retour asymétrique | 8/8 |

Corrections dictées par la vérification adverse (2026-12-04, banc
`.cache/sysbank/verif-moteur-netns.py`, sondes mesurées sur Linux 6.8 et contrôles sur
la VM `work`, Linux 6.17) : l'adresse de réseau n'est plus une diffusion ; `ip route get`
d'une diffusion (`broadcast`, `<local,brd>`, `dev lo` en entrée) ; `255.255.255.255` sans
passerelle ; ping d'une diffusion refusé sans `-b` ; texte et ordre d'`ip route show` ;
passerelle de diffusion refusée ; règles REJECT `tcp-reset` sans `-p tcp` et ports de
traduction hors plage refusés ; SYN réémis à intervalle fixe ; bind refusé (adresse
absente, port tenu) ; suivi UDP (ASSURED après deux secondes) ; fermeture TCP et
TIME_WAIT ; SYN-ACK réémis ; CNAME vers une autre zone quand la racine et la zone sont
sur le même serveur ; NS et colle des réponses d'autorité sans récursion ; `getent hosts`
avec toutes les adresses ; DNAT en OUTPUT d'une adresse locale re-routé ; VLSM d'un hôte
dans un /30 ; diagnostic de « devrait être bloqué », de la recherche DNS et des routes
refusées.

Corrections du moteur dictées par l'oracle : format d'`ip route get` (ligne `cache`,
`from`, `iif`, pas de `table local` dans un namespace propre) ; contrôle de source
(`EXDEV`, `EINVAL`) pour `ip route get … iif` et pour les requêtes ARP ; `+N errors` de
ping qui compte les erreurs EMSGSIZE ; ICMP local de WireGuard avant l'erreur sendmsg ;
en-tête `ping -I` ; ENOBUFS d'une veth dont l'autre bout a une MTU plus petite ; silence
de ping sur une règle OUTPUT qui jette ; réémission du SYN (compteurs du pare-feu) ;
paquet ESP déchiffré visible sur l'interface d'arrivée ; numéro 79 d'OpenSSL 3 ; ancre
non auto-signée refusée sans chaîne partielle. Les autres écarts venaient de la limite
de débit d'ip_error (non modélisée, section 14) : les sondes qui provoquent une nouvelle
erreur de routage chez le même routeur sont précédées d'une pause de 1,2 s (sonde
`avance`), et d'un délai TCP plus court que l'échec ARP (3 s) : la sonde concernée
attend 5 s des deux côtés.

## 16. Annexe : catalogue des diagnostics

<!-- CATALOGUE:DEBUT (généré depuis engine.js, ne pas éditer à la main) -->

138 codes. Les indices complets sont dans `NetSim.diag.catalogue`.

| Code | Catégorie | Couche | Titre |
|---|---|---|---|
| `LIEN_ABSENT` | liaison | 1 | Interface reliée à rien |
| `INTERFACE_DESACTIVEE` | liaison | 1 | Interface désactivée |
| `VLAN_DIFFERENT` | liaison | 2 | Les deux extrémités ne sont pas dans le même VLAN |
| `VLAN_NON_TRANSPORTE` | liaison | 2 | VLAN absent de la liste autorisée d'un trunk |
| `VLAN_NATIF_DIFFERENT` | liaison | 2 | VLAN natif différent aux deux bouts d'un trunk |
| `VLAN_INCONNU` | liaison | 2 | Trame étiquetée sans sous-interface correspondante |
| `BOUCLE_L2` | liaison | 2 | Boucle de commutation (tempête de diffusion) |
| `TRAME_TROP_GRANDE` | liaison | 2 | MTU différente aux deux bouts d'un lien |
| `ARP_SANS_REPONSE` | liaison | 2 | Personne ne répond à la requête ARP |
| `IP_DUPLIQUEE` | liaison | 2 | Deux machines portent la même adresse |
| `PAS_DE_ROUTE` | routage | 3 | Aucune route vers la destination |
| `PAS_DE_ROUTE_RETOUR` | routage | 3 | Pas de chemin pour la réponse |
| `ROUTE_REFUSEE` | routage | 3 | Route refusée par le noyau |
| `PASSERELLE_HORS_SOUS_RESEAU` | routage | 3 | Passerelle hors du sous-réseau |
| `IP_FORWARD_DESACTIVE` | routage | 3 | Le routage est désactivé |
| `TTL_EXPIRE` | routage | 3 | Durée de vie (TTL) épuisée |
| `BOUCLE_ROUTAGE` | routage | 3 | Boucle de routage |
| `ROUTE_INJOIGNABLE` | routage | 3 | Route de type unreachable |
| `ROUTE_INTERDITE` | routage | 3 | Route de type prohibit |
| `ROUTE_TROU_NOIR` | routage | 3 | Route de type blackhole |
| `RP_FILTER` | routage | 3 | Filtrage par chemin inverse (rp_filter) |
| `SOURCE_MARTIENNE` | routage | 3 | Adresse source impossible |
| `SOURCE_NON_LOCALE` | adressage | 3 | Adresse source absente de la machine |
| `FRAGMENTATION_REQUISE` | mtu | 3 | Paquet trop gros avec DF |
| `MTU_TROU_NOIR` | mtu | 3 | Trou noir de MTU |
| `MESSAGE_TROP_LONG` | mtu | 3 | Message trop long pour l'émetteur |
| `MASQUES_DIFFERENTS` | adressage | 3 | Deux machines du même lien ne sont pas dans le même sous-réseau |
| `DIFFUSION_SANS_OPTION` | adressage | 3 | Ping d'une adresse de diffusion refusé |
| `PORT_FERME` | transport | 4 | Aucun service n'écoute sur ce port |
| `ECOUTE_RESTREINTE` | transport | 4 | Service lié à une autre adresse |
| `PORT_SOURCE_OCCUPE` | transport | 4 | Port source déjà pris par un service |
| `TCP_REPONSE_INATTENDUE` | transport | 4 | Réponse d'une adresse inattendue |
| `DELAI_DEPASSE` | transport | 4 | Pas de réponse dans le délai |
| `PARE_FEU_DROP` | filtrage | 3 | Jeté par une règle DROP |
| `PARE_FEU_REJECT` | filtrage | 3 | Refusé par une règle REJECT |
| `PARE_FEU_POLITIQUE` | filtrage | 3 | Jeté par la politique par défaut |
| `CONNTRACK_INVALIDE` | filtrage | 3 | Paquet hors connexion connue (INVALID) |
| `NAT_ABSENT` | nat | 3 | Adresse privée envoyée sur un réseau public |
| `NAT_BOUCLAGE_MARTIEN` | nat | 3 | Redirection vers la boucle locale depuis le réseau |
| `WG_PAS_DE_PAIR` | tunnel | 3 | Aucun pair WireGuard pour cette destination |
| `WG_SOURCE_NON_AUTORISEE` | tunnel | 3 | Source refusée par WireGuard à l'arrivée |
| `WG_PAIR_INCONNU` | tunnel | 3 | Clé publique inconnue du pair |
| `WG_SANS_ENDPOINT` | tunnel | 3 | Pair sans adresse de contact |
| `WG_POIGNEE_SANS_REPONSE` | tunnel | 3 | Poignée de main sans réponse |
| `TUNNEL_SANS_INTERFACE` | tunnel | 3 | Paquet encapsulé sans tunnel correspondant |
| `TUNNEL_MTU` | tunnel | 3 | Paquet trop gros pour le tunnel |
| `IPSEC_SANS_SA` | tunnel | 3 | Politique IPsec sans association de sécurité |
| `IPSEC_SANS_POLITIQUE` | tunnel | 3 | Paquet déchiffré sans politique d'entrée |
| `IPSEC_EN_CLAIR_REFUSE` | tunnel | 3 | Trafic en clair là où IPsec est exigé |
| `DNS_PAS_DE_SERVEUR` | dns | 7 | Aucun serveur DNS configuré |
| `DNS_SERVEUR_INJOIGNABLE` | dns | 7 | Serveur DNS injoignable |
| `DNS_NXDOMAIN` | dns | 7 | Le nom n'existe pas (NXDOMAIN) |
| `DNS_NODATA` | dns | 7 | Le nom existe mais pas ce type d'enregistrement |
| `DNS_SERVFAIL` | dns | 7 | Échec du serveur récursif (SERVFAIL) |
| `DNS_REFUSE` | dns | 7 | Requête refusée (REFUSED) |
| `DNS_DELEGATION_BOITEUSE` | dns | 7 | Délégation boiteuse |
| `DNS_COLLE_MANQUANTE` | dns | 7 | Enregistrement de colle manquant |
| `DNS_BOUCLE_CNAME` | dns | 7 | Chaîne CNAME qui boucle ou trop longue |
| `DNS_MAUVAISE_REPONSE` | dns | 7 | La résolution ne donne pas l'adresse attendue |
| `DNS_HOSTS_PRIORITAIRE` | dns | 7 | Le fichier hosts court-circuite le DNS |
| `DNS_RECHERCHE` | dns | 7 | Domaine de recherche ajouté au nom |
| `DNS_CACHE_PERIME` | dns | 7 | Réponse ancienne servie par un cache |
| `HTTP_404` | http | 7 | Ressource ou site inconnu (404) |
| `HTTP_502` | http | 7 | Mauvaise passerelle (502) |
| `HTTP_503` | http | 7 | Service indisponible (503) |
| `HTTP_504` | http | 7 | Délai de passerelle dépassé (504) |
| `HTTP_STATUT` | http | 7 | Code de statut HTTP inattendu |
| `SONDE_SANTE` | http | 7 | Sonde de santé en échec |
| `TLS_EXPIRE` | tls | 7 | Certificat expiré |
| `TLS_PAS_ENCORE_VALIDE` | tls | 7 | Certificat pas encore valide |
| `TLS_NOM_DIFFERENT` | tls | 7 | Le certificat ne couvre pas ce nom |
| `TLS_AC_INCONNUE` | tls | 7 | Autorité de certification non reconnue |
| `TLS_CHAINE_INCOMPLETE` | tls | 7 | Chaîne de certificats incomplète |
| `TLS_ANCRE_NON_RACINE` | tls | 7 | Ancre de confiance qui n'est pas une racine |
| `TLS_AUTO_SIGNE` | tls | 7 | Certificat auto-signé |
| `TLS_PAS_DE_CERTIFICAT` | tls | 7 | Aucun certificat pour ce service |
| `TLS_EMETTEUR_NON_AC` | tls | 7 | Émetteur qui n'est pas une autorité |
| `TLS_SANS_TLS` | tls | 7 | Le service ne parle pas TLS |
| `SG_ENTRANT` | cloud | 4 | Refusé par un groupe de sécurité (entrée) |
| `SG_SORTANT` | cloud | 4 | Refusé par un groupe de sécurité (sortie) |
| `ACL_ENTRANTE` | cloud | 4 | Refusé par une ACL réseau (entrée du sous-réseau) |
| `ACL_SORTANTE` | cloud | 4 | Refusé par une ACL réseau (sortie du sous-réseau) |
| `ACL_RETOUR` | cloud | 4 | Réponse refusée par une ACL sans état |
| `RT_PAS_DE_ROUTE` | cloud | 3 | Pas de route dans la table du sous-réseau |
| `RT_TROU_NOIR` | cloud | 3 | Route vers une cible supprimée |
| `IGW_SANS_IP_PUBLIQUE` | cloud | 3 | Instance sans adresse publique derrière la passerelle Internet |
| `IGW_ABSENTE` | cloud | 3 | Passerelle Internet absente ou non attachée |
| `NATGW_SANS_SORTIE` | cloud | 3 | Passerelle NAT sans route vers Internet |
| `NATGW_ENTRANT` | cloud | 3 | Connexion entrante vers une passerelle NAT |
| `RETOUR_ASYMETRIQUE` | cloud | 3 | La réponse ne repart pas par le même chemin |
| `CLOUD_SERVICE_FERME` | cloud | 4 | Rien n'écoute sur l'instance |
| `CLOUD_ADRESSE_RESERVEE` | cloud | 3 | Adresse réservée par le fournisseur |
| `OBJ_DEVRAIT_ETRE_BLOQUE` | objectif | — | Ce trafic devrait être bloqué |
| `OBJ_SOURCE_INATTENDUE` | objectif | — | La destination voit une autre adresse source |
| `OBJ_CHEMIN` | objectif | — | Le trafic ne suit pas le chemin demandé |
| `OBJ_LINT` | objectif | — | La configuration contient encore des erreurs |
| `CALC_SYNTAXE` | calcul | — | Réponse mal formée |
| `CALC_RESEAU` | calcul | — | Adresse de réseau fausse |
| `CALC_BROADCAST` | calcul | — | Adresse de diffusion fausse |
| `CALC_PREMIERE` | calcul | — | Première adresse utilisable fausse |
| `CALC_DERNIERE` | calcul | — | Dernière adresse utilisable fausse |
| `CALC_MASQUE` | calcul | — | Masque faux |
| `CALC_PREFIXE` | calcul | — | Longueur de préfixe fausse |
| `CALC_NB_HOTES` | calcul | — | Nombre d'hôtes faux |
| `CALC_WILDCARD` | calcul | — | Masque inverse faux |
| `CALC_BINAIRE` | calcul | — | Conversion binaire fausse |
| `CALC_CATEGORIE` | calcul | — | Catégorie d'adresse fausse |
| `CALC_APPARTENANCE` | calcul | — | Appartenance au réseau mal évaluée |
| `CALC_CHEVAUCHEMENT` | calcul | — | Chevauchement mal évalué |
| `CALC_IPV6` | calcul | — | Forme IPv6 fausse |
| `VLSM_MANQUANT` | calcul | — | Sous-réseau manquant |
| `VLSM_SYNTAXE` | calcul | — | Sous-réseau mal écrit |
| `VLSM_BITS_HOTE` | calcul | — | Sous-réseau mal aligné |
| `VLSM_HORS_BLOC` | calcul | — | Sous-réseau hors du bloc de départ |
| `VLSM_TROP_PETIT` | calcul | — | Sous-réseau trop petit |
| `VLSM_CHEVAUCHEMENT` | calcul | — | Deux sous-réseaux se chevauchent |
| `VLSM_GASPILLAGE` | calcul | — | Sous-réseau plus grand que nécessaire |
| `CONFIG_ADRESSE_INVALIDE` | configuration | 3 | Adresse invalide |
| `CONFIG_MASQUE_INVALIDE` | configuration | 3 | Masque invalide |
| `CONFIG_IP_DUPLIQUEE` | configuration | 3 | Adresse configurée deux fois |
| `CONFIG_MAC_DUPLIQUEE` | configuration | 2 | Adresse MAC dupliquée |
| `CONFIG_ADRESSE_RESEAU` | configuration | 3 | Adresse de réseau donnée à un hôte |
| `CONFIG_ADRESSE_DIFFUSION` | configuration | 3 | Adresse de diffusion donnée à un hôte |
| `CONFIG_SOUS_RESEAUX_CHEVAUCHANTS` | configuration | 3 | Sous-réseaux qui se chevauchent sur un même équipement |
| `CONFIG_PREFIXE_BITS_HOTE` | configuration | 3 | Destination de route avec des bits d'hôte |
| `CONFIG_PASSERELLE_LOCALE` | configuration | 3 | Passerelle égale à une adresse locale |
| `CONFIG_ROUTEUR_SANS_FORWARD` | configuration | 3 | Routeur qui ne transmet pas |
| `CONFIG_INTERFACE_NON_RELIEE` | configuration | 1 | Interface sans lien |
| `CONFIG_LIEN_INVALIDE` | configuration | 1 | Lien mal décrit |
| `CONFIG_MTU_DIFFERENTE` | configuration | 2 | MTU différentes sur un même lien |
| `CONFIG_REGLE` | configuration | 3 | Règle de pare-feu invalide |
| `CONFIG_REGLE_MASQUEE` | configuration | 3 | Règle jamais atteinte |
| `CONFIG_WG` | configuration | 3 | Configuration WireGuard incohérente |
| `CONFIG_DNS` | configuration | 7 | Zone DNS incohérente |
| `CONFIG_VLAN` | configuration | 2 | VLAN incohérents sur un lien |
| `CONFIG_CLOUD` | configuration | 3 | Ressource cloud incohérente |
| `CONFIG_TLS` | configuration | 7 | Certificat incohérent |
| `SIM_LIMITE` | simulation | — | Simulation interrompue |

<!-- CATALOGUE:FIN -->
