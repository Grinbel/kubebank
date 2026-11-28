---
titre: Scheduling
resume: >-
  Comment un Pod reçoit son nœud, comment tu orientes ce choix, et ce qui se passe quand
  aucun nœud ne convient ou qu'un nœud doit être vidé.
objectifs:
  - expliquer les deux temps de la décision du scheduler, filtrer puis noter, et lire le message d'un Pod qui reste `Pending` ;
  - choisir entre nodeSelector, node affinity, taints, pod affinity et topology spread pour une contrainte de placement donnée ;
  - dérouler une préemption, et dire ce qu'une PriorityClass change pour un Pod ;
  - vider un nœud sans coupure avec `cordon`, `drain` et un PodDisruptionBudget ;
  - situer les plugins, les profils et les `schedulingGates` dans le scheduling framework, et dire pourquoi le scheduler ne rééquilibre jamais.
---

Le scheduler prend une seule décision par Pod : sur quel nœud il tournera. Un jury y revient
souvent parce que cette décision explique la moitié des incidents de production. Un Pod
bloqué en `Pending`, une application dont tous les réplicas tombent avec le même nœud, une
maintenance qui coupe le service, un nœud GPU occupé par des Pods qui n'en ont pas
besoin : chaque fois, la réponse est dans une règle de placement mal posée ou mal lue.

Trois idées structurent le chapitre. La première est que le scheduler filtre puis note : une
contrainte dure retire des nœuds de la liste, une préférence ne fait que changer leur
classement, et confondre les deux donne soit des Pods qui ne démarrent pas, soit des règles
que le scheduler ignore sans rien dire. La deuxième est que la décision se prend une fois,
à la création du Pod, à partir des requests et des labels du moment. Le scheduler ne
déplace jamais un Pod qui tourne, donc tout ce qui change ensuite, un label, un taint, un
nœud qui revient, reste sans effet sur les Pods déjà placés. La troisième est que retirer
un Pod d'un nœud est un autre mécanisme que l'y placer : la préemption, l'éviction et le
drain ont chacun leurs règles, et le PodDisruptionBudget n'en arbitre qu'une partie.

Les questions suivent cet ordre. Elles partent du choix d'un nœud et des moyens de
l'orienter, passent par la lecture d'un Pod qui ne trouve pas de place, puis traitent les
départs forcés avec les priorités, les budgets d'interruption et le drain. Les dernières
ouvrent le scheduler lui-même, ses plugins et ses limites, jusqu'à l'allocation d'un GPU.
