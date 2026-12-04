---
id: iso-ce-qui-n-est-pas-isole
titre: "Qu'est-ce qu'un conteneur ne protège pas ?"
niveau: 4
tags: [isolation, securite, sysctl, noyau]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la frontière réelle d'un conteneur : tout ce qui n'est ni
namespacé ni compté par un cgroup reste commun à l'hôte et aux voisins. Il attend le noyau
partagé, les réglages globaux, les fichiers de `/proc` qui ne mentent pas, et les couches
qui ferment le reste. Présenter un conteneur comme une frontière de sécurité équivalente à
une machine virtuelle est la réponse qui inquiète.

## Réponse en 30 secondes

Un conteneur partage le noyau de l'hôte : même version, mêmes failles, mêmes modules. Les
namespaces n'isolent que certaines ressources ; le reste est global. Les sysctls `vm.*` et
la plupart des `kernel.*` valent pour toute la machine, alors que les `net.*` suivent le
namespace réseau. `/proc/meminfo` montre la mémoire de l'hôte même sous une limite de
64 Mo, donc `free` et les programmes qui s'y fient se trompent. L'horloge murale, les
modules et les périphériques ne sont à personne. Ce qui empêche un processus du conteneur
de toucher ces ressources, ce sont les capabilities retirées, le filtre seccomp, un module
de sécurité comme AppArmor ou SELinux, et `/proc/sys` monté en lecture seule. Pour une vraie
frontière, il faut un noyau à part : gVisor ou une microVM.

## Comprendre

Dans la VM de labo, `alice` lance un shell dans de nouveaux namespaces user, UTS et
réseau, où elle est root. `uname -r` y affiche `6.12.118+deb13-cloud-amd64`, la version de
l'hôte. `cat /proc/sys/vm/swappiness` donne 60, comme sur l'hôte, et l'écriture de 10 est
refusée par `Permission denied`. En revanche, l'écriture de 1 dans
`/proc/sys/net/ipv4/ip_forward` réussit, et l'hôte garde sa valeur 0.

```diagram
type: blocks
caption: Le conteneur a sa propre copie de ce qui est namespacé ; tout le reste est l'unique exemplaire du noyau de l'hôte, que seuls les droits retirés protègent.
nodes:
  - {id: ns1, label: nom d'hôte, sub: "namespace UTS", at: [1, 1]}
  - {id: ns2, label: net.ipv4.ip_forward, sub: "namespace réseau : 1", at: [1, 2]}
  - {id: ct, label: conteneur, sub: "root dans son user ns", at: [2, 2], style: accent}
  - {id: g1, label: noyau 6.12.118, sub: "le même pour tous", at: [3, 1], style: muted}
  - {id: g2, label: vm.swappiness, sub: "global : 60", at: [3, 2], style: muted}
  - {id: g3, label: /proc/meminfo, sub: "1974 Mo malgré 64 Mo", at: [3, 3], style: muted}
groups:
  - {label: "propre au conteneur", from: [1, 1], to: [1, 2]}
  - {label: "partagé avec l'hôte", from: [3, 1], to: [3, 3]}
edges:
  - ct -> ns1
  - ct -> ns2: écrit
  - ct --> g1
  - ct --> g2: refusé
  - ct --> g3: lit
```

La différence entre les deux sysctls vient de leur rattachement. `net.ipv4.ip_forward` est
un paramètre de la pile réseau, et chaque namespace réseau a la sienne ; Kubernetes
documente d'ailleurs les `net.*` comme namespacés, avec `kernel.shm*`, `kernel.msg*`,
`kernel.sem` et `fs.mqueue.*`. `vm.swappiness` règle le gestionnaire de mémoire, qui est
unique ; Kubernetes l'appelle un sysctl « node-level ». Ce qui protège ici, c'est l'identité :
le root d'alice est l'UID 1001 sur l'hôte, et le fichier appartient au vrai root. Un essai
lancé par root avec un user namespace qui associe 0 à 0, donc sans changer d'identité, a
au contraire réécrit le `vm.swappiness` de la VM entière. Sans user namespace, seules les
couches de durcissement du runtime empêchent ce genre d'écriture.

`/proc` est l'autre fuite courante. Une unité limitée par `MemoryMax=64M` lit 67108864 dans
son `memory.max`, mais `free -m` y annonce 1974 Mo de mémoire totale et `nproc` deux CPU :
ces valeurs viennent de `/proc/meminfo` et du noyau, qui ne sont pas virtualisés par un
cgroup. Un runtime Java ou un gestionnaire de pool qui se dimensionne sur `/proc/meminfo`
plutôt que sur `memory.max` se retrouve tué par l'OOM killer du cgroup.

Reste le noyau lui-même. Tous les conteneurs d'un nœud appellent le même noyau par des
appels système, donc une faille du noyau exploitable par un appel permis traverse tous les
namespaces à la fois. C'est le rôle du filtre seccomp de réduire cette surface, et celui des
capabilities retirées d'interdire les opérations qui n'appartiennent à aucun namespace :
charger un module, régler l'horloge, créer un périphérique. Les questions
[[sec-evasion-conteneur]] et [[sec-capabilities-host]] montrent ce que coûte un conteneur
privilégié qui garde tout.

## Vérifie-le toi-même

Sous le compte `alice`, compare ce qu'on voit et ce qu'on peut écrire, dans de nouveaux
namespaces user, UTS et réseau. Prédis lesquelles des deux écritures réussiront.

