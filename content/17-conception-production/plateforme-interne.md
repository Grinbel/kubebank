---
id: prod-plateforme-interne
titre: "Tu dois construire une plateforme interne sur Kubernetes : quels modules sont indispensables ?"
niveau: 4
tags: [plateforme, gitops, multi-tenancy, conception]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu conçois une plateforme comme un produit pour des équipes, pas
comme une collection d'outils. Il attend un ordre de priorité justifié par un critère, et
la conscience que chaque module ajouté devient un module à entretenir. La réponse qui
l'inquiète déroule vingt projets de la CNCF sans dire lequel sert à quoi, ou commence par
un portail web.

## Réponse en 30 secondes

Je demande d'abord qui sont les utilisateurs et ce qui les ralentit aujourd'hui. Mon
critère est simple : un module est indispensable si, sans lui, une équipe ne peut pas
déployer seule et sans danger. Cela donne un socle de cinq modules. Un espace isolé par
équipe, avec droits, quotas et règles réseau. Un déploiement depuis Git. Une entrée du
trafic avec ses certificats automatiques. Une gestion des secrets. Des métriques et des
journaux par défaut. J'ajoute des politiques d'admission qui refusent les manifestes
dangereux, et un modèle de service prêt à copier. Le portail en libre-service vient en
dernier, quand le socle est stable et que les demandes manuelles deviennent le goulot.

## Comprendre

Imagine dix équipes qui arrivent sur un cluster nu. Chacune doit choisir comment
déployer, comment exposer son service, où ranger ses mots de passe et comment voir ses
erreurs. Sans plateforme, tu obtiens dix réponses différentes, dix façons de tomber en
panne et une équipe d'exploitation qui ne peut aider personne. La documentation de
Kubernetes l'assume : le projet fournit des briques pour construire une plateforme, pas
la plateforme elle-même.

Le livre blanc de la CNCF sur les plateformes, la fondation qui héberge Kubernetes, définit
une plateforme interne comme un ensemble intégré de capacités, présentées selon les
besoins de ses utilisateurs. Il recommande la couche la plus fine possible qui donne une
expérience cohérente, et il précise que l'équipe plateforme n'a pas à tout implémenter
elle-même : un service géré peut porter une capacité, la plateforme en uniformise l'accès.

```diagram
type: blocks
caption: Une équipe ne touche qu'à son dépôt et à son espace ; la plateforme fournit le reste par défaut.
nodes:
  - {id: dev, label: équipe produit, at: [1, 1], style: ext}
  - {id: git, label: dépôt Git, sub: "modèle de service", at: [2, 1]}
  - {id: gitops, label: déploiement GitOps, at: [3, 1], style: accent}
  - {id: ns, label: espace de l'équipe, sub: "RBAC, quota, réseau", at: [3, 2]}
  - {id: adm, label: politiques d'admission, at: [2, 2], style: muted}
  - {id: obs, label: métriques et journaux, at: [4, 2], style: muted}
  - {id: ing, label: entrée et certificats, at: [4, 1], style: muted}
edges:
  - dev -> git: commit
  - git -> gitops
  - gitops -> ns: applique
  - adm -- ns
  - ns -- obs
  - ing -- gitops
```

Le choix structurant n'est pas la liste des modules mais l'interface que voient les
équipes. Trois interfaces se comparent.

| Critère | Tickets à l'équipe plateforme | Dépôt de modèles et GitOps | Portail et API en libre-service |
|---|---|---|---|
| Délai pour une équipe | celui de la file de tickets | celui d'une revue de code | immédiat |
| Coût de construction | faible | moyen | élevé |
| Traçabilité | dans l'outil de tickets | l'historique Git | à construire |
| Risque principal | l'équipe plateforme devient le goulot | modèles qui divergent entre équipes | un produit de plus à maintenir |

Je choisis le dépôt de modèles avec GitOps comme première interface, parce qu'il réutilise
la revue de code que les équipes pratiquent déjà et qu'il garde l'historique de chaque
changement. Un système GitOps décrit l'état voulu de façon déclarative, le versionne, et
des agents le tirent puis le réconcilient en continu, comme le décrit [[gitops-principes]].
Je passerais au portail quand le volume de demandes dépasse ce que la revue humaine peut
absorber, ou quand des non-développeurs doivent créer des ressources.

