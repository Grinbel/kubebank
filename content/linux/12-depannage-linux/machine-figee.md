---
id: diag-machine-figee
titre: "La machine répond au ping mais plus en SSH : quelle est ta démarche ?"
niveau: 4
tags: [console, sysrq, swap, journal]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que signifie un ping qui répond : le noyau vit, mais l'espace
utilisateur ne suit plus. Il attend les accès qui ne dépendent pas de `sshd` : console série
ou console du fournisseur cloud, touches SysRq, puis la lecture du journal du démarrage
précédent après un redémarrage. Redémarrer la machine sans rien collecter, puis dire
« c'est reparti » sans cause, inquiète.

## Réponse en 30 secondes

Si le ping répond, le noyau traite encore le réseau : c'est lui qui répond à ICMP, sans
aucun processus. C'est l'espace utilisateur qui ne suit plus, le plus souvent faute de
mémoire : échange continu avec le swap, OOM en boucle, ou disque bloqué. Je passe par la
console série ou la console cloud, qui ne dépend pas de `sshd`. Si rien ne répond, les
touches SysRq parlent directement au noyau : `m` affiche l'état de la mémoire, `f` lance
l'OOM killer, `s` synchronise les disques, `b` redémarre. Après le redémarrage, je lis le
journal du démarrage précédent avec `journalctl -b -1`, s'il est persistant. Pour une panique
du noyau, il faut kdump.

## Comprendre

Le ping et SSH ne passent pas par les mêmes couches. Une réponse à un ping est fabriquée par
la pile réseau du noyau, sans réveiller aucun processus : c'est pourquoi le réglage qui la
coupe est un sysctl du noyau, `icmp_echo_ignore_all`. Une
connexion SSH, elle, demande que `sshd` soit ordonnancé, qu'il crée un processus, lise des
fichiers et alloue de la mémoire. Une machine qui échange sans cesse avec le swap passe son
temps à relire sur disque les pages qu'elle vient d'évincer : chaque processus avance au
rythme du disque, et le délai de connexion SSH expire bien avant la fin de l'authentification.

```diagram
type: sequence
caption: Sans SSH, la console et SysRq parlent au noyau ; après le redémarrage, le journal persistant raconte la fin du démarrage précédent.
actors: [toi, console, noyau, journal]
steps:
  - "toi -> noyau: ping : réponse"
  - "note noyau: sshd n'avance plus, swap plein"
  - "toi -> console: console série ou cloud"
  - "console -> noyau: SysRq m : état mémoire"
  - "console -> noyau: SysRq f : OOM killer"
  - "console => noyau: SysRq s puis b"
  - "noyau -> journal: Emergency Sync, puis reboot"
  - "toi -> journal: journalctl -b -1"
```

Dans un clone de la VM, on a ajouté 1 Go de swap et lancé des processus qui occupent
2,1 Go sur 967 Mo de mémoire vive, tandis qu'un service enregistrait `vmstat` toutes les cinq
secondes dans le journal. La machine a ralenti sans geler tout à fait : SSH répondait encore.
L'enregistrement montre pourtant le mécanisme, avec plus de 170 Mo par seconde relus depuis
le swap dans les premières secondes, puis un flux continu et un CPU entièrement occupé. Un
timer a ensuite écrit `s` puis `b` dans `/proc/sysrq-trigger`.

Les touches SysRq sont une interface du noyau qui marche tant que le noyau traite le
clavier, la console série ou le fichier `/proc/sysrq-trigger`. Le réglage `kernel.sysrq`
filtre les fonctions accessibles au clavier : il vaut 438 dans la VM, ce qui autorise la
synchronisation et le redémarrage mais pas l'envoi de signaux, donc pas `f`, ni les vidages
de diagnostic, donc pas `m`. L'écriture dans
`/proc/sysrq-trigger` par root n'est pas filtrée. Sur une console cloud, la séquence passe
par la console série du fournisseur.

Après le redémarrage, `journalctl --list-boots` montre deux démarrages, et
`journalctl -b -1` lit la fin du précédent : les dernières lignes de `vmstat`, le démarrage du
service SysRq, puis « sysrq: Emergency Sync ». Le message du redémarrage lui-même manque,
parce que `b` redémarre sans arrêter proprement les services ni vider les journaux. Ce
journal n'existe que s'il est persistant, `Storage=persistent` ou un répertoire
`/var/log/journal`, ce que la VM du labo a réglé exprès.

Reste la panique du noyau, où plus rien ne s'exécute et rien n'est écrit sur disque. Seuls
la console série, qui affiche la trace en direct, et kdump, qui démarre un second noyau de
secours pour sauvegarder la mémoire du premier, laissent alors une trace exploitable.

## Vérifie-le toi-même

Dans un clone, parce qu'on ajoute du swap et qu'on redémarre la machine. Ajoute un fichier
d'échange et lis le réglage SysRq.

```bash
sudo mkdir -p /srv/lr12 && sudo fallocate -l 1G /srv/lr12/swap && sudo chmod 600 /srv/lr12/swap
sudo mkswap -q /srv/lr12/swap && sudo swapon /srv/lr12/swap
sudo swapon --show; free -m; cat /proc/sys/kernel/sysrq
```

