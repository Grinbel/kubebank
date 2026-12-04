---
id: boot-panique-oops
titre: "Panique, oops, taint, hung task : que dit le noyau quand il va mal ?"
niveau: 4
tags: [noyau, panic, oops, kdump]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues les signaux : un oops signale une erreur du noyau et le
laisse tenter de continuer, une panique l'arrête, un hung task signale une attente trop longue
sans rien arrêter. Il attend les réglages qui décident de la suite, `kernel.panic` et
`panic_on_oops`, la lecture de l'état « tainted », et la façon de garder une trace d'une
panique. Dire « on regardera le journal après le redémarrage » montre qu'on n'a jamais
cherché une panique dans un journal vide.

## Réponse en 30 secondes

Un oops est une erreur détectée dans le noyau : il affiche la cause et une pile
d'appels, marque le noyau, puis tente de continuer, sauf si `panic_on_oops` vaut 1. Une panique est un
arrêt total : le noyau affiche la cause et la pile, puis attend indéfiniment ou
redémarre après `kernel.panic` secondes. Un hung task est un simple avertissement : une
tâche bloquée en état D au-delà de `hung_task_timeout_secs`, 120 secondes par défaut.
L'état « tainted », lisible dans `/proc/sys/kernel/tainted`, dit si le noyau a chargé un
module non signé ou forcé, ou subi un oops : c'est la première ligne qu'un développeur
lit. Une panique n'atteint pas le journal sur disque ; on la voit sur la console série
ou on la capture avec kdump.

## Comprendre

Dans un clone de la VM, `echo c > /proc/sysrq-trigger` provoque une panique volontaire.
La console série affiche `Kernel panic - not syncing: sysrq triggered crash`, l'état
`Not tainted`, une pile d'appels qui remonte de `sysrq_handle_crash` jusqu'à l'appel
système `write`, puis `Rebooting in 10 seconds..`, parce que la ligne de commande portait
`panic=10`. Sans ce réglage, la machine serait restée figée : `kernel.panic` vaut 0 sur
la VM de labo. Après le redémarrage, le journal de ce démarrage s'arrête plusieurs secondes
avant la panique, sans aucune trace de celle-ci.
L'écriture dans `/proc/sysrq-trigger` a fonctionné alors que `kernel.sysrq` vaut 438 :
ce réglage ne filtre que les combinaisons du clavier, et la documentation précise que
le fichier reste permis à root.

```diagram
type: blocks
caption: Un oops marque le noyau et le laisse tenter de continuer ; il devient une panique si panic_on_oops vaut 1 ; kernel.panic décide ensuite du redémarrage.
nodes:
  - {id: bug, label: erreur noyau, sub: "pointeur invalide, BUG", at: [1, 1], style: ext}
  - {id: oops, label: oops, sub: "pile affichée, taint D", at: [2, 1]}
  - {id: suite, label: machine continue, sub: "panic_on_oops = 0", at: [3, 1]}
  - {id: panic, label: panique, sub: "not syncing", at: [2, 2], style: accent}
  - {id: fige, label: figée, sub: "kernel.panic = 0", at: [3, 2]}
  - {id: reboot, label: redémarrage, sub: "kernel.panic = 10", at: [2, 3]}
  - {id: kdump, label: kdump, sub: "noyau de capture", at: [1, 2], style: store}
edges:
  - bug -> oops
  - oops -> suite
  - oops -> panic: panic_on_oops = 1
  - panic -> fige
  - panic -> reboot
  - panic -> kdump: si chargé
```

La pile se lit de haut en bas, de la fonction qui a échoué jusqu'au point d'entrée. La
ligne `CPU: 1 UID: 0 PID: 3526 Comm: sh Not
tainted` donne le processeur, le processus en cours et l'état du noyau.

L'état « tainted » est un masque de bits que la page tainted-kernels décode. Le clone a
chargé de force un module avec `modprobe -f dummy` : la valeur est passée de 0 à 8194,
soit 8192 pour le bit 13, `E`, module non signé, plus 2 pour le bit 1, `F`, module chargé
de force. `/sys/module/dummy/taint` affichait `FE`. La marque reste après le
déchargement du module, parce qu'elle signale que le noyau n'est plus digne de confiance,
et la documentation prévient que les développeurs ignorent souvent les rapports de bogue
venant d'un noyau marqué. Le bit 7, `D`, s'allume après un oops.

