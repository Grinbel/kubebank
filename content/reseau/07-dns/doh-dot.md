---
id: dns-doh-dot
titre: "DoT et DoH chiffrent le DNS : pourquoi une entreprise s'en méfie-t-elle, et comment les encadre-t-elle ?"
niveau: 4
tags: [dns, doh, dot, securite]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury attend les deux protocoles avec leurs ports, ce qu'ils protègent, et surtout le
conflit qu'ils créent avec une politique DNS d'entreprise : filtrage, journalisation, noms
internes. Il veut une position nuancée et des leviers concrets. La réponse qui inquiète :
« on bloque le port 853 et c'est réglé », qui ignore que DoH passe par 443.

## Réponse en 30 secondes

DoT, DNS sur TLS, encapsule le DNS dans une connexion TLS sur le port TCP 853. DoH, DNS sur
HTTPS, envoie les messages DNS dans des requêtes HTTPS, en général sur le port 443. Les
deux chiffrent le trajet entre le client et le résolveur, ce que DNSSEC ne fait pas. Le
souci de l'entreprise est le contournement : un navigateur qui parle DoH à un résolveur
public échappe au filtrage DNS, aux journaux de sécurité et aux zones internes. Bloquer
853 est facile, bloquer DoH ne l'est pas, car il ressemble au reste du trafic web. On
l'encadre donc par la gestion des postes, en imposant le résolveur de l'entreprise, idéalement
lui-même en DoT ou DoH, et en désactivant le choix libre dans les navigateurs.

## Comprendre

Prenons un poste de l'entreprise, configuré pour utiliser le résolveur interne, qui
applique une liste de blocage et journalise les requêtes pour l'équipe de sécurité. Un
navigateur active DoH vers un résolveur public. À partir de là, ses requêtes partent en
HTTPS vers une adresse externe, sur le port 443 : le résolveur interne ne les voit plus, les
domaines bloqués se résolvent, et un nom interne comme `intranet.example.com` ne se résout
plus, puisque le résolveur public ne connaît pas la zone privée.

```diagram
type: blocks
caption: Le DNS classique et DoT se repèrent à leur port. DoH vers un résolveur public se fond dans le trafic HTTPS et contourne le résolveur de l'entreprise.
nodes:
  - {id: poste, label: poste, sub: "navigateur, OS", at: [1, 2], style: ext}
  - {id: fw, label: "pare-feu de sortie", sub: "voit des ports", at: [2, 2]}
  - {id: int, label: "résolveur interne", sub: "filtre, journalise, zone privée", at: [3, 1], style: accent}
  - {id: pub, label: "résolveur DoH public", sub: "HTTPS 443", at: [3, 3], style: muted}
edges:
  - poste -> int: UDP/TCP 53 ou DoT 853
  - poste -> fw: HTTPS 443
  - fw -> pub: impossible à distinguer du web
```

DoT est décrit par la RFC 7858. Le client ouvre une connexion TCP vers le port 853 du
résolveur, négocie TLS, puis y envoie ses messages DNS précédés de leur longueur, comme en
TCP ordinaire. Un port dédié a deux conséquences : un réseau peut le laisser passer vers
ses propres résolveurs et le bloquer vers les autres, et un observateur sait qu'il s'agit de
DNS, même s'il ne lit plus les noms.

DoH est décrit par la RFC 8484. Chaque message DNS devient le corps d'une requête HTTP POST,
ou un paramètre d'une requête GET, de type `application/dns-message`, envoyé à une URL du
résolveur. Il partage le port 443 et souvent les adresses des grands services web, donc un
pare-feu ne le distingue pas d'une page web sans inspection TLS. C'est voulu : la RFC 8484
cite parmi ses deux cas d'usage le fait d'empêcher les équipements sur le chemin
d'interférer avec le DNS. DoQ, DNS sur QUIC, décrit par la RFC 9250,
suit la même logique sur UDP 853.

