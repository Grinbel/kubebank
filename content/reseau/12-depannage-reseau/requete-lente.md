---
id: dep-latence
titre: "Une requête est lente : comment trouves-tu qui mange le temps ?"
niveau: 3
tags: [depannage, latence, curl, dns]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une décomposition, pas une impression. Il attend que tu découpes la requête en
DNS, connexion TCP, négociation TLS et attente du premier octet, et que tu saches relier
chaque morceau à un nombre d'allers-retours. La réponse qui inquiète accuse « le réseau »
sans savoir si le temps se perd dans la résolution, sur le chemin ou dans l'application.

## Réponse en 30 secondes

Je mesure avec `curl -w` les temps cumulés : fin du DNS, fin de la connexion TCP, fin de
TLS, premier octet, total. Par différence, j'obtiens la durée de chaque étape. Je compare
ensuite à la latence du chemin. Une connexion TCP coûte un aller-retour, TLS 1.3 un de
plus, la requête HTTP encore un : si chaque étape coûte un aller-retour de 100 ms, le
réseau est simplement loin. Si le DNS seul prend 300 ms, le problème est le résolveur. Si
tout est rapide jusqu'à TLS et que le premier octet tarde, c'est le serveur qui calcule. Je
rejoue ensuite avec `--resolve` ou depuis une autre machine pour confirmer.

## Comprendre

Dans le laboratoire, une requête HTTPS de `sb-a1` vers `web.lab.test` prend 3 ms au total.
Pose un délai de 100 ms sur le lien `to-r2` de `sb-r1`, dans le sens qui va vers le LAN B,
avec `tc netem`. Le ping passe à 100 ms, et la même requête relève
`dns=0.100664 tcp=0.200910 tls=0.305130 ttfb=0.405609`. Chaque étape a pris environ 100 ms,
soit exactement un aller-retour.

```diagram
type: sequence
caption: Avec 100 ms d'aller-retour, chaque étape coûte un aller-retour ; le premier octet arrive à 405 ms.
actors: [sb-a1, sb-dns, sb-b1]
steps:
  - sb-a1 -> sb-dns: A? web.lab.test
  - sb-dns --> sb-a1: réponse, dns = 0,10 s
  - sb-a1 -> sb-b1: SYN
  - sb-b1 --> sb-a1: SYN-ACK, tcp = 0,20 s
  - sb-a1 -> sb-b1: ClientHello
  - sb-b1 --> sb-a1: ServerHello ... Finished
  - note sb-a1: tls = 0,31 s
  - sb-a1 => sb-b1: GET /
  - sb-b1 --> sb-a1: premier octet, ttfb = 0,41 s
```

Ce comptage s'explique par les protocoles. Le serveur DNS du labo se trouve sur le LAN B,
donc la question et sa réponse traversent le lien ralenti : un aller-retour. La connexion
TCP attend le SYN-ACK : un aller-retour. TLS 1.3 envoie le ClientHello et reçoit en retour
tout ce qu'il faut pour finir : un aller-retour, contre deux pour TLS 1.2. La requête HTTP
part avec le dernier message du client et la réponse revient : un aller-retour de plus. Le
total, quatre allers-retours, donne 405 ms.

Change maintenant la cause. Retire le délai du lien et pose 300 ms sur l'interface du seul
serveur DNS. La requête relève `dns=0.300759 tcp=0.301233 tls=0.304524`. Le DNS prend
300 ms, puis la connexion et TLS ne coûtent plus que 0,5 ms et 3 ms. Le profil est
complètement différent, et il désigne le résolveur : une requête reprise avec `--resolve`
retomberait à 3 ms.

On lit donc les nombres en les comparant à l'aller-retour du chemin, mesuré par ping ou
par la durée de la connexion TCP elle-même. Une étape qui vaut un aller-retour est
normale ; une étape qui en vaut dix cache une retransmission, un délai d'attente ou un
serveur lent. Trois profils reviennent souvent. Un DNS long seul désigne un résolveur
lent, ou un délai de cinq secondes sur une requête perdue. Un TCP long seul désigne une
perte du SYN, retransmis au bout d'une seconde, ou une file d'acceptation pleine. Un premier
octet long seul, après une TLS rapide, désigne l'application ou sa base de données, et
c'est alors du côté serveur qu'on regarde.

