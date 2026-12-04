# Laboratoire réseau de sysbank

Un petit réseau de production en miniature, monté dans des namespaces réseau Linux
(`ip netns`) sur ta propre machine. Rien n'est configuré sur l'hôte : chaque hôte,
commutateur, routeur et serveur est un netns préfixé `sb-`, et tout disparaît au démontage.

```
LAN A 10.1.0.0/24 (pont sb-swa)         LAN B 10.2.0.0/24 (pont sb-swb)
sb-a1 .10   sb-a2 .11                   sb-b1 .10 (web)   sb-dns .53 (dnsmasq, lab.test)
       \     /                                  \     /
       sb-r1 .1 ----- transit 10.0.12.0/30 ----- sb-r2 .1
         | 10.0.13.0/30
       sb-gw (NAT) 203.0.113.1 ------ sb-inet 203.0.113.10 (« Internet »)
         wg0 10.99.0.1 <== WireGuard UDP 51820 ==> wg0 10.99.0.2
```

Prérequis : `iproute2`, `nftables`, `dnsmasq` ; pour le tunnel, `wireguard-tools` et le
module noyau `wireguard`. Outils d'observation utiles : `dnsutils` (dig), `traceroute`,
`tcpdump`, `conntrack`, `iperf3`.

```bash
sudo ./up.sh                                   # monte (relançable : démonte d'abord)
sudo ip netns exec sb-a1 ping -c2 10.2.0.10    # une commande dans le netns sb-a1
sudo ./down.sh                                 # démonte tout
```

- `sudo` : créer des netns et des interfaces demande les droits root.
- `ip netns exec sb-a1` : lance la commande qui suit dans le netns `sb-a1`, donc avec ses
  interfaces, ses routes et ses règles de pare-feu.
- `ping -c2` : `-c2` envoie deux requêtes puis s'arrête.

Le serveur DNS n'écoute que sur 10.2.0.53, à l'intérieur de `sb-dns` ; le pare-feu NAT
n'existe que dans `sb-gw`. Aucun service système n'est activé.
