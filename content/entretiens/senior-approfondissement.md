---
id: senior-approfondissement
ordre: 4
titre: "Approfondissement : descendre jusqu'au fond de ce que tu sais"
profil: senior
duree: 60
poste: "Ingénieur SRE senior, opérateur de services de paiement d'environ quatre cents personnes"
resume: "Quatre descentes, chacune partie d'une question simple, pour trouver l'étage où le candidat cesse de savoir et voir s'il le dit, et comment il vérifierait."
---

## Le cadre

Le poste est celui d'un ingénieur SRE senior dans une équipe de huit personnes qui exploite
une dizaine de clusters pour une entreprise de services de paiement d'environ quatre cents
personnes. L'équipe est d'astreinte, et chaque incident sérieux finit par un mécanisme du
noyau ou de l'API que quelqu'un doit comprendre vite. Le jury est fait de deux SRE de
l'équipe.

Le jury ne cherche pas un candidat qui sait tout. Il cherche l'étage où le candidat cesse de
savoir, et la façon dont il le dit. Chaque descente part d'une question qu'un junior sait
traiter, puis relance jusqu'au fond. À chaque palier, ce texte indique ce que dit un
candidat mid-level, où il s'arrête, et ce qu'un senior ajoute. Un senior qui dit « là je ne
sais plus, voici comment je le vérifierais » marque des points ; un senior qui invente en
perd beaucoup.

Niveaux du livre : chaque descente part d'une question de niveau 2 ou 3 et finit au
niveau 4 ou 5, avec deux renvois de niveau 1 pour les rappels de base.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Échauffement : un incident vécu | 5 |
| 2 | Du Service au paquet qui traverse le nœud | 13 |
| 3 | De `kubectl apply` au watch et à la concurrence optimiste | 14 |
| 4 | De la limite de mémoire au cgroup et à l'OOM killer | 12 |
| 5 | Du Pod `Pending` au scheduling framework | 12 |
| 6 | Questions du candidat | 4 |

## Comment t'en servir

Cache tout ce qui suit une réplique du jury. Lis la réplique, réponds à voix haute en
chronométrant, puis compare avec la bonne réponse et le palier mid-level. Note l'étage où tu
as commencé à hésiter : c'est la question du livre à reprendre. À deux, le partenaire qui
joue le jury relance tant que tu réponds juste, et s'arrête quand tu dis que tu ne sais pas.

## Déroulé

### 1. Échauffement (5 min)

> **Jury.** Raconte-nous un incident où tu as dû descendre plus bas que d'habitude pour comprendre ce qui se passait.

**Une bonne réponse.** Je décris un incident réel en quatre temps : le symptôme vu par les
utilisateurs, la fausse piste, l'étage où j'ai trouvé la cause, et ce qui a changé ensuite.
Par exemple une API dont la latence montait par pics alors que le CPU moyen restait bas :
j'ai lu le fichier `cpu.stat` du cgroup du conteneur et trouvé un compteur de throttling qui
grimpait. Je termine par le garde-fou posé, pas par l'outil utilisé.

**Ce qui alerte.** Un incident sans cause trouvée, ou un récit où le candidat était
spectateur. Le jury veut voir quelqu'un qui a lui-même fait le geste qui a tranché.

**Relance.** « Qu'est-ce qui t'aurait permis de trouver plus vite ? » Le jury cherche une
leçon qui porte sur la méthode ou l'observabilité, pas sur la chance.

Pour travailler ce point : [[dbg-throttling-cpu]], [[res-throttling-oom]].

### 2. Du Service au paquet (13 min)

> **Jury.** Un Pod appelle un Service par son ClusterIP. Qui reçoit ce paquet ?

**Une bonne réponse.** Personne ne le reçoit au sens d'un processus. Le ClusterIP n'est
attaché à aucune interface : c'est une adresse que des règles du noyau reconnaissent sur le
nœud même du client. kube-proxy, qui tourne sur chaque nœud, surveille les Services et les
EndpointSlices et écrit ces règles. Il ne voit passer aucun paquet.

