---
id: vpn-wireguard
titre: "Comment fonctionne WireGuard ?"
niveau: 2
tags: [wireguard, vpn, cryptokey-routing, udp]
verifie: labo
---

## Ce que l'intervieweur cherche

WireGuard est devenu le VPN par défaut de beaucoup d'équipes. Le jury vérifie que tu sais
ce que contient une configuration, ce que fait réellement `AllowedIPs`, et comment les deux
pairs établissent leurs clés de session. La réponse qui inquiète décrit WireGuard comme un
client et un serveur qui se connectent, à la manière d'une session TLS.

## Réponse en 30 secondes

WireGuard est un VPN intégré au noyau Linux qui se présente comme une interface réseau,
`wg0`. Chaque pair a une paire de clés Curve25519 et connaît la clé publique des autres.
Pour chaque pair, la liste `AllowedIPs` sert deux fois : en sortie, elle choisit le pair
auquel envoyer un paquet selon sa destination ; en entrée, elle n'accepte un paquet
déchiffré que si sa source y figure. C'est le cryptokey routing. Les paquets voyagent en
UDP. Une poignée de main en un aller-retour, fondée sur le protocole Noise IK, dérive des
clés de session renouvelées toutes les deux minutes environ. Il n'y a ni client ni
serveur, seulement des pairs.

## Comprendre

Le laboratoire a un tunnel entre la passerelle `sb-gw` et la machine `sb-inet`. La commande
`wg show` en donne tout l'état. Côté `sb-gw`, l'interface écoute sur le port UDP 51820 et
connaît un pair, identifié par sa clé publique, autorisé pour la seule adresse
10.99.0.2/32. Côté `sb-inet`, le pair `sb-gw` est autorisé pour 10.99.0.1/32, 10.1.0.0/24
et 10.2.0.0/24, avec un point de terminaison, l'endpoint, 203.0.113.1:51820.

Cette asymétrie raconte le fonctionnement. Quand `sb-inet` envoie un paquet vers
10.2.0.10, sa table de routage le dirige vers `wg0`. WireGuard cherche alors quel pair
possède 10.2.0.10 dans ses `AllowedIPs`, trouve `sb-gw`, chiffre le paquet avec la clé de
session de ce pair et l'envoie en UDP à son endpoint. Quand `sb-gw` reçoit le datagramme,
l'en-tête lui dit quelle session utiliser ; il déchiffre, puis vérifie que la source
intérieure, 10.99.0.2, appartient bien aux `AllowedIPs` du pair qui l'a envoyé. Une clé
publique est donc liée à des adresses : c'est l'authentification qui tient lieu de
filtrage, d'où le nom de cryptokey routing.

```diagram
type: sequence
caption: Le premier paquet déclenche une poignée de main en un aller-retour, puis les données partent. Tailles UDP relevées sur le labo.
actors: [ch09-r1, ch09-r2]
steps:
  - note ch09-r1: un paquet pour 10.9.2.10 arrive sur wg0
  - ch09-r1 -> ch09-r2: initiation, 148 octets
  - note ch09-r2: authentifie r1 par sa clé publique
  - ch09-r2 --> ch09-r1: réponse, 92 octets
  - note ch09-r1: clés de session dérivées
  - ch09-r1 => ch09-r2: données chiffrées, 128 octets
  - ch09-r2 --> ch09-r1: réponse chiffrée, 128 octets
  - == après 120 s de session ==
  - ch09-r1 -> ch09-r2: nouvelle initiation
```

Il n'y a pas de connexion à ouvrir à l'avance. Au premier paquet à envoyer, le pair
expéditeur lance la poignée de main : un message d'initiation de 148 octets, une réponse
de 92 octets, et les deux côtés ont des clés symétriques. Ce schéma est celui de Noise IK,
où l'initiateur connaît déjà la clé publique statique du répondant. Le répondant
authentifie l'initiateur dès le premier message, et ne répond rien à un paquet qu'il ne
sait pas authentifier : un balayage de ports ne voit pas de service WireGuard. Les primitives
sont fixes, sans négociation de suites : Curve25519 pour l'échange de clés, ChaCha20-Poly1305
pour le chiffrement authentifié, BLAKE2s pour le hachage.

Les clés de session vieillissent vite. Le livre blanc fixe Rekey-After-Time à 120
secondes : l'expéditeur relance une poignée de main quand sa session a deux minutes et
qu'il envoie encore. Au-delà de Reject-After-Time, 180 secondes, une session n'est plus
utilisée. Un tunnel inactif n'émet donc rien, sauf si on lui demande un keepalive
persistant, comme les 25 secondes configurées côté `sb-inet`.

Deux conséquences surprennent. D'abord, `wg` ne crée aucune route : `AllowedIPs` choisit le
pair une fois le paquet arrivé sur `wg0`, mais c'est la table de routage du système qui doit
l'y envoyer. Le script `wg-quick` ajoute ces routes pour toi à partir des `AllowedIPs`.
Ensuite, l'endpoint se met à jour seul : la passerelle a appris 203.0.113.10:57241, un port
choisi au hasard par `sb-inet`, parce que l'adresse source du dernier paquet authentifié
devient l'endpoint du pair. La chaîne « Un paquet dans un tunnel WireGuard » détaille ce
trajet.

