---
id: perm-capabilities
titre: "Qu'est-ce qu'une capability, et comment un service écoute-t-il sur le port 80 sans être root ?"
niveau: 3
tags: [capabilities, setcap, systemd, privileges]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que root n'est plus un bloc sous Linux, et que tu sais donner à
un programme le seul privilège dont il a besoin. Il attend au moins deux méthodes pour le
port 80 et une idée des ensembles de capabilities. Lancer le service en root « parce que
c'est le port 80 », ou mettre `CAP_SYS_ADMIN` pour être tranquille, sont les réponses qui
inquiètent.

## Réponse en 30 secondes

Une capability est un morceau des privilèges de root : `CAP_NET_BIND_SERVICE` permet
d'écouter sur un port inférieur à 1024, `CAP_DAC_OVERRIDE` de passer outre les droits des
fichiers, et ainsi de suite, une quarantaine en tout. Chaque thread porte plusieurs
ensembles : permis, effectif, héritable, bornant et ambiant. Pour le port 80 sans root,
trois voies existent : une capability de fichier posée par `setcap` sur l'exécutable,
`AmbientCapabilities=CAP_NET_BIND_SERVICE` dans l'unité systemd, la plus propre pour un
service, ou baisser `net.ipv4.ip_unprivileged_port_start`, qui vaut 1024 par défaut. On
lit les ensembles avec `getpcaps` ou dans `/proc/<pid>/status`.

## Comprendre

Dans la VM, bob lance un Python qui ouvre une socket sur le port 80. Il reçoit
`PermissionError: [Errno 13] Permission denied`, parce que les ports en dessous de
`ip_unprivileged_port_start`, ici 1024, exigent `CAP_NET_BIND_SERVICE`. Copie ensuite
l'interpréteur sous `/srv/lr04/py-bind`, pose la capability sur la copie et relance.

```console
/srv/lr04/py-bind cap_net_bind_service=ep
-rwxr-xr-x 1 root root 6832784 Dec  4 08:58 /srv/lr04/py-bind
bind 80 ok
```

Le mode du fichier ne montre rien de spécial : la capability vit dans un attribut étendu,
`security.capability`, que seul `getcap` affiche. `=ep` veut dire que la capability est
dans l'ensemble permis du fichier, `p`, et que le bit effectif du fichier, `e`, est posé.
Le processus de bob reçoit alors `CapPrm` et `CapEff` à `0000000000000400`, un masque que
`capsh --decode` traduit en `cap_net_bind_service`. Rien d'autre : ce Python ne peut ni
lire `/etc/shadow` ni charger un module.

```diagram
type: blocks
caption: À l'execve, le permis du fichier passe par le plafond du bornant, l'ambiant s'y ajoute, et le bit e décide si tout le permis devient effectif.
nodes:
  - {id: fp, label: "fichier : permis", sub: "posé par setcap", at: [1, 1]}
  - {id: bnd, label: "ET bornant", sub: "plafond, CapBnd", at: [2, 1], style: muted}
  - {id: prm, label: "nouveau permis", sub: "CapPrm", at: [3, 1], style: accent}
  - {id: eff, label: "nouvel effectif", sub: "CapEff, lu par le noyau", at: [4, 1]}
  - {id: amb, label: "thread : ambiant", sub: "CapAmb, posé par systemd", at: [3, 2]}
  - {id: fe, label: "bit e du fichier", sub: "absent : ambiant seul", at: [4, 2], style: muted}
edges:
  - fp -> bnd
  - bnd -> prm: OU
  - amb -> prm: OU
  - prm -> eff: si bit e
  - amb -> fe
  - fe -> eff: sinon
```