**Ce qui alerte.** « Le paquet passe par kube-proxy », ou un load balancer central imaginé
quelque part dans le cluster. C'est le palier où beaucoup de candidats mid-level
s'arrêtent avec une image fausse.

**Relance.** Le jury descend d'un étage : que font exactement ces règles.

Pour travailler ce point : [[svc-pourquoi]], [[svc-kube-proxy]].

> **Jury.** Décris ce que fait le noyau sur le premier paquet, puis sur les suivants.

**Une bonne réponse.** Sur le premier paquet, une règle reconnaît l'adresse et le port du
Service, une autre tire au sort un des Pods prêts, une dernière remplace l'adresse de
destination par celle de ce Pod : c'est une traduction d'adresse. Le suivi de connexions du
noyau, conntrack, mémorise cette traduction et l'applique aux paquets suivants et aux
réponses. La répartition se fait donc par connexion, pas par requête. Sous Linux, iptables
reste le mode par défaut, nftables est stable depuis la v1.33 et IPVS est déprécié depuis la
v1.35.

**Ce qui alerte.** Ne pas savoir que la répartition est par connexion. Le candidat
mid-level décrit souvent les règles mais ne relie pas conntrack au comportement observé.

**Relance.** « Trois Pods gRPC derrière ce Service, et un seul reçoit le trafic : pourquoi ? »
Le jury vérifie que le candidat tire lui-même la conséquence du palier précédent.

Pour travailler ce point : [[svc-kube-proxy]], [[svc-grpc-desequilibre]].

> **Jury.** Le Pod choisi est sur un autre nœud. Comment le paquet y arrive-t-il, et qui l'a rendu possible ?

**Une bonne réponse.** Kubernetes ne fait qu'énoncer le modèle : chaque Pod a une adresse
unique et joignable sans traduction. C'est le réseau de Pods, branché par l'interface CNI,
qui l'implémente. À la création du Pod, le runtime crée son namespace réseau et appelle le
plugin CNI, qui y pose une interface, une adresse et des routes. Entre nœuds, l'agent du même
fournisseur route soit directement, si le réseau sous-jacent sait router les adresses de
Pods, soit par encapsulation, ce qui impose de régler la taille maximale des paquets. Si on
me demande le chemin exact dans notre cluster, je ne le récite pas : je regarde les routes et
les interfaces sur le nœud, et la documentation du fournisseur.

**Ce qui alerte.** Attribuer le routage entre nœuds à kube-proxy. Au niveau senior, ne pas
relier le mode de routage au dimensionnement des plages d'adresses par nœud.

**Relance.** « Qu'est-ce qui borne le nombre de Pods par nœud dans ce modèle ? » La plage
attribuée à chaque nœud, décidée à la création du cluster.

Pour travailler ce point : [[svc-modele-reseau-cni]], [[pod-podspec-linux]].

### 3. De `kubectl apply` à la concurrence optimiste (14 min)

> **Jury.** Que se passe-t-il entre `kubectl apply` d'un Deployment et un conteneur qui tourne ?

**Une bonne réponse.** L'API server authentifie, autorise, passe l'objet par l'admission et
l'enregistre dans etcd. Le contrôleur de Deployments voit l'objet et crée un ReplicaSet, le
contrôleur de ReplicaSets crée les Pods sans nœud, le scheduler choisit un nœud et l'écrit
dans le Pod, et le kubelet de ce nœud fait démarrer le conteneur par le runtime. Cinq acteurs,
aucun appel direct entre eux : chacun observe l'API et écrit dans l'API.

**Ce qui alerte.** « L'API server dit au scheduler de placer le Pod. » Le mid-level connaît
la liste des acteurs ; le jury écoute surtout s'il sait que personne n'appelle personne.

