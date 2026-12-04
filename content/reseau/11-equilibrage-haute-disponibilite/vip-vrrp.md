---
id: lb-vip-vrrp
titre: "Comment une adresse virtuelle passe-t-elle d'un répartiteur à l'autre avec VRRP et keepalived ?"
niveau: 3
tags: [vrrp, keepalived, haute-disponibilite, arp]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir qui protège le répartiteur lui-même. Il attend le mécanisme complet :
l'élection, les annonces, le délai de bascule, l'ARP gratuit qui prévient le réseau, et le
risque de deux maîtres à la fois. Répondre « keepalived s'en occupe » sans pouvoir dire en
combien de secondes ni comment le réseau l'apprend inquiète.

## Réponse en 30 secondes

Deux répartiteurs partagent une adresse IP virtuelle, la VIP, que les clients utilisent.
Avec VRRP, le protocole de redondance de routeur virtuel, celui qui a la plus haute
priorité devient maître : il porte la VIP et envoie une annonce chaque seconde en
multicast. La sauvegarde écoute. Si elle ne reçoit plus d'annonce pendant environ trois
intervalles, elle se déclare maître, pose la VIP sur sa carte et envoie des ARP gratuits
pour que les voisins associent la VIP à sa propre adresse MAC. La bascule prend ainsi un
peu plus de trois secondes. Le danger est le split brain : si les annonces se perdent sans
que le maître soit mort, les deux portent la VIP.

## Comprendre

Dans le laboratoire, `ch11-lb` et `ch11-lb2` font tourner keepalived avec les priorités
150 et 100 et la VIP 10.11.0.50. Le client voit passer une annonce par seconde, envoyée
par 10.11.0.2 vers l'adresse multicast 224.0.0.18. On tue keepalived sur `ch11-lb` sans
lui laisser le temps de rien faire, comme dans un plantage. La dernière annonce du maître
part à 03:56:53.263674. À 03:56:56.873142, soit 3,609 secondes plus tard, `ch11-lb2`
envoie sa première annonce, suivie de cinq ARP gratuits pour 10.11.0.50.

```diagram
type: sequence
caption: La sauvegarde attend 3 intervalles plus un décalage lié à sa priorité, puis prend la VIP et l'annonce au réseau par ARP gratuit.
actors: [ch11-lb, ch11-lb2, client]
steps:
  - "ch11-lb -> ch11-lb2: annonce VRRP prio 150, chaque seconde"
  - "note ch11-lb: kill -9 de keepalived"
  - "ch11-lb2 -> ch11-lb2: 3,609 s sans annonce"
  - "note ch11-lb2: devient maître, pose 10.11.0.50"
  - "ch11-lb2 => client: ARP gratuit : 10.11.0.50 est chez moi"
  - "ch11-lb2 -> client: annonce VRRP prio 100"
```

Ce chiffre de 3,609 secondes se calcule. La RFC 9568, qui définit VRRP version 3 et
remplace depuis 2024 la RFC 5798, fixe le délai au bout duquel une sauvegarde déclare le
maître mort : trois intervalles d'annonce, plus un décalage qui vaut
`(256 - priorité) × intervalle / 256`. Avec une priorité de 100
et un intervalle d'une seconde, le décalage vaut 156/256, soit 0,609 seconde. Ce décalage
donne la main plus tôt à la sauvegarde la plus prioritaire quand il y en a plusieurs, ce
qui évite qu'elles se déclarent toutes maîtres en même temps. La capture affiche
`VRRPv2` : keepalived utilise la version 2 par défaut pour IPv4, et le calcul est le même
pour un intervalle d'une seconde.

L'ARP gratuit est la partie qui rend la bascule visible. ARP, le protocole de résolution
d'adresse, associe une adresse IP à une adresse MAC dans le cache de chaque voisin. Le
client et les commutateurs se souviennent que 10.11.0.50 correspond à la MAC de
`ch11-lb`. Le nouveau maître envoie donc une requête ARP non sollicitée pour sa propre
VIP, `who-has 10.11.0.50 tell 10.11.0.50`, qui met à jour ces caches. La RFC prévoit aussi
une MAC virtuelle partagée, `00-00-5E-00-01-{VRID}`, qui ne change pas d'une machine à
l'autre ; keepalived ne l'utilise que si on le demande avec `use_vmac`, et c'est ici la
vraie MAC de chaque machine qui apparaît.

