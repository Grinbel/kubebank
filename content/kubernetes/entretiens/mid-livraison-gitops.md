---
id: mid-livraison-gitops
ordre: 3
titre: "Livraison continue : de kubectl à une chaîne GitOps"
profil: mid
duree: 45
poste: "Ingénieur DevOps orienté livraison, éditeur SaaS d'environ trois cents personnes qui déploie plusieurs fois par jour"
resume: "Un entretien en fil rouge : le candidat raconte comment il ferait passer une équipe de déploiements manuels à une chaîne de livraison, et le jury le coupe pour creuser Helm, Kustomize, les stratégies de déploiement, le rollback, Argo CD et les secrets."
---

## Le cadre

L'entreprise édite un SaaS découpé en une vingtaine de services. Aujourd'hui, une partie
des équipes déploie encore à la main : un développeur lance `kubectl apply` depuis son
poste, avec des fichiers YAML copiés d'un environnement à l'autre. Le poste doit bâtir
la chaîne qui remplacera ces gestes. Le jury : le responsable de l'équipe plateforme et
un développeur senior qui subit les déploiements actuels.

Le jury veut savoir si le candidat a déjà livré en continu, s'il connaît les outils au
point d'en voir les limites, et s'il pense au jour où le déploiement casse, pas seulement
au jour où il marche.

Niveaux du livre : l'entretien mobilise des questions de niveau 2 à 4, la partie GitOps
étant la plus exigeante ; les renvois de niveau 5 sont des lectures d'approfondissement.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Le fil rouge : l'état des lieux | 5 |
| 2 | Empaqueter : Helm et Kustomize | 10 |
| 3 | Déployer et revenir en arrière | 10 |
| 4 | GitOps avec Argo CD | 12 |
| 5 | Secrets et incident vécu | 6 |
| 6 | Questions du candidat | 2 |

## Comment t'en servir

Cache la suite et lis la première réplique. Réponds comme un récit : c'est le format de
cet entretien, et le jury te coupera. À deux, celui qui joue le jury interrompt le
candidat au milieu de sa réponse avec la relance, pour l'habituer à reprendre le fil. Les
réponses ci-dessous s'appuient sur les questions vérifiées des chapitres 3, 15 et 16 ;
rien n'a été installé pour cet entretien.

## Déroulé

### 1. Le fil rouge (5 min)

> **Jury.** Une équipe déploie à la main avec `kubectl apply` depuis les postes. Elle veut une chaîne de livraison. Raconte-moi comment tu t'y prends ; je te couperai pour creuser.

**Une bonne réponse.** Je commence par regarder ce qui existe : d'où viennent les YAML,
ce qui diffère entre les environnements, qui a des droits sur le cluster. Ensuite je
pose trois étages. La CI construit l'image et lui donne un tag immuable. Les manifestes
vivent dans un dépôt de configuration, empaquetés avec Helm ou Kustomize, un dossier ou
un fichier de values par environnement. Et un agent dans le cluster, Argo CD par
exemple, applique ce dépôt : plus personne n'a besoin de droits d'écriture sur le
cluster depuis son poste. J'avance service par service, en commençant par un service peu
critique.

**Ce qui alerte.** Commencer par l'outil (« on installe Argo CD ») sans regarder
l'existant, ou un grand basculement de tous les services d'un coup.

**Relance.** « Helm ou Kustomize pour ces manifestes ? »

Pour travailler ce point : [[gitops-principes]].

### 2. Empaqueter : Helm et Kustomize (10 min)

> **Jury.** Explique-moi ce qu'est un chart, une release et des values.

**Une bonne réponse.** Un chart est le paquet : des manifestes écrits en modèles, avec un
`values.yaml` qui donne les valeurs par défaut des paramètres. Les values sont ces
paramètres, que je surcharge par un fichier ou en ligne de commande. Une release est une
installation nommée d'un chart dans un namespace, avec son propre historique de
révisions : deux installations du même chart font deux releases indépendantes. Les
charts se publient dans un dépôt HTTP ou un registre OCI.

**Ce qui alerte.** Confondre chart et release : le candidat ne comprendra pas pourquoi
un rollback Helm touche une release et pas un chart.

**Relance.** « Et Kustomize, il fait quoi de différent ? »

Pour travailler ce point : [[pkg-chart-release-values]].

> **Jury.** Kustomize, alors : base, overlay, et ce qui manque par rapport à Helm ?

