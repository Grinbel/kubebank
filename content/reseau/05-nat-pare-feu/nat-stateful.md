---
id: nat-stateful
titre: "Pare-feu sans état contre pare-feu avec état : quelle différence, avec un exemple ?"
niveau: 1
tags: [pare-feu, conntrack, nftables, etat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que le pare-feu avec état reconnaît les réponses d'une connexion
qu'il a déjà autorisée, grâce à une table de suivi. Il attend les états NEW, ESTABLISHED et
RELATED, et un exemple concret de règle de retour. La réponse qui inquiète parle de
« filtrage plus intelligent » sans dire ce qui est mémorisé.

## Réponse en 30 secondes

Un pare-feu sans état juge chaque paquet isolément, d'après ses en-têtes : adresses,
protocole, ports. Pour laisser passer une connexion, il faut donc deux règles, une pour
l'aller et une pour le retour, et la règle de retour ouvre souvent une plage de ports
beaucoup trop large. Un pare-feu avec état garde une table des connexions en cours, sous
Linux la table conntrack. Le premier paquet d'un flux est dans l'état NEW et passe par les
règles ; les paquets suivants, dans les deux sens, sont ESTABLISHED, et une erreur ICMP liée
au flux est RELATED. Une seule règle « established, related : accepte » en tête de chaîne
couvre alors tous les retours.

## Comprendre

Prends le routeur `sb-r2`, qui protège le réseau 10.2.0.0/24 où vit le serveur web `sb-b1`.
Tu poses une politique de refus par défaut sur la chaîne `forward`, celle qui voit les
paquets transités, et une seule règle : on accepte ce qui va vers 10.2.0.10 sur le port 80.
Le client `sb-a1` lance une requête. Son SYN, le premier paquet de la poignée de main TCP,
correspond à la règle et passe. Le SYN-ACK du serveur revient en sens inverse : source
10.2.0.10, port source 80, destination `sb-a1`. Aucune règle ne correspond à ce paquet, la
politique le jette, et `curl` attend jusqu'à l'expiration.

```diagram
type: sequence
caption: Sans règle de retour, le SYN passe et le SYN-ACK meurt dans sb-r2 ; avec la règle « established », la réponse est reconnue comme appartenant au flux.
actors: [sb-a1, sb-r2, sb-b1]
steps:
  - "sb-a1 -> sb-r2: SYN vers 10.2.0.10:80"
  - "note sb-r2: règle « dport 80 » : accepte, état NEW"
  - "sb-r2 -> sb-b1: SYN"
  - "sb-b1 --> sb-r2: SYN-ACK, port source 80"
  - "note sb-r2: sans état : aucune règle, jeté"
  - "== avec ct state established,related accept =="
  - "sb-b1 --> sb-r2: SYN-ACK, état ESTABLISHED"
  - "sb-r2 => sb-a1: SYN-ACK accepté"
```

Un pare-feu sans état réglerait le problème par une deuxième règle : accepter ce qui part
de 10.2.0.10 avec le port source 80. Cette règle ne vérifie pas qu'une requête a précédé la
réponse. Quiconque contrôle `sb-b1`, ou forge un port source 80, traverse alors le filtre.
C'est ainsi que fonctionnent encore les ACL réseau des clouds, et pourquoi elles demandent
d'ouvrir toute la plage des ports éphémères au retour.

Le pare-feu avec état s'appuie sur conntrack, le suivi de connexion du noyau. Pour chaque
flux, conntrack note le tuple aller et le tuple retour attendu. Quand le SYN-ACK arrive, le
noyau le compare à la table, le reconnaît comme la réponse d'un flux connu et lui donne
l'état ESTABLISHED. La règle `ct state established,related accept` laisse donc passer les
réponses sans rien ouvrir d'autre. Le premier paquet d'un flux, lui, est NEW et doit être
accepté explicitement.

RELATED désigne un paquet qui ouvre un nouveau flux lié à un flux existant. Le cas courant
est une erreur ICMP, par exemple « fragmentation nécessaire » ou « port injoignable », qui
concerne une connexion déjà suivie. Sans RELATED, ces erreurs seraient jetées et la
découverte de la MTU du chemin casserait. Le quatrième état utile est INVALID : un paquet
que conntrack ne rattache à rien de cohérent, qu'on jette d'habitude explicitement.

L'ordre compte aussi pour le coût. La règle d'état se place en tête, parce que la grande
majorité des paquets appartient à des flux établis : ils sont acceptés dès la première
comparaison, et les règles suivantes ne voient que les premiers paquets.

## Vérifie-le toi-même

Lance d'abord un serveur web sur `sb-b1`.

```bash
mkdir -p /tmp/sb-www-b1 && echo "page de b1" > /tmp/sb-www-b1/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 -d /tmp/sb-www-b1 &
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : exécute la commande dans le netns `sb-b1`.
- `-m http.server 80` : serveur HTTP de Python sur le port 80.
- `-d /tmp/sb-www-b1` : le dossier servi.
- `&` : rend la main au shell.

Pose dans `sb-r2` un filtre sans état : politique de refus et une seule règle d'aller.

```bash
sudo ip netns exec sb-r2 nft add table inet filtre
sudo ip netns exec sb-r2 nft add chain inet filtre forward '{ type filter hook forward priority filter; policy drop; }'
sudo ip netns exec sb-r2 nft add rule inet filtre forward ip daddr 10.2.0.10 tcp dport 80 counter accept
```

- `add table inet filtre` : crée une table nommée `filtre` de la famille `inet`, qui couvre IPv4 et IPv6.
- `type filter hook forward` : une chaîne de base de filtrage, accrochée au trajet des paquets transités.
- `priority filter` : la priorité standard d'une chaîne de filtrage, 0.
- `policy drop` : ce qu'aucune règle n'accepte est jeté.
- `ip daddr 10.2.0.10 tcp dport 80` : destination 10.2.0.10, port TCP 80.
- `counter` : compte les paquets et les octets qui correspondent.
- `accept` : laisse passer.

Prédis le résultat de la requête, puis regarde le compteur.

```bash
sudo ip netns exec sb-a1 curl -sS -m 3 http://10.2.0.10/
sudo ip netns exec sb-r2 nft list chain inet filtre forward
```

- `-sS` : pas de barre de progression, mais les erreurs restent affichées.
- `-m 3` : abandonne après trois secondes.

```console
curl: (28) Connection timed out after 3002 milliseconds
table inet filtre {
	chain forward {
		type filter hook forward priority filter; policy drop;
		ip daddr 10.2.0.10 tcp dport 80 counter packets 3 bytes 180 accept
	}
}
```

Trois paquets de 60 octets ont passé la règle : le SYN et ses deux retransmissions. Les
SYN-ACK ont été jetés par la politique. Insère maintenant la règle d'état en tête.

```bash
sudo ip netns exec sb-r2 nft insert rule inet filtre forward ct state established,related counter accept
sudo ip netns exec sb-a1 curl -sS -m 3 http://10.2.0.10/
sudo ip netns exec sb-r2 nft list chain inet filtre forward
```

- `insert rule` : place la règle au début de la chaîne, alors que `add` l'ajoute à la fin.
- `ct state established,related` : le paquet appartient à un flux connu, ou à un flux lié.

```console
page de b1
table inet filtre {
	chain forward {
		type filter hook forward priority filter; policy drop;
		ct state established,related counter packets 11 bytes 848 accept
		ip daddr 10.2.0.10 tcp dport 80 counter packets 4 bytes 240 accept
	}
}
```

La règle d'aller n'a vu qu'un paquet de plus, le nouveau SYN. Les onze autres, réponses du
serveur et suite de la connexion dans les deux sens, ont été acceptés par la règle d'état.
Supprime la table pour rendre le labo propre.

```bash
sudo ip netns exec sb-r2 nft delete table inet filtre
```

- `delete table` : supprime la table, ses chaînes et ses règles.

## Idée reçue

« Avec un pare-feu avec état, je n'ai plus besoin de penser au retour. » C'est vrai sur une
seule machine, faux sur un chemin asymétrique. Si la réponse revient par un autre routeur,
ce routeur n'a jamais vu le SYN : sa table ne contient pas le flux, le SYN-ACK n'est pas
ESTABLISHED, et la politique de refus le jette. Deux
pare-feu avec état en parallèle exigent un routage symétrique ou une table synchronisée.

## Relances probables

- **Que se passe-t-il si conntrack oublie un flux ?** Le paquet suivant n'est plus
  ESTABLISHED. Selon les règles, il est jeté ou repasse en NEW, ce qui casse les longues
  connexions inactives quand le délai de l'entrée expire, voir [[nat-conntrack-table]].
- **Et en UDP, qui n'a pas de connexion ?** conntrack crée quand même une entrée à partir
  des adresses et des ports, avec un délai court : 30 secondes, porté à 120 dès qu'un flux
  est vu dans les deux sens.
- **Les groupes de sécurité du cloud sont-ils avec état ?** Oui, et les ACL réseau non,
  voir [[nat-groupes-securite]].
- **Pourquoi la règle d'état se met-elle en premier ?** Parce que l'ordre des règles est
  celui de l'évaluation, voir [[nat-ordre-regles]].

## Sources

- #link https://man7.org/linux/man-pages/man8/iptables-extensions.8.html — iptables-extensions(8), module « conntrack » : définitions des états NEW, ESTABLISHED, RELATED (dont une erreur ICMP) et INVALID.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : `insert` place la règle au début de la chaîne, `add` à la fin, et la politique d'une chaîne de base vaut `accept` ou `drop`.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack sysctl : délais UDP par défaut, 30 secondes et 120 secondes pour un flux vu dans les deux sens.