Les deux protègent la même chose : la confidentialité et l'intégrité du trajet entre le
client et le résolveur. Le résolveur, lui, voit toujours tout, et ses échanges avec les
serveurs qui font autorité restent le plus souvent en clair. Le chiffrement déplace donc la
confiance vers le résolveur choisi, il ne la supprime pas.

L'encadrement passe par trois leviers. Le premier est la gestion des postes : les
politiques d'entreprise des navigateurs et des systèmes permettent d'imposer le résolveur
DoH, ou de désactiver DoH ; Windows Server 2022 propose par exemple une stratégie de groupe
pour configurer DoH dans son client DNS. Le deuxième est d'offrir mieux que le contournement :
un résolveur d'entreprise accessible lui-même en DoT ou DoH, que les clients découvrent par
DDR, défini par la RFC 9462, ou par les options DHCP et RA de la RFC 9463. Le troisième, en
complément seulement, est le réseau : bloquer le port 853 vers l'extérieur et filtrer les
adresses des résolveurs DoH publics connus, en sachant que cette liste n'est jamais
complète.

## Idée reçue

« Bloquer le port 853 suffit à empêcher le DNS chiffré. » Cela ne bloque que DoT et DoQ.
DoH utilise le port 443 et des adresses partagées avec des services web : seule une
politique sur les postes, ou une inspection TLS avec la liste des services DoH, l'arrête.
Le bon point de contrôle est le poste et le choix du résolveur, pas le port.

## Relances probables

- **DoH améliore-t-il la vie privée ?** Il protège du réseau local et du fournisseur
  d'accès, mais concentre les requêtes chez le résolveur choisi, qui voit tout.
- **Pourquoi un nom interne cesse-t-il de se résoudre avec DoH ?** Le résolveur public ne
  connaît pas la zone privée : voir [[dns-split-horizon]].
- **DNSSEC et DoH, est-ce redondant ?** Non : l'un prouve l'authenticité des données, l'autre
  chiffre le trajet vers le résolveur. Voir [[dns-dnssec]].

## Ce qui distingue une réponse senior

Un senior ne combat pas le chiffrement, il le reprend à son compte. Il fournit un résolveur
d'entreprise en DoT ou DoH, le rend découvrable, l'impose par la gestion des postes, puis
seulement ajoute des blocages réseau, en sachant qu'ils ne seront jamais étanches. Il
rappelle que la journalisation DNS est une source de détection importante pour la sécurité,
et que la perdre sur une partie du parc crée un angle mort. Il anticipe aussi les postes
nomades, qui sortent du réseau et doivent garder la même politique.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc7858.html#section-3.1 — RFC 7858, section 3.1 : un serveur DoT écoute par défaut sur le port TCP 853.
- #link https://www.rfc-editor.org/rfc/rfc8484.html#section-4.1 — RFC 8484, section 4.1 « The HTTP Request » : les requêtes GET et POST portant un message DNS de type `application/dns-message`.
- #link https://www.rfc-editor.org/rfc/rfc8484.html#section-1 — RFC 8484, section 1 : l'un des deux cas d'usage est d'empêcher les équipements sur le chemin d'interférer avec le DNS ; la section 8 note que le port 443 et le mélange avec le trafic HTTPS rendent l'analyse plus difficile.
- #link https://www.rfc-editor.org/rfc/rfc9250.html#section-4.1.1 — RFC 9250, section 4.1.1 : DNS sur QUIC utilise par défaut le port UDP 853.
- #link https://www.rfc-editor.org/rfc/rfc9462.html#section-4 — RFC 9462, DDR : découverte par un client des résolveurs chiffrés désignés par son résolveur, avec le nom spécial `resolver.arpa`.
- #link https://www.rfc-editor.org/rfc/rfc9463.html — RFC 9463, DNR : annonce des résolveurs chiffrés par DHCP, DHCPv6 et annonces de routeur.
- #link https://learn.microsoft.com/en-us/windows-server/networking/dns/doh-client-support — Microsoft Learn, « Secure DNS Client over HTTPS (DoH) » : Windows Server 2022 configure DoH dans son client DNS, notamment par la stratégie de groupe « Configure DNS over HTTPS (DoH) name resolution ».
