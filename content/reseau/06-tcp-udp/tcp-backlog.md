---
id: tcp-backlog
titre: "File SYN et file d'acceptation : que se passe-t-il quand l'application n'accepte pas assez vite ?"
niveau: 3
tags: [tcp, backlog, somaxconn, ss]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais que le noyau termine la poignée de main sans l'application, et
où attendent les connexions entre-temps. Il attend les deux files, le rôle de `somaxconn` et
le symptôme d'un débordement, puis la lecture de `ss -ltn`. Confondre la file d'acceptation
avec une limite de connexions simultanées est la réponse qui l'inquiète.

## Réponse en 30 secondes

Un SYN reçu crée d'abord une demande dans la file SYN, en attendant le dernier ACK ; une fois
la poignée de main finie, la connexion passe dans la file d'acceptation, où elle attend que
l'application appelle `accept()`. La taille de cette seconde file est le `backlog` passé à
`listen()`, plafonné par `net.core.somaxconn`, 4096 par défaut depuis Linux 5.4. Quand elle
est pleine, Linux jette les nouveaux SYN sans répondre : les clients retransmettent et voient
des connexions lentes ou des timeouts, et le compteur `ListenOverflows` augmente. Sur une
socket en écoute, `ss -ltn` affiche dans `Recv-Q` le remplissage de la file et dans `Send-Q`
sa taille.

## Comprendre

Dans le laboratoire, un serveur Python ouvre une socket avec `listen(2)` puis ne fait plus
rien : il n'appelle jamais `accept()`. Six clients s'y connectent. Trois obtiennent une
connexion établie, alors que l'application n'a rien accepté ; les trois autres restent
bloqués en SYN-SENT et retransmettent leur SYN.

```diagram
type: blocks
caption: Le noyau termine la poignée de main seul ; l'application ne voit la connexion qu'en la retirant de la file d'acceptation.
nodes:
  - {id: cli, label: clients, sub: "SYN", at: [1, 1], style: ext}
  - {id: synq, label: file SYN, sub: "SYN-RECV, tcp_max_syn_backlog", at: [2, 1]}
  - {id: accq, label: file d'acceptation, sub: "ESTAB, min(backlog, somaxconn)", at: [3, 1], style: accent}
  - {id: app, label: application, sub: "accept()", at: [4, 1]}
  - {id: drop, label: SYN jeté, sub: "ListenOverflows +1", at: [3, 2], style: muted}
groups:
  - {label: "noyau du serveur", from: [2, 1], to: [3, 2]}
edges:
  - cli -> synq: SYN
  - synq -> accq: après le dernier ACK
  - accq -> app: accept()
  - accq --> drop: file pleine
```

Depuis Linux 2.2, le `backlog` de `listen()` fixe la longueur de la file des connexions
complètement établies, et non plus celle des demandes en cours, comme le précise listen(2).
Les demandes à moitié ouvertes, en SYN-RECV, ont leur propre limite,
`tcp_max_syn_backlog`. Si le `backlog` demandé dépasse `net.core.somaxconn`, il est réduit
en silence à cette valeur : un serveur qui demande 65 535 sur un noyau réglé à 128 n'aura que
128, sans message d'erreur.

Sur une socket en écoute, `ss` détourne ses colonnes : `Send-Q` affiche la taille maximale de
la file d'acceptation, et `Recv-Q` le nombre de connexions qui y attendent. Dans le labo, on
lit `Recv-Q 3` et `Send-Q 2` : avec un backlog de 2, le noyau a admis trois connexions, car
il compare au-delà de la limite et laisse entrer une connexion de plus. Ce détail
d'implémentation ne compte pas ; ce qui compte est qu'un `Recv-Q` égal ou supérieur au
`Send-Q` signale une file pleine, donc une application qui n'appelle pas `accept()` assez
vite.

Quand la file est pleine, Linux jette le SYN du client sans répondre. Le client retransmet, et
si l'application rattrape son retard, une tentative suivante réussit : c'est le
comportement prévu par listen(2), qui préfère ignorer la demande plutôt que renvoyer un refus
quand le protocole sait retransmettre. Vu du client, cela ressemble à un réseau qui perd des
paquets : des connexions qui prennent une, deux ou trois secondes de plus. Les compteurs
`TcpExtListenOverflows` et `TcpExtListenDrops` de `nstat` le confirment côté serveur.

Les SYN cookies traitent l'autre file. Quand la file SYN déborde, typiquement pendant une
attaque par inondation de SYN, le noyau encode l'état de la demande dans le numéro de
séquence de son SYN-ACK au lieu de le garder en mémoire. `tcp_syncookies` vaut 1 par défaut,
et la documentation du noyau précise qu'ils ne doivent pas servir à absorber une charge
légitime : si les journaux en signalent sans attaque, il faut agrandir les files.

La panne « La file d'acceptation est pleine » de la chaîne « Une connexion TCP, de connect() à close() » de la page Chaînes place ce débordement dans
la vie complète d'une connexion.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Lance un serveur qui écoute avec un
backlog de 2 et n'accepte jamais, puis remets à zéro les compteurs de `nstat`.

