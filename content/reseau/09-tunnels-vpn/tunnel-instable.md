---
id: vpn-panne-intermittente
titre: "Un tunnel tombe toutes les quelques heures : comment mènes-tu le diagnostic ?"
niveau: 5
tags: [depannage, wireguard, ipsec, rekey]
verifie: labo
---

## Ce que l'intervieweur cherche

Une panne intermittente ne se reproduit pas sur commande : le jury écoute ta méthode. Il
attend que tu relies la période de la panne à une minuterie précise, que tu saches lire
l'âge d'une poignée de main et que tu cites les causes classiques avec leur signature. La
réponse qui inquiète est « on a mis un script qui redémarre le tunnel ».

## Réponse en 30 secondes

Je commence par la période, parce qu'une panne régulière trahit une minuterie. Toutes les
heures ou toutes les huit heures, je pense au renouvellement des clés IPsec : durées de vie
différentes des deux côtés, ou réauthentification qui coupe le tunnel et revérifie un
certificat expiré. Après un silence, je pense à une traduction NAT expirée, donc à un
keepalive manquant. Si seuls les gros transferts échouent, c'est la MTU. Je mesure avec
l'âge de la dernière poignée de main, `wg show latest-handshakes` pour WireGuard ou les
journaux IKE, je corrèle avec l'heure de la panne, et je fixe la cause plutôt que de
redémarrer en boucle.

## Comprendre

Le premier réflexe est de mesurer, pas de deviner. Pour WireGuard, `wg show wg0
latest-handshakes` donne pour chaque pair l'heure de la dernière poignée de main réussie,
en secondes depuis l'époque Unix. Sur un tunnel de test où un ping part toutes les cinq
secondes, la valeur reste fixe pendant deux minutes, puis saute : la poignée de main
relevée à 1796352336 est remplacée par une nouvelle à 1796352459, 123 secondes plus tard.
C'est le Rekey-After-Time de 120 secondes du livre blanc, auquel s'ajoutent quelques
secondes d'attente du paquet suivant.

```diagram
type: blocks
caption: La période de la panne oriente vers la cause. Chaque branche a son indice mesurable.
nodes:
  - {id: s, label: tunnel instable, sub: "quand tombe-t-il ?", at: [2, 1], style: accent}
  - {id: p, label: à heure fixe, sub: "1 h, 8 h, 24 h", at: [1, 2]}
  - {id: q, label: après un silence, sub: "personne n'a parlé", at: [2, 2]}
  - {id: g, label: sur les gros transferts, sub: "ping et SSH passent", at: [3, 2]}
  - {id: p2, label: rekey ou réauth IKE, sub: "durées de vie, certificat", at: [1, 3]}
  - {id: q2, label: NAT ou pare-feu expiré, sub: "keepalive absent", at: [2, 3]}
  - {id: g2, label: MTU et ICMP filtré, sub: "MSS clamping", at: [3, 3]}
edges:
  - s -> p
  - s -> q
  - s -> g
  - p -> p2
  - q -> q2
  - g -> g2
```

La période est l'indice le plus fort. Une panne toutes les heures ou toutes les huit
heures rappelle les durées de vie d'IPsec : chez AWS, la phase 2 dure 3600 secondes et la
phase 1 28 800 secondes par défaut, et la documentation prévient que des durées
différentes de celles négociées peuvent interrompre le tunnel. Côté strongSwan, la
réauthentification recrée toute l'IKE SA ; en mode « break-before-make », elle coupe le
trafic le temps de la recréer. C'est aussi le seul moment où le certificat du pair est
revérifié : un certificat expiré depuis la veille fait tomber le tunnel à la
réauthentification suivante, pas avant.

Une panne après un silence désigne un état qui expire en chemin. Sur le tunnel de test
placé derrière un NAT, la traduction a disparu après plus de deux minutes sans trafic, et
le concentrateur ne joignait plus le client jusqu'à ce que celui-ci reparle. La signature
est l'asymétrie : le client relance la connexion et tout repart. La parade est un
keepalive plus court que le délai du NAT, 25 secondes pour WireGuard.

L'horloge peut aussi casser une poignée de main. Le message d'initiation de WireGuard
contient un horodatage TAI64N, et le répondant rejette toute initiation dont l'horodatage
n'est pas supérieur au dernier reçu de ce pair. Un pair dont l'horloge recule, après un
redémarrage sans synchronisation par exemple, voit ses poignées de main refusées jusqu'à
ce que son horloge dépasse l'ancienne valeur. Pour IPsec, une horloge fausse fait échouer
la validation des certificats.

Enfin, une panne qui ne touche que les gros transferts n'est pas une panne de tunnel mais
de taille de paquet : la poignée de main reste fraîche et le ping passe. Le diagnostic est
alors un ping avec DF et une taille croissante.

