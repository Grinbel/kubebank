---
id: boot-cloud-init
titre: "Comment une VM cloud reçoit-elle sa configuration au premier démarrage ?"
niveau: 3
tags: [cloud-init, demarrage, cloud, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend cloud-init, la source de données d'où il tire ses métadonnées, et ses
étapes réparties dans le démarrage. Il vérifie surtout que tu sais pourquoi un script de
`user-data` ne se relance pas au redémarrage suivant, et où lire ce qui s'est passé.
Penser que cloud-init s'exécute « à chaque démarrage, une fois pour toutes » sans
connaître l'identifiant d'instance est la réponse qui inquiète.

## Réponse en 30 secondes

cloud-init est le programme qui configure une image générique au démarrage : nom d'hôte,
comptes, clés SSH, réseau, paquets, scripts. Il lit une source de données, le service de
métadonnées du fournisseur ou, pour NoCloud, un disque étiqueté `cidata`. Il agit en
étapes greffées sur systemd : local avant le réseau, network une fois le réseau monté,
puis config et final. La plupart de ses modules ne tournent qu'une fois par instance :
cloud-init compare l'identifiant d'instance à celui de son cache dans `/var/lib/cloud`,
et ne rejoue la configuration que s'il a changé. `cloud-init status --long` donne l'état,
et `/var/log/cloud-init.log` le détail.

## Comprendre

La VM de labo a été configurée par cloud-init 25.1.4. Son nom d'hôte `labo`, ses comptes
et la clé SSH du labo viennent d'un petit disque ISO attaché à la VM, vu comme
`/dev/sr0` avec l'étiquette `cidata`. `cloud-init status --long` le confirme :
`DataSourceNoCloud [seed=/dev/sr0]`, sans erreur. Chez un fournisseur, la source serait
le service de métadonnées joint par le réseau, mais le reste du mécanisme est identique.

```diagram
type: sequence
caption: Les quatre étapes de cloud-init s'intercalent dans le démarrage de systemd ; sshd attend l'étape network.
actors: [systemd, cloud-init, source cidata, sshd]
steps:
  - systemd -> cloud-init: cloud-init-local.service
  - cloud-init -> source cidata: lit meta-data, user-data
  - note cloud-init: compare instance-id au cache
  - systemd -> cloud-init: cloud-init-network.service
  - note cloud-init: nom d'hôte, comptes, clés
  - systemd => sshd: démarre après l'étape network
  - systemd -> cloud-init: cloud-config, puis cloud-final
```

Le journal de cloud-init date chaque étape en secondes depuis le démarrage. Sur le labo,
`init-local` tourne à 3,65 s, `init`, l'étape network, à 6,88 s, puis `modules:config` et
`modules:final`, et le tout finit à 7,55 s. La documentation décrit les rôles. L'étape
local, avant le réseau, trouve la source et prépare la configuration réseau. L'étape
network bloque l'essentiel du démarrage, dont SSH, pour que les comptes et les clés
existent avant la première connexion : c'est pourquoi `ssh.service` apparaît derrière
`cloud-init-network.service` dans la chaîne critique du labo. config et final ne
bloquent plus rien ; `runcmd` et les scripts utilisateur y tournent.

Sur la version du labo, un service de plus apparaît : `cloud-init-main.service`, décrit
comme « Single Process ». C'est lui qui exécute tout le travail, et les quatre services
d'étape ne font que lui signaler leur tour, ce que montrent sur la console des lignes
comme `Completed socket interaction for boot stage network`.

Le point délicat est la fréquence. Chaque module déclare la sienne : `once-per-instance`
pour la plupart, `always` pour quelques-uns, `once` pour d'autres. cloud-init enregistre
un sémaphore par module dans `/var/lib/cloud/instance/sem/` et l'identifiant d'instance
dans `/var/lib/cloud/data/instance-id`. Au démarrage suivant, s'il retrouve le même
identifiant, il saute les modules déjà passés : sur un clone redémarré, le journal porte
des lignes `config-set_hostname already ran (freq=once-per-instance)`.

Cette règle explique deux incidents courants. Modifier le `user-data` d'une instance
existante ne change rien, parce que l'identifiant n'a pas changé. À l'inverse, une image
fabriquée à partir d'une instance garde son cache, et c'est le nouvel identifiant de
l'instance créée depuis cette image qui déclenche une nouvelle configuration. Pour
rejouer volontairement le premier démarrage, `cloud-init clean` efface le cache.

## Vérifie-le toi-même

Prédis la source de données de la VM de labo.

```bash
cloud-init status --long
```

- `status --long` : état de cloud-init, avec la source de données et les erreurs.

```console
status: done
extended_status: done
boot_status_code: enabled-by-generator
last_update: Thu, 01 Jan 1970 00:00:07 +0000
detail: DataSourceNoCloud [seed=/dev/sr0]
errors: []
recoverable_errors: {}
```

La ligne `detail` nomme la source. Lis maintenant les étapes dans le journal de cloud-init.

```bash
sudo grep -E "Cloud-init v|finished at" /var/log/cloud-init.log
```

- `grep -E` : garde les lignes d'en-tête de chaque étape et la ligne de fin.

```console
2026-12-04 08:35:52,910 - log_util.py[DEBUG]: Cloud-init v. 25.1.4 running 'init-local' at Fri, 04 Dec 2026 08:35:52 +0000. Up 3.65 seconds.
2026-12-04 08:35:56,135 - log_util.py[DEBUG]: Cloud-init v. 25.1.4 running 'init' at Fri, 04 Dec 2026 08:35:56 +0000. Up 6.88 seconds.
2026-12-04 08:35:56,563 - log_util.py[DEBUG]: Cloud-init v. 25.1.4 running 'modules:config' at Fri, 04 Dec 2026 08:35:56 +0000. Up 7.30 seconds.
2026-12-04 08:35:56,704 - log_util.py[DEBUG]: Cloud-init v. 25.1.4 running 'modules:final' at Fri, 04 Dec 2026 08:35:56 +0000. Up 7.44 seconds.
2026-12-04 08:35:56,799 - log_util.py[DEBUG]: Cloud-init v. 25.1.4 finished at Fri, 04 Dec 2026 08:35:56 +0000. Datasource DataSourceNoCloud [seed=/dev/sr0].  Up 7.55 seconds
```

Regarde le disque d'amorçage.

```bash
lsblk -o NAME,FSTYPE,LABEL /dev/sr0
```

- `lsblk -o NAME,FSTYPE,LABEL` : choisit les colonnes, le nom, le type de système de
  fichiers et l'étiquette.

```console
NAME FSTYPE  LABEL
sr0  iso9660 cidata
```

Dans un clone, redémarre, puis cherche les modules sautés. Prédis s'il en manquera.

```bash
cat /var/lib/cloud/data/instance-id
sudo grep -E "Running module|already ran" /var/log/cloud-init.log | tail -40 | grep -E "set.hostname|users.groups|config-ssh |scripts.user"
```

- `/var/lib/cloud/data/instance-id` : l'identifiant d'instance mis en cache.
- `tail -40` : garde les 40 dernières lignes, celles du dernier démarrage.

```console
sb-linux-lr07-1796373574
2026-12-04 08:59:12,005 - modules.py[DEBUG]: Running module set_hostname (<module 'cloudinit.config.cc_set_hostname' from '/usr/lib/python3/dist-packages/cloudinit/config/cc_set_hostname.py'>) with frequency once-per-instance
2026-12-04 08:59:12,005 - helpers.py[DEBUG]: config-set_hostname already ran (freq=once-per-instance)
2026-12-04 08:59:12,008 - modules.py[DEBUG]: Running module users-groups (<module 'cloudinit.config.cc_users_groups' from '/usr/lib/python3/dist-packages/cloudinit/config/cc_users_groups.py'>) with frequency once-per-instance
2026-12-04 08:59:12,008 - helpers.py[DEBUG]: config-users-groups already ran (freq=once-per-instance)
2026-12-04 08:59:12,009 - helpers.py[DEBUG]: config-ssh already ran (freq=once-per-instance)
2026-12-04 08:59:12,266 - modules.py[DEBUG]: Running module scripts-user (<module 'cloudinit.config.cc_scripts_user' from '/usr/lib/python3/dist-packages/cloudinit/config/cc_scripts_user.py'>) with frequency once-per-instance
2026-12-04 08:59:12,266 - helpers.py[DEBUG]: config-scripts-user already ran (freq=once-per-instance)
```

Le module est appelé, constate que l'instance n'a pas changé et ne fait rien.

## Idée reçue

« J'ai corrigé le `user-data`, au prochain redémarrage la VM le prendra. » Les modules
`once-per-instance` ne se rejouent que pour un nouvel identifiant d'instance. Il faut
recréer l'instance, ou effacer le cache avec `cloud-init clean` avant de redémarrer.

## Relances probables

- **Comment savoir si cloud-init a échoué ?** `cloud-init status --long` liste les erreurs
  et donne un code de retour non nul ; `/var/log/cloud-init-output.log` garde la sortie
  des scripts.
- **Pourquoi `sshd` met-il du temps à répondre sur une VM neuve ?** Il attend l'étape
  network de cloud-init, elle-même suspendue au réseau ; voir [[boot-sequence]].
- **Que fait cloud-init d'un disque ajouté ?** Le module `mounts` écrit la ligne de fstab,
  avec `nofail` par défaut ; une entrée qui fixe ses propres options sans `nofail`
  bloquera le démarrage si le disque est détaché, voir [[boot-fstab-bloque]].

## Sources

- #link https://docs.cloud-init.io/en/latest/explanation/boot.html#boot-stages — cloud-init, « Boot stages » : détection, local, network, config, final ; l'étape network bloque SSH et la connexion console, config et final ne bloquent rien.
- #link https://docs.cloud-init.io/en/latest/explanation/first_boot.html#first-boot-determination — cloud-init, « First boot determination » : comparaison de l'identifiant d'instance au cache pour décider s'il s'agit d'un premier démarrage.
- #link https://docs.cloud-init.io/en/latest/reference/datasources/nocloud.html — cloud-init, source NoCloud : un système de fichiers vfat ou iso9660 étiqueté `cidata` contenant `meta-data` et `user-data`.
- #link https://docs.cloud-init.io/en/latest/reference/cli.html#status — cloud-init, commande `status` : code de retour 0, 1 ou 2 selon les erreurs ; `clean` efface `/var/lib/cloud` pour rejouer toutes les étapes au redémarrage suivant.
- #link https://docs.cloud-init.io/en/latest/reference/modules.html — cloud-init, module Mounts : ajoute ou retire des points de montage dans `/etc/fstab`, avec par défaut les options `defaults,nofail` (`mount_default_fields`).
