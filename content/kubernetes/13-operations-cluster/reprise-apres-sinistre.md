---
id: ops-reprise-apres-sinistre
titre: "Comment construis-tu un plan de reprise après sinistre pour Kubernetes : RPO, RTO, snapshot etcd, Velero ou reconstruction depuis Git ?"
niveau: 5
tags: [reprise, sauvegarde, velero, gitops]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu pars des objectifs ou des outils. La réponse qui l'inquiète
aligne trois outils, « snapshot etcd, Velero et Argo CD », sans dire quel sinistre chacun
couvre, combien de données on perd, combien de temps la reprise prend, ni quand le plan a
été testé pour la dernière fois.

## Réponse en 30 secondes

Je pars de deux chiffres fixés avec le métier : le RPO, la perte de données acceptable,
et le RTO, la durée d'interruption acceptable. J'en déduis trois couches. Les manifestes
vivent dans Git, donc un cluster neuf se reconstruit par réconciliation, sans sauvegarde.
Les données des volumes se sauvegardent à part, avec la fréquence imposée par le RPO,
par Velero ou par l'outil de la base de données. Le snapshot etcd sert à revenir sur le
même control plane, par exemple après une corruption ; il ne remplace ni Git ni la
sauvegarde des volumes. Enfin, un plan qui n'a jamais été rejoué n'existe pas : je
chronomètre une restauration complète à intervalle régulier.

## Comprendre

Le **RPO**, pour Recovery Point Objective, est l'âge maximal des données qu'on accepte de
perdre : une sauvegarde par jour donne un RPO de vingt-quatre heures au pire. Le **RTO**,
pour Recovery Time Objective, est la durée maximale entre le sinistre et la reprise du
service. Ces deux chiffres ne se choisissent pas techniquement ; ils se négocient avec
ceux qui paient l'interruption. Ils fixent ensuite la fréquence des sauvegardes, le
nombre de régions et le degré d'automatisation.

```diagram
type: blocks
caption: Chaque couche de l'état d'un cluster a sa propre source de reprise, et aucune ne couvre les deux autres.
nodes:
  - {id: git, label: dépôt Git, sub: "manifestes, charts, valeurs", at: [1, 1], style: store}
  - {id: etcd, label: snapshot etcd, sub: "tout l'état de l'API", at: [1, 2], style: store}
  - {id: vol, label: sauvegarde des volumes, sub: "Velero, outil de la base", at: [1, 3], style: store}
  - {id: neuf, label: cluster neuf, sub: "autre région ou autre compte", at: [3, 1], style: accent}
  - {id: meme, label: même control plane, sub: "corruption, erreur humaine", at: [3, 2]}
  - {id: data, label: données applicatives, sub: "bases, fichiers", at: [3, 3]}
edges:
  - git -> neuf: réconciliation GitOps
  - etcd -> meme: etcdutl snapshot restore
  - vol -> data: restauration
```

Le **snapshot etcd** contient tout l'état de l'API : objets, Secrets, statuts, Leases. Il se
prend en quelques secondes et se restaure sur le même cluster, en arrêtant tous les API
servers. C'est l'outil des sinistres du control plane : etcd corrompu, quorum perdu, ou
suppression massive par erreur. Il a deux limites. Il ne contient aucun octet des volumes,
et, puisqu'il contient tout l'état de l'API, il emporte aussi les objets Node et les
statuts du cluster d'origine. Restauré sur des machines neuves, il décrirait des nœuds
et des Pods qui n'existent pas.

**Velero** travaille au niveau de l'API, pas d'etcd. Il copie les objets choisis, par
namespace, type ou étiquette, dans un stockage objet, et peut déclencher des instantanés
des volumes. Sa documentation précise qu'une sauvegarde n'est pas strictement atomique,
qu'une restauration ne remplace pas les objets existants par défaut, et qu'elle exige que
la version d'API sauvegardée existe sur le cluster cible. C'est l'outil de la migration
vers un cluster neuf et de la restauration sélective d'un namespace.

