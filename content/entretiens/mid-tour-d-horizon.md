---
id: mid-tour-d-horizon
ordre: 1
titre: "Tour d'horizon : de l'architecture au premier incident"
profil: mid
duree: 45
poste: "Ingénieur DevOps ou cloud, éditeur de logiciel d'environ cent cinquante personnes"
resume: "Le premier entretien technique classique : le jury parcourt l'architecture, les Pods, les Deployments, les Services, la configuration et le stockage, puis termine par une courte mise en situation, en montant d'un cran à chaque relance."
---

## Le cadre

L'entreprise édite un logiciel de gestion vendu en ligne. Ses applications tournent sur
deux clusters Kubernetes gérés chez un fournisseur de cloud, administrés par une équipe
plateforme de quatre personnes. Le poste rejoint cette équipe. Le jury est composé d'un
ingénieur de l'équipe et de son responsable.

En sortant de la salle, le jury veut pouvoir répondre à trois questions. Le candidat
a-t-il un modèle mental juste du cluster, ou seulement une liste de commandes ? Sait-il
expliquer simplement les objets de tous les jours ? Quand quelque chose casse, a-t-il une
méthode ?

Niveaux du livre : l'entretien mobilise surtout des questions de niveau 1 et 2 ; les
quelques renvois de niveau 3 à 5 sont des lectures d'approfondissement, pas des attendus.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Échauffement : architecture | 7 |
| 2 | Pods et Deployments | 10 |
| 3 | Services et DNS | 8 |
| 4 | Configuration et stockage | 10 |
| 5 | Mise en situation et incident vécu | 8 |
| 6 | Questions du candidat | 2 |

## Comment t'en servir

Cache tout ce qui suit la première réplique du jury. Lis la question, réponds à voix
haute comme si tu étais dans la salle, puis découvre la bonne réponse et compare. Le mieux
est de le faire à deux : l'un joue le jury, lit les relances et coupe quand la réponse
s'égare. Pour chaque question, demande-toi si ta réponse était de niveau 1 ou de niveau 2 :
plusieurs questions montrent la différence.

## Déroulé

### 1. Échauffement : architecture (7 min)

> **Jury.** Pour commencer, décris-moi les composants d'un cluster Kubernetes.

**Une bonne réponse.** Je sépare le control plane, qui décide, des nœuds, qui exécutent.
Côté control plane, il y a l'API server, par lequel tout passe, etcd qui garde l'état,
le scheduler qui choisit un nœud pour chaque Pod, et le controller manager qui fait
tourner les boucles de réconciliation. Sur chaque nœud, le kubelet pilote le container
runtime, containerd par exemple, et kube-proxy programme les règles des Services. Ce qui
compte, c'est qu'aucun composant n'en commande un autre : tous lisent et écrivent dans
l'API server.

**Ce qui alerte.** Une liste de noms sans rôle, ou un « le master envoie les ordres aux
nœuds » : le jury en déduit que le candidat a appris la liste, pas le fonctionnement.

**Relance.** « Tu dis que personne ne commande personne : montre-le-moi avec un
exemple. » Le jury vérifie que la phrase n'est pas récitée.

Pour travailler ce point : [[arch-composants]].

> **Jury.** Justement : je tape `kubectl apply` sur un Deployment. Que se passe-t-il jusqu'au conteneur qui tourne ?

**Une bonne réponse.** L'API server authentifie la requête, vérifie mes droits, passe
l'objet par l'admission et l'enregistre dans etcd ; il répond à ce moment-là, alors que
rien ne tourne encore. Le contrôleur de Deployments voit l'objet et crée un ReplicaSet.
Le contrôleur de ReplicaSets voit ce ReplicaSet et crée les Pods, sans nœud. Le
scheduler voit des Pods sans nœud et écrit son choix dans chacun. Le kubelet du nœud
choisi voit un Pod qui lui est attribué, fait créer le sandbox, tirer l'image et démarrer
le conteneur, puis rapporte l'état. Chacun réagit à un objet apparu dans l'API.

**Ce qui alerte.** « kubectl se connecte au nœud et lance le conteneur. » C'est la
réponse de quelqu'un qui n'a jamais eu à chercher pourquoi un déploiement ne fait rien.