- `mkdir -p` : crée `/srv/lr12`, sans erreur s'il existe déjà.
- `fallocate -l 1G` : réserve 1 Go pour le fichier ; `chmod 600` : lisible par root seulement.
- `mkswap -q` : prépare le fichier comme espace d'échange ; `swapon` : l'active.
- `swapon --show` : liste les espaces d'échange actifs.
- `free -m` : mémoire et swap en mégaoctets.

```console
NAME           TYPE  SIZE USED PRIO
/srv/lr12/swap file 1024M   0B   -2
               total        used        free      shared  buff/cache   available
Mem:             967         187         820           0          58         779
Swap:           1023           0        1023
438
```

Lance l'enregistreur, le redémarrage différé par SysRq, puis la pression mémoire.

```bash
sudo systemd-run --unit lr12-vmstat vmstat -t 5
sudo systemd-run --on-active=150 --unit lr12-sysrq sh -c 'echo s > /proc/sysrq-trigger; sleep 3; echo b > /proc/sysrq-trigger'
sudo systemd-run --unit lr12-thrash stress-ng --vm 2 --vm-bytes 850M --vm-keep --timeout 600s
sudo systemd-run --unit lr12-thrash2 stress-ng --vm 1 --vm-bytes 450M --vm-keep --timeout 600s
```

- `systemd-run --unit` : service ou timer transitoire, sous ce nom.
- `vmstat -t 5` : une ligne toutes les cinq secondes, avec l'heure ; la sortie va au journal.
- `sh -c` : exécute la chaîne qui suit ; `--timeout 600s` : `stress-ng` s'arrête au bout de dix minutes.
- `--on-active=150` : timer qui lance le service 150 secondes plus tard.
- `echo s > /proc/sysrq-trigger` : synchronisation d'urgence ; `echo b` : redémarrage immédiat.
- `stress-ng --vm 2 --vm-bytes 850M` : deux processus de 850 Mo ; `--vm-keep` : sans rendre la mémoire.

Une fois le clone redémarré, lis la fin du démarrage précédent.

```bash
journalctl --list-boots --no-pager; sudo journalctl -b -1 -n 8 --no-pager -o short | cut -c1-150
```

- `--list-boots` : les démarrages connus du journal.
- `-b -1` : le démarrage précédent ; `-n 8` : ses huit dernières lignes.
- `--no-pager` : sans pager ; `-o short` : format classique ; `cut -c1-150` : tronque les lignes.

```console
IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY
 -1 049cbe1b5d114974a0db31addd6c22a3 Fri 2026-12-04 09:20:50 UTC Fri 2026-12-04 10:02:41 UTC
  0 05870253f40a4374b5741e911e20f32b Fri 2026-12-04 10:02:49 UTC Fri 2026-12-04 10:03:49 UTC
Dec 04 10:02:34 labo systemd-logind[724]: Session 96 logged out. Waiting for processes to exit.
Dec 04 10:02:34 labo systemd-logind[724]: Removed session 96.
Dec 04 10:02:35 labo vmstat[3652]: procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu------- -----timestamp-----
Dec 04 10:02:35 labo vmstat[3652]:  r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu                 UTC
Dec 04 10:02:35 labo vmstat[3652]:  3  0 671808  88084   2832  47224  717    0   717     7  579  420 100  0  0  0  0  0 2026-12-04 10:02:35
Dec 04 10:02:40 labo vmstat[3652]:  3  0 668480  83832   2840  47324  674    0   695   104  541  361 100  0  0  0  0  0 2026-12-04 10:02:40
Dec 04 10:02:41 labo systemd[1]: Started lr12-sysrq.service - [systemd-run] /usr/bin/sh -c "echo s > /proc/sysrq-trigger; sleep 3; echo b > /proc/sysr
Dec 04 10:02:41 labo kernel: sysrq: Emergency Sync
```

Relis l'enregistrement de `vmstat` pendant la pression mémoire, une ligne sur six.

```bash
sudo journalctl -b -1 -u lr12-vmstat --no-pager -o cat | awk "NR<=3 || NR%6==0" | head -14
```

- `-u lr12-vmstat` : le journal de l'enregistreur ; `-o cat` : le message seul.
- `awk "NR<=3 || NR%6==0"` : les trois premières lignes, puis une ligne sur six.

```console
Started lr12-vmstat.service - [systemd-run] /usr/bin/vmstat -t 5.
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu------- -----timestamp-----
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu                 UTC
 2  0 310724 113712    828  10188 177760 197389 180686 197486 13962 11974 67 19  0 13  0  0 2026-12-04 09:59:15
 2  0 506860 150960   1232  44860  678    0  1924     4  618  306 99  1  0  0  0  0 2026-12-04 09:59:45
 3  0 698188 105716   1680  37644  398    0   626   139  535  325 100  0  0  0  0  0 2026-12-04 10:00:15
 3  0 722240 137344   2672  47108  647    0   647    38  536  356 100  0  0  0  0  0 2026-12-04 10:00:45
[…]
 3  0 690752 107460   2792  47224  688    0   688     3  568  419 100  0  0  0  0  0 2026-12-04 10:02:05
```

