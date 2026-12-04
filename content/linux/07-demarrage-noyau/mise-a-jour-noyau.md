---
id: boot-mise-a-jour-noyau
titre: "Comment mets-tu à jour le noyau d'une flotte, avec redémarrage, retour arrière et live patching ?"
niveau: 4
tags: [noyau, grub, mise-a-jour, production]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend une procédure, pas une commande : vider la machine de sa charge,
installer, redémarrer, vérifier le noyau réellement chargé, remettre en service, et
recommencer par petits lots. Il vérifie que tu sais revenir à l'ancien noyau sans
console graphique, et ce que le live patching apporte et n'apporte pas. Annoncer « on
lance `apt upgrade` partout avec un redémarrage automatique à 3 h » sans retour arrière
est la réponse qui inquiète.

## Réponse en 30 secondes

On met à jour par vagues. Sur chaque machine, on la retire du service, avec un drain
Kubernetes ou un retrait du répartiteur, on installe le noyau, on redémarre, on vérifie
`uname -r` et la santé des services, puis on la remet en service avant de passer à la
suivante. L'ancien noyau reste installé dans `/boot` et dans le menu GRUB : en cas de
problème, `grub-reboot` choisit l'ancienne entrée pour un seul démarrage, sans toucher au
défaut. On commence par une machine canari et on garde au moins deux noyaux. Le live
patching corrige à chaud quelques fonctions pour une faille urgente, mais il ne remplace
pas le redémarrage sur un noyau à jour.

## Comprendre

Sur un clone de la VM de labo, l'installation du noyau 7.3.4 des backports a laissé deux
noyaux dans `/boot`. `update-grub` a produit une entrée par défaut, qui démarre le plus
récent, et un sous-menu « Advanced options » avec une entrée et une entrée « recovery
mode » par noyau. Chaque entrée a un identifiant stable, comme
`gnulinux-6.12.118+deb13-cloud-amd64-advanced-1754ee4a-…`, qui sert à la désigner sans
dépendre de sa position.

```diagram
type: sequence
caption: Une machine à la fois, l'outil d'orchestration retire, met à jour, vérifie et remet en service ; grub-reboot permet un essai réversible.
actors: [orchestrateur, répartiteur, machine, GRUB]
steps:
  - orchestrateur -> répartiteur: retire la machine, drain
  - orchestrateur -> machine: installe linux-image
  - machine -> GRUB: update-grub, nouvelle entrée par défaut
  - orchestrateur -> machine: reboot
  - machine --> orchestrateur: uname -r, services sains
  - orchestrateur => répartiteur: remet en service
  - note machine: si échec, grub-reboot vers l'ancien
```

Le retour arrière repose sur GRUB. `grub-reboot` écrit dans le fichier d'environnement
de GRUB, `/boot/grub/grubenv`, une variable `next_entry`. Au démarrage suivant, le script
`grub.cfg` la lit, démarre l'entrée désignée et efface la variable : le démarrage d'après
revient au défaut. Sur le clone, après `grub-reboot` vers l'entrée de 6.12.118, la
machine a démarré sur 6.12.118, `next_entry` était vide, et un nouveau redémarrage l'a
ramenée sur 7.3.4. C'est l'outil d'un essai réversible : si le nouveau noyau ne démarre
pas, un simple redémarrage par l'hyperviseur revient au noyau connu. Pour un retour
définitif, on change `GRUB_DEFAULT` ou on désinstalle le noyau fautif.

Le drain est l'étape qui protège les utilisateurs. Sur Kubernetes, `kubectl drain` évince
les Pods en respectant leurs PodDisruptionBudgets, comme l'explique
[[sched-cordon-drain]] ; ailleurs, on retire la machine du répartiteur et on attend la
fin des connexions. La vérification après redémarrage doit porter sur `uname -r`, car un
paquet installé ne prouve rien, et sur les services, car un module tiers compilé pour
l'ancien noyau peut manquer.

Le live patching, documenté par le noyau, redirige des appels de fonctions vers une
version corrigée sans redémarrer. Il a des limites : seules les fonctions traçables par
ftrace peuvent être remplacées, la correction doit garder la cohérence des données, et un
noyau patché est marqué `K` dans son état « tainted ». C'est un pansement pour tenir
jusqu'à la prochaine fenêtre de redémarrage, souvent fourni par un service commercial de
la distribution.

## Vérifie-le toi-même

Dans le clone qui a reçu le noyau des backports et redémarré dessus, liste les entrées
de GRUB et leurs identifiants.

```bash
uname -r
grep -o -E "(menuentry|submenu) .[^$]*\\\$menuentry_id_option .[a-z0-9.+-]*" /boot/grub/grub.cfg
```

- `grep -o` : n'affiche que la partie qui correspond au motif ; `-E` : expression étendue.
- Le motif capture le titre de chaque entrée et le début de son identifiant.