**Relance.** « Et à quoi ça te sert, de savoir ça, quand un déploiement ne fait rien ? »
La bonne réponse : la chaîne dit où chercher. Pas de ReplicaSet, pas de Pod, Pod sans
nœud, Pod qui ne démarre pas : chaque étage a son coupable.

Pour travailler ce point : [[arch-apply-au-conteneur]], [[arch-reconciliation]].

### 2. Pods et Deployments (10 min)

> **Jury.** Qu'est-ce qu'un Pod, et pourquoi Kubernetes ne manipule-t-il pas directement des conteneurs ?

**Une réponse de niveau 1.** « Un Pod, c'est un ou plusieurs conteneurs qui tournent
ensemble sur le même nœud. » C'est juste, et ça s'arrête là.

**Une bonne réponse, de niveau 2.** Un Pod est la plus petite unité que Kubernetes place
et fait tourner : un ou plusieurs conteneurs qui partagent le même namespace réseau, donc
la même adresse et le même `localhost`, et qui peuvent partager des volumes. Kubernetes a
besoin d'une unité qui se place en un bloc, reçoit une seule adresse et disparaît d'un
bloc. Le contexte partagé est tenu par le conteneur `pause`, créé en premier : c'est pour
cela qu'un conteneur peut redémarrer sans que le Pod change d'adresse. En pratique, un
Pod porte presque toujours un seul conteneur applicatif, avec au besoin des auxiliaires.

La différence entre les deux : la seconde dit ce qui est partagé, pourquoi l'unité
existe, et ce que ça change en exploitation.

**Ce qui alerte.** « Un Pod, c'est un conteneur. » Ou mettre l'application et sa base de
données dans le même Pod « pour qu'elles soient proches ».

**Relance.** « Deux conteneurs du même Pod veulent partager des fichiers. Comment ? » Le
jury attend un volume `emptyDir` monté dans les deux, et la précision que le système de
fichiers n'est pas partagé par défaut, contrairement au réseau.

Pour travailler ce point : [[pod-definition]], [[pod-partage]].

> **Jury.** Pourquoi écrit-on un Deployment et pas directement des Pods, ou un ReplicaSet ?

**Une bonne réponse.** Un Pod seul n'est recréé par personne s'il disparaît. Le
ReplicaSet garde en vie un nombre fixe de Pods identiques : il répond à « combien ».
Le Deployment répond à « quelle version, et à quel rythme la remplacer » : il crée un
ReplicaSet par version du modèle de Pod et règle leur taille pour passer de l'un à
l'autre. Écrire un ReplicaSet à la main, c'est perdre les mises à jour progressives et
le retour arrière.

**Ce qui alerte.** Ne pas savoir qu'un Deployment crée des ReplicaSets : le candidat sera
perdu au premier rollout bloqué.

**Relance.** « Je change l'image du Deployment. Raconte-moi le rolling update. »

Pour travailler ce point : [[wl-deployment-replicaset-pod]].

> **Jury.** Raconte-moi ce rolling update. Qu'est-ce qui décide de son rythme ?

**Une réponse de niveau 1.** « Kubernetes remplace les Pods un par un, sans coupure. »

**Une bonne réponse, de niveau 2.** Le Deployment crée un nouveau ReplicaSet et déplace
les réplicas de l'ancien vers le nouveau par petits pas. `maxSurge` borne le nombre de
Pods en plus, `maxUnavailable` le nombre qui peuvent manquer, 25 % chacun par défaut. Et
le contrôleur n'avance que lorsque les nouveaux Pods sont prêts : c'est la readiness
probe qui cadence le rollout. Sans sonde, un conteneur est compté prêt dès qu'il a
démarré ; une sonde absente, ou qui ne teste pas vraiment l'application, laisse donc le
rollout aller au bout avec une version qui ne répond pas.

**Ce qui alerte.** « Un par un » sans parler de readiness : le candidat croit le
rolling update sûr par nature.

**Relance.** « Tu parles de readiness probe : quelle différence avec la liveness ? »

