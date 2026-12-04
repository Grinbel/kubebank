---
id: nat-groupes-securite
titre: "Groupe de sécurité et ACL réseau d'un VPC : avec ou sans état, et où s'appliquent-ils ?"
niveau: 4
tags: [cloud, aws, groupe-de-securite, acl]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury attend deux différences nettes : avec ou sans état, et le niveau d'application,
l'interface ou le sous-réseau. Il vérifie surtout que tu sais déduire la conséquence
pratique, les ports éphémères à ouvrir au retour dans une ACL. La réponse qui inquiète
traite les deux comme des synonymes ou cherche à poser une règle de refus dans un groupe de
sécurité.

## Réponse en 30 secondes

Un groupe de sécurité est un pare-feu avec état, attaché aux interfaces réseau des
ressources. Il ne contient que des autorisations, et la réponse d'un flux autorisé
repasse sans règle. Il peut désigner un autre
groupe comme source, ce qui suit les instances sans suivre leurs adresses. Une ACL réseau
est un filtre sans état, attaché à un sous-réseau. Elle accepte des règles d'autorisation
et de refus, évaluées par numéro croissant, la première qui correspond l'emporte, et une
règle finale refuse le reste. Comme elle est sans état, chaque autorisation doit avoir sa
règle de retour, en général toute la plage des ports éphémères. En pratique, le groupe de
sécurité porte la politique, l'ACL sert de garde-fou grossier.

## Comprendre

Prends une instance web dans un sous-réseau public. Un client d'Internet ouvre une
connexion HTTPS depuis son port éphémère 50 000 vers le port 443. Le paquet entre dans le
sous-réseau, où l'ACL réseau le juge, puis atteint l'interface de l'instance, où le groupe
de sécurité le juge à son tour. La réponse part du port 443 vers le port 50 000 et refait
le chemin en sens inverse, face aux mêmes deux filtres.

```diagram
type: blocks
caption: L'ACL réseau filtre à la frontière du sous-réseau, sans état, dans les deux sens ; le groupe de sécurité filtre à l'interface, avec état.
nodes:
  - {id: client, label: client Internet, sub: "port source 50000", at: [1, 1], style: ext}
  - {id: nacl, label: ACL réseau, sub: "sous-réseau, sans état", at: [2, 1]}
  - {id: sg, label: groupe de sécurité, sub: "interface, avec état", at: [3, 1], style: accent}
  - {id: web, label: instance web, sub: "écoute sur 443", at: [4, 1]}
  - {id: in, label: "entrée : 443 autorisé", sub: "règle numérotée", at: [2, 2], style: muted}
  - {id: out, label: "sortie : 1024-65535", sub: "règle de retour", at: [3, 2], style: muted}
groups:
  - {label: "sous-réseau public", from: [2, 1], to: [4, 2]}
edges:
  - client -> nacl: TCP 443
  - nacl -> sg
  - sg -> web
  - nacl -- in
  - in -- out
```

Le groupe de sécurité se comporte comme la chaîne `input` d'un pare-feu Linux avec état,
posée sur chaque interface. La documentation d'AWS est explicite : si une requête entrante
est autorisée, la réponse sort quelles que soient les règles de sortie, et inversement. Les
règles n'expriment que des autorisations ; un groupe neuf n'a aucune règle d'entrée et une
règle de sortie qui autorise tout. Quand plusieurs groupes s'appliquent à une même
ressource, leurs règles s'additionnent en un seul ensemble.

La force du groupe de sécurité est le référencement. Une règle peut dire « autorise le port
5432 depuis le groupe web » au lieu de lister des adresses. Toute instance qui rejoint le
groupe web obtient l'accès, toute instance qui le quitte le perd, sans modifier la règle.
C'est l'équivalent d'un ensemble nftables tenu à jour automatiquement.