```console
7.3.4+deb13-cloud-amd64
menuentry 'Debian GNU/Linux' --class debian --class gnu-linux --class gnu --class os $menuentry_id_option 'gnulinux-simple-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
submenu 'Advanced options for Debian GNU/Linux' $menuentry_id_option 'gnulinux-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
menuentry 'Debian GNU/Linux, with Linux 7.3.4+deb13-cloud-amd64' --class debian --class gnu-linux --class gnu --class os $menuentry_id_option 'gnulinux-7.3.4+deb13-cloud-amd64-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
menuentry 'Debian GNU/Linux, with Linux 7.3.4+deb13-cloud-amd64 (recovery mode)' --class debian --class gnu-linux --class gnu --class os $menuentry_id_option 'gnulinux-7.3.4+deb13-cloud-amd64-recovery-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
menuentry 'Debian GNU/Linux, with Linux 6.12.118+deb13-cloud-amd64' --class debian --class gnu-linux --class gnu --class os $menuentry_id_option 'gnulinux-6.12.118+deb13-cloud-amd64-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
menuentry 'Debian GNU/Linux, with Linux 6.12.118+deb13-cloud-amd64 (recovery mode)' --class debian --class gnu-linux --class gnu --class os $menuentry_id_option 'gnulinux-6.12.118+deb13-cloud-amd64-recovery-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
[…]
```

Demande l'ancien noyau pour le prochain démarrage seulement. Prédis le noyau du
démarrage suivant, puis de celui d'après.

```bash
sudo grub-reboot "gnulinux-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8>gnulinux-6.12.118+deb13-cloud-amd64-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8"
sudo grub-editenv list
sudo systemctl reboot
```

- `grub-reboot` : fixe l'entrée du prochain démarrage seulement ; une entrée de sous-menu
  s'écrit `sous-menu>entrée`, entre guillemets à cause du `>`.
- `grub-editenv list` : affiche les variables de `/boot/grub/grubenv`.

```console
next_entry=gnulinux-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8>gnulinux-6.12.118+deb13-cloud-amd64-advanced-1754ee4a-7ecc-4d3a-97dd-b20eea74dce8
```

Après le redémarrage :

```bash
uname -r
sudo grub-editenv list
```

```console
6.12.118+deb13-cloud-amd64
next_entry=
```

La variable a été consommée. Un nouveau `sudo systemctl reboot` suivi de `uname -r`
répond `7.3.4+deb13-cloud-amd64` : le défaut n'a pas changé.

## Idée reçue

« Le live patching dispense de redémarrer. » Il ne remplace que des fonctions précises,
pour des failles choisies, et le noyau en mémoire s'éloigne peu à peu du noyau installé.
La flotte doit toujours finir par redémarrer sur un noyau à jour ; le live patching ne
fait que gagner du temps.

## Relances probables

- **Combien de noyaux garder ?** Au moins le courant et le précédent, qui sert de retour
  arrière ; `/boot` étant parfois une petite partition, on retire les plus anciens avec
  le gestionnaire de paquets.
- **Comment savoir quelles machines doivent redémarrer ?** En comparant `uname -r` au
  dernier noyau installé, ou par `/run/reboot-required` ; voir [[boot-noyau-courant]].
- **Que faire si le nouveau noyau ne démarre pas du tout ?** Redémarrer par l'hyperviseur
  si `grub-reboot` a été utilisé, sinon choisir l'ancienne entrée par la console série ;
  voir [[boot-secours]].

## Ce qui distingue une réponse senior

Un senior parle de taille de vague et de critère d'arrêt : une machine canari, puis 5 %,
puis le reste, avec une métrique de santé qui interrompt le déploiement. Il prévoit les
modules tiers compilés par DKMS, qui doivent être recompilés et signés pour le nouveau
noyau, et les machines Secure Boot, où seul un noyau signé par une clé connue démarre. Il sait que `grub-reboot` rend l'essai réversible sans console et
l'utilise pour la première machine d'une nouvelle version majeure.

## Sources

- #link https://manpages.debian.org/trixie/grub2-common/grub-reboot.8.en.html — grub-reboot(8) : entrée de démarrage pour le prochain démarrage seulement, désignée par numéro, titre ou identifiant, avec `>` entre sous-menu et entrée.
- #link https://docs.kernel.org/livepatch/livepatch.html — Livepatch : redirection d'appels de fonctions sans redémarrage, modèle de cohérence, et limites, dont les seules fonctions traçables.
- #link https://docs.kernel.org/admin-guide/tainted-kernels.html#table-for-decoding-tainted-state — Tainted kernels : bit 15, `K`, noyau patché à chaud.
- #link https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/ — Safely Drain a Node : `kubectl drain` évince les Pods en respectant les PodDisruptionBudgets.