Pour travailler ce point : [[wl-rolling-update]].

> **Jury.** Liveness, readiness, startup : à quoi sert chacune ?

**Une bonne réponse.** Les trois sont des tests du kubelet, mais leurs conséquences
diffèrent. Une readiness en échec retire le Pod des Services, sans rien redémarrer. Une
liveness en échec répété tue le conteneur, qui redémarre. La startup suspend les deux
autres tant que l'application démarre, et tue le conteneur si le démarrage dure trop. Le
piège que je connais : une liveness trop sensible, ou qui teste une base de données,
transforme une lenteur passagère en redémarrages en chaîne. Je ne mets pas la même URL
partout.

**Ce qui alerte.** « On met la même URL `/health` pour les trois. »

**Relance.** « Un de tes Pods est en `CrashLoopBackOff`. Qu'est-ce que ça veut dire ? »
Le jury attend : le conteneur échoue, le kubelet le relance avec un délai qui double
jusqu'à cinq minutes, et la cause est dans `kubectl logs --previous` et le code de
sortie, pas dans l'état lui-même.

Pour travailler ce point : [[pod-probes]], [[pod-crashloopbackoff]].

### 3. Services et DNS (8 min)

> **Jury.** Pourquoi a-t-on besoin d'un Service ? Les Pods ont déjà une adresse IP.

**Une réponse de niveau 1.** « Pour exposer l'application et répartir la charge. »

**Une bonne réponse, de niveau 2.** Parce que l'adresse d'un Pod meurt avec lui : à
chaque déploiement, panne de nœud ou mise à l'échelle, les adresses changent. Le Service
donne une adresse stable et un nom DNS à un groupe de Pods, qu'il désigne par un
sélecteur de labels, jamais par leurs adresses. Le control plane tient à jour la liste
des Pods qui portent ces labels, dans des EndpointSlices, et kube-proxy répartit les
connexions entre ceux qui sont prêts. Le client ne connaît qu'un nom.

La seconde réponse explique le problème que le Service résout et le mécanisme du
sélecteur, ce qui prépare toutes les questions de dépannage qui suivent.

**Ce qui alerte.** Penser que le Service liste des adresses de Pods écrites à la main, ou
qu'il envoie du trafic aux Pods qui ne sont pas prêts.

**Relance.** « Quels types de Service connais-tu, et lequel pour exposer une API sur
Internet ? »

Pour travailler ce point : [[svc-pourquoi]], [[svc-endpointslice]].

> **Jury.** Quels types de Service, et lequel pour une API publique ?

**Une bonne réponse.** ClusterIP, le défaut, n'est joignable que depuis le cluster.
NodePort ajoute un port sur chaque nœud. LoadBalancer ajoute un load balancer externe
demandé au fournisseur de cloud. Les trois s'emboîtent. ExternalName est à part : un
simple alias DNS. Pour une API HTTP publique, je ne crée pas un LoadBalancer par
application : je mets mes applications en ClusterIP, derrière un Ingress ou une Gateway,
elle-même exposée par un seul LoadBalancer.

**Ce qui alerte.** Un NodePort par application en production, ouvert sur Internet.

**Relance.** « Un Pod du namespace `facturation` appelle `web`. Comment ce nom est-il
résolu, et que se passe-t-il si `web` est dans un autre namespace ? »

Pour travailler ce point : [[svc-types]], [[net-ingress-controleur]].

**Une bonne réponse à la relance.** Chaque Service a un nom `web.namespace.svc.cluster.local` que
CoreDNS résout vers sa ClusterIP. Le kubelet écrit dans le `/etc/resolv.conf` de chaque
Pod l'adresse de CoreDNS et une liste de domaines de recherche qui commence par le
namespace du Pod. Le nom court `web` ne trouve donc que les Services de mon namespace.
Pour un autre namespace, j'écris `web.autre-namespace`.

**Ce qui alerte.** Croire que `web` trouve un Service dans n'importe quel namespace.

**Relance.** On passe à la configuration.

Pour travailler ce point : [[svc-dns-noms]].

### 4. Configuration et stockage (10 min)

> **Jury.** ConfigMap ou Secret : quelle différence, au fond ?