Les ensembles se lisent ainsi. Le permis est ce que le thread a le droit d'utiliser.
L'effectif est ce que le noyau consulte au moment d'un contrôle. Le bornant est un plafond
qu'aucun `execve` ne peut dépasser. L'héritable et l'ambiant servent à transmettre des
capabilities à travers un `execve`. À l'`execve`, le noyau calcule le nouveau permis comme
l'union de trois termes : l'héritable du thread croisé avec celui du fichier, le permis du
fichier limité par le bornant, et l'ambiant, que le noyau vide si le fichier porte lui-même
des capabilities ou un setuid. L'effectif reçoit tout le permis si le bit
`e` du fichier est posé, sinon seulement l'ambiant.

L'ensemble ambiant, ajouté au noyau 4.3, est ce qui rend systemd si pratique. Avec
`User=bob` et `AmbientCapabilities=CAP_NET_BIND_SERVICE`, systemd démarre le service sous
bob et place la capability dans l'ambiant ; elle survit à l'`execve` de n'importe quel
programme, sans attribut sur le fichier. La copie de l'interpréteur n'est plus nécessaire,
et la capability n'existe que pour ce service, pas pour quiconque lance le binaire. C'est la
méthode à privilégier pour un service. La capability de fichier reste utile pour un outil
lancé à la main par des utilisateurs.

La troisième voie supprime le problème : `sysctl net.ipv4.ip_unprivileged_port_start=80`
rend les ports à partir de 80 accessibles à tous. Ce réglage vaut par namespace réseau, ce
qui le rend courant dans les conteneurs, mais sur un hôte il ouvre ces ports à n'importe
quel compte, d'où sa place en dernier.

## Vérifie-le toi-même

Prédis l'issue de l'essai de bob sans aucune capability.

```bash
cat /proc/sys/net/ipv4/ip_unprivileged_port_start
sudo -u bob python3 -c 'import socket; s=socket.socket(); s.bind(("0.0.0.0", 80)); print("bind 80 ok")' 2>&1 | tail -1
```

- `/proc/sys/net/ipv4/ip_unprivileged_port_start` : premier port ouvert à tous.
- `python3 -c` : exécute le programme donné ; `bind(("0.0.0.0", 80))` réserve le port 80.
- `sudo -u bob` : lance la commande sous l'identité de bob.
- `tail -1` : ne garde que la dernière ligne, le message d'erreur.

```console
1024
PermissionError: [Errno 13] Permission denied
```

Pose la capability sur une copie de l'interpréteur, puis lis les ensembles du processus.

```bash
sudo cp "$(readlink -f /usr/bin/python3)" /srv/lr04/py-bind
sudo setcap cap_net_bind_service=+ep /srv/lr04/py-bind
/usr/sbin/getcap /srv/lr04/py-bind
sudo -u bob /srv/lr04/py-bind -c 'import socket; s=socket.socket(); s.bind(("0.0.0.0", 80)); print("bind 80 ok")'
sudo -u bob /srv/lr04/py-bind -c 'print(open("/proc/self/status").read().split("CapInh")[1].split("NoNewPrivs")[0])'
/usr/sbin/capsh --decode=0000000000000400
```

- `readlink -f` : suit le lien jusqu'au vrai binaire.
- `setcap cap_net_bind_service=+ep` : ajoute la capability aux ensembles permis (`p`) et
  effectif (`e`) du fichier.
- `/usr/sbin/getcap` : affiche les capabilities de fichier ; il est dans `/usr/sbin`, hors
  du `PATH` d'un compte ordinaire.
- `split(…)` : découpe le fichier pour n'afficher que les lignes de capabilities.
- `capsh --decode` : traduit un masque hexadécimal en noms de capabilities.

```console
/srv/lr04/py-bind cap_net_bind_service=ep
bind 80 ok
:	0000000000000000
CapPrm:	0000000000000400
CapEff:	0000000000000400
CapBnd:	000001ffffffffff
CapAmb:	0000000000000000

0x0000000000000400=cap_net_bind_service
```

La première ligne de masques est `CapInh`, coupée par le découpage. Fais maintenant la même
chose sans attribut de fichier, par l'ensemble ambiant de systemd, avec le Python du système.