La méthode tient en quatre gestes : noter l'heure exacte de chaque coupure, relever en
continu l'âge de la poignée de main, lire les journaux IKE ou le compteur de poignées de
main au moment de la coupure, et comparer la période observée aux minuteries connues.

## Vérifie-le toi-même

Sur un tunnel de test où du trafic circule, prédis à quel moment la valeur de la dernière
poignée de main va changer. Relève-la toutes les 30 secondes pendant trois minutes.

```bash
for i in 0 1 2 3 4 5 6; do echo "t=$((i*30)) now=$(date +%s) $(sudo ip netns exec ch09-r1 wg show wg0 latest-handshakes)"; sleep 30; done
```

- `for i in 0 1 2 3 4 5 6` : répète la mesure sept fois.
- `date +%s` : l'heure actuelle en secondes depuis l'époque Unix, pour calculer l'âge.
- `ip netns exec ch09-r1` : lit l'état dans le routeur de test `ch09-r1`.
- `wg show wg0 latest-handshakes` : la clé publique de chaque pair et l'heure de sa dernière poignée de main.
- `sleep 30` : attend 30 secondes entre deux mesures.

```console
t=0 now=1796352336 <clé publique de r2>	1796351997
t=30 now=1796352366 <clé publique de r2>	1796352336
t=60 now=1796352396 <clé publique de r2>	1796352336
t=90 now=1796352426 <clé publique de r2>	1796352336
t=120 now=1796352456 <clé publique de r2>	1796352336
t=150 now=1796352486 <clé publique de r2>	1796352459
t=180 now=1796352516 <clé publique de r2>	1796352459
```

À `t=0`, la poignée de main avait 339 secondes : le tunnel était resté muet, sa session
avait expiré, et le premier ping en a déclenché une nouvelle, visible dès la ligne
suivante. Elle est renouvelée 123 secondes plus tard, alors que le trafic continue. Sur le
labo partagé, la même commande dans `sb-gw` montre une poignée de main de 55 secondes, que
le keepalive de 25 secondes de `sb-inet` entretient :

```bash
sudo ip netns exec sb-gw wg show wg0 latest-handshakes
```

- `ip netns exec sb-gw` : lit l'état de la passerelle du labo.
- `wg show wg0 latest-handshakes` : l'heure de la dernière poignée de main de chaque pair.

```console
<clé publique de inet>	1796352273
```

Un âge qui dépasse nettement 180 secondes alors que du trafic devrait circuler signale un
tunnel qui n'arrive plus à renouveler sa session.

## Idée reçue

« Un tunnel qui tombe régulièrement est un problème d'opérateur. » La régularité accuse au
contraire une minuterie de ta configuration : durée de vie des SA, délai d'un NAT, date
d'expiration d'un certificat. Une perte de lien chez un opérateur n'a pas d'horloge.

## Relances probables

**Comment distinguer un NAT expiré d'un rekey raté ?** Le NAT expiré suit un silence et
coupe un seul sens ; le rekey raté suit la durée de vie configurée, même sous trafic
continu, et laisse une trace dans les journaux IKE.

**Que fait la détection de pair mort ?** IKE envoie des messages de vivacité ; sans réponse
dans le délai, 40 secondes par défaut chez AWS, le tunnel est déclaré mort et l'action
configurée s'applique : fermer, ne rien faire ou redémarrer.

**Où sont les autres pistes ?** La traversée des NAT est dans [[vpn-nat-traversal]], la
taille de paquet dans [[vpn-mtu]], la bascule entre tunnels dans
[[vpn-routage-dynamique-tunnels]].

## Ce qui distingue une réponse senior

Un senior supervise l'âge des poignées de main et l'état de chaque tunnel, pas seulement la
connexion globale, et alerte avant la coupure. Il aligne explicitement les durées de vie
IPsec des deux côtés, surveille l'expiration des certificats de ses passerelles comme
celle de ses certificats web, et documente chaque minuterie de la chaîne : NAT, pare-feu,
rekey, détection de pair mort.

## Sources

- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, section 6.1 : Rekey-After-Time 120 s, Reject-After-Time 180 s ; section 5.1 : horodatage TAI64N rejeté s'il n'est pas supérieur au dernier reçu du pair.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg.8 — wg(8) : `show` avec l'option `latest-handshakes`, et `persistent-keepalive` pour garder valide une traduction NAT.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/tunnel-configure.html — AWS, Tunnel options : durées de vie de phase 1, 28 800 s, et de phase 2, 3600 s ; avertissement sur les durées différentes ; détection de pair mort de 40 s et ses actions.
- #link https://docs.strongswan.org/docs/latest/config/rekeying.html — strongSwan, IKE and IPsec SA Renewal : rekeying sans interruption, réauthentification qui recrée l'IKE SA et revérifie les certificats, mode break-before-make.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack sysctl : délais UDP de 30 s et 120 s qui font expirer une traduction inactive.
