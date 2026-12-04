---
id: gitops-multi-cluster
titre: "Avec vingt clusters, installes-tu un Argo CD central ou un Argo CD par cluster ?"
niveau: 4
tags: [argocd, multi-cluster, architecture, echelle]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury attend un arbitrage, pas une préférence. La réponse faible choisit un modèle sans
dire ce qu'il coûte. La bonne réponse compare les deux topologies sur quatre axes, le
rayon d'action d'une panne, l'emplacement des identifiants, le sens des connexions réseau
et la charge d'exploitation, puis dit où se situe la limite d'échelle d'une instance.

## Réponse en 30 secondes

Dans le modèle central, dit hub-and-spoke, un seul Argo CD gère tous les clusters. Il
offre une vue unique et une seule installation à maintenir, et les ApplicationSet
déploient un composant partout. En échange, il détient un jeton pour chaque cluster,
doit joindre leurs API servers, et devient un point de panne commun. Dans le modèle
décentralisé, chaque cluster porte son Argo CD et ne gère que lui-même : aucun
identifiant ne traverse les clusters, chacun reste autonome, mais il y a vingt instances
à mettre à jour et aucune vue d'ensemble. Je choisis le hub pour une flotte homogène sur
un réseau maîtrisé, une instance par cluster pour des environnements isolés ou
réglementés, ou un compromis : un hub par niveau de confiance.

## Comprendre

Le laboratoire n'a qu'un cluster, et son Argo CD se gère lui-même sous le nom
`in-cluster`, à l'adresse `https://kubernetes.default.svc`. Pour gérer un deuxième
cluster depuis la même instance, la commande `argocd cluster add` crée dans ce cluster un
compte de service `argocd-manager`, puis range son jeton dans un Secret du namespace
`argocd` du premier. À partir de là, le contrôleur ouvre des watches, des abonnements aux
changements, sur l'API server distant et y applique les manifestes.

```diagram
type: blocks
caption: Un Argo CD central tire Git, mais il pousse vers les clusters gérés. Il doit joindre leur API server et détient un jeton pour chacun.
nodes:
  - {id: git, label: Git, at: [1, 1], style: store}
  - {id: hub, label: Argo CD central, sub: "un Secret par cluster géré", at: [2, 1], style: accent}
  - {id: a, label: kube-apiserver A, sub: "cluster de production", at: [3, 1]}
  - {id: b, label: kube-apiserver B, sub: "cluster de préproduction", at: [3, 2]}
edges:
  - hub -> git: pull
  - hub => a: watch, apply
  - hub => b: watch, apply
```

Ce schéma corrige une idée trop rapide. Vu de Git, le modèle central reste du pull. Vu
des clusters gérés, c'est un push : une machine extérieure, munie d'un jeton, écrit dans
leur API. Les quatre conséquences en découlent.

| Axe | Argo CD central | Un Argo CD par cluster |
|---|---|---|
| Panne de l'instance | tous les clusters cessent d'être réconciliés | un seul cluster est touché |
| Identifiants | un jeton par cluster, réunis dans un namespace | aucun identifiant entre clusters |
| Réseau | le hub doit joindre chaque API server | chaque cluster ne joint que Git |
| Exploitation | une installation, une vue, un RBAC | autant d'installations à tenir à jour |
| Déploiement en flotte | un ApplicationSet avec le générateur `clusters` | la même configuration répétée dans chaque instance |

Le modèle central a aussi une limite de charge. Le contrôleur garde en mémoire un cache
des ressources de chaque cluster géré, alimenté par des watches. Plus il y a de clusters
et d'objets, plus il consomme. La réponse prévue est le sharding : on augmente les
réplicas du StatefulSet du contrôleur, on reporte ce nombre dans la variable
`ARGOCD_CONTROLLER_REPLICAS`, et chaque réplica prend en charge une partie des clusters.
L'unité de découpage est le cluster, donc un très gros cluster ne se partage pas entre
deux réplicas. Les autres réglages portent sur le parallélisme : le contrôleur traite
les comparaisons avec 20 processeurs de file par défaut et les synchronisations avec 10,
et la documentation cite 50 et 25 pour mille applications. Le repo server se multiplie
quand la génération des manifestes devient le goulot.

