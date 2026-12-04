---
id: res-ca-karpenter
titre: "Comment un cluster ajoute-t-il des nœuds tout seul, et qu'est-ce qui distingue Cluster Autoscaler de Karpenter ?"
niveau: 3
tags: [autoscaling, noeuds, cluster-autoscaler, karpenter]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie d'abord le déclencheur : un autoscaler de nœuds réagit à des Pods que le
scheduler ne peut pas placer, pas à une courbe de CPU. Il attend ensuite une comparaison
de conception entre les deux outils, pas un avis de mode. La réponse qui inquiète est
« il ajoute des machines quand le cluster est chargé ».

## Réponse en 30 secondes

Un autoscaler de nœuds surveille les Pods en attente que le scheduler a marqués non
plaçables. Il simule quel nœud les accueillerait, demande la machine au fournisseur de
cloud, et le scheduler place les Pods quand elle rejoint le cluster. Dans l'autre sens, il
retire les nœuds dont les Pods tiennent ailleurs. Tout se calcule sur les requests, jamais
sur la consommation réelle. Cluster Autoscaler agrandit ou réduit des groupes de nœuds
préconfigurés, tous identiques dans un groupe. Karpenter n'a pas de groupes : il choisit
pour chaque lot de Pods le type de machine qui convient, dans les contraintes d'un
NodePool, et gère aussi le cycle de vie des nœuds, leur expiration et leur remplacement
par moins cher.

## Comprendre

Prends un Deployment que le HPA vient de faire passer de 4 à 12 Pods, sur un cluster dont
les nœuds sont pleins. Huit Pods restent en `Pending`. Le scheduler leur pose la condition
`PodScheduled` à faux avec la raison `Unschedulable`, et le message parle de CPU ou de
mémoire insuffisants. C'est ce signal, et lui seul, que l'autoscaler de nœuds attend.

```diagram
type: sequence
caption: L'autoscaler de nœuds ne mesure pas la charge. Il réagit aux Pods que le scheduler déclare non plaçables, puis laisse le scheduler les placer.
actors: [Pods, kube-scheduler, autoscaler, cloud]
steps:
  - kube-scheduler -> Pods: PodScheduled=False, Unschedulable
  - autoscaler -> Pods: repère les Pods non plaçables
  - autoscaler -> autoscaler: simule le nœud qui les accueillerait
  - autoscaler => cloud: crée la machine
  - cloud --> autoscaler: le nœud rejoint le cluster
  - kube-scheduler -> Pods: place les Pods sur le nouveau nœud
```

L'autoscaler raisonne comme le scheduler : il additionne des requests. Un Pod qui demande
`100m` et en consomme `900m` ne déclenche rien, et un Pod qui demande 4 cœurs sans s'en
servir fait acheter une machine. La documentation de Kubernetes le dit pour la création
comme pour la suppression de nœuds : seules les requests comptent. La qualité de
l'autoscaling des nœuds dépend donc de celle des requests.

Les deux outils parrainés par le groupe SIG Autoscaling partagent ce principe et diffèrent
par leur modèle.

| | Cluster Autoscaler | Karpenter |
|---|---|---|
| Ce qu'il pilote | des groupes de nœuds préconfigurés, homogènes | des machines individuelles |
| Choix de la machine | le groupe fixe le type ; un expander choisit le groupe | calculé d'après les Pods en attente, dans les contraintes d'un NodePool |
| Réduction | retire un nœud peu réservé dont les Pods tiennent ailleurs | consolide : supprime, ou remplace par une machine moins chère |
| Cycle de vie des nœuds | hors de son périmètre | expiration, dérive, réparation |
| Fournisseurs | nombreux, dans le dépôt `kubernetes/autoscaler`, qui importe le cœur logique de `kubernetes-sigs/cluster-autoscaler` | une bibliothèque que chaque fournisseur intègre, dont AWS et Azure |

Cluster Autoscaler vérifie toutes les dix secondes s'il existe des Pods non plaçables.
Il construit un nœud modèle pour chaque groupe et regarde si les Pods y tiendraient.
Quand plusieurs groupes conviennent, une stratégie appelée expander choisit ; celle par
défaut, `least-waste`, retient le groupe qui laissera le moins de CPU inutilisé. Dans
l'autre sens, un nœud devient candidat au retrait quand la somme des requests de ses Pods
passe sous 50 % de son allocatable et que tous ses Pods peuvent être replacés ailleurs.
S'il le reste dix minutes, il est vidé puis supprimé, un nœud non vide à la fois.

Karpenter part des Pods plutôt que des groupes. Tu décris un NodePool, c'est-à-dire
des contraintes : familles de machines, zones, architectures, plafond total de CPU. Il
regroupe les Pods en attente, cherche le plus petit type de machine qui contient le lot,
et crée un objet NodeClaim, qui correspond à une machine chez le fournisseur. Son second
métier est la perturbation volontaire des nœuds. La consolidation supprime un nœud dont les Pods
tiennent ailleurs, ou le remplace par un moins cher. L'expiration recycle un nœud après
une durée de vie, 720 heures par défaut. La dérive remplace un nœud qui ne correspond
plus à sa description.

