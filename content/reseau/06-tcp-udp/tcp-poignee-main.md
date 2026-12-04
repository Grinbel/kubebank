---
id: tcp-poignee-main
titre: "Peux-tu dérouler la poignée de main TCP, puis la fermeture de la connexion ?"
niveau: 2
tags: [tcp, handshake, tcpdump, sequence]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre les trois segments de l'ouverture, les numéros de séquence et
d'acquittement qui s'y échangent, et la fermeture indépendante de chaque sens. Il teste
aussi si tu sais lire une capture `tcpdump`. Réciter « SYN, SYN-ACK, ACK » sans savoir à
quoi servent les numéros est la réponse qui l'inquiète.

## Réponse en 30 secondes

Le client envoie un SYN avec son numéro de séquence initial, tiré au hasard. Le serveur
répond par un SYN-ACK qui porte son propre numéro initial et acquitte celui du client plus
un. Le client acquitte à son tour le numéro du serveur plus un : chaque côté connaît alors
le point de départ de l'autre, et la connexion est établie en un aller-retour. Les options
se négocient dans les deux premiers segments : taille maximale de segment, mise à l'échelle
de la fenêtre, SACK, horodatages. La fermeture se fait sens par sens : chaque côté envoie un
FIN quand il n'a plus rien à dire, et l'autre l'acquitte. Celui qui ferme en premier passe
ensuite par l'état TIME-WAIT.

## Comprendre

Voici ce que capture `tcpdump` sur le serveur 10.6.0.2 pendant un simple `curl` depuis
10.6.0.1. Le schéma reprend les segments utiles avec leurs vrais numéros de séquence ; la
sortie complète est plus bas.

```diagram
type: sequence
caption: L'ouverture échange les numéros de séquence initiaux ; chaque FIN consomme un numéro et reçoit son propre acquittement.
actors: [client, serveur]
steps:
  - client => serveur: SYN seq 1921162358
  - serveur => client: SYN-ACK seq 909399893 ack 1921162359
  - client => serveur: ACK ack 909399894
  - == connexion établie ==
  - client -> serveur: GET /, 71 octets
  - serveur -> client: réponse, 155 puis 345 octets
  - == fermeture ==
  - client -> serveur: FIN seq 1921162430
  - serveur -> client: FIN seq 909400394 ack 1921162431
  - client -> serveur: ACK ack 909400395
  - note client: TIME-WAIT 60 s
```

Le numéro de séquence repère chaque octet du flux, et l'acquittement annonce le numéro du
prochain octet attendu. Le SYN du client porte 1921162358 : c'est son ISN, le numéro de
séquence initial. Le SYN consomme un numéro à lui seul, donc le serveur acquitte 1921162359,
et le premier octet de la requête portera ce numéro. Le serveur choisit de même son ISN,
909399893, que le client acquitte avec 909399894. L'ISN est tiré de façon imprévisible pour
qu'un tiers ne puisse pas deviner les numéros et injecter des segments dans la connexion, et
pour qu'un vieux segment d'une connexion précédente ne tombe pas par hasard dans la fenêtre
de la nouvelle.

Les deux premiers segments négocient aussi les options, visibles entre crochets. `mss 1460`
annonce le plus gros segment accepté : 1500 octets de MTU Ethernet moins 20 d'en-tête IP et
20 d'en-tête TCP. `wscale 7` multiplie la fenêtre annoncée par 2 puissance 7, ce qui permet
des fenêtres bien supérieures aux 65 535 octets du champ d'origine. `sackOK` autorise les
acquittements sélectifs, qui signalent les blocs reçus au-delà d'un trou. `TS` active les
horodatages, utiles à la mesure du délai aller-retour. Une option absente d'un des deux SYN
n'est pas utilisée.

La requête de 71 octets occupe les numéros 1921162359 à 1921162429, d'où l'acquittement
1921162430 du serveur. Pour fermer, chaque côté envoie un FIN, qui consomme lui aussi un
numéro. Ici le client ferme le premier, avec FIN seq 1921162430 ; le serveur, qui avait
fini d'envoyer, ferme presque aussitôt avec son propre FIN, en acquittant 1921162431. Le
dernier ACK du client clôt l'échange. Les deux sens se ferment séparément, ce qui permet une
connexion à moitié fermée : un côté a fini d'écrire mais lit encore ce que l'autre envoie.

Le côté qui a envoyé le premier FIN, ici le client, garde la connexion dans l'état TIME-WAIT
pendant 60 secondes sous Linux. La question [[tcp-time-wait]] explique pourquoi.

Pour situer cette poignée de main dans un trajet complet, de la résolution DNS jusqu'au
serveur derrière un répartiteur, ouvre la chaîne « Une requête HTTPS, du navigateur au
serveur derrière un répartiteur » dans la page Chaînes du domaine : son nœud « Segment TCP
SYN » est le premier segment de ce schéma. Pour suivre la même connexion étape par étape,
de `connect()` à `close()`, avec la file d'acceptation et TIME-WAIT, ouvre la chaîne « Une connexion TCP, de connect() à close() » de la page Chaînes.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2, avec un serveur HTTP sur le port 80 de `ch06-s` : la question
[[tcp-ports]] les crée en quatre commandes. Prédis le nombre de segments avant le premier
octet de données, puis lance la capture sur le serveur.