**Une réponse de niveau 1.** « Le Secret, c'est pour les mots de passe, il est chiffré. »
La première moitié est juste, la seconde est fausse.

**Une bonne réponse, de niveau 2.** Les deux rangent des clés-valeurs hors de l'image et
se consomment de la même façon. La différence est dans le traitement : les valeurs d'un
Secret sont encodées en base64, `describe` ne les affiche pas, le kubelet les garde en
mémoire, et les droits se règlent à part. Mais base64 n'est pas un chiffrement : le
Secret est stocké en clair dans etcd sauf si l'administrateur active le chiffrement au
repos. La vraie protection, c'est le RBAC, en sachant que le droit `list` sur les
Secrets donne leur contenu et que quiconque crée un Pod dans le namespace peut y monter
n'importe quel Secret.

**Ce qui alerte.** « Le Secret est chiffré » : c'est l'erreur qui fait commiter des
Secrets dans Git.

**Relance.** « Je modifie un ConfigMap utilisé par mon application. Quand le voit-elle ? »

Pour travailler ce point : [[cfg-configmap-ou-secret]], [[cfg-secret-base64]].

> **Jury.** Je modifie le ConfigMap. Quand l'application voit-elle la nouvelle valeur ?

**Une bonne réponse.** Ça dépend de la porte d'entrée. En variable d'environnement,
jamais : la valeur est fixée au démarrage du processus, il faut recréer le Pod. En
volume, le kubelet réécrit le fichier sans redémarrage, avec un délai qui va jusqu'à une
minute et demie, mais encore faut-il que l'application relise son fichier. Et le
Deployment ne relance rien de lui-même, puisque le ConfigMap ne fait pas partie du modèle
de Pod : soit je lance `kubectl rollout restart`, soit je fais dépendre le modèle du
contenu, avec le suffixe d'empreinte de Kustomize ou une annotation de somme SHA-256 dans
Helm.

**Ce qui alerte.** « Tout de suite, Kubernetes redémarre les Pods. »

**Relance.** « Ton application doit garder des fichiers entre deux redémarrages.
Comment ? »

Pour travailler ce point : [[cfg-env-ou-volume]], [[cfg-rollout-configmap]].

> **Jury.** Ton application doit garder ses fichiers. Explique-moi PV, PVC et StorageClass.

**Une bonne réponse.** Ce que le conteneur écrit dans son propre système de fichiers
disparaît au redémarrage ; un `emptyDir` survit au redémarrage mais pas à la suppression
du Pod. Pour durer, il faut un volume persistant. Le PV est le stockage réel, objet du
cluster. Le PVC est ma demande, une taille et un mode d'accès, dans mon namespace, et le
Pod ne cite que le PVC. La StorageClass nomme le provisioner qui fabrique un PV à la
demande. Chacun son rôle : l'administrateur définit les classes, le développeur réclame,
le Pod ignore le stockage réel.

**Ce qui alerte.** Proposer `hostPath` : la donnée reste sur un nœud et ne suit pas le Pod.

**Relance.** « Je passe ce Deployment à trois réplicas sur un volume `ReadWriteOnce`.
Que se passe-t-il ? » Il n'y a pas une seule bonne réponse : le jury attend que le
candidat sache que RWO limite à un nœud et non à un Pod, que les réplicas placés sur
d'autres nœuds ne pourront pas monter le volume, et qu'une application à état se pose
plutôt en StatefulSet avec un volume par réplica. Une réponse honnête qui dit « je
vérifierais sur quels nœuds les Pods atterrissent » est bien reçue.

Pour travailler ce point : [[sto-ephemere-persistant]], [[sto-pv-pvc-storageclass]],
[[sto-modes-acces]], [[sto-multi-attach]].

### 5. Mise en situation et incident vécu (8 min)

> **Jury.** On déploie une nouvelle version, et vingt minutes après le rollout n'a pas avancé. Les anciens Pods répondent toujours. Que fais-tu ?

