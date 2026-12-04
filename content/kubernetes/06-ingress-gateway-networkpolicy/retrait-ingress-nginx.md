---
id: net-retrait-ingress-nginx
titre: "Le projet ingress-nginx a été retiré : qu'est-ce qui a été annoncé exactement, et que fais-tu d'un cluster qui l'utilise ?"
niveau: 3
tags: [ingress-nginx, migration, gateway-api, securite]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est une question d'actualité qui sert de test de rigueur. Le jury veut entendre ce qui a
été retiré et ce qui ne l'a pas été, avec les dates. Il attend ensuite un plan de migration
qui ne soit pas « on remplace le contrôleur et on réapplique les manifestes ». La réponse qui
l'inquiète est « Ingress est déprécié », parce qu'elle confond une API et un logiciel.

## Réponse en 30 secondes

Ce qui a été retiré est un contrôleur, ingress-nginx, le projet communautaire de
Kubernetes, et non l'API Ingress. Le retrait a été annoncé en novembre 2025 par le SIG
Network et le comité de réponse sécurité, et il est effectif depuis le 24 mars 2026 : plus
de version, plus de correctif, plus de correctif de sécurité, dépôt en lecture seule. Les
installations existantes continuent de fonctionner et les images restent disponibles, ce
qui rend le risque invisible. Le projet recommande de migrer vers Gateway API, ou vers un
autre ingress controller. Aucune solution n'est un remplaçant direct : il faut inventorier
les annotations, traduire avec l'outil Ingress2Gateway, puis vérifier les comportements
implicites de NGINX avant de basculer le trafic.

## Comprendre

Prends un cluster dont tous les Ingress portent `ingressClassName: nginx` et une poignée
d'annotations `nginx.ingress.kubernetes.io/...`. Rien n'y a changé le 24 mars 2026 : les
Pods du contrôleur tournent, les requêtes passent. C'est le cœur du problème, et la
déclaration officielle le dit : sans vérification volontaire, tu peux ne pas savoir que tu
es concerné avant d'être compromis. La première action est donc de chercher ces Pods, avec
la commande que donnent les annonces et que la section suivante rejoue.

Voici ce que les sources officielles établissent, dans l'ordre.

| Date | Ce qui est écrit |
|---|---|
| 11 novembre 2025 | Le SIG Network et le Security Response Committee annoncent le retrait à venir. La maintenance, « au mieux », continue jusqu'en mars 2026. |
| 29 janvier 2026 | Le Steering Committee et le Security Response Committee publient une déclaration commune : environ la moitié des environnements cloud native dépendent de l'outil, et aucune alternative n'est un remplaçant direct. |
| 27 février 2026 | Un billet détaille cinq comportements surprenants d'ingress-nginx à connaître avant de migrer. |
| 20 mars 2026 | Le SIG Network publie Ingress2Gateway 1.0, l'assistant de migration. |
| 24 mars 2026 | Le retrait est effectif, date rappelée par l'annonce de Kubernetes v1.36. |

Le périmètre est précis. Après le retrait, il n'y a plus de nouvelle version, plus de
correction de bogue et plus de mise à jour pour une faille découverte. Les déploiements
existants ne sont pas cassés, et les charts Helm comme les images restent téléchargeables.
Le dépôt GitHub du projet est archivé, et son README déconseille tout nouveau déploiement.
Le projet InGate, qui devait prendre la relève, n'a jamais atteint la maturité et a été
retiré lui aussi.

Trois confusions sont à écarter. L'API Ingress n'est pas retirée : elle est gelée, donc
sans évolution, mais stable et sans plan de suppression. NGINX, le serveur, n'est pas
concerné. Et **NGINX Ingress Controller**, le contrôleur édité par F5, est un autre projet
qui partage seulement le même moteur.

Les raisons données sont la maintenance et la sécurité. Le projet reposait depuis des
années sur une ou deux personnes, sur leur temps libre. Sa souplesse est devenue une dette,
en particulier les annotations « snippets », qui permettent d'injecter des directives NGINX
arbitraires. En mars 2025, la faille CVE-2025-1974, notée 9.8, permettait à tout ce qui
atteint le réseau des Pods de prendre le contrôle du cluster à travers ce contrôleur, qui
lit par défaut tous les Secrets.

La migration est un projet, pas une substitution. La cible recommandée est Gateway API,
avec une implémentation choisie pour sa conformité, et le projet admet aussi le passage à
un autre ingress controller. Ingress2Gateway lit les Ingress, traduit plus de trente
annotations courantes en ressources Gateway API, et signale ce qu'il ne sait pas traduire :
la relecture de ces avertissements est l'étape que ses auteurs jugent la plus critique. Les
comportements implicites sont le vrai danger. Avec ingress-nginx, une expression régulière
correspond par préfixe et sans distinction de casse, et l'annotation `use-regex` s'applique
à tous les chemins d'un hôte. De plus, `rewrite-target` active les expressions régulières,
un chemin sans barre finale est redirigé, et les URL sont normalisées avant comparaison. Une
traduction fidèle à la lettre peut donc produire des 404 là où tout passait. Le guide de
Gateway API recommande de faire tourner le nouveau contrôleur à côté de l'ancien, chacun
avec sa propre adresse, pour valider avant de basculer le DNS.

## Vérifie-le toi-même

Sur le laboratoire, où ingress-nginx n'est pas installé, rejoue la commande de détection
des annonces, puis l'inventaire qui précède toute migration.

```bash
kubectl get pods --all-namespaces --selector app.kubernetes.io/name=ingress-nginx
kubectl get ingressclass
kubectl get ingress --all-namespaces
```