La fin de la capture montre le danger. Tué brutalement, keepalived n'a pas retiré la VIP
de `ch11-lb`, et les deux machines portent maintenant 10.11.0.50 : c'est un split brain,
deux maîtres pour une même adresse. Le même état naît quand les annonces se perdent entre
deux machines vivantes, un pare-feu qui bloque le protocole 112 ou un lien coupé entre
elles. Les voisins envoient alors le trafic au dernier qui a parlé en ARP. La parade est de
faire suivre à la priorité l'état du service avec un script de contrôle, de surveiller le
nombre de maîtres et, pour les cas graves, d'isoler l'ancien maître, ce qu'on appelle le
fencing.

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. keepalived doit être installé sur la machine, sans service activé :
`sudo apt install keepalived` puis `sudo systemctl disable --now keepalived`. Écris deux
configurations qui ne diffèrent que par la priorité, puis lance keepalived dans les deux
répartiteurs.

```bash
for i in 1 2; do
  prio=$((200 - 50 * i))
  cat > /tmp/ch11-ka$i.conf <<EOF
vrrp_instance VI_1 {
    state BACKUP
    interface eth0
    virtual_router_id 51
    priority $prio
    advert_int 1
    virtual_ipaddress {
        10.11.0.50/24
    }
}
EOF
done
for ns in ch11-lb ch11-lb2; do sudo ip netns pids $ns | xargs -r sudo kill; done
sudo ip netns exec ch11-lb keepalived -P -f /tmp/ch11-ka1.conf -p /tmp/ch11-ka1.pid -r /tmp/ch11-ka1-vrrp.pid
sudo ip netns exec ch11-lb2 keepalived -P -f /tmp/ch11-ka2.conf -p /tmp/ch11-ka2.pid -r /tmp/ch11-ka2-vrrp.pid
```

- `prio=$((200 - 50 * i))` : 150 pour le premier, 100 pour le second.
- `state BACKUP` : les deux démarrent en sauvegarde et l'élection désigne le maître.
- `virtual_router_id 51` : le numéro du routeur virtuel, identique des deux côtés.
- `advert_int 1` : une annonce par seconde.
- `ip netns pids $ns | xargs -r sudo kill` : arrête ce qui tournait dans le netns.
- `-P` : ne lance que la partie VRRP de keepalived.
- `-f` : le fichier de configuration.
- `-p` et `-r` : fichiers de PID du processus parent et du processus VRRP, distincts pour
  que deux keepalived cohabitent sur la même machine.

Après quelques secondes, regarde qui porte la VIP et écoute le réseau depuis le client.

```bash
for ns in ch11-lb ch11-lb2; do sudo ip -n $ns -br addr show eth0; done
sudo ip netns exec ch11-c timeout 2.5 tcpdump -nn -e -i eth0 vrrp
```

- `ip -n $ns` : exécute la commande `ip` dans le netns `$ns`.
- `ip -br addr show eth0` : les adresses de la carte, une ligne par carte.
- `timeout 2.5` : arrête la capture au bout de 2,5 secondes.
- `tcpdump -nn` : n'essaie de traduire ni les adresses ni les ports.
- `-e` : affiche les adresses MAC.
- `-i eth0` : écoute cette carte ; `vrrp` : le filtre, seulement les paquets VRRP.

```console
eth0@if8         UP             10.11.0.2/24 10.11.0.50/24 fe80::9063:e6ff:fef0:880/64 
eth0@if9         UP             10.11.0.3/24 fe80::4851:c1ff:fe78:844b/64 
03:56:45.263045 92:63:e6:f0:08:80 > 01:00:5e:00:00:12, ethertype IPv4 (0x0800), length 54: 10.11.0.2 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 150, authtype none, intvl 1s, length 20
03:56:46.263107 92:63:e6:f0:08:80 > 01:00:5e:00:00:12, ethertype IPv4 (0x0800), length 54: 10.11.0.2 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 150, authtype none, intvl 1s, length 20
```

Prédis maintenant le délai entre la dernière annonce de `ch11-lb` et la première de
`ch11-lb2`, puis simule un plantage pendant une capture.

```bash
sudo ip netns exec ch11-c timeout 6 tcpdump -l -nn -e -i eth0 'vrrp or arp' & capture=$!
sleep 1.5
sudo kill -9 $(cat /tmp/ch11-ka1.pid /tmp/ch11-ka1-vrrp.pid)
wait $capture
for ns in ch11-lb ch11-lb2; do sudo ip -n $ns -br addr show eth0; done
```