```bash
sudo ip netns exec ch06-s tcpdump -ni veth-s -S 'tcp port 80'
```

- `ip netns exec ch06-s` : lance la capture dans l'espace de noms du serveur.
- `-ni` : les deux options suivantes, groupées.
- `-n` : n'essaie pas de traduire adresses et ports en noms.
- `-i veth-s` : capture sur l'interface du serveur.
- `-S` : affiche les numéros de séquence absolus, au lieu de numéros relatifs qui partent de 0.
- `'tcp port 80'` : filtre, ne garde que le trafic TCP vers ou depuis le port 80.

Dans un second terminal, fais une requête depuis le client.

```bash
sudo ip netns exec ch06-c curl -s -o /dev/null http://10.6.0.2/
```

- `-s` : pas de barre de progression.
- `-o /dev/null` : jette le corps de la réponse.

```console
03:39:01.405665 IP 10.6.0.1.54864 > 10.6.0.2.80: Flags [S], seq 1921162358, win 64240, options [mss 1460,sackOK,TS val 1160156415 ecr 0,nop,wscale 7], length 0
03:39:01.405677 IP 10.6.0.2.80 > 10.6.0.1.54864: Flags [S.], seq 909399893, ack 1921162359, win 65160, options [mss 1460,sackOK,TS val 886973693 ecr 1160156415,nop,wscale 7], length 0
03:39:01.405686 IP 10.6.0.1.54864 > 10.6.0.2.80: Flags [.], ack 909399894, win 502, options [nop,nop,TS val 1160156415 ecr 886973693], length 0
03:39:01.405717 IP 10.6.0.1.54864 > 10.6.0.2.80: Flags [P.], seq 1921162359:1921162430, ack 909399894, win 502, options [nop,nop,TS val 1160156415 ecr 886973693], length 71: HTTP: GET / HTTP/1.1
03:39:01.405720 IP 10.6.0.2.80 > 10.6.0.1.54864: Flags [.], ack 1921162430, win 509, options [nop,nop,TS val 886973693 ecr 1160156415], length 0
03:39:01.406343 IP 10.6.0.2.80 > 10.6.0.1.54864: Flags [P.], seq 909399894:909400049, ack 1921162430, win 509, options [nop,nop,TS val 886973693 ecr 1160156415], length 155: HTTP: HTTP/1.0 200 OK
[…]
03:39:01.406411 IP 10.6.0.1.54864 > 10.6.0.2.80: Flags [F.], seq 1921162430, ack 909400394, win 501, options [nop,nop,TS val 1160156415 ecr 886973693], length 0
03:39:01.406416 IP 10.6.0.2.80 > 10.6.0.1.54864: Flags [F.], seq 909400394, ack 1921162431, win 509, options [nop,nop,TS val 886973693 ecr 1160156415], length 0
03:39:01.406428 IP 10.6.0.1.54864 > 10.6.0.2.80: Flags [.], ack 909400395, win 501, options [nop,nop,TS val 1160156415 ecr 886973693], length 0
```

Dans la colonne `Flags`, `S` est SYN, `.` est ACK, `P` est PUSH, qui demande de remettre
les données sans attendre, et `F` est FIN. Le `win 502` après la poignée de main n'est pas
une fenêtre de 502 octets : multiplié par 2 puissance 7, il vaut 64 256 octets. Arrête la
capture avec Ctrl-C.

## Idée reçue

« La fermeture TCP, c'est quatre segments : FIN, ACK, FIN, ACK. » C'est le cas général, mais
l'ACK et le FIN du second côté voyagent souvent dans le même segment, comme ici, ce qui donne
trois segments. Les deux côtés peuvent aussi fermer en même temps : chacun reçoit alors un
FIN alors qu'il attend l'acquittement du sien, et les deux finissent en TIME-WAIT.

## Relances probables

**Pourquoi trois segments et pas deux ?** Chaque côté doit voir son propre numéro initial
acquitté. Avec deux segments, le serveur ne saurait pas si le client a bien reçu son ISN,
et un vieux SYN dupliqué suffirait à ouvrir une connexion fantôme.

**Que fait le serveur d'un SYN vers un port où personne n'écoute ?** Il répond par un RST,
que le client affiche comme « Connection refused ». La question [[tcp-refused-timeout]]
compare ce cas au paquet jeté sans réponse.

**Que devient le SYN reçu avant que l'application appelle `accept()` ?** Le noyau termine la
poignée de main seul et range la connexion dans une file d'attente.
[[tcp-backlog]] montre ce qui arrive quand cette file est pleine.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5 — RFC 9293, section 3.5 « Establishing a Connection » : la poignée de main en trois segments et l'échange des numéros initiaux.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.4.1 — RFC 9293, section 3.4.1 « Initial Sequence Number Selection » : pourquoi l'ISN doit être imprévisible.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.6 — RFC 9293, section 3.6 « Closing a Connection » : la fermeture sens par sens, la fermeture simultanée et le passage en TIME-WAIT.
- #link https://www.rfc-editor.org/rfc/rfc7323.html#section-2 — RFC 7323, section 2 « TCP Window Scale Option » : le facteur `wscale` appliqué à la fenêtre.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-n`, `-i`, `-S` et la signification des drapeaux `S`, `F`, `P`, `R` et `.`.
