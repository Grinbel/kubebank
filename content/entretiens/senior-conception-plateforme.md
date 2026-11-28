---
id: senior-conception-plateforme
ordre: 5
titre: "Conception : la plateforme Kubernetes de quinze équipes sur deux régions"
profil: senior
duree: 60
poste: "Ingénieur plateforme senior, éditeur de logiciel B2B d'environ trois cents personnes"
resume: "Un exercice de conception ouvert : le candidat pose ses questions, puis arbitre cluster par cluster, du multi-tenancy aux coûts, et défend une conception parmi deux possibles."
---

## Le cadre

Le poste est celui d'un ingénieur plateforme senior chez un éditeur de logiciel B2B
d'environ trois cents personnes. Quinze équipes de développement livrent des services sur
Kubernetes. L'entreprise ouvre une seconde région, et un client sensible exige par contrat
que ses données et ses traitements soient isolés de ceux des autres clients. L'équipe
plateforme compte cinq personnes.

Le jury, un architecte et un ingénieur de l'équipe, pose un énoncé volontairement flou :
« quinze équipes, deux régions, un client à isoler ; conçois la plateforme ». Il veut savoir
trois choses en sortant : le candidat cherche-t-il les contraintes avant de dessiner, sait-il
nommer le prix de chaque choix, et change-t-il d'avis quand une contrainte change. Aucune
réponse n'est la bonne. Ce texte montre deux conceptions défendables et ce qui fait préférer
l'une à l'autre.

Niveaux du livre : l'entretien mobilise surtout des questions de niveau 4, appuyées sur
des questions de niveau 3 et ouvertes sur quelques-unes de niveau 5.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Énoncé et questions du candidat | 10 |
| 2 | Découpage en clusters et multi-tenancy | 14 |
| 3 | Trafic, livraison, identité | 14 |
| 4 | Données, observabilité, mises à jour, coûts | 14 |
| 5 | Retour d'expérience et questions du candidat | 8 |

## Comment t'en servir

Cache la suite et prends une feuille. Lis l'énoncé, puis écris tes questions avant de lire
celles du texte : c'est la phase où l'on perd le plus de points. Pour chaque arbitrage, dis
ton choix à voix haute, puis son prix, puis ce qui te ferait changer d'avis. À deux, le
partenaire joue le jury, répond aux questions avec les valeurs du texte et change une
contrainte en cours de route.

## Déroulé

### 1. Énoncé et questions du candidat (10 min)

> **Jury.** Quinze équipes de développement, deux régions, une obligation d'isoler un client sensible. Conçois la plateforme Kubernetes.

**Une bonne réponse.** Avant de dessiner, je pose quelques questions, parce que chacune change
le nombre de clusters. Quelle interruption et quelle perte de données tolère-t-on si une région
tombe ? Que dit exactement le contrat du client sensible : des nœuds séparés, un cluster
séparé, un compte cloud séparé ? Les deux régions servent-elles les mêmes clients, ou chacune
les siens ? Les bases de données sont-elles déjà dans un service géré ? Qui sont les
utilisateurs de la plateforme et qu'est-ce qui les ralentit aujourd'hui ? Combien sommes-nous
pour l'exploiter ?

**Ce qui alerte.** Un candidat qui dessine trois clusters dans la première minute. Le jury en
conclut qu'il appliquera la même architecture à tous les problèmes.

**Relance.** Le jury répond, et le texte garde ces réponses pour la suite : une heure
d'interruption tolérée et cinq minutes de données perdues au plus ; le contrat exige que les
charges du client ne partagent ni nœud ni plan de contrôle avec les autres ; les deux régions
servent les mêmes clients ; les bases sont en service géré ; cinq ingénieurs plateforme.

Pour travailler ce point : [[prod-plateforme-interne]], [[prod-multi-clusters-regions]].

> **Jury.** Avec ces réponses, que retiens-tu comme contraintes dures, et qu'est-ce qui reste négociable ?

**Une bonne réponse.** L'isolation du client sensible est dure, et elle exclut le simple
namespace : sans nœud ni plan de contrôle partagé, il lui faut un cluster à lui. Une heure
d'interruption et cinq minutes de perte sont dures aussi : une sauvegarde quotidienne restaurée
ailleurs ne tient pas ces chiffres, il faut une réplication continue des données vers l'autre
région. Le reste est négociable : le nombre de clusters partagés, le modèle de livraison, le
degré de libre-service. Cinq personnes, c'est aussi une contrainte : chaque cluster de plus se
met à jour et se surveille.