**Relance.** « "Voit l'objet" : comment, concrètement ? » Le jury entre dans le watch.

Pour travailler ce point : [[arch-apply-au-conteneur]], [[arch-reconciliation]].

> **Jury.** Comment un contrôleur apprend-il qu'un objet a changé, et que veut dire « too old resource version » ?

**Une bonne réponse.** Il fait un list, qui lui rend les objets et une `resourceVersion` qui
date cet état, puis ouvre un watch à partir de cette version : une requête HTTP longue qui
lui envoie les événements ADDED, MODIFIED et DELETED dans l'ordre et sans trou. Si la
connexion tombe, il reprend à la dernière version reçue. L'API server ne garde qu'un
historique court : si la version demandée en est sortie, il répond 410 Gone, « too old
resource version », et le client doit relister. Les bookmarks rendent ce cas rare.

**Ce qui alerte.** Imaginer que le contrôleur interroge l'API en boucle. C'est souvent ici
que s'arrête un candidat mid-level : il connaît le mot « watch », pas le protocole.

**Relance.** « Qu'est-ce que ce mécanisme coûte quand un API server redémarre ? » Un senior
parle des relists simultanés de tous les clients, qui peuvent faire retomber le serveur.

Pour travailler ce point : [[arch-watch]].

> **Jury.** Le cache du contrôleur est donc en retard. Qu'est-ce qui l'empêche d'écrire une décision prise sur un état périmé ?

**Une bonne réponse.** La concurrence optimiste. Chaque objet porte une `resourceVersion` qui
change à chaque écriture. Une mise à jour renvoie la version lue ; si elle ne correspond plus,
l'API server refuse par un 409 Conflict, et le contrôleur relit et recommence. Le retard du
cache devient inoffensif parce que l'écriture est conditionnelle. Un patch, lui, ne l'est pas
par défaut : je choisis le type d'écriture selon l'intention.

**Ce qui alerte.** Parler d'un verrou dans etcd. Ou ne pas savoir qu'un patch passe toujours.

**Relance.** « Ton pipeline lit le `status` juste après avoir écrit et conclut que tout est
prêt. Où est le piège ? » Le senior compare `status.observedGeneration` à
`metadata.generation` avant de croire le `status`.

Pour travailler ce point : [[arch-concurrence-optimiste]], [[ext-controleur-garanties]].

> **Jury.** Quand tu fais `kubectl get pods`, la réponse vient-elle d'etcd ?

**Une bonne réponse.** Pas directement depuis Kubernetes 1.31. Une lecture sans
`resourceVersion` promet l'état le plus récent ; l'API server demande à etcd sa révision
courante, attend que son watch cache l'ait atteinte, puis répond depuis ce cache. Une lecture
à `resourceVersion=0` est servie depuis le cache sans ce contrôle, donc peut-être en retard.
Je ne sais pas réciter le délai exact avant que la lecture cohérente se replie sur etcd ; je
le vérifierais dans la documentation de l'API, et je regarderais le compteur
`apiserver_watch_cache_consistent_read_total` et son label `fallback` sur notre cluster.

**Ce qui alerte.** Une affirmation sûre et fausse sur ce point très fin. Ici, le jury
apprécie davantage une limite nommée avec une méthode qu'une précision inventée.

**Relance.** « Pendant une panne d'etcd, laquelle de ces deux lectures répond encore ? » La
lecture à `resourceVersion=0`, avec un état figé que rien ne signale.

Pour travailler ce point : [[arch-lectures-coherentes]], [[arch-panne-control-plane]].

### 4. De la limite de mémoire à l'OOM killer (12 min)

> **Jury.** Que se passe-t-il quand un conteneur dépasse sa limite de CPU, puis sa limite de mémoire ?

