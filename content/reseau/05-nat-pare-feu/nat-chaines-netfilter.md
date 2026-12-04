---
id: nat-chaines-netfilter
titre: "Prerouting, input, forward, output, postrouting : quel paquet passe par où ?"
niveau: 2
tags: [netfilter, nftables, crochets, nat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où poser une règle. Un paquet destiné à la machine et un paquet
qu'elle route ne traversent pas les mêmes points, et le NAT a des places imposées. La
réponse qui inquiète met une règle de filtrage de routeur dans `input`, ou cherche à faire
du DNAT dans `postrouting`.

## Réponse en 30 secondes

netfilter, le cadre de filtrage du noyau Linux, offre cinq crochets sur le trajet d'un
paquet. Tout paquet entrant passe par prerouting, puis le noyau décide de la route. S'il
est destiné à la machine, il passe par input avant d'atteindre le socket ; s'il doit être
relayé, il passe par forward. Un paquet émis par un processus local passe par output. Tout
paquet qui sort, relayé ou local, passe enfin par postrouting. Le DNAT se fait en
prerouting, avant la décision de routage, parce que la nouvelle destination change la
route. Le SNAT se fait en postrouting, quand l'interface de sortie est connue. Sur un
routeur, le filtrage du trafic transité va dans forward.

## Comprendre

Prends le routeur `sb-r1` et deux pings envoyés depuis `sb-a1`. Le premier vise
l'adresse de `sb-r1` lui-même, 10.1.0.1. Le second vise `sb-b1`, 10.2.0.10, que `sb-r1`
doit relayer vers `sb-r2`. Si tu poses un compteur sur chacun des cinq crochets, les deux
pings dessinent deux trajets différents dans la même machine.

```diagram
type: blocks
caption: Les cinq crochets netfilter. La décision de routage sépare le paquet destiné à la machine (input) du paquet transité (forward) ; le DNAT se décide avant elle, le SNAT juste avant la sortie.
nodes:
  - {id: in, label: carte d'entrée, at: [1, 1], style: ext}
  - {id: pre, label: prerouting, sub: "DNAT ici", at: [2, 1]}
  - {id: rt, label: routage, sub: "pour moi ?", at: [3, 1], style: accent}
  - {id: fwd, label: forward, sub: "transité", at: [4, 1]}
  - {id: inp, label: input, sub: "vers un socket", at: [3, 2]}
  - {id: post, label: postrouting, sub: "SNAT, puis sortie", at: [4, 2]}
  - {id: proc, label: processus local, at: [3, 3], style: muted}
  - {id: out, label: output, sub: "puis routage", at: [4, 3]}
edges:
  - in -> pre
  - pre -> rt
  - rt -> fwd: non
  - rt -> inp: oui
  - inp -> proc
  - proc -> out
  - fwd -> post
  - out -> post
```

La requête ICMP vers 10.1.0.1 entre par prerouting. La décision de routage constate que
l'adresse est locale et envoie le paquet vers input, puis vers la pile qui répond. La
réponse, émise localement, sort par output puis postrouting. Ce ping touche donc quatre
crochets et jamais forward.

La requête vers 10.2.0.10 entre aussi par prerouting. Cette fois la route mène vers une
autre interface : le paquet passe par forward, puis postrouting, et repart. La réponse de
`sb-b1` refait le même trajet en sens inverse. Ce ping ne touche ni input ni output, ce qui
explique l'erreur classique : une règle posée dans input pour protéger un réseau derrière le
routeur ne voit jamais le trafic qu'elle croit filtrer.

Le NAT a ses places, imposées par la logique du routage. Changer la destination change la
route, donc le DNAT doit précéder la décision : il vit en prerouting, ou en output pour les
paquets locaux. Changer la source n'a de sens qu'une fois l'interface de sortie choisie, et
le masquerade en a besoin pour connaître l'adresse à prendre : le SNAT vit en postrouting.
Une chaîne de type nat ne s'accroche d'ailleurs pas à forward, la page de manuel de nft le
refuse.

Plusieurs chaînes peuvent partager un crochet ; leur priorité fixe l'ordre, la plus petite
d'abord. Les noms standard le rappellent : `dstnat` vaut -100, `filter` vaut 0, `srcnat`
vaut 100. En prerouting, le DNAT passe donc avant un éventuel filtrage, et en postrouting le
filtrage passe avant le SNAT. Une règle de filtrage en forward voit ainsi déjà la
destination traduite, l'adresse interne et non l'adresse publique.

La chaîne « Le trajet d'un paquet dans netfilter » suit trois paquets réels dans `sb-gw` :
un ping qui transite, un ping reçu et un ping émis par la passerelle.

## Vérifie-le toi-même

Charge dans `sb-r1` une table qui compte les paquets ICMP sur chaque crochet. Le fichier
est écrit dans `/tmp` puis lu par `nft -f`.

```bash
cat > /tmp/compte.nft <<'EOF'
table ip compte {
  chain prerouting  { type filter hook prerouting priority filter; meta l4proto icmp counter; }
  chain input       { type filter hook input priority filter; meta l4proto icmp counter; }
  chain forward     { type filter hook forward priority filter; meta l4proto icmp counter; }
  chain output      { type filter hook output priority filter; meta l4proto icmp counter; }
  chain postrouting { type filter hook postrouting priority filter; meta l4proto icmp counter; }
}
EOF
sudo ip netns exec sb-r1 nft -f /tmp/compte.nft
```

- `cat > /tmp/compte.nft <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.
- `table ip compte` : une table IPv4 nommée `compte`.
- `type filter hook X priority filter` : une chaîne de filtrage accrochée au crochet `X`, priorité 0.
- `meta l4proto icmp` : seulement les paquets ICMP, pour ne pas compter le bruit.
- `counter` : compte sans rendre de verdict, le paquet continue.
- `nft -f` : charge le fichier.

Avant chaque ping, prédis les compteurs qui vont bouger.

```bash
sudo ip netns exec sb-a1 ping -c1 -q 10.1.0.1
sudo ip netns exec sb-r1 nft list table ip compte
```

- `ping -c1` : une seule requête.
- `-q` : n'affiche que le résumé.

```console
	chain prerouting {
		meta l4proto icmp counter packets 1 bytes 84
	chain input {
		meta l4proto icmp counter packets 1 bytes 84
	chain forward {
		meta l4proto icmp counter packets 0 bytes 0
	chain output {
		meta l4proto icmp counter packets 1 bytes 84
	chain postrouting {
		meta l4proto icmp counter packets 1 bytes 84
```

La sortie est raccourcie aux lignes utiles. La requête est entrée par prerouting et input,
la réponse est sortie par output et postrouting. Remets les compteurs à zéro et vise
maintenant `sb-b1`.

```bash
sudo ip netns exec sb-r1 nft reset rules table ip compte
sudo ip netns exec sb-a1 ping -c1 -q 10.2.0.10
sudo ip netns exec sb-r1 nft list table ip compte
```

- `nft reset rules table ip compte` : remet à zéro les compteurs des règles de la table.

```console
	chain prerouting {
		meta l4proto icmp counter packets 2 bytes 168
	chain input {
		meta l4proto icmp counter packets 0 bytes 0
	chain forward {
		meta l4proto icmp counter packets 2 bytes 168
	chain output {
		meta l4proto icmp counter packets 0 bytes 0
	chain postrouting {
		meta l4proto icmp counter packets 2 bytes 168
```

Deux paquets, la requête et la réponse, ont traversé prerouting, forward et postrouting.
Input et output sont restés à zéro. Supprime la table pour finir.

```bash
sudo ip netns exec sb-r1 nft delete table ip compte
```

- `delete table ip compte` : retire la table et ses chaînes.

## Idée reçue

« Pour protéger les serveurs derrière mon routeur, je filtre dans input. » Input ne voit que
le trafic destiné au routeur lui-même. Le trafic relayé vers les serveurs passe par forward,
et c'est là que vont ses règles. Input protège le routeur, son SSH et ses démons ; forward
protège les réseaux qu'il relie.

## Relances probables

- **Où se fait le DNAT d'un paquet émis par la machine elle-même ?** Dans output, puisqu'il
  ne passe jamais par prerouting. C'est le cas d'un processus local qui contacte une
  adresse publiée sur la même machine.
- **Pourquoi une règle forward voit-elle l'adresse interne et pas l'adresse publique ?**
  Parce que le DNAT a déjà eu lieu en prerouting, avant la décision de routage. Le filtrage
  porte sur la destination traduite, voir [[nat-dnat-port]].
- **Le routage fonctionne-t-il sans forward ouvert ?** La chaîne forward n'existe que si on
  la crée. Le relais lui-même dépend du réglage `net.ipv4.ip_forward`, qui vaut 1 sur les
  routeurs du labo.
- **Où se loge kube-proxy dans tout ça ?** Il écrit des règles DNAT en prerouting et en
  output pour traduire l'adresse d'un Service, voir [[svc-kube-proxy]].

## Sources

- #link https://www.netfilter.org/documentation/HOWTO/netfilter-hacking-HOWTO-3.html — Netfilter Hacking HOWTO, section 3 : les cinq crochets, la décision de routage entre PRE_ROUTING et LOCAL_IN ou FORWARD, et le NAT de destination en PRE_ROUTING, de source en POST_ROUTING.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : une chaîne de type nat s'accroche à prerouting, input, output ou postrouting mais pas à forward ; priorités standard dstnat -100, filter 0, srcnat 100 ; `snat` et `masquerade` en postrouting, `dnat` en prerouting ou output.