```bash
sudo ip netns exec ch06-s python3 -c '
import socket,time
s=socket.socket(); s.bind(("0.0.0.0",9100)); s.listen(2); time.sleep(600)
' &
sudo ip netns exec ch06-s nstat -n
```

- `-c` (de `python3`) : exécute le programme donné entre apostrophes.
- `listen(2)` : ouvre la socket aux connexions avec un backlog de 2.
- `-n` (de `nstat`) : met à jour l'historique des compteurs sans rien afficher, pour ne voir
  ensuite que les nouveaux événements.

Lance six clients qui tentent de se connecter et gardent leur connexion. Prédis combien
seront établis.

```bash
for i in 1 2 3 4 5 6; do sudo ip netns exec ch06-c python3 -c '
import socket,time
s=socket.socket(); s.settimeout(30)
try:
  s.connect(("10.6.0.2",9100)); time.sleep(300)
except Exception as e: print(e)
' & done
```

- `settimeout(30)` : abandonne la connexion après trente secondes.

Quatre secondes plus tard, regarde la socket en écoute, puis les connexions des deux côtés.

```bash
sudo ip netns exec ch06-s ss -ltn 'sport = :9100'
sudo ip netns exec ch06-c ss -tan 'dport = :9100'
```

- `-ltn` : les sockets TCP en écoute (`-l`, `-t`), avec numéros de port (`-n`).
- `-tan` : toutes les sockets TCP (`-a`), avec numéros de port.
- `'sport = :9100'` : filtre sur le port local 9100.
- `'dport = :9100'` : filtre sur le port distant 9100.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 3      2            0.0.0.0:9100      0.0.0.0:*
State    Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
SYN-SENT 0      1           10.6.0.1:39282     10.6.0.2:9100
SYN-SENT 0      1           10.6.0.1:39288     10.6.0.2:9100
SYN-SENT 0      1           10.6.0.1:39286     10.6.0.2:9100
ESTAB    0      0           10.6.0.1:39280     10.6.0.2:9100
ESTAB    0      0           10.6.0.1:39276     10.6.0.2:9100
ESTAB    0      0           10.6.0.1:39274     10.6.0.2:9100
```

Le serveur n'a appelé `accept()` pour aucune connexion, et pourtant trois clients sont en
ESTAB : le noyau a fait la poignée de main seul. Les trois autres attendent. Les compteurs
du serveur racontent la même histoire :

```bash
sudo ip netns exec ch06-s nstat TcpExtListenOverflows TcpExtListenDrops
```

- `nstat` suivi de noms : n'affiche que ces compteurs, en écart depuis la remise à zéro.

```console
#kernel
TcpExtListenOverflows           12                 0.0
TcpExtListenDrops               12                 0.0
```

Douze SYN jetés en quatre secondes : les trois clients en attente ont chacun retransmis
plusieurs fois. Enfin, la valeur par défaut du plafond :

```bash
sudo ip netns exec ch06-s sysctl net.core.somaxconn net.ipv4.tcp_max_syn_backlog net.ipv4.tcp_syncookies
```

- `sysctl` suivi de noms : affiche ces paramètres du noyau.

```console
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 2048
net.ipv4.tcp_syncookies = 1
```

## Idée reçue

« Le backlog, c'est le nombre maximal de clients connectés. » C'est seulement la file des
connexions établies que l'application n'a pas encore acceptées. Un serveur qui appelle
`accept()` rapidement peut tenir des dizaines de milliers de connexions avec un backlog de
128 ; un serveur bloqué déborde avec un backlog de 65 535.

## Relances probables

**Comment connais-tu le backlog réellement demandé par un serveur ?** Par le `Send-Q` de sa
socket en écoute, sans lire son code. Le serveur HTTP de Python de la question
[[tcp-ports]] affiche 5, une valeur choisie par le programme et bien inférieure à
`somaxconn`.

**Que changer quand `ListenOverflows` augmente ?** D'abord comprendre pourquoi l'application
n'accepte pas : boucle bloquée, trop peu de processus. Ensuite seulement augmenter le
`backlog` de l'application et `somaxconn`, les deux, puisque le plus petit gagne.

**Pourquoi le client ne reçoit-il pas un refus explicite ?** Parce qu'un refus serait
définitif, alors qu'une file pleine est souvent passagère. En jetant le SYN, le serveur laisse
le client retransmettre, comme décrit dans [[tcp-refused-timeout]].

## Sources

- #link https://man7.org/linux/man-pages/man2/listen.2.html — listen(2), sections DESCRIPTION et NOTES : le backlog borne la file des connexions établies depuis Linux 2.2, plafonné par `somaxconn` (4096 depuis Linux 5.4), et une demande peut être ignorée quand la file est pleine.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_max_syn_backlog` (demandes en SYN_RECV, par socket) et `tcp_syncookies` (1 par défaut, solution de secours qui ne doit pas absorber une charge légitime).
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-l`, `-t`, `-a`, `-n` et les filtres `sport` et `dport`.
- #link https://man7.org/linux/man-pages/man8/nstat.8.html — nstat(8) : `-n` met à jour l'historique sans rien afficher.