**Une bonne réponse.** Pour le CPU, rien n'est tué : le noyau accorde un quota par période de
100 millisecondes, et quand il est consommé les processus attendent la période suivante. C'est
le throttling, invisible dans les événements, lisible dans `cpu.stat`. Pour la mémoire, le
noyau ne peut pas faire attendre une allocation : au-delà de la limite, si rien ne se libère,
l'OOM killer tue, le kubelet note `OOMKilled` avec le code 137 et redémarre le conteneur selon
la `restartPolicy`.

**Ce qui alerte.** « Le kubelet tue le conteneur qui dépasse sa limite de mémoire. » Le
mid-level connaît souvent la réponse jusque-là, mais pas l'acteur qui tue.

**Relance.** « Où est écrite cette limite, physiquement ? » Le jury descend vers le cgroup.

Pour travailler ce point : [[res-throttling-oom]], [[dbg-oomkilled-codes-sortie]].

> **Jury.** Suis la limite du manifeste jusqu'au noyau.

**Une bonne réponse.** Le kubelet prépare le cgroup du Pod puis pilote le runtime par la CRI.
Le runtime traduit chaque conteneur en une spécification OCI que `runc` exécute, avec un cgroup
placé sous celui du Pod, où la limite devient `memory.max` et la limite de CPU `cpu.max`. La
request de mémoire, elle, ne limite rien : elle sert surtout au scheduler, et `memory.min` vaut
0 sur le laboratoire du livre. En cgroup v2, l'OOM killer tue tous les processus du conteneur
ensemble.

**Ce qui alerte.** Croire que la request réserve de la mémoire dans le noyau. Le candidat
mid-level s'arrête souvent à « c'est un cgroup » sans savoir où se trouve la limite.

**Relance.** « Et quand c'est le nœud entier qui manque de mémoire ? »

Pour travailler ce point : [[pod-podspec-linux]], [[res-memoire-oom-swap]].

> **Jury.** Le nœud manque de mémoire. Qui tue quoi, et selon quels critères ?

**Une bonne réponse.** Le kubelet agit d'abord : il évince des Pods entiers quand un seuil
d'éviction est franchi. S'il n'a pas le temps, l'OOM killer global du noyau choisit le
processus au score le plus haut. Le kubelet oriente ce choix par `oom_score_adj` : −997 pour
un `Guaranteed`, 1000 pour un `BestEffort`, entre les deux pour un `Burstable` selon sa
request. Des OOM kills sans éviction préalable me disent que la mémoire monte plus vite que le
kubelet n'observe, ce qui se traite par des réserves et un seuil d'éviction plus large.

**Ce qui alerte.** Confondre éviction et OOM kill, ou ignorer que la classe de QoS change
l'ordre des victimes.

**Relance.** « Le swap est-il interdit sur un nœud Kubernetes ? » Plus maintenant : stable
depuis la 1.34, désactivé pour les Pods par défaut, et en `LimitedSwap` seuls les `Burstable`
y ont droit.

Pour travailler ce point : [[res-memoire-oom-swap]], [[res-eviction]], [[res-qos]].

### 5. Du Pod `Pending` au scheduling framework (12 min)

> **Jury.** Un Pod reste `Pending`. Par quoi commences-tu ?

**Une bonne réponse.** Je regarde s'il a un nœud. S'il en a un, le scheduler a fini et le
blocage est sur le nœud : image, volume, conteneur d'init. Sinon je lis l'événement
`FailedScheduling` avec `kubectl describe pod`, qui commence par « 0/N nodes are available »
et compte les nœuds écartés pour chaque raison. S'il n'y a ni nœud ni événement, aucun
scheduler ne s'en occupe : une `schedulingGate`, ou un `schedulerName` qui n'existe pas.

**Ce qui alerte.** Conclure « manque de ressources » sans lire le message, ou ignorer le cas
sans événement.

**Relance.** « Comment le scheduler arrive-t-il à ce message ? »

Pour travailler ce point : [[sched-pod-pending]], [[sched-filtrer-noter]].

> **Jury.** Décris le cycle du scheduler pour ce Pod, et dis où tu brancherais un besoin particulier.

