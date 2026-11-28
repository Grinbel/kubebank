---
id: ops-manage-contre-autogere
titre: "Cluster managé ou cluster autogéré : qu'est-ce que tu délègues, et qu'est-ce qui reste à ta charge ?"
niveau: 3
tags: [cluster-manage, control-plane, exploitation]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais la frontière de responsabilité d'une offre managée, et
si tu sais ce qu'elle coûte en liberté. La réponse qui l'inquiète est « avec un cluster
managé, on n'a plus rien à opérer » : elle annonce un incident le jour d'une mise à jour
imposée.

## Réponse en 30 secondes

Sur un cluster managé, le fournisseur exploite le control plane : l'API server, etcd, le
scheduler et les contrôleurs, leur haute disponibilité, leurs correctifs et leurs mises à
jour. Tu ne gères plus ni quorum, ni certificats du control plane, ni sauvegarde d'etcd.
En échange tu perds la main sur ses réglages et sur son calendrier : les options de l'API
server sont celles que le fournisseur expose, et une version trop ancienne finit par être
mise à jour d'office. Tout ce qui tourne dans le cluster reste à toi : les nœuds selon le
mode choisi, les droits, le réseau, la compatibilité de tes manifestes avec la version
suivante, la sauvegarde de tes applications. Un cluster autogéré te rend ces libertés,
avec l'astreinte qui va avec.

## Comprendre

Dans le laboratoire, le control plane t'appartient. Tu peux ouvrir un shell dans
`kubebank-control-plane`, lire les manifestes de `/etc/kubernetes/manifests`, interroger
etcd et renouveler un certificat. Sur une offre managée comme EKS, GKE ou AKS, ces mêmes
composants tournent sur des machines que le fournisseur exploite, et non sur des nœuds
où tu ouvres un shell. Presque tous les gestes de ce chapitre changent alors de mains.

| Geste | Cluster autogéré | Cluster managé |
|---|---|---|
| Installer le control plane et le rendre hautement disponible | toi : trois nœuds, un load balancer, kubeadm | le fournisseur |
| Exploiter etcd : quorum, disque, sauvegarde, défragmentation | toi | le fournisseur |
| Mettre à jour le control plane | toi, composant par composant | le fournisseur, à ta demande ou selon son calendrier |
| Choisir les options de l'API server | libre | limité à ce que l'offre expose |
| Rester sur une version | tant que tu l'assumes | durée de support fixée par l'offre |
| Exploiter les nœuds | toi | toi, ou le fournisseur selon le mode |
| Droits, réseau, quotas, workloads, leur sauvegarde | toi | toi |

Les trois premières lignes sont ce que tu achètes. Amazon EKS annonce par exemple au
moins deux API servers et trois membres etcd répartis sur trois zones de disponibilité,
remplacés automatiquement quand l'un d'eux défaille. Monter et tenir cela toi-même
demande les compétences décrites dans [[ops-ha-control-plane]] et une équipe d'astreinte
capable de restaurer etcd de nuit.

Les deux lignes suivantes sont ce que tu cèdes. Tu n'écris plus les options de l'API
server : la documentation d'AKS précise par exemple que la liste des plugins d'admission
ne se modifie pas. Tu ne choisis plus non plus librement ta version. Sur EKS, une version
mineure reçoit quatorze mois de support standard, puis douze mois de support étendu
facturé en plus. Au terme de cette période, le cluster est mis à jour automatiquement.
GKE met à jour le control plane de lui-même, sauf si tu prends les devants.

La ligne des nœuds dépend du mode. En mode Standard de GKE, le fournisseur gère le control
plane et tu gères les nœuds. En mode Autopilot, il gère aussi les nœuds. EKS propose la
même gradation, des nœuds entièrement à ta main jusqu'au mode Auto.

La dernière ligne ne change jamais. Le fournisseur met à jour l'API server, mais c'est
ton manifeste qui échoue si l'API qu'il utilise a été retirée de la nouvelle version.
C'est ton `PodDisruptionBudget` qui décide si le remplacement d'un nœud coupe ton service.
C'est toi qui restaures un namespace supprimé par erreur : les pages d'architecture des
trois fournisseurs décrivent ce qu'ils exploitent, le control plane, pas le contenu que
tu y mets.

Le choix se ramène à une question de compétence et de contrainte. Un cluster autogéré se
justifie quand une contrainte l'impose : des machines dans tes propres salles, un réseau
sans accès à un fournisseur, ou un réglage du control plane qu'aucune offre n'expose. Sans
contrainte de ce genre, exploiter soi-même un control plane revient à payer une équipe
pour refaire ce qu'une offre fait déjà.

## Idée reçue

« Sur un cluster managé, la mise à jour ne me concerne plus. » Le fournisseur exécute la
mise à jour du control plane, mais il ne corrige pas tes manifestes, tes charts ni tes
opérateurs. Une version en fin de support est mise à jour même si tu n'es pas prêt. Le
travail de préparation, qui consiste à repérer les API dépréciées et à tester sur un
cluster de la version cible, reste entièrement le tien.

## Relances probables

- **Que regardes-tu avant d'accepter une mise à jour automatique ?** Les API dépréciées
  encore appelées, les versions des opérateurs et des contrôleurs installés, et les
  `PodDisruptionBudget` qui encadrent le remplacement des nœuds. La méthode est dans
  [[ops-mise-a-jour-sans-interruption]].
- **Le fournisseur sauvegarde-t-il mes applications ?** Les pages citées ici lui confient
  le control plane, pas tes objets ni tes volumes. La sauvegarde de tes ressources et de
  tes volumes reste à organiser, comme l'explique [[ops-reprise-apres-sinistre]].
- **Une offre managée utilise-t-elle forcément etcd ?** Non. GKE sert toujours l'API
  d'etcd à l'API server, mais stocke l'état de certains clusters dans Spanner, sa base de
  données distribuée. C'est un détail que tu ne vois pas, et c'est bien l'idée.
- **Qu'est-ce qui reste identique entre les deux ?** L'API. Les objets, `kubectl`, RBAC
  et les contrôleurs se comportent de la même façon, parce que le modèle décrit dans
  [[arch-composants]] ne dépend pas de qui exploite les machines.

## Sources

- #link https://kubernetes.io/docs/setup/production-environment/ — Production environment : les options de délégation, dont le control plane managé où le fournisseur gère la disponibilité, les correctifs et les mises à jour.
- #link https://docs.aws.amazon.com/eks/latest/userguide/eks-architecture.html — Amazon EKS architecture : au moins deux API servers et trois instances etcd sur trois zones, remplacées automatiquement, et la gradation des types de nœuds.
- #link https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html — Understand the Kubernetes version lifecycle on EKS : quatorze mois de support standard, douze mois de support étendu, puis mise à jour automatique.
- #link https://docs.cloud.google.com/kubernetes-engine/docs/concepts/cluster-architecture — GKE cluster architecture : le control plane géré par GKE, ses mises à jour automatiques, les modes Standard et Autopilot, le stockage de l'état dans etcd ou Spanner.
- #link https://learn.microsoft.com/en-us/azure/aks/core-aks-concepts — Core concepts for AKS : Azure exploite kube-apiserver, etcd, kube-scheduler et kube-controller-manager.
- #link https://learn.microsoft.com/en-us/azure/aks/faq — AKS frequently asked questions : la liste des plugins d'admission ne peut pas être modifiée.
