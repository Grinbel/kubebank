---
titre: Étendre Kubernetes
resume: >-
  Ajouter ses propres types à l'API, écrire le contrôleur qui les fait vivre, intervenir
  dans l'admission des requêtes, et mesurer ce que chaque extension coûte au control plane.
objectifs:
  - dire ce qu'une CRD apporte seule, et ce qui manque tant qu'aucun contrôleur ne la surveille ;
  - concevoir une CRD avec schéma, règles CEL, sous-ressources et plusieurs versions, puis la faire évoluer sans perdre d'objets ;
  - expliquer comment un contrôleur reste correct malgré un cache en retard, des écritures concurrentes et plusieurs réplicas ;
  - choisir entre politique CEL, webhook d'admission, CRD et API agrégée, en nommant la panne que chaque choix rend possible ;
  - lire `managedFields`, les finalizers et les réglages d'API Priority and Fairness pour diagnostiquer un cluster étendu.
---

Presque tout cluster de production est étendu : un operator de base de données, un
gestionnaire de certificats, un moteur de politiques, un outil GitOps. Chacun ajoute des
types à l'API, des contrôleurs, souvent des webhooks. Un jury pose donc ces questions à
deux profils. À celui qui exploite, pour savoir s'il comprend ce qu'il installe et ce qui
casse quand une extension tombe. À celui qui développe, pour savoir s'il sait écrire un
contrôleur qui ne corrompt rien quand il redémarre au mauvais moment.

Le chapitre repose sur une idée simple : Kubernetes s'étend avec les mécanismes qu'il
utilise pour lui-même. Un type personnalisé est servi par le même API server, stocké dans
le même etcd, protégé par le même contrôle d'accès qu'un Deployment. Un operator est une
boucle de contrôle comme celle du contrôleur de ReplicaSets. Rien n'est greffé à côté, et
c'est pour cela que `kubectl`, le RBAC et l'audit fonctionnent d'emblée sur tes types.

La seconde idée est le revers de la première. Une extension s'exécute sur le chemin
critique du cluster. Un webhook d'admission rend les écritures dépendantes d'un Pod, un
contrôleur bavard consomme la capacité de l'API server, un finalizer oublié bloque une
suppression, une version de CRD retirée trop tôt rend des objets illisibles. Les questions
de niveau senior portent toutes sur ces modes de panne, et les réponses se vérifient sur le
laboratoire.

Les questions du chapitre travaillent presque toutes dans le même namespace, `demo-ext`, et
chacune le crée s'il n'existe pas encore. [[ext-crd-schema]] y installe la CRD
`sites.ext.kubebank.example` et l'objet `vitrine`, que [[ext-kubectl]] et
[[ext-controleur]] réutilisent : joue-la avant elles. [[ext-crd]] crée sa propre CRD et la
supprime à la fin. [[ext-apf]] se termine en supprimant `demo-ext` et tout ce que les
autres questions y ont laissé ; la CRD `sites`, de portée cluster, survit, donc recrée le
namespace avant [[ext-controleur]]. Les webhooks, les finalizers et les versions de CRD
utilisent leurs propres namespaces, `demo-ext-wh` et `demo-ext-fin`, qu'elles suppriment
elles-mêmes. Quand tu as fini le chapitre, `kubectl delete crd sites.ext.kubebank.example`
et `kubectl delete namespace demo-ext` rendent le laboratoire propre.