**Une bonne réponse.** Kustomize part de YAML Kubernetes complets et les transforme sans
modèle. Une base liste les manifestes ; un overlay par environnement la référence et y
applique un namespace, un préfixe, des patches qui ne contiennent que les champs changés.
C'est intégré à kubectl : `kubectl kustomize` pour voir le résultat, `apply -k` pour
l'appliquer. Ce qui manque : pas de paquet versionné, pas de release, pas d'historique
dans le cluster. Kustomize produit du YAML, c'est tout.

**Ce qui alerte.** Dupliquer les manifestes par environnement « pour être simple » : on
recrée exactement le problème de l'équipe.

**Relance.** « Pour nos vingt services internes, tu prends lequel ? »

Pour travailler ce point : [[pkg-kustomize-base-overlay]].

**Une bonne réponse à la relance.** Il n'y a pas une bonne réponse, il y a un raisonnement. Je choisis
selon le rôle : un chart Helm pour ce que je distribue à d'autres équipes, parce que les
values forment une interface versionnée ; Kustomize pour décliner mes propres manifestes
sur quelques environnements, parce que c'est du YAML lisible. Pour des services internes
maintenus par leurs équipes, je pencherais vers Kustomize, et Helm pour les composants
tiers. Et si un chart tiers n'expose pas un champ, je combine les deux plutôt que de
forker le chart.

**Ce qui alerte.** « Helm, parce que tout le monde l'utilise. »

**Relance.** « Un développeur change un ConfigMap dans le dépôt. L'application ne voit
rien. Pourquoi ? »

Pour travailler ce point : [[pkg-helm-ou-kustomize]].

> **Jury.** Le ConfigMap a changé dans le dépôt et l'application ne voit rien. Pourquoi, et comment tu l'évites ?

**Une bonne réponse.** Le Deployment ne relance ses Pods que si son modèle de Pod change,
et le contenu du ConfigMap n'en fait pas partie. Pour l'éviter, je fais dépendre le
modèle du contenu : Kustomize ajoute au nom du ConfigMap une empreinte de son contenu,
Helm se fait avec une annotation qui porte la somme SHA-256 du fichier. Un nouveau
contenu donne un nouveau modèle, donc un rollout ordinaire, avec ses sondes et son
retour arrière.

**Ce qui alerte.** « On fait un `rollout restart` après chaque modification » : un geste
manuel dans une chaîne qui veut les supprimer.

**Relance.** On passe au déploiement lui-même.

Pour travailler ce point : [[cfg-rollout-configmap]], [[pkg-kustomize-generateurs-patches]].

### 3. Déployer et revenir en arrière (10 min)

> **Jury.** Le développeur senior veut du canary. Qu'est-ce que Kubernetes sait faire seul ?

**Une bonne réponse.** Le Deployment ne connaît que deux stratégies : `Recreate`, avec
coupure, et `RollingUpdate`, par défaut. Le blue/green et le canary ne sont pas des
champs. Je peux les bricoler avec deux Deployments et un Service : en canary, le Service
sélectionne les deux versions par un label commun, et la part de trafic suit le rapport
des réplicas. Pour un pourcentage précis, des paliers ou une promotion automatique sur
des métriques, il faut un routage pondéré ou un outil de livraison progressive, comme
Argo Rollouts.

**Ce qui alerte.** Croire qu'il existe `strategy: canary` dans un Deployment.

**Relance.** « Raconte-moi un rollback avec `kubectl`. Qu'est-ce qui est restauré ? »

Pour travailler ce point : [[wl-strategies-deploiement]], [[gitops-argo-rollouts]].

> **Jury.** Comment fonctionne `kubectl rollout undo`, et qu'est-ce qu'il ne restaure pas ?

**Une réponse de niveau 2.** `rollout undo` ramène le Deployment à sa révision
précédente, ou à celle de `--to-revision`. Chaque révision est un ancien ReplicaSet
gardé à zéro réplica : revenir en arrière recopie son modèle de Pod et lance un rolling
update ordinaire. Seul le modèle est restauré, pas le nombre de réplicas ni la
stratégie. `revisionHistoryLimit`, dix par défaut, fixe combien d'anciens ReplicaSets
sont gardés.

**Une réponse de niveau 3.** Tout cela, plus la conséquence dans notre chaîne : si le
déploiement vient de Git, `rollout undo` ne tient pas. La prochaine synchronisation
réapplique la version fautive. Le vrai retour arrière est un revert du commit, et
`rollout undo` reste un geste d'urgence, à reporter aussitôt dans Git.