Les colonnes `si` et `so` donnent les kilo-octets par seconde relus depuis le swap et écrits
vers lui. Vérifie enfin que rien n'a survécu au redémarrage.

```bash
systemctl status lr12-thrash --no-pager 2>&1 | head -2; [ -z "$(sudo swapon --show)" ] && echo "swap actif : aucun"
```

- `2>&1 | head -2` : garde le début du message, erreur comprise.
- `[ -z "$(sudo swapon --show)" ]` : vrai si `swapon --show` n'affiche rien ; le message ne s'écrit qu'alors.

```console
Unit lr12-thrash.service could not be found.
swap actif : aucun
```

Les unités transitoires et le swap activé à la main disparaissent au redémarrage. Le clone se
supprime entier à la fin.

## Idée reçue

« Le ping répond, donc la machine va bien et c'est SSH qui est cassé. » Le ping ne prouve que
la vie du noyau et de sa pile réseau. Une machine qui échange sans cesse, qui enchaîne les
OOM ou dont le disque est bloqué répond au ping et refuse tout le reste. C'est un symptôme de
ressources, pas une panne de `sshd`.

## Relances probables

- **Pourquoi le swap fait-il geler la machine au lieu de déclencher l'OOM ?** Le noyau
  n'appelle l'OOM killer que lorsqu'il ne parvient plus à récupérer assez de mémoire. Or une
  page anonyme qu'on peut écrire dans le swap est récupérable : tant que le swap a de la
  place, le noyau échange, très lentement, au lieu de tuer. C'est la raison d'être de
  systemd-oomd, qui agit sur la pression mesurée.
- **Comment agir sur une VM cloud sans SSH ?** Par la console série du fournisseur quand elle
  est activée, qui accepte aussi SysRq. Certains fournisseurs savent envoyer une interruption
  de diagnostic, une NMI, que le noyau peut transformer en panique et donc en sauvegarde
  kdump.
- **Et si `journalctl -b -1` ne montre rien ?** Le journal est volatile : sans
  `/var/log/journal` ni `Storage=persistent`, il vivait en mémoire et a disparu avec le
  redémarrage.

## Ce qui distingue une réponse senior

Un senior a préparé l'accès de secours avant l'incident : console série activée dans la ligne
de commande du noyau, accès à la console du fournisseur testé, journal persistant, kdump
configuré sur les machines critiques. Il sait arbitrer entre collecter et rétablir : quelques
minutes sur la console pour `SysRq m` ou un `top`, puis le redémarrage. Il cherche ensuite
pourquoi l'OOM killer n'a pas agi plus tôt, et propose des limites mémoire par service ou
systemd-oomd, qui agit sur la pression mémoire avant le gel.

## Sources

- #link https://docs.kernel.org/admin-guide/sysrq.html#how-do-i-enable-the-magic-sysrq-key — Linux Magic System Request Key Hacks : masque de `/proc/sys/kernel/sysrq` (16 sync, 32 remontage en lecture seule, 64 signaux dont l'OOM, 128 redémarrage) ; `/proc/sysrq-trigger` toujours permis à l'administrateur.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/drivers/tty/sysrq.c?h=linux-6.12.y — drivers/tty/sysrq.c du noyau 6.12 : la touche `m` relève du masque `SYSRQ_ENABLE_DUMP` et la touche `f` de `SYSRQ_ENABLE_SIGNAL`, qui valent 8 et 64 dans `include/linux/sysrq.h`, deux bits absents de 438.
- #link https://docs.kernel.org/admin-guide/sysrq.html#what-are-the-command-keys — SysRq, touches de commande : `b` redémarre immédiatement sans synchroniser ni démonter, `s` synchronise, `f` appelle l'OOM killer, `m` affiche l'état de la mémoire.
- #link https://docs.kernel.org/admin-guide/kdump/kdump.html — Documentation for Kdump : un noyau de capture démarré après une panique sauvegarde la mémoire du noyau planté.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#oom-killer — Concepts overview, OOM killer et Reclaim : l'OOM killer n'est appelé que lorsque le noyau ne peut plus récupérer assez de mémoire ; les pages anonymes qu'on peut écrire dans le swap sont récupérables.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `icmp_echo_ignore_all` : le noyau ignore toutes les requêtes ICMP ECHO, preuve que c'est lui qui y répond.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/diagnostic-interrupt.html — Amazon EC2, Send a diagnostic interrupt : une NMI envoyée à l'instance peut provoquer une panique du noyau et une capture kdump.
- #link https://man7.org/linux/man-pages/man5/journald.conf.5.html#OPTIONS — journald.conf(5), `Storage=` : journal volatile en mémoire ou persistant sous `/var/log/journal`.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8), colonnes `si` et `so` : mémoire relue depuis le swap et écrite vers lui, par seconde.
- #link https://man7.org/linux/man-pages/man8/systemd-oomd.service.8.html#DESCRIPTION — systemd-oomd(8) : tue des cgroups en fonction de la pression mémoire mesurée par PSI, avant que le noyau ne déclenche son propre OOM.
