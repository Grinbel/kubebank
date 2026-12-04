---
id: boot-ligne-commande
titre: "Que contient la ligne de commande du noyau, et comment la changer durablement ?"
niveau: 2
tags: [noyau, grub, cmdline, demarrage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire `/proc/cmdline` et expliquer ses paramètres principaux,
`root=`, `ro` et `console=`. Il attend surtout la bonne méthode pour une modification
durable sur Debian : `/etc/default/grub`, puis `update-grub`, puis un redémarrage.
Modifier `/boot/grub/grub.cfg` à la main, qui sera écrasé à la prochaine mise à jour du
noyau, est la réponse qui inquiète.

## Réponse en 30 secondes

La ligne de commande du noyau est la liste de paramètres que le chargeur transmet au
noyau au démarrage ; on la relit dans `/proc/cmdline`. Elle désigne la racine avec
`root=`, demande de la monter d'abord en lecture seule avec `ro`, choisit les consoles
avec `console=` et règle des comportements comme `panic=` ou `quiet`. systemd lit aussi
cette ligne et y prend ses propres options, comme `systemd.unit=`. Pour un changement
durable sur Debian, on édite `GRUB_CMDLINE_LINUX_DEFAULT` ou `GRUB_CMDLINE_LINUX` dans
`/etc/default/grub`, on lance `update-grub`, qui régénère `grub.cfg`, puis on redémarre.
Pour un seul démarrage, on édite l'entrée au menu GRUB avec la touche `e`.

## Comprendre

Sur la VM de labo, `/proc/cmdline` contient six paramètres après le chemin du noyau.
`root=PARTUUID=1593293c-…` désigne la partition racine par l'identifiant que lui donne
la table GPT, stable même si le disque change de nom. `ro` demande à l'initramfs de la
monter en lecture seule, pour qu'un contrôle du système de fichiers reste possible
avant que systemd la remonte en écriture. Les deux `console=` envoient les messages à
l'écran virtuel et au port série, que lit l'hyperviseur : c'est ce qui rend la console
série d'une VM cloud utile en cas de panne.

```diagram
type: blocks
caption: On édite /etc/default/grub, update-grub en tire grub.cfg, et le noyau ne voit la nouvelle ligne qu'au démarrage suivant.
nodes:
  - {id: def, label: /etc/default/grub, sub: "GRUB_CMDLINE_LINUX_DEFAULT", at: [1, 1], style: accent}
  - {id: dropin, label: /etc/default/grub.d/, sub: "lu après, gagne", at: [1, 2]}
  - {id: mk, label: update-grub, sub: "grub-mkconfig", at: [2, 1]}
  - {id: cfg, label: /boot/grub/grub.cfg, sub: "ligne linux", at: [3, 1], style: store}
  - {id: proc, label: /proc/cmdline, sub: "après redémarrage", at: [3, 2]}
edges:
  - def -> mk
  - dropin -> mk
  - mk -> cfg: régénère
  - cfg -> proc: GRUB au boot
```

Sur Debian, `grub.cfg` est un fichier généré, et sa première ligne demande de ne pas
l'éditer. Le script `update-grub` lance `grub-mkconfig`, qui lit `/etc/default/grub`, puis
chaque fichier de `/etc/default/grub.d/`, et produit une entrée par noyau trouvé dans
`/boot`. Deux variables portent les paramètres. `GRUB_CMDLINE_LINUX` va sur toutes les
entrées, y compris celles du mode « recovery ». `GRUB_CMDLINE_LINUX_DEFAULT` ne va que sur
les entrées normales : sur le labo, `panic=10` ajouté là est apparu deux fois dans
`grub.cfg`, sur les deux entrées normales, et pas sur l'entrée « recovery mode ».

L'image cloud Debian réserve un piège. Le fichier `/etc/default/grub.d/15_timeout.cfg`
fixe `GRUB_TIMEOUT=0`, et il est lu après `/etc/default/grub` : modifier `GRUB_TIMEOUT`
dans le fichier principal ne fait donc pas apparaître le menu. Il faut ajouter un fichier
plus loin dans l'ordre, par exemple `99-local.cfg`. C'est ce qu'a dû faire le clone du
labo pour éditer une entrée depuis la console série.

Le noyau lit la ligne mot par mot. Ce qu'il reconnaît, il l'applique : `panic=10` règle le
sysctl `kernel.panic`, ce que montre la vérification. Un paramètre avec un point, comme
`usbcore.blinkenlights=1`, va au module nommé avant le point. Un paramètre inconnu sans
point est transmis au premier processus. systemd, de son côté, relit `/proc/cmdline` et y
cherche ses propres options, comme `systemd.unit=` ou `emergency`.

## Vérifie-le toi-même

Dans un clone, lis la ligne actuelle et la valeur de `kernel.panic`.

```bash
cat /proc/cmdline
sudo sysctl kernel.panic
```

- `/proc/cmdline` : la ligne transmise par le chargeur au démarrage en cours.
- `sysctl kernel.panic` : lit le délai avant redémarrage après une panique, en secondes.

```console
BOOT_IMAGE=/boot/vmlinuz-6.12.118+deb13-cloud-amd64 root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0
kernel.panic = 0
```

Ajoute `panic=10` aux entrées normales et régénère la configuration.

```bash
sudo sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=""/GRUB_CMDLINE_LINUX_DEFAULT="panic=10"/' /etc/default/grub
sudo update-grub
grep -c "panic=10" /boot/grub/grub.cfg
```

- `sed -i` : modifie le fichier sur place ; l'expression remplace la valeur vide.
- `update-grub` : régénère `/boot/grub/grub.cfg` avec `grub-mkconfig`.
- `grep -c` : compte les lignes qui contiennent le motif.

```console
Generating grub configuration file ...
Found linux image: /boot/vmlinuz-6.12.118+deb13-cloud-amd64
Found initrd image: /boot/initrd.img-6.12.118+deb13-cloud-amd64
Adding boot menu entry for UEFI Firmware Settings ...
done
2
```

Prédis la valeur de `kernel.panic` avant et après le redémarrage. Avant, elle reste à 0,
car rien n'a touché le noyau en cours. Redémarre et relis.

```bash
sudo systemctl reboot
```

- `systemctl reboot` : redémarre la machine proprement.

Une fois reconnecté, les deux mêmes commandes, `cat /proc/cmdline` et
`sudo sysctl kernel.panic`, répondent :

```console
BOOT_IMAGE=/boot/vmlinuz-6.12.118+deb13-cloud-amd64 root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0 panic=10
kernel.panic = 10
```

Le paramètre est en fin de ligne, et le noyau en a tiré la valeur du sysctl.

## Idée reçue

« Je corrige directement `/boot/grub/grub.cfg`, c'est plus rapide. » La prochaine
installation de noyau relance `update-grub` par le script
`/etc/kernel/postinst.d/zz-update-grub`, qui réécrit le fichier entier depuis
`/etc/default/grub`. La modification disparaît sans bruit, souvent des mois plus tard.

## Relances probables

- **Comment tester un paramètre sans risque ?** Au menu GRUB, `e` édite l'entrée pour ce
  seul démarrage et `Ctrl-x` démarre ; c'est la méthode du mode secours, voir
  [[boot-secours]].
- **Où lire les paramètres d'un module chargé ?** Dans `/sys/module/<nom>/parameters/`, et
  `modprobe` relit aussi `/proc/cmdline` au chargement ; voir [[boot-modules]].
- **Sur une VM cloud sans menu, comment faire ?** Par la console série du fournisseur, ou
  en démarrant un disque de secours sur une autre instance pour corriger le fichier.

## Sources

- #link https://docs.kernel.org/admin-guide/kernel-parameters.html#the-kernel-s-command-line-parameters — The kernel's command-line parameters : paramètre inconnu sans point transmis à init, paramètres de module préfixés par leur nom, `panic=`, `init=`, et lecture de `/proc/cmdline` par modprobe.
- #link https://manpages.debian.org/trixie/grub2-common/update-grub.8.en.html — update-grub(8) : un raccourci pour `grub-mkconfig -o /boot/grub/grub.cfg`.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#panic — Documentation for /proc/sys/kernel/, `panic` : nombre de secondes avant redémarrage après une panique, 0 pour attendre indéfiniment.
- #link https://man7.org/linux/man-pages/man7/bootparam.7.html — bootparam(7) : les arguments spéciaux `root=` et `ro` que le noyau traite en premier.
- #link https://www.freedesktop.org/software/systemd/man/257/kernel-command-line.html#systemd.unit= — kernel-command-line(7), `systemd.unit=` : les options de la ligne de commande du noyau que systemd lit lui-même.