Dans le socle, l'isolation se construit d'abord avec un namespace par équipe : RBAC pour
les droits, ResourceQuota pour la consommation, NetworkPolicy pour le trafic. Les
politiques d'admission ajoutent un refus automatique, par exemple le niveau `restricted`
des Pod Security Standards qui interdit les conteneurs privilégiés, appliqué par le
contrôleur décrit dans [[sec-pod-security-admission]].

## Idée reçue

« Une plateforme interne, c'est un portail développeur. » Le livre blanc de la CNCF cite le
portail web comme une interface parmi d'autres, à côté des API, des modèles et de la
documentation. Il note même qu'une plateforme très simple peut être une page de wiki qui
renvoie vers des procédures. Un portail posé sur un socle instable affiche seulement plus
joliment des déploiements qui échouent.

## Relances probables

- **Comment isoler les équipes entre elles ?** Un namespace par équipe avec RBAC, quotas
  et règles réseau, ou un cluster par équipe si la confiance est faible. Voir
  [[prod-multi-tenancy]].
- **Helm ou Kustomize pour les modèles ?** Le choix dépend de qui paramètre quoi, et il
  est développé dans [[pkg-helm-ou-kustomize]].
- **Comment promouvoir une version d'un environnement à l'autre ?** Par un changement dans
  Git, revu puis réconcilié. Voir [[gitops-promotion-flux]].
- **Comment savoir si la plateforme marche ?** Par des objectifs de service mesurés côté
  utilisateurs. Voir [[prod-observabilite-slo]].

## Ce qui distingue une réponse senior

Une réponse senior budgète l'entretien de la plateforme, pas seulement sa construction.
Le livre SRE de Google fixe un plafond : le travail répétitif et manuel, ce qu'il appelle
toil, doit rester sous 50 % du temps de chaque ingénieur, parce qu'il tend sinon à
occuper tout le temps disponible. Une équipe plateforme qui passe ses journées à créer des
namespaces à la main a dépassé ce plafond, et c'est le signal pour automatiser la demande
suivante. Chaque module ajouté porte aussi sa propre version, qu'il faut vérifier compatible avec
chaque nouvelle version mineure de Kubernetes, environ trois par an. Elle choisit donc les modules par le critère
de l'équipe bloquée, et refuse ceux qu'aucun utilisateur n'a demandés.

## Sources

- #link https://tag-app-delivery.cncf.io/whitepapers/platforms/#capabilities-of-platforms — CNCF Platforms White Paper, section « Capabilities of platforms » : la liste des capacités, dont portails web, API, modèles, livraison, observabilité, identité et secrets, sécurité.
- #link https://tag-app-delivery.cncf.io/whitepapers/platforms/ — CNCF Platforms White Paper : une plateforme est un ensemble intégré de capacités, la couche la plus fine possible ; l'équipe plateforme n'implémente pas tout ; une plateforme simple peut être une page de wiki.
- #link https://kubernetes.io/docs/concepts/overview/#what-kubernetes-is-not — Overview, section « What Kubernetes is not » : Kubernetes fournit des briques pour construire des plateformes de développement.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#namespace-per-tenant — Multi-tenancy, section « Namespace per tenant » : isoler chaque charge, ou chaque tenant, dans son namespace avec ses propres politiques ; les sections « Access controls », « Quotas » et « Network isolation » de la même page décrivent le RBAC, les quotas et les NetworkPolicies qui réalisent cette isolation.
- #link https://kubernetes.io/docs/concepts/security/pod-security-standards/ — Pod Security Standards : les niveaux `privileged`, `baseline` et `restricted`.
- #link https://opengitops.dev/ — OpenGitOps : les quatre principes, état déclaratif, versionné et immuable, tiré automatiquement, réconcilié en continu.
- #link https://sre.google/sre-book/eliminating-toil/ — Site Reliability Engineering, chapitre « Eliminating Toil » : garder le toil sous 50 % du temps de chaque SRE, parce qu'il tend à occuper tout le temps.
- #link https://kubernetes.io/releases/release/ — Kubernetes Release Cycle : environ trois versions mineures par an.
