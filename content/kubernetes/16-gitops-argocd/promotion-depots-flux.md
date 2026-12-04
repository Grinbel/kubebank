---
id: gitops-promotion-flux
titre: "Comment organises-tu tes dépôts pour promouvoir une version de la préproduction à la production, et que changerait Flux par rapport à Argo CD ?"
niveau: 4
tags: [gitops, promotion, depots, flux]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste deux choses à la fois. La première est de savoir si tu as conçu un chemin de
promotion, ou seulement déployé sur un environnement. La seconde est de vérifier que tu
connais l'outil que tu n'as pas choisi. La réponse qui inquiète est « une branche par
environnement, et on merge », ou un avis sur Flux qui se résume à l'absence d'interface.

## Réponse en 30 secondes

Je sépare le dépôt du code du dépôt de configuration. Dans ce dernier, chaque
environnement est un dossier sur une même branche, le plus souvent un overlay Kustomize
posé sur une base commune. Promouvoir une version, c'est faire un commit qui copie le tag
de l'image du dossier de préproduction vers celui de production, par une pull request,
donc avec une revue et une trace. La production peut en plus être épinglée sur un tag Git
ou un commit. Flux applique les mêmes principes avec une autre forme : pas d'application
centrale, mais des contrôleurs spécialisés pilotés par des ressources personnalisées,
de vraies releases Helm, le déchiffrement SOPS intégré, et le RBAC de Kubernetes pour
cloisonner. Argo CD apporte une interface, les projets et les ApplicationSet.

## Comprendre

Le dépôt du laboratoire range déjà chaque environnement dans un dossier sous `envs/`.
Suppose qu'il contienne `envs/staging` pour la préproduction et `envs/production`, et que
la CI vient de construire l'image `1.4.2`. Elle ne parle à aucun cluster : elle écrit
le tag `1.4.2` dans le dossier de préproduction, et l'agent le déploie. Quand la version
est jugée bonne, une pull request porte la même ligne dans le dossier de production. La
promotion est un commit comme un autre, et l'historique Git dit qui a promu quoi et quand.

```diagram
type: blocks
caption: La promotion est une pull request qui copie une version d'un dossier à l'autre. Aucun acteur n'a besoin d'un accès aux deux clusters.
nodes:
  - {id: ci, label: CI, sub: "construit l'image 1.4.2", at: [1, 1], style: ext}
  - {id: stg, label: envs/staging, sub: "tag 1.4.2", at: [2, 1]}
  - {id: prod, label: envs/production, sub: "tag 1.4.1, puis 1.4.2", at: [3, 1], style: accent}
  - {id: cs, label: cluster de staging, at: [2, 2]}
  - {id: cp, label: cluster de production, at: [3, 2]}
groups:
  - {label: "dépôt de configuration, branche main", from: [2, 1], to: [3, 1]}
edges:
  - ci -> stg: commit
  - stg => prod: pull request
  - stg -> cs: réconcilié
  - prod -> cp: réconcilié
```

Quatre décisions structurent ce montage.

La première est de séparer le code de la configuration. La documentation d'Argo CD en
donne les raisons : on peut modifier un manifeste sans relancer un build, l'historique
de configuration reste lisible, les droits d'écriture se distinguent, et un pipeline qui
pousse des manifestes dans son propre dépôt risque de se redéclencher sans fin.

La deuxième est de représenter un environnement par un dossier, pas par une branche. La
documentation de Flux décrit ce modèle : les configurations de tous les environnements
vivent sur la même branche, dans des dossiers distincts, avec une base partagée. Kustomize
l'exprime par une base et des overlays, des surcouches qui ne décrivent que ce qui diffère
de la base, voir [[pkg-kustomize-base-overlay]]. Une
promotion ne veut transporter qu'une version, alors qu'un merge de branches transporte
tout ce qui les distingue, y compris ce qui doit rester propre à chaque environnement.

La troisième est le degré de séparation entre dépôts. Un dépôt unique est simple, mais
tout le monde y lit la production et une grosse pull request peut la toucher par
mégarde. Un dépôt par environnement restreint les accès, au prix de promotions plus
lentes. Un dépôt par équipe convient quand une équipe plateforme rattache les dépôts des
équipes applicatives.

La quatrième est ce que suit la production. Une branche suit chaque commit, alors qu'un
tag Git ou un commit fige les manifestes : c'est la technique la plus restrictive, que
la documentation d'Argo CD réserve à la production. Elle ne vaut que si les manifestes
d'un commit sont immuables, donc si les bases Kustomize distantes et les charts sont
eux-mêmes épinglés.

Reste la comparaison avec Flux, qui ne se joue pas sur les principes.

| | Argo CD | Flux |
|---|---|---|
| Forme | une application, avec API, interface web, CLI, SSO et RBAC propres | des contrôleurs spécialisés, le GitOps Toolkit, pilotés par des CRD |
| Objets | Application, AppProject, ApplicationSet | sources (GitRepository, OCIRepository), Kustomization, HelmRelease |
| Helm | rend le chart avec `helm template`, puis applique | exécute de vraies actions Helm : install, upgrade, rollback |
| Dérive | toujours détectée, corrigée si `selfHeal` | corrigée à chaque réconciliation, à l'intervalle fixé |
| Ordre | sync waves et hooks | `dependsOn` entre Kustomizations |
| Cloisonnement | AppProject et RBAC d'Argo CD | RBAC de Kubernetes, par un compte de service par Kustomization |
| Secrets | opérateur côté cluster recommandé | déchiffrement SOPS intégré |
| Interface | incluse | fournie par des projets de l'écosystème |