Le hung task a été provoqué en figeant un petit système de fichiers avec `fsfreeze`, puis
en y écrivant. Le délai abaissé à 10 secondes, le noyau a écrit
`INFO: task sh:827 blocked for more than 10 seconds.`, l'état `state:D` et une pile qui
montre l'attente dans `mnt_want_write`. Rien n'a été tué : la tâche a terminé son
écriture dès le dégel.

## Vérifie-le toi-même

Dans un clone seulement, relève l'état de départ.

```bash
cat /proc/sys/kernel/tainted
/usr/sbin/sysctl kernel.panic_on_oops kernel.hung_task_timeout_secs kernel.hung_task_panic kernel.sysrq
```

- `/proc/sys/kernel/tainted` : le masque de l'état « tainted », 0 pour un noyau propre.
- `/usr/sbin/sysctl` suivi de noms : lit les valeurs ; le chemin complet sert parce que
  `/usr/sbin` n'est pas dans le `PATH` d'un compte ordinaire sur Debian.

```console
0
kernel.panic_on_oops = 0
kernel.hung_task_timeout_secs = 120
kernel.hung_task_panic = 0
kernel.sysrq = 438
```

`kernel.panic` vaut 10 dans ce clone, posé par la ligne de commande comme dans
[[boot-ligne-commande]].

Provoque un hung task. Prédis si le processus sera tué.

```bash
sudo sysctl -w kernel.hung_task_timeout_secs=10
sudo mkdir -p /srv/lr07/mnt
sudo truncate -s 64M /srv/lr07/disque.img
sudo mkfs.ext4 -q /srv/lr07/disque.img
sudo mount -o loop /srv/lr07/disque.img /srv/lr07/mnt
sudo fsfreeze -f /srv/lr07/mnt
sudo systemd-run --unit lr07-ecrit sh -c "echo bonjour > /srv/lr07/mnt/f"
```

- `sysctl -w` : abaisse le délai à 10 s, pour tout le noyau du clone.
- `mkdir -p` : crée le point de montage et ses parents.
- `truncate -s 64M` : crée un fichier de 64 Mio ; `mkfs.ext4 -q` y crée un système de
  fichiers sans afficher de détails.
- `mount -o loop` : monte le fichier comme un disque.
- `fsfreeze -f` : fige le système de fichiers ; toute écriture attend le dégel.
- `systemd-run --unit lr07-ecrit` : lance l'écriture dans une unité transitoire.

Après 25 secondes :

```bash
ps -o pid,stat,wchan:20,cmd -C sh | grep -E "PID|bonjour"
sudo dmesg | grep -A5 "INFO: task"
```

- `ps -o pid,stat,wchan:20,cmd` : choisit les colonnes, dont `wchan`, la fonction où la
  tâche dort, sur 20 caractères ; `-C sh` : les processus nommés `sh`.
- `grep -E "PID|bonjour"` : garde l'en-tête et la ligne de l'écriture.
- `grep -A5` : affiche aussi les cinq lignes qui suivent.

```console
    PID STAT WCHAN                CMD
    827 Ds   -                    /usr/bin/sh -c echo bonjour > /srv/lr07/mnt/f
[   64.157131] INFO: task sh:827 blocked for more than 10 seconds.
[   64.161183]       Not tainted 6.12.118+deb13-cloud-amd64 #1 Debian 6.12.118-1
[   64.163291] "echo 0 > /proc/sys/kernel/hung_task_timeout_secs" disables this message.
[   64.165290] task:sh              state:D stack:0     pid:827   tgid:827   ppid:1      flags:0x00000002
[   64.167766] Call Trace:
[   64.168484]  <TASK>
```

Dégèle : `sudo fsfreeze -u /srv/lr07/mnt`, et `cat /srv/lr07/mnt/f` affiche `bonjour`.
Charge maintenant un module de force et relis l'état.

```bash
sudo modprobe -f dummy
cat /proc/sys/kernel/tainted
sudo dmesg | tail -3
cat /sys/module/dummy/taint
```

- `modprobe -f` : force le chargement en retirant les informations de version du module.
- `tail -3` : les trois derniers messages du noyau.
- `/sys/module/dummy/taint` : les lettres de marque dues à ce module.

```console
8194
[   81.086459] dummy: module_layout: kernel tainted.
[   81.087906] Disabling lock debugging due to kernel taint
[   81.088964] dummy: module verification failed: signature and/or required key missing - tainting kernel
FE
```

Enfin, provoque la panique et regarde la console série.

```bash
sudo sh -c "echo c > /proc/sysrq-trigger"
```

