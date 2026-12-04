---
id: dns-resolv-conf
titre: "Comment Linux choisit-il son serveur DNS, et pourquoi `dig` et `ping` ne voient-ils pas la même adresse ?"
niveau: 2
tags: [dns, nsswitch, resolv-conf, systemd-resolved]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais le chemin réel d'une résolution sur un serveur Linux, et
pas seulement le fichier `/etc/resolv.conf`. Il attend le rôle de `nsswitch.conf`, de
`/etc/hosts` et de systemd-resolved à 127.0.0.53. La réponse qui inquiète : « je teste
avec `dig`, donc l'application voit la même chose », alors que `dig` court-circuite tout ce
que l'application consulte.

## Réponse en 30 secondes

Une application résout un nom par la fonction `getaddrinfo` de la bibliothèque C. Celle-ci
lit la ligne `hosts:` de `/etc/nsswitch.conf`, qui donne l'ordre des sources : en général
`files`, donc `/etc/hosts`, puis `dns`. La source `dns` envoie la question aux serveurs
listés dans `/etc/resolv.conf`, trois au plus. Sur Ubuntu et Fedora, ce fichier ne contient
que 127.0.0.53, le résolveur local systemd-resolved, qui transmet aux vrais serveurs appris
par DHCP ou par la configuration ; `resolvectl status` les affiche. `dig`, lui, ignore
`nsswitch.conf` et `/etc/hosts` : il parle DNS directement. Pour voir ce que voit
l'application, j'utilise `getent ahosts`.

## Comprendre

Sur le banc du chapitre, le client `ch07-cli` a un `/etc/hosts` qui dit que
`www.example.test` vaut 10.7.0.99, alors que la zone DNS dit 10.7.0.80. La même question
posée par deux outils donne deux réponses : `dig` répond 10.7.0.80, `getent ahosts` et
`ping` répondent 10.7.0.99.

```diagram
type: blocks
caption: L'application passe par la bibliothèque C et nsswitch.conf ; dig envoie sa question DNS directement au serveur de resolv.conf, sans lire /etc/hosts.
nodes:
  - {id: app, label: "ping, curl, navigateur", sub: "getaddrinfo()", at: [1, 1], style: ext}
  - {id: nss, label: "nsswitch.conf", sub: "hosts: files … dns", at: [2, 1], style: accent}
  - {id: hosts, label: "/etc/hosts", sub: "10.7.0.99 www.example.test", at: [3, 1], style: store}
  - {id: dig, label: dig, sub: "client DNS autonome", at: [1, 2], style: ext}
  - {id: rc, label: "resolv.conf", sub: "nameserver 10.7.0.53", at: [2, 2]}
  - {id: rec, label: "récursif", sub: "10.7.0.53", at: [3, 2]}
edges:
  - app -> nss
  - nss -> hosts: 1. files
  - nss -> rc: 2. dns
  - dig -> rc
  - rc -> rec: UDP 53
```

Le Name Service Switch, NSS, est le mécanisme de la glibc qui choisit les sources de
chaque base : utilisateurs, groupes, noms d'hôtes. La ligne `hosts:` de la machine du
banc, une Ubuntu, est la suivante :

```text
hosts:          files mdns4_minimal [NOTFOUND=return] dns mymachines
```

Les sources sont essayées dans l'ordre, et la première qui trouve le nom gagne. `files`
lit `/etc/hosts`. `mdns4_minimal` répond aux noms en `.local` par multicast, et
`[NOTFOUND=return]` arrête la recherche si ce module dit « introuvable » pour un tel nom.
`dns` utilise `/etc/resolv.conf`. Sur une machine où le paquet `libnss-resolve` est
installé, un module `resolve`, placé en tête de la ligne, avant `files`, remplace `dns` et parle
directement à systemd-resolved, sans passer par le protocole DNS ; systemd-resolved lit
lui-même `/etc/hosts` et le garde en cache.

Le fichier `/etc/resolv.conf` ne donne que le point d'entrée. Sur Ubuntu, c'est un lien
vers `/run/systemd/resolve/stub-resolv.conf`, qui contient le seul serveur 127.0.0.53.
systemd-resolved écoute à cette adresse, garde un cache, et transmet aux serveurs propres à
chaque interface, appris par DHCP ou par NetworkManager. Changer `resolv.conf` à la main est
donc inutile : il est réécrit, et les vrais serveurs se lisent avec `resolvectl status`.

Le fichier porte aussi des options qui changent le nombre de requêtes. `search` ajoute des
domaines aux noms courts, `ndots` fixe le seuil de points en dessous duquel ces domaines
sont essayés d'abord, et `timeout` et `attempts`, de 5 secondes et 2 essais par défaut,
fixent la patience du client. Kubernetes en fait un usage intensif : voir [[svc-ndots]] et
[[svc-dns-noms]].

Une conséquence pratique suit. Un `/etc/hosts` oublié après une migration fait dire à `dig`
que tout va bien, alors que l'application continue d'aller sur l'ancienne adresse. La
commande `getent ahosts` passe par le même chemin que l'application et tranche.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre. Donne au client un `/etc/hosts`
propre : comme pour `resolv.conf`, `ip netns exec` monte `/etc/netns/ch07-cli/hosts` à la
place de `/etc/hosts`.

```bash
printf '127.0.0.1 localhost\n10.7.0.99 www.example.test\n' | sudo tee /etc/netns/ch07-cli/hosts
```

- `printf` : écrit les deux lignes, `\n` marquant chaque fin de ligne.
- `tee` : recopie l'entrée dans le fichier, ici avec les droits root.