La **reconstruction depuis Git** suit les principes GitOps : l'état voulu est déclaré,
versionné, tiré et réconcilié en continu par un agent. Si tout ce qui est déployé vient
d'un dépôt, un cluster neuf avec Argo CD ou Flux pointé sur ce dépôt retrouve ses
applications sans aucune sauvegarde de l'API. Il reste trois trous à boucher : les
Secrets, qui ne doivent pas être en clair dans Git, les données des volumes, et tout ce
qui a été créé à la main hors du dépôt.

Un plan combine donc les trois. Git porte la configuration, et son RTO est le temps de
créer un cluster et de laisser l'agent réconcilier. Les volumes portent les données, et
leur RPO est la fréquence de leur sauvegarde. Le snapshot etcd couvre le cas où le
control plane lui-même est en cause. Les sauvegardes vont hors du cluster et de son
compte, chiffrées, puisqu'elles contiennent des Secrets. Le tout se rejoue sur un cluster
jetable à intervalle fixe, avec un chronomètre : c'est la seule mesure honnête du RTO.

## Idée reçue

« Nos sauvegardes tournent toutes les nuits, donc nous savons reprendre. » Une sauvegarde
jamais restaurée est une hypothèse. La restauration échoue pour des raisons que la
sauvegarde ne voit pas : une version d'API absente du cluster cible, une clé de
chiffrement perdue avec le cluster, un instantané de volume resté dans la région
sinistrée. Seul l'exercice de restauration chronométré dit si le RPO et le RTO tiennent.

## Relances probables

- **Pourquoi ne pas restaurer le snapshot etcd sur un cluster neuf ?** Parce qu'il porte
  tout l'état du cluster d'origine, objets Node et statuts compris, qui décriraient des
  machines absentes, et qu'il se restaure avec tous les API servers arrêtés. La procédure
  et ses pièges sont dans [[ops-etcd-sauvegarde-restauration]].
- **Où mettre les Secrets si tout le reste est dans Git ?** Chiffrés dans le dépôt, ou dans
  un coffre externe que le cluster lit au démarrage. Dans les deux cas, la clé qui
  déchiffre doit survivre au cluster et faire partie du plan. Les principes sont dans
  [[gitops-principes]].
- **Que fait-on pour une base de données dans un StatefulSet ?** On la sauvegarde avec son
  propre outil, cohérent au niveau transactionnel, ou avec des instantanés de volumes
  précédés d'un gel des écritures. Les instantanés CSI sont décrits dans
  [[sto-snapshots-clones]].
- **Et si c'est le control plane managé qui disparaît ?** Le fournisseur exploite le
  control plane, mais tes objets et tes volumes restent à ta charge : c'est le dépôt Git
  et tes sauvegardes qui reconstruisent le cluster ailleurs. La frontière est décrite dans
  [[ops-manage-contre-autogere]].

## Ce qui distingue une réponse senior

Un senior commence par les chiffres et par l'exercice. Il sait que le RTO réel d'une
reconstruction depuis Git se mesure en minutes de réconciliation plus le temps de
restaurer les données, souvent bien plus long. Il range les sauvegardes dans un autre
compte et une autre région que le cluster, avec les clés de chiffrement à part, pour
qu'une compromission du compte ne supprime pas aussi la reprise. Il interdit les
modifications à la main hors du dépôt, parce que chacune est un trou dans le plan.

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#backing-up-an-etcd-cluster — Operating etcd clusters for Kubernetes, section « Backing up an etcd cluster » : le snapshot contient tout l'état de Kubernetes, y compris les informations sensibles, et doit être chiffré.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#restoring-an-etcd-cluster — même page, section « Restoring an etcd cluster » : arrêter tous les API servers avant de restaurer etcd.
- #link https://velero.io/docs/v1.19/how-velero-works/ — How Velero Works : objets copiés dans un stockage objet, instantanés de volumes, sauvegarde non strictement atomique, restauration non destructive par défaut, version d'API sauvegardée requise sur le cluster cible.
- #link https://velero.io/docs/v1.19/disaster-case/ — Velero, Disaster recovery : sauvegardes planifiées, stockage passé en lecture seule pendant la restauration.
- #link https://opengitops.dev/ — OpenGitOps : l'état voulu déclaré, versionné, tiré automatiquement et réconcilié en continu.
- #link https://etcd.io/docs/v3.7/op-guide/recovery/ — etcd v3.7, Disaster recovery : la restauration crée un nouveau cluster logique, avec une nouvelle identité.
