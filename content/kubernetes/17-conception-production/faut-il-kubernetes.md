---
id: prod-faut-il-kubernetes
titre: "Faut-il Kubernetes ? Dans quels cas ne l'utiliserais-tu pas ?"
niveau: 3
tags: [conception, alternatives, cout-exploitation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais dire non à l'outil que tu viens défendre pendant une heure.
Il attend des critères : le nombre de services, la taille de l'équipe, le besoin de
portabilité, le coût d'exploitation. La réponse qui l'inquiète est « Kubernetes partout »,
ou son inverse, un rejet de principe sans comparaison.

## Réponse en 30 secondes

Je pars du besoin, pas de l'outil. Kubernetes vaut son coût quand on a beaucoup de
services conteneurisés, plusieurs équipes qui déploient souvent, et l'envie d'un même
modèle d'exploitation partout. Ce coût est réel : un cluster est une plateforme à
exploiter, avec une version mineure à rattraper chaque année et des composants à
assembler. Pour une ou deux applications web, une équipe de trois personnes et un seul
fournisseur de cloud, je choisirais un service de conteneurs géré, comme Cloud Run ou
ECS, ou même une machine virtuelle. Je changerais d'avis dès que le nombre de services
ou d'équipes rend le modèle commun rentable, ou quand la portabilité entre clouds devient
une exigence.

## Comprendre

Regarde ce que le laboratoire fait tourner avant la moindre application. L'espace
`kube-system` contient quinze Pods : API server, etcd, scheduler, controller-manager, DNS,
proxy réseau et plugin réseau sur chaque nœud, et le metrics-server ajouté par le
laboratoire. L'API server seul occupe 1 095 Mio de mémoire au moment de la mesure, une
valeur qui monte avec le nombre d'objets et de clients. L'API intégrée expose aussi
plus de soixante-dix types d'objets, dont chaque équipe doit connaître au moins une partie. C'est le socle : il manque encore l'entrée du
trafic, les certificats, les métriques, les journaux, la gestion des secrets et le
déploiement continu, que la documentation laisse au choix de l'utilisateur.

Ce choix est assumé par le projet. La documentation précise que Kubernetes n'est pas une
plateforme applicative complète, mais un ensemble de briques pour en construire une, où
la journalisation et la supervision sont optionnelles et interchangeables. Adopter
Kubernetes, c'est donc adopter le travail d'assemblage et d'entretien de cette plateforme.
Le projet maintient les trois dernières versions mineures, chacune pendant environ un an
de correctifs, donc chaque cluster doit être mis à jour au moins une fois par an.

Trois options se comparent sur les mêmes critères.

| Critère | Machine virtuelle et script de déploiement | Service de conteneurs géré | Kubernetes, géré ou non |
|---|---|---|---|
| Exploitation de la plateforme | le système d'exploitation | presque rien, le fournisseur s'en charge | le cluster, ses modules et ses mises à jour |
| Mise à l'échelle automatique | à construire | fournie, jusqu'à zéro instance pour Cloud Run | fournie, à configurer |
| Portabilité entre fournisseurs | bonne mais manuelle | faible, l'API est propre au fournisseur | forte, la même API partout |
| Écosystème : GitOps, operators, politiques | réduit | celui du fournisseur | très large |
| Rentable à partir de | une application | quelques services | beaucoup de services et d'équipes |

La dernière ligne est un jugement, pas une mesure : son critère est le rapport entre le
temps passé à exploiter la plateforme et le temps qu'elle fait gagner aux équipes qui
déploient. Un service géré comme Cloud Run réduit une application à zéro instance quand
elle ne reçoit pas de requêtes, et ECS se présente comme un orchestrateur entièrement géré.
Pour quelques services sur un seul cloud, ils couvrent le besoin avec bien moins
d'exploitation. Kubernetes gagne quand le modèle commun, une seule façon de déployer,
d'observer et de sécuriser, sert des dizaines de services et plusieurs équipes.

```diagram
type: blocks
caption: Ce que fournit chaque option, du plus géré au plus assemblé ; plus on va à droite, plus la plateforme est à toi.
nodes:
  - {id: app, label: ton application, at: [2, 1], style: ext}
  - {id: run, label: service géré, sub: "Cloud Run, ECS", at: [1, 2]}
  - {id: k8s, label: Kubernetes, sub: "briques à assembler", at: [2, 2], style: accent}
  - {id: vm, label: machine virtuelle, sub: "tout à construire", at: [3, 2]}
  - {id: mod, label: "modules à choisir", sub: "entrée, GitOps", at: [2, 3], style: muted}
edges:
  - app -> run: image
  - app -> k8s: manifestes
  - app -> vm: script
  - k8s -- mod
```

## Vérifie-le toi-même

Avant de déployer quoi que ce soit, compte ce qui tourne déjà et prédis quel composant
consomme le plus de mémoire.

```bash
kubectl get pods -n kube-system --no-headers | wc -l
kubectl top pods -n kube-system --sort-by=memory | head -6
kubectl api-resources --no-headers | wc -l
```

- `-n kube-system` : l'espace des composants du cluster.
- `--no-headers` : supprime la ligne d'en-tête, pour que `wc -l` ne compte que les objets.
- `-l` : `wc` compte les lignes.
- `--sort-by=memory` : trie les Pods par mémoire consommée, du plus gros au plus petit.
- `-6` : `head` garde l'en-tête et les cinq premiers Pods.

```console
15
NAME                                             CPU(cores)   MEMORY(bytes)
kube-apiserver-kubebank-control-plane            56m          227Mi
kube-controller-manager-kubebank-control-plane   22m          58Mi
etcd-kubebank-control-plane                      32m          36Mi
kube-scheduler-kubebank-control-plane            10m          22Mi
metrics-server-76558b4bb9-fdvdr                  5m           19Mi
73
```

Un laboratoire neuf compte 73 types d'objets, dont un seul, `nodes` du groupe `metrics.k8s.io`,
vient d'une extension, metrics-server. Ce nombre grandit à chaque CRD installée : Argo CD ou les
instantanés de volumes, posés par d'autres chapitres, en ajoutent. La mémoire varie d'un relevé à l'autre, avec la
charge du moment ; seul l'ordre des composants reste stable. Ces chiffres ne sont pas le coût d'un
cluster de production, où le control plane est souvent géré par le fournisseur. Ils
montrent qu'un cluster vide est déjà un système à faire tourner, avant toute application.

## Idée reçue

« Kubernetes est une plateforme complète : on y pousse son code et c'est fini. » La
documentation dit l'inverse. Kubernetes n'est pas une plateforme applicative tout compris :
il ne déploie pas le code source, ne construit pas les applications et ne fournit ni base
de données ni bus de messages intégrés. Il fournit les briques, et c'est à l'équipe de
bâtir la plateforme au-dessus.

## Relances probables

- **Un Kubernetes géré ne règle-t-il pas la question de l'exploitation ?** Il retire le
  control plane, pas le reste : les nœuds, les modules, les mises à jour de version et les
  manifestes restent à toi. Chez Amazon EKS, une version mineure n'a que quatorze mois de
  support standard. Le partage des tâches est détaillé dans [[ops-manage-contre-autogere]].
- **Et si l'équipe connaît déjà Kubernetes ?** C'est un vrai critère, qui baisse le coût
  d'entrée, mais pas le coût d'entretien du cluster.
- **Que mettrais-tu au-dessus du cluster ?** Le minimum d'une plateforme interne,
  détaillé dans [[prod-plateforme-interne]].
- **Combien de clusters ensuite ?** Voir [[prod-un-ou-plusieurs-clusters]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre l'engagement de durée au lieu de parler de mode. Le projet
publie environ trois versions mineures par an et maintient chacune environ un an ; EKS
arrête le support standard quatorze mois après la sortie d'une version sur sa plateforme.
Choisir Kubernetes engage donc au moins une mise à jour de version par cluster et par an,
avec la relecture des API dépréciées qu'elle impose, pour toute la durée de vie du
système ; [[prod-cycle-de-vie]] montre ce que cette cadence demande. Elle pose ensuite son critère de bascule comme un jugement assumé : tant qu'une
seule personne suffit à exploiter la plateforme simple, la plateforme simple gagne.

## Sources

- #link https://kubernetes.io/docs/concepts/overview/#what-kubernetes-is-not — Overview, section « What Kubernetes is not » : pas une plateforme applicative tout compris ; journalisation et supervision optionnelles ; des briques pour construire une plateforme ; pas de déploiement du code source ni de services applicatifs intégrés.
- #link https://kubernetes.io/releases/ — Releases : le projet maintient les trois dernières versions mineures, chacune avec environ un an de correctifs.
- #link https://kubernetes.io/releases/release/ — Kubernetes Release Cycle : le rythme des versions mineures, environ trois par an.
- #link https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html — Amazon EKS, Kubernetes versions : une version mineure reçoit quatorze mois de support standard après sa sortie sur EKS.
- #link https://docs.cloud.google.com/run/docs/overview/what-is-cloud-run#scale_to_zero — What is Cloud Run, section « Scale to zero » : une plateforme entièrement gérée qui exécute du code, des fonctions ou des conteneurs, et retire même la dernière instance d'un service en l'absence de requêtes.
- #link https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html — What is Amazon ECS : un service d'orchestration de conteneurs entièrement géré.