## Idée reçue

« Une branche par environnement, c'est le GitOps le plus simple : on merge `staging`
dans `main` pour promouvoir. » Le schéma est simple à dessiner et se dégrade vite. Les
branches divergent, parce que chaque environnement a ses réplicas, ses URL et ses
secrets. Chaque merge demande alors de trier ce qui est une promotion et ce qui est une
différence voulue. Avec des dossiers, les différences voulues sont écrites une fois dans
l'overlay, et la promotion se réduit à une ligne.

## Relances probables

- **Qui écrit le commit de promotion ?** Une personne, ou un automate : la CI qui ouvre une
  pull request, l'automatisation d'images de Flux, qui lit le registre et pousse le
  nouveau tag dans Git, ou pour Argo CD des projets voisins comme Image Updater et GitOps
  Promoter. Dans tous les cas le changement passe par Git.
- **Qu'est-ce que le modèle des manifestes rendus ?** On stocke dans Git le YAML final,
  après Helm ou Kustomize, pour que la revue porte sur ce qui sera réellement appliqué.
  Argo CD le propose avec le Source Hydrator, en bêta depuis la version 3.5.
- **Comment empêcher qu'une promotion parte un vendredi soir ?** Par une fenêtre de
  synchronisation sur le projet de production, qui bloque les synchronisations hors des
  plages autorisées, et par la revue obligatoire sur le dossier de production.
- **Dans quel cas choisirais-tu Flux ?** Quand je veux de vraies releases Helm, le
  déchiffrement SOPS sans composant de plus, ou un outil qui se pilote entièrement par
  Kubernetes et son RBAC. Je garde Argo CD quand l'interface, les projets et la vue
  multi-cluster comptent pour les équipes. Le volet multi-cluster est dans
  [[gitops-multi-cluster]].

## Ce qui distingue une réponse senior

Une réponse senior traite la promotion comme un flux à garantir, pas comme une
arborescence. Elle dit ce qui est promu, à savoir un tag d'image ou un digest immuable
et jamais `latest`, et ce qui ne l'est pas : la configuration propre à l'environnement.
Elle prévoit le retour arrière, qui est un revert du commit de promotion, et vérifie
qu'il redéploie bien l'ancienne image. Elle sait que le dépôt unique finit par poser un
problème de droits et de charge, puisque chaque commit rafraîchit toutes les
Applications qui le suivent. Sur Flux, elle évite la querelle d'outils : les deux
respectent les principes d'OpenGitOps, et le choix se fait sur le modèle de
cloisonnement, la gestion de Helm et le besoin d'une interface.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/best_practices/ — Best Practices : les raisons de séparer le dépôt de configuration du dépôt de code, et l'exigence de manifestes immuables pour une révision donnée.
- #link https://fluxcd.io/flux/guides/repository-structure/ — Flux, Ways of structuring your repositories : le dépôt unique avec des dossiers par environnement sur une même branche, le dépôt par environnement, par équipe et par application, avec les compromis de chacun.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/tracking_strategies/#commit-pinning — Tracking and Deployment Strategies, section « Commit Pinning » : épingler sur un commit est la technique la plus restrictive, typiquement utilisée pour la production.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#bases-and-overlays — Declarative Management of Kubernetes Objects Using Kustomize, section « Bases and Overlays » : une base commune réutilisée par plusieurs overlays.
- #link https://fluxcd.io/flux/components/ — Flux, GitOps Toolkit components : Flux est un ensemble de contrôleurs et d'API composables.
- #link https://fluxcd.io/flux/components/kustomize/kustomizations/ — Flux, Kustomization : `interval` et la correction de la dérive à chaque réconciliation, `prune`, `dependsOn`, `serviceAccountName` et le déchiffrement.
- #link https://fluxcd.io/flux/components/helm/helmreleases/ — Flux, Helm Releases : la réconciliation par des actions Helm, install, upgrade, test, uninstall et rollback.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/helm/ — Argo CD, Helm : Helm ne sert qu'à rendre le chart avec `helm template`, et le cycle de vie est géré par Argo CD.
- #link https://fluxcd.io/ecosystem/#flux-uis--guis — Flux, Ecosystem, section « Flux UIs / GUIs » : les interfaces graphiques de Flux sont des projets open source distincts.
- #link https://fluxcd.io/flux/guides/image-update/ — Flux, Automate image updates to Git : Flux lit le registre, choisit un tag et pousse la modification dans Git.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/source-hydrator/ — Source Hydrator : le modèle des manifestes rendus, en bêta depuis la v3.5.0.
- #link https://argocd-image-updater.readthedocs.io/en/stable/ — Argo CD Image Updater : un projet voisin qui met à jour le tag des images des Applications et peut écrire ce changement dans Git.
- #link https://github.com/argoproj-labs/gitops-promoter/blob/main/docs/index.md — GitOps Promoter, documentation, page d'accueil : un projet d'argoproj-labs pour la promotion entre environnements ; il ouvre automatiquement des pull requests des branches de staging vers les branches live.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync_windows/ — Sync Windows : des plages horaires qui autorisent ou bloquent les synchronisations.
- #link https://opengitops.dev/#principles — OpenGitOps, section « Principles » : les quatre principes que les deux outils mettent en œuvre.