```bash
sudo systemd-run --unit lr04-bind -p User=bob -p AmbientCapabilities=CAP_NET_BIND_SERVICE --wait --pipe python3 -c 'import socket; s=socket.socket(); s.bind(("0.0.0.0", 80)); print("bind 80 ok")'
sudo systemd-run --unit lr04-bind2 -p User=bob -p AmbientCapabilities=CAP_NET_BIND_SERVICE --wait --pipe grep Cap /proc/self/status
```

- `systemd-run --unit lr04-bind` : service transitoire de ce nom.
- `-p User=bob` : le service tourne sous bob.
- `-p AmbientCapabilities=CAP_NET_BIND_SERVICE` : place la capability dans l'ensemble ambiant.
- `--wait` : attend la fin et affiche le résultat ; `--pipe` : relie l'entrée et les
  sorties du service au terminal.

```console
Running as unit: lr04-bind.service; invocation ID: 273326c767e24fedbfd817fe1918ef0b
bind 80 ok
Finished with result: success
[…]
Running as unit: lr04-bind2.service; invocation ID: f11d68e4f6764e42ab28a5c22859cf0b
CapInh:	0000000000000400
CapPrm:	0000000000000400
CapEff:	0000000000000400
CapBnd:	000001ffffffffff
CapAmb:	0000000000000400
Finished with result: success
```

La capability apparaît dans l'ambiant, et systemd l'a aussi placée dans l'héritable, que
l'ambiant exige. Supprime la copie avec `sudo rm -f /srv/lr04/py-bind`.

## Idée reçue

« Une capability, c'est un petit privilège sans danger. » Certaines valent root.
`CAP_SYS_ADMIN` regroupe tant d'opérations, montages, namespaces, réglages divers, que la
page `capabilities(7)` la qualifie de surchargée ; `CAP_DAC_OVERRIDE` permet
d'écrire `/etc/shadow`, `CAP_SYS_MODULE` de charger du code dans le noyau. On raisonne sur
ce que la capability permet d'atteindre, pas sur son nom.

## Relances probables

- **Comment retirer des capabilities à un service qui démarre en root ?**
  `CapabilityBoundingSet=` réduit l'ensemble bornant, que rien ne peut ensuite élargir ;
  voir [[perm-no-new-privs]].
- **Que deviennent les capabilities dans un conteneur Kubernetes ?** Le runtime en donne
  une liste réduite, que `securityContext.capabilities` ajuste ; voir
  [[sec-capabilities-host]].
- **Pourquoi root peut-il lire un fichier en 000 ?** Grâce à `CAP_DAC_OVERRIDE` dans son
  ensemble effectif ; voir [[perm-rwx]].

## Sources

- #link https://man7.org/linux/man-pages/man7/capabilities.7.html#DESCRIPTION — capabilities(7) : liste des capabilities dont CAP_NET_BIND_SERVICE ; ensembles permis, effectif, héritable, bornant et ambiant ; capabilities de fichier dans `security.capability` ; calcul des ensembles à l'execve ; CAP_SYS_ADMIN surchargée.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `ip_unprivileged_port_start` : réglage par namespace réseau, 1024 par défaut, les ports inférieurs exigent root ou CAP_NET_BIND_SERVICE.
- #link https://man7.org/linux/man-pages/man8/setcap.8.html#DESCRIPTION — setcap(8) : pose des capabilities de fichier, notation `=ep`.
- #link https://man7.org/linux/man-pages/man1/capsh.1.html#OPTIONS — capsh(1), option `--decode` : traduit un masque de capabilities.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#AmbientCapabilities= — systemd.exec(5), `AmbientCapabilities=` : capabilities placées dans l'ensemble ambiant du service.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : champs `CapInh`, `CapPrm`, `CapEff`, `CapBnd` et `CapAmb`.