**Ce qui alerte.** Traiter le contrat comme un détail de NetworkPolicy. Le jury attend qu'un
senior sache qu'un namespace laisse partagés l'API server, les CRD et le noyau des nœuds.

**Relance.** « Combien de clusters, alors ? »

Pour travailler ce point : [[prod-multi-tenancy]], [[prod-un-ou-plusieurs-clusters]].

### 2. Découpage en clusters et multi-tenancy (14 min)

> **Jury.** Combien de clusters, et sur quel critère ?

**Une bonne réponse.** Je pars du plus petit nombre possible et j'en ajoute un par raison, jamais
par équipe. Une raison d'isolation : un cluster dédié au client sensible. Une raison de région :
un cluster de production par région, plutôt qu'un cluster étiré entre les deux. Une raison
d'exploitation : un cluster hors production, pour répéter chaque montée de version ailleurs
qu'en production. Cela fait quatre clusters, voire cinq si le client sensible doit lui aussi
survivre à la perte d'une région. Je demande au jury si c'est le cas.

**Ce qui alerte.** Un cluster par équipe. Le projet publie environ trois versions mineures par
an, chacune maintenue environ un an : quinze clusters, c'est au moins quinze montées par an
pour cinq personnes.

**Relance.** Le jury répond que le client sensible accepte une seule région. Il demande ensuite
comment les quinze équipes partagent un cluster de production.

Pour travailler ce point : [[prod-un-ou-plusieurs-clusters]], [[prod-cycle-de-vie]].

> **Jury.** Quinze équipes dans un même cluster : comment les isoles-tu les unes des autres ?

**Une bonne réponse.** Ce sont des équipes d'une même entreprise, qui se font confiance : un
namespace par équipe suffit, entouré de quatre murs. Un RoleBinding qui limite l'équipe à son
namespace, un ResourceQuota et un LimitRange contre le voisin bruyant, une NetworkPolicy qui
refuse le trafic des autres namespaces, et un profil Pod Security. Je pose la règle réseau
moi-même, hors de portée des équipes, parce que le rôle `edit` permet de supprimer une
NetworkPolicy de son namespace. Si une équipe doit installer ses propres CRD, je passe à un
control plane virtuel pour elle, sans régler pour autant l'isolation des nœuds.

**Ce qui alerte.** Oublier que la NetworkPolicy appartient à l'équipe, donc ne garantit rien
contre elle. Ou oublier le LimitRange, sans lequel le quota refuse les conteneurs qui ne
déclarent pas leurs ressources.

**Relance.** « Comment l'administrateur impose-t-il une règle réseau que l'équipe ne peut pas
retirer ? » Le senior cite ClusterNetworkPolicy, une CRD du SIG Network passée en `v1beta1` fin
2026, dont le niveau `Admin` passe avant les NetworkPolicy, et vérifie d'abord que le plugin
réseau la prend en charge.

Pour travailler ce point : [[prod-multi-tenancy]], [[net-networkpolicy-limites]],
[[res-limitrange-quota]].

> **Jury.** Montre-nous ta conception au tableau, puis donne-nous une autre conception défendable.

**Une bonne réponse.** Ma conception A, que voici, donne un cluster de production à chaque
région, un cluster hors production et un cluster au client sensible. La conception B ne garde
qu'un cluster de production actif, dans la région A, avec un cluster de secours dans la région B
reconstruit depuis Git et des données répliquées, plus le cluster dédié du client. A coûte deux
clusters de production à tenir alignés mais bascule vite, parce que la région B sert déjà du
trafic. B coûte moins cher au quotidien, mais la région de secours doit obtenir sa capacité au
moment de la panne, et une procédure de bascule rarement jouée est fragile. Avec une heure
d'interruption tolérée, je défends A ; avec une journée tolérée, je défendrais B.