La différence : la réponse de niveau 3 relie la mécanique à l'outillage qu'on est en
train de construire.

**Ce qui alerte.** Penser que le rollback restaure aussi la configuration ou les données.

**Relance.** « Dans ta CI, avant GitOps, tu lances Helm comment ? »

Pour travailler ce point : [[wl-rollback]], [[wl-pod-template-hash]].

> **Jury.** En CI, tu lances Helm comment, pour que l'échec se voie ?

**Une bonne réponse.** `helm upgrade --install`, pour que la même commande installe ou
mette à jour. Par défaut Helm rend la main dès que l'API server a accepté les objets :
un code zéro ne dit rien des Pods. J'ajoute `--wait` et `--timeout` pour que la commande
attende que les objets soient prêts et échoue sinon, et `--rollback-on-failure`, l'ancien
`--atomic`, pour revenir seul à la dernière révision réussie. Pas de secret en `--set` :
Helm enregistre les values dans la release.

**Ce qui alerte.** Un pipeline vert alors que les Pods sont en `CrashLoopBackOff`.

**Relance.** « Le job de CI a été tué au milieu d'un upgrade. Maintenant Helm refuse tout
avec "another operation is in progress". »

Pour travailler ce point : [[pkg-helm-ci]].

> **Jury.** Helm répond « another operation is in progress ». Que fais-tu ?

**Une bonne réponse.** La dernière révision est restée en `pending-upgrade` : le
processus Helm est mort sans conclure, et Helm traite ce statut comme un verrou. Je
vérifie d'abord qu'aucun Helm ne tourne vraiment, je lis `helm history`, puis je fais un
`helm rollback` vers la dernière révision `deployed`, qui écrit une révision saine
par-dessus.

**Ce qui alerte.** Supprimer à la main les Secrets de release de Helm sans avoir lu
l'historique.

**Relance.** « Voilà pourquoi on veut du GitOps. Explique-moi Argo CD. »

Pour travailler ce point : [[pkg-pending-upgrade-derive]], [[pkg-etat-release]].

### 4. GitOps avec Argo CD (12 min)

> **Jury.** Push ou pull : quelle différence, et qu'est-ce que ça change pour nous ?

**Une bonne réponse.** En push, la CI détient un accès au cluster, lance `kubectl apply`
au commit, puis s'arrête : si quelqu'un modifie le cluster ensuite, personne ne le voit.
En pull, un agent dans le cluster lit le dépôt, compare avec l'état réel et corrige
l'écart en continu, même sans nouveau commit. Pour nous, ça retire les identifiants du
cluster de la CI et des postes, et le dépôt devient la seule source de vérité.

**Ce qui alerte.** « GitOps, c'est mettre ses YAML dans Git. »

**Relance.** « Comment Argo CD sait-il qu'une Application va bien ? » Le jury attend
qu'un contrôleur compare en boucle le dépôt et le cluster, et prépare la question des
états.

Pour travailler ce point : [[gitops-principes]], [[gitops-architecture]].

> **Jury.** Une Application Argo CD est `Synced` et `Degraded`. Qu'est-ce que ça veut dire ?

**Une bonne réponse.** Les deux états sont indépendants. Le sync status compare Git aux
objets du cluster : `Synced`, ils sont identiques. Le health status ne regarde que le
cluster : `Degraded`, quelque chose a échoué. Donc Argo CD a fidèlement appliqué un Git
qui contient une erreur : une image fausse, une sonde cassée. On corrige par un commit,
pas dans le cluster.

**Ce qui alerte.** « Synced, donc tout va bien. »

**Relance.** « Quelqu'un fait un `kubectl scale` à la main. Que fait Argo CD ? »

Pour travailler ce point : [[gitops-application-etats]].

> **Jury.** Quelqu'un fait un `kubectl scale` à la main. Que fait Argo CD ?

**Une bonne réponse.** Ça dépend de la politique. Sans `automated`, il détecte l'écart,
l'Application passe `OutOfSync`, et il attend qu'on synchronise. Avec `automated` seul,
il synchronise sur un nouveau commit, pas sur un écart venu du cluster : c'est `selfHeal`
qui couvre ce cas, et il est désactivé par défaut. `prune`, désactivé aussi, autorise la
suppression des objets que Git ne décrit plus. Chaque réglage couvre une origine d'écart
différente.