```bash
uname -r; unshare --user --map-root-user --uts --net sh -c "id -u; uname -r; cat /proc/sys/vm/swappiness; echo 10 > /proc/sys/vm/swappiness; cat /proc/sys/net/ipv4/ip_forward; echo 1 > /proc/sys/net/ipv4/ip_forward; cat /proc/sys/net/ipv4/ip_forward"
```

- `--user --map-root-user` : un user namespace où alice devient l'UID 0.
- `--uts --net` : des namespaces UTS et réseau, possédés par ce user namespace.
- `-c` : `sh -c` exécute la chaîne qui suit comme une commande du shell.
- `id -u` : affiche l'UID courant, en nombre.
- `uname -r` : affiche la version du noyau en cours d'exécution.
- `/proc/sys/vm/swappiness` et `/proc/sys/net/ipv4/ip_forward` : les sysctls `vm.swappiness` et `net.ipv4.ip_forward`, lus et écrits comme des fichiers.

```console
6.12.118+deb13-cloud-amd64
0
6.12.118+deb13-cloud-amd64
60
sh: 1: cannot create /proc/sys/vm/swappiness: Permission denied
0
1
```

Relis les deux valeurs depuis l'hôte, avec le compte d'administration.

```bash
cat /proc/sys/vm/swappiness /proc/sys/net/ipv4/ip_forward
```

```console
60
0
```

L'hôte garde 0 : l'écriture n'a touché que la pile réseau du namespace. Regarde enfin ce
que voit un processus limité à 64 Mo.

```bash
sudo systemd-run --pipe --quiet --unit lr08-vue -p MemoryMax=64M sh -c "cat /sys/fs/cgroup/system.slice/lr08-vue.service/memory.max; free -m | head -2; nproc"
```

- `--pipe` : relie l'entrée et la sortie de l'unité au terminal, pour voir le résultat.
- `--quiet` : supprime le message « Running as unit ».
- `--unit` : donne un nom fixe à l'unité transitoire.
- `-p MemoryMax=64M` : plafond mémoire du cgroup, écrit dans `memory.max`.
- `free -m` : la mémoire en mégaoctets, lue dans `/proc/meminfo`.
- `nproc` : le nombre de CPU utilisables par le processus.

```console
67108864
               total        used        free      shared  buff/cache   available
Mem:            1974         360         723           0        1056        1613
2
```

## Idée reçue

« Un conteneur est aussi isolé qu'une machine virtuelle. » Une machine virtuelle a son
propre noyau ; un conteneur appelle celui de l'hôte, dont l'expérience montre la même
version de l'intérieur. La page seccomp(2) présente le filtre comme un moyen de réduire la
surface d'attaque du noyau exposée à un thread, pas comme une isolation complète. Pour une
frontière de sécurité, il faut un noyau séparé.

## Relances probables

- **Comment régler un sysctl réseau pour un seul Pod ?** Par le `securityContext` du Pod,
  qui n'accepte que les sysctls namespacés ; voir [[sec-securitycontext]].
- **Pourquoi `free` ment-il dans un conteneur ?** Parce que `/proc/meminfo` décrit l'hôte ;
  la limite est dans `memory.max`, voir [[res-memoire-oom-swap]].
- **Que reste-t-il de partagé entre deux conteneurs bien bornés ?** Le cache du processeur,
  la bande passante mémoire, le disque sans `io.max` et les inodes d'un système de fichiers
  partagé ; voir [[iso-voisin-bruyant]].
- **Qu'apporte le user namespace ici ?** Le root du conteneur n'est plus le root de l'hôte,
  ce qui ferme les écritures globales ; voir [[iso-user-namespace]].

## Ce qui distingue une réponse senior

Un senior classe les fuites par mécanisme plutôt que d'en réciter une liste : ce qui n'est
pas namespacé se protège par l'identité et les droits, ce qui n'est pas compté par un
cgroup se partage et se surveille. Il sait que le dimensionnement automatique d'un
programme doit lire `memory.max` et `cpu.max`, pas `/proc`. Il réserve les charges non
fiables à un noyau séparé, gVisor ou une microVM, au prix d'une couche de plus à exploiter,
et active les user namespaces pour le reste.

## Sources

- #link https://man7.org/linux/man-pages/man7/namespaces.7.html#DESCRIPTION — namespaces(7) : la liste des huit ressources isolées, tout le reste restant global.
- #link https://man7.org/linux/man-pages/man7/network_namespaces.7.html#DESCRIPTION — network_namespaces(7) : chaque namespace réseau isole une partie des fichiers de `/proc/sys/net`, avec ses périphériques, ses piles IP et ses règles de pare-feu.
- #link https://kubernetes.io/docs/tasks/administer-cluster/sysctl-cluster/#setting-sysctls-for-a-pod — Kubernetes, « Setting Sysctls for a Pod » : `kernel.shm*`, `kernel.msg*`, `kernel.sem`, `fs.mqueue.*` et la plupart des `net.*` sont namespacés ; les autres sont des sysctls « node-level ».
- #link https://man7.org/linux/man-pages/man7/user_namespaces.7.html#DESCRIPTION — user_namespaces(7), « Effect of capabilities within a user namespace » : charger un module, régler l'horloge ou créer un périphérique exige des droits dans le namespace initial.
- #link https://man7.org/linux/man-pages/man2/seccomp.2.html#DESCRIPTION — seccomp(2) : filtrer les appels système qu'un processus peut faire, pour réduire la surface du noyau exposée.
- #link https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md — spécification OCI, « Readonly Paths » et « Masked Paths » : le runtime rend des chemins de `/proc` en lecture seule ou illisibles dans le conteneur.