- `tcpdump -l` : vide la sortie à chaque ligne, pour la lire en direct.
- `'vrrp or arp'` : garde les annonces VRRP et les paquets ARP.
- `& capture=$!` : lance la capture en arrière-plan et garde son numéro de processus.
- `ip -n $ns -br addr show eth0` : relit les adresses de chaque répartiteur.
- `kill -9` : tue keepalived sans lui laisser le temps de quitter proprement.
- `wait $capture` : attend la fin de la capture seulement ; un `wait` seul attendrait aussi
  les serveurs de test lancés en arrière-plan depuis le même shell.

```console
03:56:53.263674 92:63:e6:f0:08:80 > 01:00:5e:00:00:12, ethertype IPv4 (0x0800), length 54: 10.11.0.2 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 150, authtype none, intvl 1s, length 20
03:56:56.873142 4a:51:c1:78:84:4b > 01:00:5e:00:00:12, ethertype IPv4 (0x0800), length 54: 10.11.0.3 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 100, authtype none, intvl 1s, length 20
03:56:56.873252 4a:51:c1:78:84:4b > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.11.0.50 (ff:ff:ff:ff:ff:ff) tell 10.11.0.50, length 28
[…]
03:56:57.873357 4a:51:c1:78:84:4b > 01:00:5e:00:00:12, ethertype IPv4 (0x0800), length 54: 10.11.0.3 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 100, authtype none, intvl 1s, length 20
eth0@if8         UP             10.11.0.2/24 10.11.0.50/24 fe80::9063:e6ff:fef0:880/64 
eth0@if9         UP             10.11.0.3/24 10.11.0.50/24 fe80::4851:c1ff:fe78:844b/64 
```

L'écart vaut 3,609 secondes, la valeur de la RFC pour une priorité de 100. Les ARP
gratuits partent dans la même milliseconde que la première annonce. Les deux dernières
lignes montrent la VIP sur les deux machines. Un arrêt propre, `kill` sans `-9`, aurait
retiré la VIP et envoyé une annonce de priorité 0, qui fait basculer la sauvegarde sans
attendre les trois intervalles. La dernière commande de [[lb-l4-l7]] démonte le décor.

## Idée reçue

« Avec deux répartiteurs en VRRP, on ne perd aucune connexion. » La VIP bascule, pas les
connexions. Les connexions TCP établies vivaient dans la mémoire du maître, sa table de
suivi des connexions et les sessions d'HAProxy : la sauvegarde ne les connaît pas et les
rejette. Les clients doivent se reconnecter, sauf si l'on synchronise l'état, ce que fait
par exemple `conntrackd` pour la table du noyau.

## Relances probables

- **Que se passe-t-il quand l'ancien maître revient ?** Par défaut, la préemption est
  active : sa priorité plus haute lui fait reprendre la VIP, ce qui provoque une seconde
  coupure. `nopreempt` dans keepalived l'évite.
- **Comment faire suivre la VIP à l'état d'HAProxy, et pas seulement à celui de la
  machine ?** Avec un `vrrp_script` qui teste HAProxy et baisse la priorité s'il échoue :
  la VIP part alors vers l'autre machine même si celle-ci tient encore debout.
- **Et dans un nuage, où le multicast et l'ARP gratuit sont souvent filtrés ?** On déplace
  l'adresse par l'API du fournisseur, ou l'on met un répartiteur géré devant, ou l'on
  passe par le routage, voir [[lb-anycast]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-6.1 — RFC 9568, VRRP version 3 (remplace la RFC 5798), section 6.1 : `Skew_Time = ((256 - Priority) * Active_Adver_Interval) / 256`, `Active_Down_Interval = 3 * Active_Adver_Interval + Skew_Time`, préemption active par défaut ; la RFC dit « Active » là où la RFC 5798 disait « Master ».
- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-6.4.2 — RFC 9568, section 6.4.2 : la sauvegarde qui devient maître diffuse un ARP gratuit pour chaque adresse du routeur virtuel ; une annonce de priorité 0 ramène son délai d'attente à `Skew_Time`.
- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-6.4.3 — RFC 9568, section 6.4.3 : à l'arrêt, le maître envoie une annonce de priorité 0.
- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-5.1.1.4 — RFC 9568, section 5.1.1.4 : VRRP est le protocole IP numéro 112.
- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-7.3 — RFC 9568, section 7.3 : l'adresse MAC virtuelle `00-00-5E-00-01-{VRID}`.
- #link https://github.com/acassen/keepalived/blob/master/doc/man/man5/keepalived.conf.5.in — Manuel de keepalived.conf : `vrrp_version` vaut 2 par défaut pour IPv4, `use_vmac`, `nopreempt`, `vrrp_script`.
- #link https://conntrack-tools.netfilter.org/manual.html#sync — conntrack-tools, synchronisation de la table de suivi des connexions entre deux machines par `conntrackd`.
