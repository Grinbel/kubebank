---
id: boot-sysctl
titre: "Qu'est-ce qu'un sysctl, et comment le rendre persistant ?"
niveau: 2
tags: [sysctl, noyau, systemd, demarrage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un `sysctl -w` disparaît au redémarrage, et où écrire la
valeur pour qu'elle revienne. Il attend l'ordre de lecture des fichiers de
`/etc/sysctl.d/` et la règle qui départage deux fichiers. Sur une Debian 13, citer encore
`/etc/sysctl.conf` comme le fichier de référence montre une connaissance qui date : ce
fichier n'est plus lu.

## Réponse en 30 secondes

Un sysctl est un paramètre du noyau en cours, exposé comme un fichier sous `/proc/sys` :
`vm.swappiness` correspond à `/proc/sys/vm/swappiness`. `sysctl -w` ou une écriture dans
ce fichier change la valeur aussitôt, mais seulement jusqu'au redémarrage. Pour la rendre
persistante, on écrit un fichier `.conf` dans `/etc/sysctl.d/`, que le service
systemd-sysctl applique au démarrage. Les fichiers de `/etc/sysctl.d`, `/run/sysctl.d` et
`/usr/lib/sysctl.d` sont triés ensemble par nom ; si deux fichiers règlent la même clé,
le dernier dans l'ordre gagne. Un fichier de `/etc` masque entièrement le fichier de même
nom dans `/usr/lib`. Enfin, les sysctls `net.*` sont propres à chaque namespace réseau.

## Comprendre

Sur un clone de la VM, `sysctl -w vm.swappiness=10` change la valeur, et
`cat /proc/sys/vm/swappiness` répond 10 : les deux commandes touchent la même variable du
noyau. Au redémarrage, la valeur reviendrait à 60, la valeur par défaut, parce que rien
n'a été écrit sur le disque. Ce qui fait revenir une valeur au démarrage, c'est
`systemd-sysctl.service`, lancé avant `sysinit.target`, qui relit les fichiers de
configuration et réécrit chaque clé.

```diagram
type: blocks
caption: systemd-sysctl trie tous les fichiers par nom ; un fichier de /etc masque son homonyme de /usr/lib, et à clé égale le dernier nom gagne.
nodes:
  - {id: u10, label: 10-coredump-debian.conf, sub: "/usr/lib/sysctl.d", at: [1, 1], style: muted}
  - {id: u50, label: 50-default.conf, sub: "/usr/lib/sysctl.d", at: [1, 2], style: muted}
  - {id: u50p, label: 50-pid-max.conf, sub: "/usr/lib : masqué", at: [1, 3], style: muted}
  - {id: e50p, label: 50-pid-max.conf, sub: "/etc : pid_max = 65536", at: [2, 3]}
  - {id: e90, label: 90-lr07.conf, sub: "swappiness = 10", at: [2, 1]}
  - {id: e99, label: 99-lr07.conf, sub: "swappiness = 30", at: [3, 1], style: accent}
  - {id: noyau, label: /proc/sys, sub: "valeurs : 30 et 65536", at: [3, 3], style: store}
edges:
  - e50p -> u50p: même nom, masque
  - e90 -> e99: même clé, perd
  - e99 -> noyau
  - e50p -> noyau
```

La page sysctl.d(5) fixe deux règles distinctes. La première porte sur les noms : un
fichier de `/etc/sysctl.d/` remplace un fichier de même nom dans `/run/sysctl.d/` ou
`/usr/lib/sysctl.d/`. Les paquets installent leurs valeurs dans `/usr/lib`, et
l'administrateur les annule en créant un fichier homonyme dans `/etc`. La seconde porte
sur l'ordre : tous les fichiers restants sont triés par nom, quel que soit leur dossier,
et pour une même clé c'est le fichier au nom le plus grand qui l'emporte. Préfixer ses
fichiers par `90-` ou `99-` garantit donc de passer après les valeurs des paquets.

Le clone le montre avec trois fichiers. `/etc/sysctl.d/50-pid-max.conf` porte le même
nom que le fichier du paquet, qui fixe `kernel.pid_max` à 4194304 : la commande
`systemd-analyze cat-config sysctl.d` ne liste plus ce dernier. `90-lr07.conf` et
`99-lr07.conf` règlent tous les deux `vm.swappiness`, et après redémarrage la valeur est
30, celle du nom le plus grand.

Debian 13 a changé une habitude ancienne : ses notes de publication indiquent que
systemd-sysctl ne lit plus `/etc/sysctl.conf`. Le paquet `linux-sysctl-defaults` installe
à la place `/usr/lib/sysctl.d/50-default.conf`, et le labo n'a d'ailleurs pas de
`/etc/sysctl.conf`. Ce fichier fixe par exemple `kernel.sysrq = 0x01b6` et
`fs.protected_symlinks = 1` : sur une Debian neuve, ce sont ces valeurs que tu lis, pas
celles que le noyau aurait choisies seul. Les sysctls réseau ajoutent une dernière nuance : chaque namespace
réseau a sa propre copie des `net.*`, ce qui permet à un conteneur d'avoir son propre
`ip_forward`, comme l'explique [[cld-namespaces-linux]].

## Vérifie-le toi-même

Dans un clone, car un sysctl est global au noyau, change une valeur à chaud.

```bash
sudo sysctl -w vm.swappiness=10
cat /proc/sys/vm/swappiness
```

- `sysctl -w` : écrit une valeur dans `/proc/sys`, jusqu'au redémarrage.
- `cat /proc/sys/vm/swappiness` : lit la même variable par son fichier.

```console
vm.swappiness = 10
10
```

Écris trois fichiers, puis demande à systemd quels fichiers il appliquera et dans quel
ordre.

```bash
printf "vm.swappiness = 10\n" | sudo tee /etc/sysctl.d/90-lr07.conf
printf "kernel.pid_max = 65536\n" | sudo tee /etc/sysctl.d/50-pid-max.conf
printf "vm.swappiness = 30\n" | sudo tee /etc/sysctl.d/99-lr07.conf
systemd-analyze cat-config sysctl.d | grep -E "^# /|^[a-z-]"
```

- `printf "…\n"` : produit la ligne de configuration ; `tee` l'écrit avec les droits de
  `sudo`.
- `systemd-analyze cat-config sysctl.d` : affiche les fichiers retenus, dans l'ordre où
  ils seront appliqués, chacun précédé de son chemin.
- `grep -E "^# /|^[a-z-]"` : garde les chemins et les lignes de réglage.

```console
vm.swappiness = 10
kernel.pid_max = 65536
vm.swappiness = 30
# /usr/lib/sysctl.d/10-coredump-debian.conf
kernel.core_pattern=core
# /usr/lib/sysctl.d/50-default.conf
kernel.sysrq = 0x01b6
kernel.core_uses_pid = 1
[…]
vm.max_map_count = 1048576
# /etc/sysctl.d/50-pid-max.conf
kernel.pid_max = 65536
# /etc/sysctl.d/90-lr07.conf
vm.swappiness = 10
# /etc/sysctl.d/99-lr07.conf
vm.swappiness = 30
```

`/usr/lib/sysctl.d/50-pid-max.conf` a disparu de la liste. Prédis les deux valeurs après
redémarrage.

```bash
sudo systemctl reboot
```

- `systemctl reboot` : redémarre proprement.

```bash
sysctl vm.swappiness kernel.pid_max
```

- `sysctl` suivi de noms : lit les valeurs actuelles.

```console
vm.swappiness = 30
kernel.pid_max = 65536
```

Supprime les trois fichiers avec `sudo rm /etc/sysctl.d/90-lr07.conf
/etc/sysctl.d/50-pid-max.conf /etc/sysctl.d/99-lr07.conf`.

## Idée reçue

« J'ajoute la ligne à `/etc/sysctl.conf` et c'est réglé. » Sur Debian 13, ce fichier
n'est plus lu par systemd-sysctl, et la valeur disparaît au premier redémarrage sans
message d'erreur. Un fichier dans `/etc/sysctl.d/`, au nom bien choisi, fonctionne sur
toutes les distributions qui utilisent systemd.

## Relances probables

- **Comment réappliquer les fichiers sans redémarrer ?** `sudo sysctl --system` relit
  tous les fichiers de configuration du système et réécrit leurs clés.
- **Ma valeur est dans `/etc/sysctl.d/`, mais une autre s'applique : pourquoi ?** Un
  fichier au nom plus grand règle la même clé ; `systemd-analyze cat-config sysctl.d`
  montre l'ordre réel et le fichier qui gagne.
- **Peut-on régler un sysctl depuis la ligne de commande du noyau ?** Certains paramètres
  du noyau ont un équivalent, comme `panic=` pour `kernel.panic` ; voir
  [[boot-ligne-commande]].

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/sysctl.d.html#Configuration%20Directories%20and%20Precedence — sysctl.d(5), « Configuration Directories and Precedence » : un fichier de `/etc` masque son homonyme, tous les fichiers sont triés par nom et le dernier gagne pour une même clé.
- #link https://www.debian.org/releases/trixie/release-notes/issues.en.html#etc-sysctl-conf-is-no-longer-honored — Notes de publication de Debian 13, « /etc/sysctl.conf is no longer honored » : systemd-sysctl ne lit plus ce fichier, remplacé par `/usr/lib/sysctl.d/50-default.conf`.
- #link https://man7.org/linux/man-pages/man8/sysctl.8.html#PARAMETERS — sysctl(8) : options `-w` et `--system`.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness — Documentation for /proc/sys/vm/, `swappiness` : valeur par défaut 60.