**Une bonne réponse.** Le scheduling framework est un cœur réduit et des plugins compilés dans
le binaire, accrochés à des points d'extension : `PreEnqueue` et `QueueSort` pour la file,
`Filter`, `Score` et `Reserve` dans le cycle de scheduling, `PreBind` et `Bind` dans le cycle
de binding. Taints, affinités, préemption sont des plugins. Pour un besoin particulier, je
commence par la configuration : pondérer des plugins ou déclarer un profil que les Pods
choisissent par `schedulerName`. Un plugin maison vient en dernier, parce qu'il faut recompiler
le scheduler à chaque version.

**Ce qui alerte.** Proposer d'emblée d'écrire un second scheduler. Le mid-level s'arrête en
général à « filtrer puis noter » et ne connaît pas les points d'extension.

**Relance.** « Aucun nœud ne passe le filtrage, mais le Pod est prioritaire. Que fait le
scheduler ? » La préemption : il cherche un nœud où retirer des Pods strictement moins
prioritaires suffit, l'inscrit dans `status.nominatedNodeName` et supprime les victimes, qui
gardent leur délai d'arrêt.

Pour travailler ce point : [[sched-framework]], [[sched-priorite-preemption]].

> **Jury.** Le scheduler devient lent sur un grand cluster. Comment trouves-tu le plugin responsable ?

**Une bonne réponse.** Je regarde la métrique `scheduler_plugin_execution_duration_seconds`
par plugin et par point d'extension, et `scheduler_pending_pods` par file pour séparer les
Pods retenus par une gate des Pods vraiment implaçables. Mon premier suspect serait l'affinité
entre Pods, coûteuse sur beaucoup de nœuds, mais c'est une hypothèse que la métrique tranche.
Si je ne connaissais pas ces métriques, je lirais celles qu'expose le scheduler et je
chercherais celles qui portent un label de plugin.

**Ce qui alerte.** Une réponse sans mesure, ou « on ajoute des réplicas au scheduler » : un
seul travaille à la fois, élu par leader election.

**Relance.** « Pourquoi un seul scheduler travaille-t-il avec trois control planes ? » Le jury
clôt la descente sur un lien avec l'architecture.

Pour travailler ce point : [[sched-framework]], [[arch-leader-election]].

### 6. Questions du candidat (4 min)

Le jury termine en demandant au candidat ce qu'il veut savoir. Une bonne question porte sur
le travail : la part d'astreinte, le dernier incident de l'équipe, ce qui est automatisé et ce
qui ne l'est pas encore.

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Profondeur | S'arrête au vocabulaire du premier palier. | Atteint le noyau ou le protocole dans au moins trois descentes. | Relie spontanément deux descentes, par exemple le cache en retard et la concurrence optimiste. |
| Justesse des mécanismes | Acteur faux : kube-proxy dans le chemin du paquet, kubelet qui tue. | Chaque étape a le bon acteur et sa cause. | Cite les conséquences d'exploitation : répartition par connexion, relist massif, ordre des victimes. |
| Honnêteté sur la limite | Invente une valeur ou un détail. | Dit « je ne sais pas » à l'étage où il ne sait plus. | Propose aussitôt la commande, la métrique ou la page qui tranche. |
| Lien avec la production | Récite sans exemple. | Relie au moins un mécanisme à un incident ou à une métrique. | Propose un garde-fou ou une alerte tirée du mécanisme. |

## Ce que le jury retient

Le jury décide sur deux choses : la profondeur moyenne atteinte, et la façon dont le candidat
a traité sa propre limite. Un candidat qui touche le fond dans deux descentes et dit clairement
où il s'arrête dans les deux autres, avec une méthode pour vérifier, est un senior défendable.
Un candidat qui va loin partout mais invente une fois inquiète davantage, parce qu'en astreinte
une certitude fausse coûte plus cher qu'un doute exprimé.