Prédis les deux réponses, puis lance-les.

```bash
sudo ip netns exec ch07-cli dig +short www.example.test
sudo ip netns exec ch07-cli getent ahosts www.example.test
sudo ip netns exec ch07-cli ping -c1 -W1 www.example.test
```

- `+short` : n'affiche que les valeurs de la réponse.
- `getent ahosts` : résout le nom avec `getaddrinfo`, comme une application.
- `-c1` : un seul paquet ; `-W1` : une seconde d'attente au plus.

```console
10.7.0.80
10.7.0.99       STREAM www.example.test
10.7.0.99       DGRAM  
10.7.0.99       RAW    
PING www.example.test (10.7.0.99) 56(84) bytes of data.
[…]
```

`getent` affiche une ligne par type de socket ; l'adresse vient de `/etc/hosts`, et le DNS
n'a pas été consulté. Pour voir l'ordre de lecture, trace les appels système d'une
résolution d'un nom absent de `/etc/hosts`.

```bash
sudo ip netns exec ch07-cli strace -f -e trace=openat,connect getent hosts mail.example.test 2>&1 | grep -v ENOENT | grep -E "nsswitch|resolv|hosts|connect|libnss"
```

- `strace` : affiche les appels système du programme.
- `-f` : suit aussi les processus et fils créés.
- `-e trace=openat,connect` : ne garde que les ouvertures de fichiers et les connexions.
- `2>&1` : envoie la sortie de `strace`, écrite sur l'erreur standard, dans le tube.
- `grep -v ENOENT` : retire les fichiers absents ; `-v` inverse le filtre.
- `grep -E` : `-E` active l'alternative `|` des expressions étendues.

```console
openat(AT_FDCWD, "/etc/resolv.conf", O_RDONLY|O_CLOEXEC) = 3
openat(AT_FDCWD, "/etc/nsswitch.conf", O_RDONLY|O_CLOEXEC) = 3
openat(AT_FDCWD, "/etc/hosts", O_RDONLY|O_CLOEXEC) = 3
openat(AT_FDCWD, "/lib/x86_64-linux-gnu/libnss_mdns4_minimal.so.2", O_RDONLY|O_CLOEXEC) = 3
connect(3, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("10.7.0.53")}, 16) = 0
[…]
```

Tu lis l'ordre de `nsswitch.conf` : `/etc/hosts`, le module mDNS, puis la connexion UDP au
serveur de `resolv.conf`. Termine en retirant le fichier ajouté.

```bash
sudo rm /etc/netns/ch07-cli/hosts
```

Sur ton poste, `resolvectl status` affiche les serveurs réels de chaque interface, et
`resolvectl query example.com` résout un nom en disant par quelle interface il est passé.

## Idée reçue

« `dig` montre ce que verra mon application. » `dig` est un client DNS autonome. Il ne lit
ni `nsswitch.conf` ni `/etc/hosts`, n'applique ni mDNS ni le cache de l'application, et
n'utilise `search` qu'avec l'option `+search`. Pour reproduire ce que fait un programme,
utilise `getent ahosts`, et `getent ahostsv4` pour la seule famille IPv4.

## Relances probables

- **Combien de `nameserver` peut-on mettre dans `resolv.conf` ?** Trois : la glibc ignore les
  suivants. Elle les essaie dans l'ordre, et passe au suivant après le délai `timeout`.
- **Pourquoi utiliser `ahosts` plutôt que `hosts` avec `getent` ?** Sur le banc,
  `getent hosts www.example.test` a répondu 2001:db8::80, l'AAAA du DNS, malgré l'entrée de
  `/etc/hosts`. La base `hosts` passe par `gethostbyname2`, qui ne cherche qu'une famille
  d'adresses ; elle a cherché une IPv6, que `/etc/hosts` n'avait pas. `ahosts` passe par
  `getaddrinfo`, comme les applications.
- **Comment un Pod choisit-il son serveur ?** Par `dnsPolicy` et `dnsConfig` : voir
  [[svc-ndots]].

## Sources

- #link https://man7.org/linux/man-pages/man5/nsswitch.conf.5.html — nsswitch.conf(5) : l'ordre des sources par base, et les actions comme `[NOTFOUND=return]`.
- #link https://man7.org/linux/man-pages/man5/resolv.conf.5.html — resolv.conf(5) : jusqu'à MAXNS, trois serveurs ; les options `search`, `ndots`, `timeout` (5 secondes par défaut) et `attempts` (2 par défaut).
- #link https://man7.org/linux/man-pages/man8/nss-resolve.8.html — nss-resolve(8) : le module `resolve` remplace `nss-dns`, se place avant `files`, et systemd-resolved gère `/etc/hosts` lui-même.
- #link https://man7.org/linux/man-pages/man1/getent.1.html — getent(1) : la base `ahosts` passe par `getaddrinfo`, comme une application.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-resolved.service.html — systemd-resolved.service(8) : le résolveur local écoute sur 127.0.0.53, et `/run/systemd/resolve/stub-resolv.conf` le désigne comme seul serveur.
- #link https://www.freedesktop.org/software/systemd/man/latest/resolvectl.html — resolvectl(1) : `status` affiche les serveurs DNS par interface, `query` résout un nom par systemd-resolved.
- #link https://man7.org/linux/man-pages/man8/ip-netns.8.html — ip-netns(8) : `ip netns exec` monte les fichiers de `/etc/netns/NOM/` à la place de ceux de `/etc`.
