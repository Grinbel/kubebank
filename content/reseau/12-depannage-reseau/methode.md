---
id: dep-methode
titre: "Quelle est ta méthode quand « le réseau ne marche pas » ?"
niveau: 1
tags: [depannage, methode, routage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre une démarche, pas une liste de commandes. Il attend que tu précises
d'abord le symptôme, que tu testes du bas vers le haut et que tu ne changes qu'une chose à
la fois. La réponse qui inquiète commence par « je redémarre » ou « je regarde le pare-feu »
sans savoir encore ce qui échoue.

## Réponse en 30 secondes

Je commence par préciser la panne : qui ne joint pas quoi, sur quel port, depuis quand, et
qu'est-ce qui a changé. Ensuite je teste du bas vers le haut. Je vérifie que l'interface est
montée et adressée, que la route existe, que le voisin répond, puis que le nom se résout, que
le port s'ouvre et enfin que l'application répond. À chaque étape je formule une seule
hypothèse et un test qui la confirme ou l'élimine. Quand le test passe d'un côté et échoue de
l'autre, je capture le trafic aux deux extrémités pour voir où le paquet disparaît. Je ne
corrige qu'après avoir prouvé la cause, et je vérifie que le symptôme initial a disparu.

## Comprendre

Pose une panne concrète dans le laboratoire. Depuis l'hôte `sb-a1`, sur le LAN A, la page
`http://web.lab.test/` servie par `sb-b1`, sur le LAN B, ne répond plus : `curl` attend trois
secondes puis abandonne. Ce symptôme dit seulement qu'une réponse n'est pas revenue. Il peut
venir du nom, de l'aller, du retour, d'un pare-feu ou du serveur. La méthode sert à éliminer
ces hypothèses une par une, dans un ordre qui évite de chercher en haut ce qui casse en bas.

La première étape consiste à cadrer. « Qui » est `sb-a1` ; « vers quoi » est `web.lab.test`
sur le port 80 ; « depuis quand » oriente vers le dernier changement. Une panne qui touche
une seule machine et une panne qui touche tout un sous-réseau n'appellent pas les mêmes
tests, donc cette question fait gagner du temps avant toute commande.

Vient ensuite la remontée des couches. Le nom se résout : `dig` renvoie `10.2.0.10`, donc le
DNS, le système qui traduit les noms en adresses, est hors de cause, et le serveur DNS du
LAN B joint bien le LAN A. Le ping échoue, ce qui place le problème au niveau IP, en dessous
de HTTP. La table de routage de `sb-a1` envoie bien le paquet à sa passerelle `10.1.0.1`. Il
reste à savoir si l'aller ou le retour casse, et une seule commande le tranche : une capture
sur `sb-b1` montre les requêtes ICMP qui arrivent, sans aucune réponse qui repart.

```diagram
type: blocks
caption: L'aller arrive jusqu'à sb-b1 ; c'est le retour qui n'a pas de route.
nodes:
  - {id: a1, label: sb-a1, sub: "10.1.0.10", at: [1, 1], style: ext}
  - {id: r1, label: sb-r1, sub: "10.1.0.1", at: [2, 1]}
  - {id: r2, label: sb-r2, sub: "10.2.0.1", at: [3, 1]}
  - {id: b1, label: sb-b1, sub: "pas de route par défaut", at: [4, 1], style: accent}
edges:
  - a1 -> r1: echo request
  - r1 -> r2
  - r2 -> b1: arrive
  - b1 --> r2: réponse impossible
```

Le paquet arrive donc à destination, et la question devient « pourquoi `sb-b1` ne répond-il
pas ? ». Sa table ne contient que le réseau local : sans route par défaut, le noyau ne sait
pas où envoyer une réponse vers `10.1.0.10` et renvoie « Network is unreachable ». La
correction remet la route, puis on rejoue le symptôme initial, `curl`, et non un test
intermédiaire.

Ce déroulé illustre trois règles. Tester du bas vers le haut évite d'analyser des en-têtes
HTTP quand l'IP ne passe pas. Une hypothèse à la fois rend chaque résultat interprétable :
si tu changes deux réglages et que tout remarche, tu ne sais pas lequel comptait. Observer
aux deux bouts sépare l'aller du retour, la moitié des pannes de routage se trouvant au
retour. La chaîne « Un ping d'un LAN à l'autre, saut par saut », dans l'onglet Chaînes,
déroule ce même trajet nœud par nœud avec ses pannes.

## Vérifie-le toi-même

Pose la panne en retirant la route par défaut de `sb-b1`. Relance `sudo lab/reseau/up.sh`
à la fin si tu préfères repartir d'un labo propre.

```bash
sudo ip -n sb-b1 route del default
sudo ip netns exec sb-a1 curl -sS -o /dev/null --max-time 3 http://web.lab.test/
```

- `ip -n sb-b1` : applique la commande `ip` dans le netns `sb-b1`.
- `route del default` : retire la route par défaut.
- `ip netns exec sb-a1` : lance la commande qui suit dans le netns `sb-a1`.
- `-sS` : `-s` masque la barre de progression, `-S` affiche quand même l'erreur.
- `-o /dev/null` : jette le corps de la réponse.
- `--max-time 3` : abandonne après trois secondes.

Le netns `sb-a1` doit trouver le serveur DNS du labo : `ip netns exec` lit
`/etc/netns/sb-a1/resolv.conf` s'il existe. Crée ce fichier une fois avec la ligne
`nameserver 10.2.0.53`.

```console
curl: (28) Connection timed out after 3002 milliseconds
```

Remonte maintenant les couches : le nom, l'IP, puis la route de départ. Prédis ce que
chaque commande va donner avant de la lancer.

```bash
sudo ip netns exec sb-a1 dig +short web.lab.test
sudo ip netns exec sb-a1 ping -c2 -W1 10.2.0.10
sudo ip netns exec sb-a1 ip route get 10.2.0.10
```

- `dig +short` : n'affiche que la réponse, ici l'adresse.
- `-c2` : envoie deux requêtes ; `-W1` : attend une seconde au plus chaque réponse.
- `ip route get` : demande au noyau quelle route il choisirait pour cette adresse.

```console
10.2.0.10
2 packets transmitted, 0 received, 100% packet loss, time 1061ms
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0 
    cache 
```

Le nom et le départ sont bons, l'IP échoue. Capture sur `sb-b1` pendant qu'un ping part de
`sb-a1`, depuis un second terminal.

```bash
sudo ip netns exec sb-b1 tcpdump -i eth0 -nn -c 4 icmp
```

- `-i eth0` : écoute l'interface `eth0` du netns.
- `-nn` : n'essaie de traduire ni les adresses en noms ni les ports en services.
- `-c 4` : s'arrête après quatre paquets.
- `icmp` : filtre qui ne garde que les paquets ICMP.

```console
03:47:18.989548 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 33340, seq 1, length 64
03:47:20.036626 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 33340, seq 2, length 64
```

Les requêtes arrivent, aucune réponse ne repart. Regarde la table de `sb-b1`, puis corrige
et rejoue le symptôme d'origine.

```bash
sudo ip netns exec sb-b1 ip route
sudo ip netns exec sb-b1 ip route get 10.1.0.10
sudo ip -n sb-b1 route add default via 10.2.0.1
sudo ip netns exec sb-a1 curl -sS -o /dev/null -w '%{http_code}\n' --max-time 3 http://web.lab.test/
```

- `route add default via 10.2.0.1` : remet la route par défaut vers le routeur `sb-r2`.
- `-w '%{http_code}\n'` : affiche le code HTTP de la réponse.

```console
10.2.0.0/24 dev eth0 proto kernel scope link src 10.2.0.10 
RTNETLINK answers: Network is unreachable
200
```

## Idée reçue

« Si le DNS répond, le réseau entre les deux machines fonctionne. » Le serveur DNS est une
autre machine, avec sa propre table de routage. Dans le labo, `sb-dns` répond parfaitement
alors que `sb-b1`, sur le même LAN, ne peut plus renvoyer un seul paquet. Un test ne
prouve que le chemin qu'il emprunte.

## Relances probables

- **Pourquoi capturer côté destination plutôt que côté source ?** La capture côté source
  montre seulement que le paquet part. Côté destination, elle dit si l'aller arrive, ce qui
  coupe le chemin en deux d'un seul coup.
- **Et si tu n'as pas accès à la destination ?** Tu captures sur le dernier équipement que
  tu contrôles, ou tu lis les journaux de flux du fournisseur cloud. Le routage et le
  retour sont traités dans [[rte-retour]].
- **Quand changes-tu deux choses à la fois ?** Jamais pendant le diagnostic. En situation
  de crise, on peut appliquer un contournement large, mais on revient ensuite à la cause
  unique pour la post-mortem.

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `ip route get` affiche la route que le noyau choisirait pour une destination.
- #link https://man7.org/linux/man-pages/man8/ip-netns.8.html — ip-netns(8) : `ip netns exec` lit `/etc/netns/<nom>/resolv.conf` à la place de `/etc/resolv.conf`.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : options `-i`, `-nn` et `-c`.
- #link https://man7.org/linux/man-pages/man1/curl.1.html — curl(1) : options `-s`, `-S`, `--max-time` et la variable `http_code` de `-w`.