Une troisième voie cherche à garder la vue unique sans les jetons. Le projet
argocd-agent, hébergé par argoproj-labs, place dans chaque cluster un agent et un
application controller local. L'agent ouvre lui-même la connexion vers le hub. Le hub
n'a alors plus besoin de joindre les API servers ni de conserver leurs identifiants, et
un cluster coupé du hub continue de se réconcilier. C'est un projet distinct d'Argo CD,
à évaluer avant de le retenir pour la production.

Dans le modèle décentralisé, la difficulté se déplace vers l'amorçage. Chaque nouvel
Argo CD doit recevoir sa configuration et sa première Application, ce qui se traite par
l'outil qui crée le cluster, puis par une Application racine.

## Idée reçue

« Argo CD, c'est du pull, donc le cluster n'expose rien. » C'est vrai seulement quand
Argo CD tourne dans le cluster qu'il gère. Dès qu'il en gère un autre, l'API server de
ce dernier doit lui être accessible, et un jeton aux droits étendus quitte le cluster
pour être stocké ailleurs. Un audit de sécurité qui s'arrête au mot « pull » passe à côté
du composant le plus privilégié de la plateforme.

## Relances probables

- **Comment déploies-tu un agent de supervision sur tous les clusters ?** Avec un
  ApplicationSet et le générateur `clusters`, qui lit les Secrets de clusters et leurs
  labels. Enregistrer un cluster avec le bon label suffit à lui livrer l'agent. Le
  mécanisme est montré dans [[gitops-app-of-apps-applicationset]].
- **Que perds-tu si le hub est compromis ?** Tous les clusters qu'il gère, puisque ses
  Secrets contiennent leurs jetons. C'est la raison de séparer au moins la production du
  reste, et de réduire les droits du compte `argocd-manager`. Voir
  [[gitops-panne-compromission]].
- **Quel est le premier signe qu'une instance arrive à sa limite ?** La réconciliation
  ralentit : les Applications restent longtemps en rafraîchissement, la mémoire du
  contrôleur grimpe, et les générations de manifestes dépassent leur délai. Les métriques
  de durée de réconciliation et de requêtes Git du repo server le montrent avant les
  utilisateurs.
- **Comment réduire la charge d'un monorepo, un dépôt unique pour toutes les équipes ?** Par un webhook à la place de
  l'interrogation périodique, et par l'annotation `manifest-generate-paths`, qui évite de
  rafraîchir une Application quand le commit ne touche pas ses chemins.

## Ce qui distingue une réponse senior

Une réponse senior part des contraintes plutôt que de l'outil. Elle demande qui a le
droit d'ouvrir une connexion vers qui, car un cluster en périphérie ou chez un client
n'accepte souvent aucune connexion entrante, ce qui exclut le hub classique. Elle
découpe par niveau de confiance et non par commodité : un hub de production séparé coûte
une installation de plus et retire la production du rayon d'action d'une compromission
du hub commun. Elle sait que le sharding répartit des clusters et non des applications. Elle prévoit enfin la mise à jour
d'Argo CD lui-même, qui touche tous les clusters à la fois dans le modèle central et
demande donc une instance de test, alors que le modèle décentralisé permet de mettre à
jour un cluster après l'autre.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/declarative-setup/#clusters — Declarative Setup, section « Clusters » : chaque cluster géré est décrit par un Secret portant le label `argocd.argoproj.io/secret-type: cluster`, avec son adresse et ses identifiants.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#external-cluster-credentials — Security, section « External Cluster Credentials » : `argocd cluster add` crée le compte `argocd-manager`, dont le jeton est stocké dans un Secret du namespace d'Argo CD.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/high_availability/#argocd-application-controller — High Availability, section « argocd-application-controller » : le cache des clusters par watches, les processeurs de file (20 et 10 par défaut, 50 et 25 pour mille applications) et le sharding des clusters entre réplicas.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/high_availability/#monorepo-scaling-considerations — High Availability, section « Monorepo Scaling Considerations » : les limites du repo server sur un monorepo, les webhooks et l'annotation `manifest-generate-paths`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Generators-Cluster/ — Cluster Generator : le générateur lit les Secrets de clusters et expose leur nom, leur adresse et leurs labels.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/cluster-bootstrapping/ — Cluster Bootstrapping : équiper un nouveau cluster par des ApplicationSet et des labels de cluster.
- #link https://argocd-agent.readthedocs.io/latest/concepts/architecture/ — argocd-agent, Architectural overview : les limites du modèle multi-cluster classique, dont un control plane qui « must store and manage credentials for every workload cluster », et une architecture où la seule connexion entre hub et clusters est celle que l'agent ouvre vers le control plane.