**Ce qui alerte.** Croire que la synchronisation automatique corrige tout par défaut.

**Relance.** « Comment fais-tu passer une version de la préproduction à la
production ? »

Pour travailler ce point : [[gitops-auto-sync]], [[gitops-diff-ignoredifferences]].

> **Jury.** Comment promeus-tu une version de la préproduction à la production ?

**Une bonne réponse.** Je sépare le dépôt du code du dépôt de configuration. Dans ce
dernier, un dossier par environnement sur une même branche, le plus souvent un overlay
Kustomize sur une base commune. Promouvoir, c'est un commit qui copie le tag de l'image
du dossier de préproduction vers celui de production, par une pull request : une revue
et une trace. Ce sujet a plusieurs bonnes réponses ; je dis pourquoi j'évite une branche
par environnement, qui finit en fusions qui divergent.

**Ce qui alerte.** Un tag `latest` en production : on ne sait plus ce qui tourne ni vers
quoi revenir.

**Relance.** « Qu'est-ce qui se passe si Argo CD tombe ? » Le jury attend que le
candidat sache qu'Argo CD n'est pas sur le chemin du trafic : les applications tournent,
mais plus rien n'est déployé ni corrigé. Un candidat qui dit « je ne sais pas, je
regarderais si les Pods dépendent de lui » raisonne juste.

Pour travailler ce point : [[gitops-promotion-flux]], [[gitops-panne-compromission]].

### 5. Secrets et incident vécu (6 min)

> **Jury.** Et les secrets, dans tout ça ? Le dépôt est lu par toute l'entreprise.

**Une bonne réponse.** Un Secret Kubernetes n'est qu'encodé en base64, il ne va jamais
tel quel dans Git. Deux familles. Soit je range une version chiffrée : Sealed Secrets,
déchiffrable par le seul contrôleur du cluster, ou SOPS avec une clé de KMS ou age. Soit
je ne range qu'une référence : External Secrets Operator lit la valeur dans un coffre,
Vault ou celui du cloud, et crée le Secret dans le cluster. Je choisis selon la source de
vérité voulue, Git ou le coffre. Et je suis la recommandation d'Argo CD : le secret se
matérialise sur le cluster, pas pendant la génération des manifestes.

**Ce qui alerte.** « Le dépôt est privé, donc on peut y mettre les Secrets. »

**Relance.** « Raconte-moi un déploiement qui a mal tourné. »

Pour travailler ce point : [[gitops-secrets]], [[cfg-secrets-production]].

> **Jury.** Raconte-moi un déploiement qui a mal tourné, et ce que la chaîne a changé ensuite.

**Une bonne réponse.** Pas de réponse modèle. Le jury écoute un récit structuré : ce qui
a été livré, comment on a vu que ça cassait, combien de temps avant de revenir en
arrière, la cause, et surtout le garde-fou ajouté à la chaîne ensuite : une sonde plus
juste, un `--wait`, une revue obligatoire, un canary. Un candidat qui a toujours déployé
à la main peut raconter ce qu'une chaîne aurait évité.

**Ce qui alerte.** Un incident sans suite, où rien n'a changé.

**Relance.** Le jury passe aux questions du candidat.

Pour travailler ce point : [[prod-incidents-garde-fous]], [[dbg-502-rollout]].

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Démarche | Commence par l'outil | Part de l'existant, avance par étapes | Plan de migration service par service, avec un service pilote |
| Empaquetage | Confond chart et release | Helm et Kustomize, choisis selon le rôle | Sait les combiner sans forker |
| Déploiement et retour arrière | « Kubernetes fait du canary » | Stratégies réelles, `rollout undo`, `--wait` | Sait que le vrai rollback en GitOps est un revert |
| GitOps | « Les YAML dans Git » | Pull, sync et health, selfHeal et prune | Promotion par pull request, panne d'Argo CD |
| Secrets | Secrets en clair dans Git | Chiffrés ou référencés | Choix argumenté selon la source de vérité |

## Ce que le jury retient

Le jury retient le candidat qui pense au jour où le déploiement casse : le code de
retour qui ment, le rollback que la synchronisation annule, la release verrouillée. Une
chaîne décrite seulement dans le cas où tout marche ne rassure pas. Le format en récit
coupé évalue aussi le calme : reprendre son fil après une relance vaut autant que la
relance elle-même.
