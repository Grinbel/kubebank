---
id: prod-multi-clusters-regions
titre: "Comment conçois-tu une plateforme sur plusieurs régions : bascule, trafic, données ?"
niveau: 4
tags: [multi-cluster, regions, reprise, donnees]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury attend deux questions avant toute architecture : combien de temps d'interruption
est toléré, et combien de données peut-on perdre. Il vérifie ensuite que tu sépares les
trois problèmes, déployer partout, router le trafic, répliquer les données, et que tu
sais lequel est difficile. La réponse qui l'inquiète étire un seul cluster sur deux
régions, ou annonce « actif-actif » sans dire un mot des données.

## Réponse en 30 secondes

Je demande d'abord deux chiffres : la durée d'interruption tolérée et la perte de données
tolérée. Ensuite je sépare trois problèmes. Le déploiement : un cluster par région plutôt
qu'un cluster étiré, et les mêmes manifestes appliqués partout depuis Git. Le trafic : un
DNS ou un load balancer global, avec contrôle de santé, envoie les clients vers une
région saine. Les données : c'est le seul problème difficile. Une réplication asynchrone
perd les dernières écritures à la bascule, une réplication synchrone ajoute la latence
entre régions à chaque écriture. Si quelques heures d'interruption sont acceptables, une
sauvegarde restaurable ailleurs suffit. Sinon je pars sur une région active et une région
de secours, et je ne passe en actif-actif que si la couche de données le permet.

## Comprendre

Prends une boutique en ligne hébergée dans une région, sur trois zones. La répartition
sur les zones la protège de la perte d'un centre de données, mais pas d'une panne de la
région entière ni d'une erreur qui détruit le cluster. La première idée, étirer le cluster
sur deux régions, est celle que j'écarte. La documentation décrit un cluster réparti sur
les zones d'une région. La raison est etcd : chaque écriture attend la réponse d'une
majorité de membres, comme l'explique [[arch-etcd-quorum]], donc la latence entre régions s'ajoute à chaque écriture, et la
configuration par défaut risque alors des élections à répétition. La FAQ d'etcd admet ce
déploiement, au prix de délais réglés pour la latence : je ne le reconsidérerais qu'avec
des régions très proches et une équipe capable d'exploiter etcd dans ces conditions.

Le point de départ est donc un cluster par région, et trois problèmes distincts.

```diagram
type: blocks
caption: Les manifestes viennent de Git et le trafic se déplace d'une région à l'autre. Seules les données doivent être copiées en continu, et c'est là que se joue la perte tolérée.
nodes:
  - {id: dns, label: DNS global, sub: "contrôle de santé", at: [2, 1], style: ext}
  - {id: ca, label: cluster région A, sub: actif, at: [1, 2], style: accent}
  - {id: git, label: dépôt Git, sub: "mêmes manifestes", at: [2, 2], style: ext}
  - {id: cb, label: cluster région B, sub: secours, at: [3, 2]}
  - {id: da, label: base primaire, at: [1, 3], style: store}
  - {id: db, label: réplique, at: [3, 3], style: store}
edges:
  - dns -> ca: trafic
  - dns --> cb: après bascule
  - git -> ca
  - git -> cb
  - ca -- da
  - cb -- db
  - da --> db: réplication
```

Le déploiement est le problème le plus simple. Si tout ce que le cluster exécute est
décrit dans Git, un outil GitOps applique les mêmes manifestes à chaque cluster enregistré,
et un cluster perdu se reconstruit au lieu de se réparer. Les objets qui ne sont pas dans
Git se sauvegardent : Velero copie les objets de l'API dans un stockage objet et déclenche
des instantanés des volumes.

Le trafic se déplace par un point d'entrée extérieur aux clusters, un DNS ou un load
balancer global qui vérifie la santé de chaque région. Avec un DNS, la bascule n'est pas
instantanée : un enregistrement reste en cache chez les clients pendant sa durée de vie,
le TTL.

Les données sont le vrai sujet. Une application sans état se redéploie, une base de
données se réplique, et la réplication impose un choix. En asynchrone, la région de
secours a un retard : les écritures non encore copiées sont perdues à la bascule. En
synchrone, chaque écriture attend l'autre région. Trois architectures en découlent.

| Critère | Sauvegarde et restauration | Actif et secours | Actif-actif |
|---|---|---|---|
| Interruption à la perte de la région | le temps de reconstruire et de restaurer | le temps de détecter et de basculer | aucune pour la région saine |
| Données perdues | depuis la dernière sauvegarde | le retard de réplication | aucune si la réplication est synchrone |
| Capacité payée en double | non | oui, ou à démarrer à la bascule | oui |
| Difficulté principale | tester la restauration | promouvoir la réplique, revenir en arrière | écritures concurrentes dans deux régions |