**Une bonne réponse.** Je ne touche à rien avant d'avoir lu. Le rollout bloqué ne casse
rien tout de suite, les bornes gardent les anciens Pods. Je regarde `kubectl rollout
status` et les conditions du Deployment : après `progressDeadlineSeconds`, dix minutes
par défaut, `Progressing` passe à `False` avec `ProgressDeadlineExceeded`, sans retour
arrière automatique. Puis je descends : `kubectl get rs` pour voir si le nouveau
ReplicaSet a créé ses Pods, `kubectl get pods` pour leur état, `kubectl describe pod`
pour les événements. Erreur d'image, plantage, sonde en échec ou `Pending` : chaque état
désigne sa cause. Ensuite je corrige, ou je fais un `rollout undo` si la production
souffre.

**Ce qui alerte.** « Je supprime les Pods », ou « je fais un rollback » sans avoir lu la
cause : la prochaine version cassera de la même façon.

**Relance.** « Le Pod est `Running` mais `0/1`. Que lis-tu ? » Réponse attendue :
`describe`, qui donne le message exact de la readiness probe, souvent un port ou un
chemin faux. C'est le sujet de l'entretien « Dépannage en direct ».

Pour travailler ce point : [[wl-rollout-bloque]], [[dbg-methode]].

> **Jury.** Raconte-moi un incident que tu as vécu sur Kubernetes, ou sur autre chose si tu n'en as pas.

**Une bonne réponse.** Il n'y a pas de réponse modèle : le jury écoute la structure. Le
symptôme vu par les utilisateurs, ce que j'ai regardé en premier et pourquoi, la fausse
piste, la cause réelle, la correction, puis ce qui a changé ensuite pour que ça ne se
reproduise pas : une alerte, une sonde, une revue. Je dis clairement ce que j'ai fait
moi-même et ce que l'équipe a fait.

**Ce qui alerte.** Un récit sans cause trouvée, ou où la faute est toujours chez les
autres. Inventer un incident se voit aux relances.

**Relance.** « Qu'est-ce que tu ferais différemment aujourd'hui ? »

Pour travailler ce point : [[prod-incidents-garde-fous]].

> **Jury.** Dernière question technique : comment un nœud passe-t-il `NotReady`, et combien de temps avant que ses Pods soient recréés ailleurs ?

**Une bonne réponse.** C'est la question où « je ne sais pas, voici comment je
chercherais » vaut mieux qu'un chiffre inventé. Je sais que le kubelet signale
régulièrement sa présence, que le control plane marque le nœud `NotReady` quand ces
signaux s'arrêtent, et que les Pods portent des tolérances de 300 secondes sur les
taints `not-ready` et `unreachable`, visibles dans un `kubectl describe pod`. Pour le
détail des délais, j'irais lire la question du livre et la documentation sur les
heartbeats des nœuds.

**Ce qui alerte.** Un chiffre affirmé avec aplomb et faux.

**Relance.** Le jury passe aux questions du candidat.

Pour travailler ce point : [[dbg-noeud-notready]], [[sched-taints-tolerations]].

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Modèle mental | Liste de composants sans rôle | Chaîne apply → conteneur, réconciliation | Utilise la chaîne pour localiser une panne |
| Objets de base | Définitions récitées | Dit ce qui est partagé, qui crée quoi | Relie Deployment, readiness et rythme du rollout |
| Services et réseau | « Ça expose l'appli » | Sélecteur, EndpointSlices, DNS du namespace | Pense au lien Service, readiness et EndpointSlice en dépannage |
| Configuration et secrets | « Le Secret est chiffré » | base64, RBAC, chiffrement au repos | Rollout piloté par le contenu de la configuration |
| Méthode de dépannage | Supprime ou relance d'abord | Lit get, describe, logs dans l'ordre | Dit ce qu'il ne sait pas et comment il chercherait |

## Ce que le jury retient

À ce niveau, le jury ne compte pas les définitions justes : il regarde si le candidat
relie les objets entre eux. Celui qui explique que la readiness cadence le rollout, que
le Service ne suit que les Pods prêts et que le ConfigMap ne relance rien a un modèle
qui tiendra en astreinte. Un « je ne sais pas » bien construit ne coûte rien ; une
affirmation fausse et sûre d'elle coûte cher.