- `sh -c "…"` : la redirection doit se faire en root, d'où un shell lancé par `sudo`.
- `echo c > /proc/sysrq-trigger` : déclenche la commande SysRq `c`, un plantage du noyau.

```console
[   67.099286] sysrq: Trigger a crash
[   67.100066] Kernel panic - not syncing: sysrq triggered crash
[   67.101135] CPU: 1 UID: 0 PID: 3526 Comm: sh Not tainted 6.12.118+deb13-cloud-amd64 #1  Debian 6.12.118-1
[…]
[   67.104466] Call Trace:
[   67.105008]  <TASK>
[   67.105485]  dump_stack_lvl+0x5d/0x80
[   67.106229]  vpanic+0xc5/0x283
[   67.106873]  panic+0x6c/0x6c
[   67.107478]  sysrq_handle_crash+0x1a/0x20
[   67.108282]  __handle_sysrq.cold+0x9c/0xe6
[   67.109091]  write_sysrq_trigger+0x59/0x80
[…]
[   67.143721] Kernel Offset: 0x28e00000 from 0xffffffff81000000 (relocation range: 0xffffffff80000000-0xffffffffbfffffff)
[   67.145804] Rebooting in 10 seconds..
```

Cette panique a eu lieu avant le hung task et le module forcé, sur un noyau encore propre.

## Idée reçue

« Après le redémarrage, `journalctl -b -1` montrera la panique. » journald écrit depuis
l'espace utilisateur, et une panique arrête tout avant qu'il ait reçu ou écrit les
derniers messages : sur le clone, le journal du démarrage planté finit avant la panique.
La trace se prend sur la console série, ou en mémoire par kdump.

## Relances probables

- **Faut-il activer `panic_on_oops` en production ?** Sur une flotte derrière un
  répartiteur, souvent oui avec `kernel.panic` positif : une machine qui redémarre vaut
  mieux qu'un noyau qui continue dans un état incertain.
- **Comment garder une trace d'une panique ?** kdump réserve de la mémoire pour un
  second noyau, chargé à l'avance ; à la panique, il démarre et écrit l'image mémoire du
  premier, que l'on analyse ensuite.
- **Le module chargé de force pose-t-il problème ?** Le noyau est marqué `F` et `E` ; voir
  [[boot-modules]] et [[boot-secure-boot]].

## Ce qui distingue une réponse senior

Un senior règle la conduite à tenir avant l'incident : `kernel.panic` positif pour que la
machine revienne seule, console série journalisée chez le fournisseur, et kdump sur les
machines où une panique doit être expliquée. Il sait que `hung_task_panic` et
`panic_on_warn` existent, et qu'ils transforment un avertissement en redémarrage : un bon
choix pour une flotte remplaçable, un mauvais pour une base de données unique. Il lit la
ligne `Tainted:` avant la pile, parce qu'un module tiers explique souvent la panique.

## Sources

- #link https://docs.kernel.org/admin-guide/tainted-kernels.html#table-for-decoding-tainted-state — Tainted kernels, « Table for decoding tainted state » : bit 1 `F` module chargé de force, bit 7 `D` après un oops, bit 13 `E` module non signé, bit 12 `O` module hors arbre.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#panic-on-oops — Documentation for /proc/sys/kernel/, `panic_on_oops` : 0 tente de continuer, 1 provoque une panique.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#panic — Documentation for /proc/sys/kernel/, `panic` : 0 attend indéfiniment, une valeur positive redémarre après ce nombre de secondes.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#hung-task-timeout-secs — Documentation for /proc/sys/kernel/, `hung_task_timeout_secs` : avertissement pour une tâche en état D non ordonnancée pendant ce délai.
- #link https://docs.kernel.org/admin-guide/sysrq.html#what-are-the-command-keys — Linux Magic System Request Key Hacks : la touche `c` plante le système, avec une image mémoire si elle est configurée ; `/proc/sysrq-trigger` reste permis à root quelle que soit la valeur de `kernel.sysrq`.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#hung-task-panic — Documentation for /proc/sys/kernel/, `hung_task_panic` : déclenche une panique quand le nombre de tâches bloquées trouvées en un passage atteint cette valeur, 0 par défaut ; sur le noyau 6.12 du labo, il ne vaut que 0 ou 1, ce qui revient au même pour 1 ; la même page décrit `panic_on_warn`.
- #link https://docs.kernel.org/admin-guide/kdump/kdump.html#overview — Documentation for Kdump : un noyau de capture chargé à l'avance dans une mémoire réservée, qui démarre à la panique pour conserver l'image mémoire.