Aucun des deux n'est instantané. Entre le pic de charge et le premier Pod servi sur un
nouveau nœud s'additionnent la réaction du HPA, celle de l'autoscaler et surtout le
démarrage de la machine, que la FAQ de Cluster Autoscaler chiffre à plusieurs minutes.

## Idée reçue

« L'autoscaler de nœuds ajoute une machine quand le CPU moyen du cluster dépasse un
seuil. » C'est le fonctionnement des groupes d'instances des fournisseurs de cloud, pas
celui des autoscalers de Kubernetes. La FAQ de Cluster Autoscaler déconseille d'ailleurs
de les combiner avec lui : un autoscaler fondé sur une métrique peut ajouter un nœud qui
ne recevra aucun Pod, ou retirer un nœud qui porte un Pod critique. Un cluster peut
afficher 20 % de CPU utilisé et manquer de place, parce que ses requests le remplissent.

## Relances probables

- **Un nœud presque vide n'est jamais retiré, pourquoi ?** Un de ses Pods bloque
  l'opération : un PodDisruptionBudget trop strict, voir [[sched-pdb]], un Pod sans
  contrôleur, un Pod avec stockage local, l'annotation `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`,
  ou une contrainte de placement qu'aucun autre nœud ne satisfait.
- **Comment absorber un pic sans attendre le démarrage d'une machine ?** En
  surprovisionnant : un Deployment de Pods `pause` de très basse priorité réserve de la
  place. Les vrais Pods les préemptent aussitôt, et ce sont les Pods `pause`, devenus non
  plaçables, qui déclenchent l'ajout d'un nœud. La préemption est détaillée dans
  [[sched-priorite-preemption]].
- **Que se passe-t-il si les requests sont fausses ?** Trop basses, le nouveau nœud ne
  suffit pas à faire tourner les Pods. Trop hautes, elles empêchent de retirer des nœuds.
  Le VPA de [[res-vpa]] sert à les corriger, et le HPA de [[res-hpa]] à transformer la
  charge réelle en Pods, donc en requests.
- **Lequel choisir ?** Cluster Autoscaler quand le fournisseur n'a pas d'intégration
  Karpenter ou que des groupes homogènes suffisent. Karpenter quand la diversité des
  types de machines et le coût comptent, et qu'on accepte qu'il remplace des nœuds de sa
  propre initiative.

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/ — Node Autoscaling : l'ajout de nœuds pour les Pods non plaçables, la consolidation, et le fait que seules les requests des Pods sont prises en compte.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/#autoscalers — même page, section « Autoscalers » : Cluster Autoscaler et Karpenter sont les deux autoscalers parrainés par SIG Autoscaling, avec la liste de leurs différences.
- #link https://github.com/kubernetes-sigs/cluster-autoscaler/blob/main/pkg/FAQ.md — Cluster Autoscaler, FAQ : la boucle de dix secondes, le seuil de 50 % et le délai de dix minutes avant retrait, l'expander `least-waste` par défaut, les Pods qui bloquent le retrait d'un nœud, le surprovisionnement et l'incompatibilité avec les autoscalers fondés sur le CPU.
- #link https://github.com/kubernetes-sigs/cluster-autoscaler — Cluster Autoscaler, README du dépôt `kubernetes-sigs/cluster-autoscaler` : il héberge le cœur logique, indépendant des fournisseurs, tandis que les intégrations des fournisseurs restent dans `kubernetes/autoscaler`, qui l'importe.
- #link https://karpenter.sh/docs/concepts/ — Karpenter, « Concepts » : Karpenter réagit aux Pods marqués non plaçables, sans groupes de nœuds, et se compare à Cluster Autoscaler.
- #link https://karpenter.sh/docs/concepts/nodepools/ — Karpenter, « NodePools » : les contraintes d'un NodePool, ses limites de ressources et sa référence à une NodeClass du fournisseur.
- #link https://karpenter.sh/docs/faq/#how-does-karpenter-dynamically-select-instance-types — Karpenter, FAQ, « How does Karpenter dynamically select instance types? » : les Pods en attente sont regroupés puis rangés sur le plus petit type de machine qui les contient.
- #link https://karpenter.sh/docs/concepts/nodeclaims/ — Karpenter, « NodeClaims » : un NodeClaim correspond à une machine du fournisseur et à un nœud Kubernetes.
- #link https://karpenter.sh/docs/concepts/disruption/#consolidation — Karpenter, « Disruption », section « Consolidation » : suppression ou remplacement d'un nœud pour réduire le coût, et les valeurs par défaut de `consolidationPolicy` et `consolidateAfter`.
- #link https://karpenter.sh/docs/concepts/disruption/#expiration — même page, section « Expiration » : la durée de vie par défaut de 720 heures.