```diagram
type: blocks
caption: "Conception A : un cluster de production par région et un cluster dédié au client sensible. Un Argo CD gère les trois clusters partagés, un autre celui du client ; un seul flux de livraison est dessiné, vers le cluster hors production."
nodes:
  - {id: dev, label: équipes, sub: "15 équipes", at: [1, 1], style: ext}
  - {id: git, label: Git, sub: "manifestes", at: [2, 1], style: store}
  - {id: dns, label: DNS global, sub: "santé + bascule", at: [3, 1], style: ext}
  - {id: cli, label: clients, at: [4, 1], style: ext}
  - {id: hp, label: hors production, sub: "un cluster", at: [1, 2], style: muted}
  - {id: pa, label: prod région A, sub: "namespace par équipe", at: [2, 2], style: accent}
  - {id: pb, label: prod région B, sub: "namespace par équipe", at: [3, 2]}
  - {id: ps, label: client sensible, sub: "cluster dédié", at: [4, 2]}
  - {id: da, label: base primaire, sub: "service géré A", at: [2, 3], style: store}
  - {id: db, label: réplique, sub: "service géré B", at: [3, 3], style: store}
  - {id: ds, label: base dédiée, at: [4, 3], style: store}
groups:
  - {label: "région A", from: [2, 2], to: [2, 3]}
  - {label: "région B", from: [3, 2], to: [3, 3]}
edges:
  - dev -> git: merge
  - git --> hp: Argo CD
  - cli -> dns
  - dns -> pa
  - dns -> pb
  - cli -> ps: entrée dédiée
  - pa -- da
  - pb -- db
  - ps -- ds
  - da -> db: async
```

**Ce qui alerte.** Une seule conception, présentée comme évidente. Le jury veut entendre la
contrainte qui ferait basculer le choix.

**Relance.** « Et le trafic, comment entre-t-il dans ces clusters ? »

Pour travailler ce point : [[prod-multi-clusters-regions]], [[ops-reprise-apres-sinistre]].

### 3. Trafic, livraison, identité (14 min)

> **Jury.** Comment le trafic entre-t-il, et comment quinze équipes partagent-elles l'entrée ?

**Une bonne réponse.** Entre les régions, un DNS ou un load balancer global avec contrôle de
santé envoie les clients vers une région saine ; je compte le TTL des enregistrements dans le
temps de bascule. Dans chaque cluster, j'utilise Gateway API : l'équipe plateforme possède une
Gateway partagée, et chaque équipe attache ses HTTPRoute depuis son namespace. Le listener
restreint `allowedRoutes` par nom de namespace, parce que `from: All` laisserait n'importe
quelle équipe revendiquer un nom d'hôte. Le client sensible a sa propre entrée, dans son
cluster.

**Ce qui alerte.** Un Ingress par équipe avec un load balancer chacun, sans réflexion sur le
coût ni sur la propriété des noms d'hôte.

**Relance.** « Une Gateway commune ou une par équipe ? » La commune économise des load
balancers et centralise les certificats, celle par équipe limite la portée d'une erreur.

Pour travailler ce point : [[net-gateway-avance]], [[net-gateway-api]], [[net-trajet-requete]].

> **Jury.** Comment les équipes livrent-elles, et qui détient les droits sur les clusters ?

**Une bonne réponse.** En GitOps : les manifestes sont dans Git et Argo CD les applique. Je
choisis une instance d'Argo CD par niveau de confiance plutôt qu'un hub unique : une pour les
clusters partagés, une dans le cluster du client sensible, qui ne détient ainsi aucun jeton
vers les autres. Chaque équipe a un AppProject qui borne ses dépôts, ses namespaces de
destination et les types d'objets permis, et le projet `default`, qui autorise tout, est vidé.
Les droits des personnes passent par le RBAC d'Argo CD, branché sur les groupes du fournisseur
d'identité.

**Ce qui alerte.** Un Argo CD central qui gère aussi le cluster isolé. Sa compromission
atteindrait alors le client que le contrat demande d'isoler.

**Relance.** « Quel est le prix de ton choix ? » Plusieurs instances à mettre à jour et pas de
vue d'ensemble unique ; en échange, aucune connexion entrante vers le cluster isolé et une mise
à jour d'Argo CD testable sur un périmètre à la fois.

Pour travailler ce point : [[gitops-multi-cluster]], [[gitops-appproject]],
[[gitops-panne-compromission]].

> **Jury.** Comment les humains et les applications prouvent-ils leur identité ?