L'ACL réseau se comporte comme un filtre sans état sur le routeur du sous-réseau. Elle juge
chaque paquet seul, quand il entre ou sort du sous-réseau, jamais le trafic qui reste à
l'intérieur. Ses règles sont numérotées et évaluées du plus petit numéro au plus grand ; la
première qui correspond s'applique, et une règle notée `*` refuse tout le reste. Parce
qu'elle ne mémorise rien, une autorisation entrante sur le port 443 ne suffit pas : il faut
une règle de sortie vers les ports éphémères du client. Ces ports dépendent du système du
client. La documentation cite 32768 à 61000 pour beaucoup de noyaux Linux, 49152 à 65535
pour Windows récent, 1024 à 65535 pour une passerelle NAT ou un équilibreur ; d'où la plage
large 1024 à 65535 dans la plupart des ACL.

Le partage des rôles en découle. Le groupe de sécurité porte la politique fine, par
application. L'ACL réseau, qui sait refuser, sert à bloquer vite une plage d'adresses
hostile pour tout un sous-réseau, ou de filet si une instance démarre avec un mauvais
groupe. Les deux ne voient pas tout : un groupe de sécurité ne filtre pas le trafic vers le
DNS fourni par Amazon, le DHCP ni le service de métadonnées.

## Idée reçue

« J'ouvre le port 443 en entrée dans l'ACL, c'est suffisant. » Le SYN entre, mais le SYN-ACK
de l'instance sort vers un port éphémère du client, et l'ACL sans état le refuse s'il n'a
pas de règle de sortie. Le symptôme, une connexion qui expire, ressemble à un problème de
groupe de sécurité, d'où des heures perdues dans la mauvaise console.

## Relances probables

- **Peux-tu interdire une adresse précise dans un groupe de sécurité ?** Non, il n'accepte
  que des autorisations. Pour refuser une adresse, on la retire des sources autorisées ou on
  pose une règle de refus dans l'ACL réseau du sous-réseau.
- **Deux instances du même sous-réseau passent-elles par l'ACL ?** Non, l'ACL s'applique au
  trafic qui entre ou sort du sous-réseau. Entre elles, seuls leurs groupes de sécurité
  filtrent.
- **Quel équivalent sous Linux ?** Le groupe de sécurité ressemble à une règle `ct state
  established,related accept` suivie d'autorisations sur la machine elle-même, voir
  [[nat-stateful]] ; l'ACL ressemble à des règles sans état sur le routeur, comme dans
  [[nat-ordre-regles]].
- **Et dans Kubernetes ?** Une NetworkPolicy joue le rôle d'un groupe de sécurité au niveau
  des Pods, avec des sélecteurs à la place des références de groupe, voir
  [[net-networkpolicy-defaut]].

## Ce qui distingue une réponse senior

Un senior construit les règles par référence de groupe plutôt que par adresse, pour que la
politique survive aux remplacements d'instances. Il garde l'ACL réseau minimale, souvent
celle par défaut, parce qu'une ACL détaillée double la politique sans état et casse au
premier client qui utilise une autre plage éphémère. Il sait enfin dire quel filtre
regarder selon le symptôme : refus net ou expiration, trafic interne ou externe au
sous-réseau.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html — Security groups : ils sont avec état, la réponse d'un flux autorisé passe quelles que soient les règles ; ils ne filtrent pas le trafic vers le DNS d'Amazon, le DHCP ni les métadonnées.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html#security-group-rule-characteristics — Security group rules : autorisations seulement, aucune règle d'entrée et une sortie ouverte à la création, règles de plusieurs groupes agrégées.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html#security-group-referencing — Security group referencing : une règle qui désigne un groupe s'applique à toutes les instances associées à ce groupe.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html — Network ACLs : filtrage au niveau du sous-réseau, sans état, évalué à l'entrée et à la sortie du sous-réseau et pas au sein du sous-réseau.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nacl-rules.html — Network ACL rules : évaluation par numéro croissant, la première règle qui correspond s'applique.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports — Custom network ACLs : règle `*` qui refuse le reste, règle de retour obligatoire, plages éphémères selon le client (Linux 32768-61000, Windows 49152-65535, passerelle NAT 1024-65535).