Côté Kubernetes, le délai de cinq secondes sur les requêtes DNS a une cause connue, une
course dans conntrack, traitée dans [[svc-dns-timeouts]].

## Vérifie-le toi-même

Il faut le serveur HTTPS de `sb-b1` et le fichier `/etc/netns/sb-a1/resolv.conf`, comme dans
[[dep-dig-curl]]. Pose un délai de 100 ms sur `to-r2`, puis mesure. Prédis les quatre
temps avant de lancer.

```bash
sudo ip netns exec sb-r1 tc qdisc add dev to-r2 root netem delay 100ms
sudo ip netns exec sb-a1 curl -sk -o /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' https://web.lab.test/
sudo ip netns exec sb-r1 tc qdisc del dev to-r2 root
```

- `ip netns exec sb-r1` : lance `tc` dans le netns du routeur.
- `tc qdisc add dev to-r2 root netem delay 100ms` : retarde de 100 ms chaque paquet qui
  sort par `to-r2`, donc seulement dans le sens du LAN A vers le LAN B.
- `-sk` : `-s` rend curl muet, `-k` accepte le certificat autosigné.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '...'` : affiche les temps cumulés depuis le début de la requête.
- `tc qdisc del dev to-r2 root` : retire le délai.

```console
dns=0.100664 tcp=0.200910 tls=0.305130 ttfb=0.405609 total=0.405682
```

Déplace le délai sur le seul serveur DNS et mesure de nouveau.

```bash
sudo ip netns exec sb-dns tc qdisc add dev eth0 root netem delay 300ms
sudo ip netns exec sb-a1 curl -sk -o /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' https://web.lab.test/
sudo ip netns exec sb-dns tc qdisc del dev eth0 root
```

- `ip netns exec sb-dns` : agit dans le netns du serveur DNS.
- `netem delay 300ms` : retarde de 300 ms tout ce qui sort de `sb-dns`, donc ses réponses.

```console
dns=0.300759 tcp=0.301233 tls=0.304524 ttfb=0.304656 total=0.304687
```

## Idée reçue

« Une requête lente, c'est la bande passante. » Pour une petite réponse, le débit ne joue
presque aucun rôle : le temps se compte en allers-retours. Une page de quelques kilooctets
servie à 100 ms d'aller-retour coûte quatre allers-retours en HTTPS, quel que soit le débit
du lien.

## Relances probables

- **Comment réduire le nombre d'allers-retours ?** En réutilisant les connexions, avec
  keep-alive ou HTTP/2, qui suppriment TCP et TLS des requêtes suivantes. Un cache DNS
  près du client retire l'aller-retour de la résolution.
- **Pourquoi le délai posé dans un seul sens double-t-il pourtant l'aller-retour ?** Il ne
  le double pas : il l'allonge de 100 ms, la durée ajoutée sur l'aller. Le retour reste
  instantané dans le labo.
- **Comment mesurer côté serveur ?** Les journaux du serveur web peuvent enregistrer la
  durée de traitement de chaque requête. Comparée au premier octet vu par le client, elle
  sépare le temps de calcul du temps de réseau.

## Sources

- #link https://man7.org/linux/man-pages/man1/curl.1.html — curl(1) : variables `time_namelookup`, `time_connect`, `time_appconnect`, `time_starttransfer` et `time_total`, mesurées depuis le début de la requête.
- #link https://man7.org/linux/man-pages/man8/tc-netem.8.html — tc-netem(8) : `delay` retarde les paquets sortants de l'interface.
- #link https://www.rfc-editor.org/rfc/rfc8446.html#section-2 — RFC 8446, section 2 « Protocol Overview » : la poignée de main complète de TLS 1.3 tient en un aller-retour avant les données applicatives.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5 — RFC 9293, section 3.5 : l'ouverture de connexion TCP en trois segments.