**Une bonne réponse.** Les humains passent par le fournisseur d'identité OIDC de l'entreprise,
déclaré dans la configuration d'authentification de l'API server, et RBAC s'appuie sur les
groupes du jeton. Je demande qui peut modifier ces groupes chez le fournisseur, parce que s'y
ajouter revient à devenir administrateur. Les applications n'ont pas de secret statique vers le
cloud : leur jeton de ServiceAccount projeté est échangé contre des identifiants temporaires,
avec une règle de confiance limitée à un émetteur, une audience et un sujet exact. Les secrets
restants vivent dans un coffre, recopiés par External Secrets Operator ou montés par le Secrets
Store CSI Driver.

**Ce qui alerte.** Des kubeconfig à certificat client distribués aux développeurs, ou une
clé d'accès cloud dans un Secret.

**Relance.** « Ton coffre tombe : qu'est-ce qui s'arrête ? » Avec le pilote CSI, chaque
démarrage de Pod appelle le coffre, donc sa disponibilité entre dans celle des applications ;
avec External Secrets Operator, le Secret est un objet ordinaire déjà rangé dans le cluster,
donc j'en déduis que les Pods démarrent encore et que seule la mise à jour depuis le coffre
s'arrête.

Pour travailler ce point : [[acc-oidc-identite-workload]], [[cfg-secrets-production]].

### 4. Données, observabilité, mises à jour, coûts (14 min)

> **Jury.** Une équipe veut sa base PostgreSQL dans le cluster. Que réponds-tu ?

**Une bonne réponse.** Ici les bases sont déjà en service géré et la plateforme compte cinq
personnes, donc le défaut reste le service géré. J'accepterais une base dans le cluster avec
un operator éprouvé, et seulement si l'équipe a déjà restauré une sauvegarde de cet operator,
chronométrée, sur un cluster vide. Sans operator qui promeut une réplique, la perte d'un nœud
coûte des minutes : ses Pods tolèrent le taint `unreachable` pendant 300 secondes par défaut,
et un Pod de StatefulSet n'est pas recréé tant que l'ancien n'est pas confirmé arrêté.

**Ce qui alerte.** « Un StatefulSet suffit. » Il donne une identité et un volume stables, pas
la bascule ni la sauvegarde.

**Relance.** « Et la perte de cinq minutes au plus, avec une réplication asynchrone ? » Le
candidat doit dire qu'elle perd les dernières écritures à la bascule, et que l'écart de
réplication devient un indicateur à surveiller.

Pour travailler ce point : [[prod-applications-a-etat]], [[sto-base-de-donnees]].

> **Jury.** Comment sais-tu que ta plateforme va bien, et sur quoi fais-tu sonner une alerte ?

**Une bonne réponse.** Je pars de l'utilisateur. Pour la plateforme, l'utilisateur est le
développeur, donc mes indicateurs sont la disponibilité et la latence de l'API server et le
délai de démarrage d'un Pod. Je fixe un objectif, par exemple 99,9 % sur trente jours, soit un
budget d'erreur de 43 minutes par mois, et je n'alerte que quand ce budget se consume trop vite.
CPU, redémarrages et état des objets servent au diagnostic. Pour les services des équipes, je
mesure au load balancer, parce qu'une requête qui n'atteint jamais l'application n'apparaît pas
dans ses métriques.

**Ce qui alerte.** Une alerte par métrique de nœud. Une équipe de cinq réveillée pour un CPU à
90 % ne tiendra pas l'astreinte.

**Relance.** « Pourquoi pas 99,99 % ? » Quatre minutes par mois, moins que le temps de réaction
d'un humain : il faudrait une réparation automatique.

Pour travailler ce point : [[prod-observabilite-slo]], [[dbg-metriques-qui-mesure]].

> **Jury.** Quatre clusters à mettre à jour : quel rythme, quel ordre ?

**Une bonne réponse.** Une montée de version mineure par publication, quelques semaines après sa
sortie, plutôt qu'un rattrapage annuel : on ne saute pas de version mineure, et attendre
concentre le même travail sur un cluster qui n'a plus de correctifs. L'ordre : hors production,
puis le cluster de la région B, puis la région A, puis le cluster du client. Dans chaque
cluster, le control plane d'abord, les nœuds ensuite, selon la politique d'écart de versions.
Avant chaque montée, je cherche les API dépréciées encore appelées grâce à la métrique de l'API
server.