## Vérifie-le toi-même

Prédis ce que `sb-gw` connaît de son pair : une adresse, un port, des réseaux ? Lis l'état
du tunnel sur le labo.

```bash
sudo ip netns exec sb-gw wg show
```

- `ip netns exec sb-gw` : exécute dans le netns de la passerelle.
- `wg show` : affiche l'interface WireGuard, ses pairs et leurs compteurs.

```console
interface: wg0
  public key: <clé publique de gw>
  private key: (hidden)
  listening port: 51820

peer: <clé publique de inet>
  endpoint: 203.0.113.10:57241
  allowed ips: 10.99.0.2/32
  latest handshake: 8 seconds ago
  transfer: 436 B received, 348 B sent
```

L'endpoint n'a jamais été configuré sur `sb-gw` : il vient du premier paquet authentifié
reçu de `sb-inet`. Lis maintenant l'autre côté.

```bash
sudo ip netns exec sb-inet wg show
```

- `ip netns exec sb-inet` : exécute dans le netns `sb-inet`.
- `wg show` : affiche l'état de l'interface WireGuard de ce netns.

```console
interface: wg0
  public key: <clé publique de inet>
  private key: (hidden)
  listening port: 57241

peer: <clé publique de gw>
  endpoint: 203.0.113.1:51820
  allowed ips: 10.99.0.1/32, 10.1.0.0/24, 10.2.0.0/24
  latest handshake: 8 seconds ago
  transfer: 348 B received, 436 B sent
  persistent keepalive: every 25 seconds
```

Pour voir la poignée de main elle-même, monte un tunnel neuf entre deux netns de test,
`ch09-r1` et `ch09-r2`, et capture le transit pendant le tout premier ping.

```bash
sudo ip netns exec ch09-r1 tcpdump -n -i wan -c4 udp
```

- `ip netns exec ch09-r1` : exécute dans le netns de test `ch09-r1`.
- `-n` : affiche les adresses sans résolution de noms.
- `-i wan` : écoute l'interface de transit, où passent les datagrammes chiffrés.
- `-c4` : s'arrête après quatre paquets.
- `udp` : ne garde que l'UDP.

```console
03:39:57.200082 IP 192.0.2.1.51820 > 192.0.2.2.51820: UDP, length 148
03:39:57.200233 IP 192.0.2.2.51820 > 192.0.2.1.51820: UDP, length 92
03:39:57.200332 IP 192.0.2.1.51820 > 192.0.2.2.51820: UDP, length 128
03:39:57.200366 IP 192.0.2.2.51820 > 192.0.2.1.51820: UDP, length 128
```

Les deux premiers paquets sont l'initiation et la réponse ; les deux suivants sont la
requête et la réponse du ping, chiffrées. Le ping a eu sa réponse dès le premier essai,
parce que la poignée de main ne coûte qu'un aller-retour.

## Idée reçue

« `AllowedIPs` est une liste de contrôle d'accès, comme un pare-feu. » Elle filtre bien
les sources en entrée, mais elle sert d'abord de table de routage vers les pairs en
sortie. Mettre 0.0.0.0/0 sur un pair ne veut pas seulement dire « accepter toute source de ce
pair » : cela veut dire aussi « tout envoyer à ce pair », sauf ce qu'un préfixe plus précis attribue à un autre pair :
le choix du pair suit le préfixe le plus long, comme une table de routage.

## Relances probables

**Que se passe-t-il si une adresse figure dans les `AllowedIPs` de deux pairs ?** Elle ne
peut appartenir qu'à un seul : la dernière configuration la retire du premier pair. Le
détail du diagnostic est dans [[vpn-allowedips]].

**Pourquoi la MTU de `wg0` vaut-elle 1420 ?** WireGuard ajoute 60 octets sur IPv4 et 80 sur
IPv6, et 1420 laisse la place au pire cas sur un lien à 1500, voir [[vpn-mtu]].

**Comment WireGuard passe-t-il un NAT ?** L'endpoint suit l'adresse source vue, et le
keepalive persistant garde la traduction ouverte, voir [[vpn-nat-traversal]].

## Sources

- #link https://www.wireguard.com/protocol/ — WireGuard, Protocol & Cryptography : Noise IK, Curve25519, ChaCha20-Poly1305, BLAKE2s, transport UDP, aucune réponse à un message non authentifié.
- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, sections 2 et 2.1 : cryptokey routing, vérification de la source intérieure, mise à jour de l'endpoint ; section 6.1 : Rekey-After-Time 120 s et Reject-After-Time 180 s.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg.8 — wg(8) : commandes `show` et `set`, options `allowed-ips`, `endpoint` et `persistent-keepalive`.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg-quick.8 — wg-quick(8) : `wg-quick` déduit les routes des `AllowedIPs` des pairs et les ajoute à la table de routage.
- #link https://www.wireguard.com/quickstart/ — WireGuard, Quick Start : création de l'interface avec `ip link add wg0 type wireguard` et configuration par `wg`.
