---
id: perf-steal
titre: "Qu'est-ce que le temps volé, st, et que fais-tu quand il monte sur une VM cloud ?"
niveau: 2
tags: [steal, virtualisation, cloud, cpu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une VM ne possède pas ses CPU et que le noyau invité peut
mesurer le temps qu'on ne lui a pas donné. Il attend que tu relies un `st` élevé à
l'hôte, voisin bruyant ou instance à crédits épuisés, et que tu ne cherches pas la cause
dans ta propre VM. Optimiser le code ou ajouter des threads face à un `st` de 30 %
inquiète.

## Réponse en 30 secondes

Le temps volé, `st` dans top et vmstat, `%steal` dans mpstat, est le temps pendant lequel
un CPU virtuel avait du travail mais n'a pas tourné, parce que l'hyperviseur donnait le
CPU physique à autre chose. Le noyau invité le connaît parce que l'hyperviseur le lui
écrit, sous KVM dans une zone de mémoire partagée. Sur un hôte calme, il reste sous le
pour cent ; s'il monte et suit les lenteurs, ma VM attend l'hôte.
Les causes typiques sont un voisin bruyant sur le même hôte ou une instance à
performances extensibles qui a épuisé ses crédits CPU. Je le mesure, je vérifie les
crédits dans la console du fournisseur, puis je change de type d'instance ou je la
redémarre ailleurs.

## Comprendre

Dans un clone du labo à deux vCPU, deux calculateurs occupent tout le processeur. `mpstat`
montre 99,75 % de temps utilisateur et 0,25 % de `%steal` en moyenne sur dix secondes.
Les compteurs bruts de `/proc/stat` le confirment : le huitième nombre de la ligne `cpu`,
`steal`, passe de 123 à 128 tops d'horloge, des centièmes de seconde ici, pendant que le
temps utilisateur avance de près de 2 400. L'hôte du labo est peu chargé, il prend peu.

```diagram
type: blocks
caption: Quand le CPU physique sert la VM voisine, le vCPU de labo attend ; KVM additionne ce temps et l'écrit dans la mémoire de l'invité, qui l'expose en st.
nodes:
  - {id: vcpu, label: vCPU de labo, sub: "a du travail, ne tourne pas", at: [1, 1], style: accent}
  - {id: voisin, label: vCPU d'une autre VM, sub: "tourne", at: [1, 2], style: ext}
  - {id: pcpu, label: CPU physique, sub: "un seul à la fois", at: [2, 2]}
  - {id: kvm, label: hyperviseur KVM, sub: "compte le temps perdu", at: [2, 1]}
  - {id: st, label: "kvm_steal_time", sub: "mémoire de l'invité", at: [3, 1]}
  - {id: proc, label: "/proc/stat", sub: "champ steal, top st", at: [4, 1]}
edges:
  - voisin -> pcpu
  - vcpu --> pcpu: en attente
  - kvm -> st: écrit en ns
  - st -> proc: lu par le noyau invité
```

Le mécanisme explique ce que `st` ne peut pas voir. KVM ne compte que le temps où le vCPU
voulait tourner : un vCPU au repos n'accumule pas de temps volé, même si l'hôte est
plein. Une VM peu active peut donc afficher 0 % sur un hôte saturé, puis découvrir le
problème dès qu'elle charge. Pendant le temps volé, l'horloge murale avance quand même :
chaque requête dure plus longtemps sans qu'aucun profil de ton code ne l'explique.

Deux situations dominent en production. La première est le voisin bruyant : d'autres VM
du même hôte physique se disputent les mêmes cœurs, et ta latence monte par vagues. La
seconde est l'instance à performances extensibles, comme la famille T d'AWS. Elle reçoit
une performance de base, gagne des crédits CPU sous ce niveau et les dépense au-delà ; en
mode standard, quand ils sont épuisés, son utilisation est ramenée progressivement au
niveau de base. Le symptôme est un service rapide le matin et lent l'après-midi, avec la
même charge.

La réponse suit la mesure. Relève `st` avec `mpstat -P ALL 1` ou `sar -u`, sur la durée,
et compare-le au moment des lenteurs. Côté fournisseur, regarde le solde de crédits, la
métrique CloudWatch `CPUCreditBalance` chez AWS. Ensuite, change de famille d'instance
pour une famille à CPU dédiés, ou arrête puis redémarre la VM : chez AWS, un arrêt suivi
d'un démarrage la migre dans la plupart des cas sur un autre hôte physique. Ajouter des threads n'aide pas : ils attendent tous le même CPU physique.

## Vérifie-le toi-même

Charge les deux vCPU d'un clone et mesure le temps volé. Prédis : sera-t-il nul, faible
ou élevé ?

```bash
head -1 /proc/stat
sudo systemd-run --unit lr09-cpu2 stress-ng --cpu 2 --timeout 20s
```

- `head -1` : la première ligne, le cumul de tous les CPU, en tops d'horloge.
- `systemd-run --unit lr09-cpu2` : lance la charge dans une unité transitoire nommée.
- `--cpu 2` : deux calculateurs ; `--timeout 20s` : arrêt après 20 secondes.

```console
cpu  34560 0 1345 91508 19794 0 10 123 0 0
Running as unit: lr09-cpu2.service; invocation ID: 904eb528286846a397b8e821b89728dd
```

```bash
mpstat 5 2; head -1 /proc/stat; getconf CLK_TCK
```

- `mpstat 5 2` : deux mesures de cinq secondes, puis la moyenne.
- `getconf CLK_TCK` : le nombre de tops d'horloge par seconde utilisé par `/proc/stat`.

```console
Linux 6.12.118+deb13-cloud-amd64 (labo) 	12/04/26 	_x86_64_	(2 CPU)

08:51:38     CPU    %usr   %nice    %sys %iowait    %irq   %soft  %steal  %guest  %gnice   %idle
08:51:43     all   99.90    0.00    0.00    0.00    0.00    0.00    0.10    0.00    0.00    0.00
08:51:48     all   99.60    0.00    0.00    0.00    0.00    0.00    0.40    0.00    0.00    0.00
Average:     all   99.75    0.00    0.00    0.00    0.00    0.00    0.25    0.00    0.00    0.00
cpu  36952 0 1348 91515 19794 0 10 128 0 0
100
```

Les champs de la ligne `cpu` sont, dans l'ordre, `user`, `nice`, `system`, `idle`,
`iowait`, `irq`, `softirq`, `steal`, `guest`, `guest_nice`. Le temps volé a avancé de
5 centièmes de seconde pendant que la VM calculait près de 24 secondes de CPU.

## Idée reçue

« Le temps volé, c'est mon processus qui se fait voler du CPU par un autre processus de
la VM. » La concurrence entre processus d'une même machine se voit dans la file
d'exécution, colonne `r` de vmstat, et dans les changements de contexte involontaires,
détaillés dans [[perf-pidstat]]. Le temps volé vient de l'extérieur de la VM : c'est
l'hyperviseur qui ne l'a pas fait tourner. Aucun réglage dans l'invité ne le réduit.

## Relances probables

- **Pourquoi `st` reste-t-il à zéro sur un serveur physique ?** Personne n'écrit le
  compteur : sans hyperviseur, aucune zone de temps volé n'est fournie au noyau, donc le
  champ `steal` de `/proc/stat` n'avance pas.
- **Une VM au repos sur un hôte saturé affiche-t-elle du temps volé ?** Non, KVM ne compte
  pas le temps où le vCPU est au repos. Le temps volé n'apparaît que quand la VM veut
  tourner.
- **Et dans un conteneur ?** Un conteneur partage le noyau de sa VM : il voit le `st` de
  la VM entière. Le bridage par le cgroup du conteneur est une autre attente, décrite
  dans [[res-limites-cpu]].

## Sources

- #link https://man7.org/linux/man-pages/man5/proc_stat.5.html#DESCRIPTION — proc_stat(5) : ordre des champs de la ligne cpu, en unités USER_HZ ; steal est le temps passé dans d'autres systèmes en environnement virtualisé.
- #link https://docs.kernel.org/virt/kvm/x86/msr.html#custom-msr-list — KVM-specific MSRs, MSR_KVM_STEAL_TIME : l'hyperviseur remplit la structure kvm_steal_time avec le temps, en nanosecondes, où le vCPU n'a pas tourné ; le temps de repos du vCPU n'est pas compté.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-performance-instances-standard-mode.html — instances à performances extensibles, mode standard : au-delà de la base, l'instance dépense des crédits ; à crédits épuisés, l'utilisation est ramenée progressivement à la base.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/how-ec2-instance-stop-start-works.html — arrêt et démarrage d'une instance EC2 : dans la plupart des cas, l'instance est migrée sur un nouvel hôte sous-jacent.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-performance-instances-monitoring-cpu-credits.html — surveillance des crédits CPU : la métrique CloudWatch CPUCreditBalance.