Je choisis l'architecture la moins chère qui tient les deux chiffres demandés. La
sauvegarde restaurable suffit quand quelques heures d'arrêt sont acceptables. Le couple
actif et secours est mon choix par défaut au-delà. Je ne propose l'actif-actif que si la
base de données est conçue pour plusieurs régions, ou si les données se partagent
naturellement par région.

## Idée reçue

« Avec Velero, j'ai un plan de reprise. » Une sauvegarde n'est pas une reprise tant
qu'elle n'a pas été restaurée. La documentation de Velero précise que ses sauvegardes ne
sont pas strictement atomiques : un objet modifié pendant la sauvegarde peut manquer. Un
instantané de volume pris sans prévenir la base de données peut aussi être incohérent,
d'où les hooks qui lui demandent de vider ses tampons avant. Le plan de reprise est la
restauration répétée sur un cluster vide, avec sa durée mesurée, ce que construit
[[ops-reprise-apres-sinistre]].

## Relances probables

- **Comment un service d'un cluster en appelle-t-il un autre ?** Par un point d'entrée
  exposé, ou par l'API Multi-Cluster Services, où un objet ServiceExport publie un Service
  vers les autres clusters du même ensemble. Le projet précise qu'il n'en existe pas
  d'implémentation de référence : elle vient d'un fournisseur ou d'un maillage de services.
- **Comment garder dix clusters identiques ?** En les décrivant. Les applications viennent
  d'un outil GitOps qui génère un déploiement par cluster enregistré, et les clusters
  eux-mêmes se déclarent avec Cluster API, qui gère leur création et leur montée de version.
  Le placement d'Argo CD face à vingt clusters est dans [[gitops-multi-cluster]].
- **Combien de clusters au total ?** Le moins possible pour le besoin : chaque région en
  ajoute au moins un, et l'arbitrage est dans [[prod-un-ou-plusieurs-clusters]].
- **Et à l'intérieur d'une région ?** Trois zones et une capacité de marge, détaillées dans
  [[prod-ha-multi-zones]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre la bascule de bout en bout au lieu de citer un outil. Le temps
d'interruption est la somme de quatre durées : détecter la panne, décider de basculer,
promouvoir la réplique, et attendre que les clients abandonnent l'ancienne adresse, ce
qui dépend du TTL des enregistrements DNS. Elle rappelle que Velero garde une sauvegarde
30 jours par défaut, et qu'une sauvegarde quotidienne signifie jusqu'à vingt-quatre
heures d'objets perdus pour tout ce qui n'est pas dans Git. Elle dit ce que coûte la
sécurité : en actif et secours, soit la région de secours porte la capacité complète en
permanence, soit elle doit l'obtenir au moment où tous les sinistrés la demandent. Elle
prévoit le retour, souvent oublié : resynchroniser l'ancienne région primaire avant de lui
rendre le trafic. Elle exige enfin un exercice de bascule régulier, parce qu'une procédure
jamais jouée n'a ni durée mesurée ni défauts connus avant le jour de la panne.

## Sources

- #link https://kubernetes.io/docs/setup/best-practices/multiple-zones/ — Running in multiple zones : un cluster est conçu pour s'étendre sur plusieurs zones, en général à l'intérieur d'une région.
- #link https://etcd.io/docs/v3.7/faq/#does-etcd-work-in-cross-region-or-cross-data-center-deployments — etcd FAQ, section « Does etcd work in cross-region or cross data center deployments? » : la latence entre centres de données s'ajoute à chaque requête de consensus, et la configuration par défaut peut provoquer des élections fréquentes.
- #link https://velero.io/docs/v1.19/how-velero-works/ — How Velero Works : une sauvegarde envoie les objets Kubernetes dans un stockage objet et déclenche des instantanés de volumes ; elle n'est pas strictement atomique ; des hooks préviennent l'application avant l'instantané.
- #link https://velero.io/docs/v1.19/how-velero-works/#set-a-backup-to-expire — How Velero Works, section « Set a backup to expire » : une sauvegarde est conservée 30 jours par défaut.
- #link https://velero.io/docs/v1.19/disaster-case/ — Disaster recovery : la procédure de reprise à partir de sauvegardes planifiées.
- #link https://multicluster.sigs.k8s.io/concepts/multicluster-services-api/ — Multicluster Services API : ServiceExport et ServiceImport étendent un Service à un ensemble de clusters ; aucune implémentation de référence n'est fournie.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Generators-Cluster/ — Cluster Generator : un ApplicationSet génère une Application par cluster enregistré dans Argo CD.
- #link https://cluster-api.sigs.k8s.io/ — The Cluster API Book : des API déclaratives pour créer, mettre à jour et exploiter plusieurs clusters.
- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-3.2.1 — RFC 1035, section 3.2.1 : le TTL est la durée pendant laquelle un enregistrement DNS peut rester en cache avant d'être redemandé.