- `--all-namespaces` : cherche dans tous les namespaces du cluster.
- `--selector app.kubernetes.io/name=ingress-nginx` : ne garde que les Pods qui portent ce
  label, présent dans la plupart des installations d'ingress-nginx selon les annonces.

```console
No resources found
NAME          CONTROLLER                      PARAMETERS   AGE
net-traefik   traefik.io/ingress-controller   <none>       20m
NAMESPACE   NAME       CLASS         HOSTS                ADDRESS   PORTS     AGE
demo-net    boutique   net-traefik   boutique.demo.test             80, 443   19m
demo-net    web        net-traefik   web.demo.test                  80        20m
```

Cette sortie a été relevée avec le contrôleur Traefik et les Ingress de
[[net-ingress-controleur]] et [[net-ingress-regles]] encore en place ; sur un laboratoire
neuf, les trois commandes répondent « No resources found ». Aucun Pod ingress-nginx, et une
seule classe, servie par Traefik. Sur un cluster concerné,
la première commande liste les Pods du contrôleur, et la colonne `CONTROLLER` de la
deuxième affiche `k8s.io/ingress-nginx`. La troisième donne la liste des Ingress à migrer,
dont il faut ensuite relever les annotations une par une.

## Idée reçue

« Les Ingress sont dépréciés, il faut tout réécrire en urgence. » L'urgence concerne un
logiciel, pas une API. Un Ingress servi par un contrôleur maintenu reste un choix valide,
et la documentation précise que l'API ne sera pas retirée. Ce qui est urgent, c'est de ne
plus exposer à Internet un contrôleur qui ne recevra plus aucun correctif de sécurité. La
réécriture vers Gateway API est la voie recommandée, mais elle se planifie, et changer de
contrôleur en gardant ses Ingress est une étape intermédiaire admise par l'annonce.

## Relances probables

- **Comment savoir si un cluster est concerné ?** Par la commande donnée dans les annonces,
  qui cherche les Pods portant le label `app.kubernetes.io/name=ingress-nginx` dans tous
  les namespaces, avec des droits d'administrateur. On complète par la liste des
  IngressClass et des Ingress qui les nomment.
- **Peut-on faire tourner l'ancien et le nouveau contrôleur en même temps ?** Oui, et le
  guide de migration le recommande. Chacun a sa classe et sa propre adresse externe, ce qui
  permet de tester la nouvelle configuration sans toucher au trafic de production. Le
  mécanisme des classes est décrit dans [[net-ingress-regles]].
- **Que gagne-t-on à passer à Gateway API plutôt qu'à un autre ingress controller ?** Les
  fonctions qui passaient par des annotations propres à NGINX deviennent des champs de la
  spécification, donc portables d'une implémentation à l'autre, et les rôles sont séparés.
  C'est le sujet de [[net-gateway-api]].
- **Rester sur la dernière version d'ingress-nginx est-il acceptable ?** La déclaration des
  comités répond non : rester après le retrait laisse les utilisateurs exposés à toute
  faille future, puisque aucune ne sera corrigée.

## Sources

- #link https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/ — Blog Kubernetes, « Ingress NGINX Retirement: What You Need to Know », 11 novembre 2025 : l'annonce, la maintenance jusqu'en mars 2026, ce qui s'arrête et ce qui reste disponible, les raisons, le retrait d'InGate, la recommandation de migrer.
- #link https://kubernetes.io/blog/2026/01/29/ingress-nginx-statement/ — Blog Kubernetes, « Ingress NGINX: Statement from the Kubernetes Steering and Security Response Committees », 29 janvier 2026 : environ la moitié des environnements concernés, aucun remplaçant direct, le risque de rester après le retrait.
- #link https://kubernetes.io/blog/2026/04/22/kubernetes-v1-36-release/#ingress-nginx-retirement — Blog Kubernetes, annonce de Kubernetes v1.36, section « Ingress NGINX retirement » : le retrait est effectif depuis le 24 mars 2026.
- #link https://kubernetes.io/blog/2026/02/27/ingress-nginx-before-you-migrate/ — Blog Kubernetes, « Before You Migrate: Five Surprising Ingress-NGINX Behaviors You Need to Know », 27 février 2026 : les cinq comportements implicites, et la différence entre Ingress-NGINX et NGINX Ingress de F5.
- #link https://kubernetes.io/blog/2026/03/20/ingress2gateway-1-0-release/ — Blog Kubernetes, « Announcing Ingress2Gateway 1.0 », 20 mars 2026 : plus de trente annotations traduites, les avertissements sur ce qui ne se traduit pas, la relecture comme étape critique.
- #link https://github.com/kubernetes/ingress-nginx — Dépôt kubernetes/ingress-nginx : dépôt archivé, dont le README rappelle le retrait et déconseille tout nouveau déploiement.
- #link https://gateway-api.sigs.k8s.io/guides/getting-started/migrating-from-ingress-nginx/ — Gateway API, « A Welcome Guide for Ingress-NGINX Users » : faire tourner un contrôleur Gateway API à côté d'ingress-nginx, chacun avec sa propre adresse, et les critères de choix d'une implémentation.
- #link https://kubernetes.io/blog/2025/03/24/ingress-nginx-cve-2025-1974/ — Blog Kubernetes, « Ingress-nginx CVE-2025-1974: What You Need to Know », 24 mars 2025 : la faille notée 9.8 et l'accès par défaut du contrôleur à tous les Secrets.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/ — Ingress, note d'en-tête : l'API Ingress est gelée, stable, sans plan de retrait.
