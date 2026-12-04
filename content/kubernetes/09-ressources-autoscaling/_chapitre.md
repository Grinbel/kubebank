---
titre: Ressources et autoscaling
resume: >-
  Ce qu'un conteneur réserve, ce qu'il a le droit de consommer, ce que le noyau fait quand il
  dépasse, et comment le cluster ajuste seul le nombre de Pods, leur taille et le nombre de nœuds.
objectifs:
  - dire qui lit une request et qui applique une limit, et lire les deux dans le cgroup du conteneur ;
  - prédire ce qui arrive à un conteneur qui dépasse sa limit de CPU ou de mémoire, et le prouver par une mesure ;
  - dérouler la formule du HorizontalPodAutoscaler et régler sa descente avec `behavior` ;
  - choisir entre ajouter des Pods, grossir un Pod et ajouter des nœuds, et nommer l'outil de chaque cas ;
  - expliquer l'ordre dans lequel un nœud à court de mémoire sacrifie ses Pods.
---

Les questions de ce chapitre arrivent dès qu'un entretien quitte les définitions pour parler
de production. Un incident sur deux y ramène : un Pod redémarré avec le code 137, une
latence qui grimpe sans que le CPU paraisse saturé, un nœud qui évince des Pods, une
facture de cloud qui double. Le jury cherche quelqu'un qui relie ces symptômes à un
mécanisme et qui sait le montrer avec une commande, pas quelqu'un qui récite « request
égale minimum, limit égale maximum ».

Deux idées structurent le chapitre. La première est que Kubernetes ne fait respecter
presque rien lui-même : il traduit tes requests et tes limits en réglages de cgroups, et
c'est le noyau Linux du nœud qui ralentit un conteneur ou tue un processus. Toutes les
démonstrations lisent donc les fichiers du cgroup, `cpu.max`, `cpu.stat`, `memory.max`,
`memory.events`, sur un laboratoire qui tourne en cgroup v2. La seconde est que la request
est la monnaie commune de tout le chapitre. Le scheduler place les Pods avec elle, la
classe de QoS et l'ordre d'éviction en découlent, le HorizontalPodAutoscaler calcule ses
pourcentages par rapport à elle, et les autoscalers de nœuds dimensionnent le cluster en
additionnant les requests des Pods en attente.

Les questions vont du Pod vers le cluster. Elles commencent par un conteneur et ses
plafonds, passent aux garde-fous d'un namespace, puis aux trois autoscalers : horizontal
pour le nombre de Pods, vertical pour leur taille, et celui des nœuds. Les dernières
descendent dans le kubelet et le noyau, là où se décident le débat sur les limites de CPU,
le comportement de la mémoire et le placement sur les cœurs d'une machine NUMA.