**Ce qui alerte.** « On met à jour quand c'est nécessaire. » C'est la recette d'un cluster qui
expire : sur un cluster kubeadm, les certificats du control plane durent un an et ne se
renouvellent d'eux-mêmes qu'à la montée de version ; sinon, il faut `kubeadm certs renew` à
la main.

**Relance.** « Pourquoi la région B avant la région A ? » Parce qu'en conception A, la
région B peut absorber le trafic si la montée tourne mal, et le DNS global la retire le temps
de la réparation.

Pour travailler ce point : [[prod-cycle-de-vie]], [[ops-mise-a-jour-sans-interruption]],
[[acc-pki-certificats]].

> **Jury.** Six mois plus tard, la facture a doublé à trafic constant. Où cherches-tu ?

**Une bonne réponse.** On paie des nœuds, et un nœud est plein quand la somme des requests
atteint son allouable, même si rien n'y consomme. Je mesure d'abord l'écart entre requests et
consommation, avec les recommandations d'un VerticalPodAutoscaler en mode `Off`. Ensuite je
remplis les nœuds avec un autoscaler qui consolide, puis je suis la demande avec un
HorizontalPodAutoscaler. En conception A, j'ajoute une question : la région B porte-t-elle la
capacité complète en permanence ? C'est le prix que j'ai choisi de payer pour basculer vite, et
je le montre dans le budget au lieu de le découvrir.

**Ce qui alerte.** Baisser toutes les requests de mémoire d'un coup : un Pod qui dépasse sa
request est parmi les premiers évincés quand le nœud manque de mémoire.

**Relance.** « Quel quota donnes-tu à chaque équipe ? » Le jury vérifie que le candidat relie
coûts et multi-tenancy par le ResourceQuota.

Pour travailler ce point : [[prod-capacite-couts]], [[res-vpa]], [[res-ca-karpenter]].

### 5. Retour d'expérience et questions du candidat (8 min)

> **Jury.** Le client sensible exige maintenant de pouvoir survivre à la perte d'une région. Qu'est-ce qui change dans ta conception ?

**Une bonne réponse.** Un cinquième cluster, dédié au client, dans la région B, avec sa base
répliquée et sa propre entrée derrière le DNS global. Il faut le compter dans le rythme de mise
à jour et dans l'astreinte : pour cinq personnes, cinq clusters commencent à peser, et je
proposerais d'automatiser la création d'un cluster avant d'en ajouter un sixième. Je n'ai pas
d'avis tranché sur le délai de restauration du service géré dans la région B : je le
mesurerais par un exercice de bascule avant de le promettre au client.

**Ce qui alerte.** Ajouter le cluster sans parler de ce qu'il coûte, ou promettre un délai de
bascule jamais mesuré.

**Relance.** « As-tu déjà vécu une bascule de région, réelle ou en exercice ? » Le jury
attend un récit précis : ce qui a pris le plus de temps, et ce qui a été corrigé ensuite.

Pour travailler ce point : [[ops-reprise-apres-sinistre]], [[prod-ha-multi-zones]].

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Questions avant conception | Dessine tout de suite. | Demande RTO, RPO, nature du contrat et taille de l'équipe. | Explique comment chaque réponse change le nombre de clusters. |
| Arbitrages | Choix sans prix. | Chaque choix avec son coût et son alternative. | Nomme la contrainte qui ferait basculer vers l'autre conception. |
| Isolation et sécurité | Namespace pour le client sensible. | Cluster dédié, Argo CD séparé, identité sans secret statique. | Mesure le rayon d'action d'une compromission pour chaque composant partagé. |
| Exploitation dans la durée | Ignore mises à jour et coûts. | Rythme de mise à jour, SLO de plateforme, mesure des requests. | Relie la charge récurrente à la taille de l'équipe et propose quoi automatiser. |
| Adaptation | Défend la conception initiale contre la nouvelle contrainte. | Ajuste et chiffre le changement. | Dit ce qu'il mesurerait avant de promettre. |

## Ce que le jury retient

La décision tient aux dix premières minutes et à la dernière question. Un candidat qui
interroge les contraintes, choisit une conception en disant ce qu'elle coûte, puis la modifie
calmement quand le jury change une donnée, montre exactement ce qu'on attend d'un ingénieur
plateforme senior. Le jury ne note pas le choix entre A et B : il note la qualité de la
justification et l'honnêteté sur ce qui n'a pas encore été mesuré.
