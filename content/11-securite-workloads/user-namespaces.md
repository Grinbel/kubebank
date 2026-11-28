---
id: sec-user-namespaces
titre: "Que change `hostUsers: false`, et que protègent les user namespaces ?"
niveau: 4
tags: [user-namespaces, isolation, root, noyau]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste si tu suis l'actualité de la sécurité des conteneurs et si tu comprends ce
que « root dans le conteneur » veut dire pour le nœud. Il attend le mécanisme de
traduction des identifiants, ce qu'il neutralise et ce qu'il laisse intact. La réponse
qui l'inquiète confond user namespace et namespace Kubernetes, ou y voit un remplaçant de
toutes les autres protections.

## Réponse en 30 secondes

Par défaut, l'utilisateur root d'un conteneur est le même UID 0 que root sur le nœud :
s'il sort du conteneur, il est root sur la machine. Un user namespace est une cloison du
noyau Linux qui traduit les identifiants. Avec `hostUsers: false` dans le Pod, le kubelet
réserve à ce Pod une plage d'UID du nœud que personne d'autre n'utilise. Le processus se
voit root, peut installer des paquets, mais le nœud le connaît comme un utilisateur sans
privilège, et ses capabilities ne valent que dans son namespace. Une évasion donne donc
un compte ordinaire au lieu de root. La fonctionnalité est stable depuis Kubernetes 1.36.
Elle exige un noyau, un runtime et des systèmes de fichiers récents, et elle interdit
`hostNetwork`, `hostPID` et `hostIPC`.

## Comprendre

Prends un Pod ordinaire du laboratoire. Dans son conteneur, le fichier
`/proc/self/uid_map` contient `0 0 4294967295` : l'UID 0 du conteneur correspond à
l'UID 0 du nœud, et ainsi de suite pour tous les identifiants. Il n'y a aucune
traduction. Dans un Pod créé avec `hostUsers: false`, la documentation montre une ligne
de la forme `0 833617920 65536` : l'UID 0 du conteneur correspond à l'UID 833617920 du
nœud, pour une plage de 65536 identifiants. Le même processus est root d'un côté et un
inconnu sans droit de l'autre.

```diagram
type: blocks
caption: Sans user namespace, root du conteneur est root du nœud. Avec hostUsers false, le noyau traduit chaque identifiant vers une plage réservée au Pod.
nodes:
  - {id: c1, label: "Pod A : root", sub: "hostUsers: false", at: [1, 1], style: accent}
  - {id: c2, label: "Pod B : root", sub: "hostUsers: false", at: [1, 2]}
  - {id: c3, label: "Pod C : root", sub: "réglage par défaut", at: [1, 3]}
  - {id: h1, label: UID 833617920, sub: "aucun privilège", at: [3, 1]}
  - {id: h2, label: une autre plage, sub: "disjointe de celle de A", at: [3, 2]}
  - {id: h3, label: UID 0, sub: "root du nœud", at: [3, 3], style: muted}
groups:
  - {label: "vu du conteneur", from: [1, 1], to: [1, 3]}
  - {label: "vu du nœud", from: [3, 1], to: [3, 3]}
edges:
  - c1 -> h1: traduit par le noyau
  - c2 -> h2: traduit par le noyau
  - c3 -> h3: aucune traduction
```

Un user namespace est l'une des cloisons que le noyau Linux propose pour isoler un
groupe de processus, au même titre que celles du réseau ou des processus. Il n'a rien à
voir avec un namespace Kubernetes. Sa fonction est de donner au groupe sa propre
numérotation des utilisateurs, reliée à celle de la machine par une table de
correspondance. Le kubelet choisit cette table. Par défaut il attribue à chaque Pod 65536
identifiants, pris au-dessus de 65535, donc hors de la plage qu'utilisent les fichiers et
les processus du nœud. Deux Pods ne reçoivent jamais des plages qui se recouvrent.

Cette traduction a trois effets sur un attaquant. S'il sort du conteneur, il se retrouve
avec un UID sans privilège sur le nœud, qui ne correspond au propriétaire d'aucun fichier
de la machine. Il ne peut pas davantage toucher aux processus d'un autre Pod, dont la
plage diffère. Et les capabilities du conteneur perdent leur portée : `CAP_SYS_ADMIN` ne
vaut que dans le namespace, et `CAP_SYS_MODULE` ne permet plus de charger un module du
noyau. La documentation indique que plusieurs failles classées hautes ou critiques
n'étaient pas exploitables avec un user namespace actif.

Le point délicat a longtemps été les volumes. Si les UID changent, à qui appartiennent
les fichiers d'un volume ? Le noyau y répond par les montages à identifiants traduits,
ou idmap mounts : la traduction se fait au montage, sans réécrire les propriétaires sur
le disque. Les champs `runAsUser` ou `fsGroup` continuent donc de désigner l'utilisateur
vu du conteneur. C'est aussi la source des prérequis. Il faut en pratique un noyau 6.3
ou plus récent, containerd 2.0 ou CRI-O 1.25, runc 1.2 ou crun 1.9, et des systèmes de
fichiers compatibles. Un volume NFS ne peut pas être monté dans un tel Pod.

La fonctionnalité a deux conséquences sur le reste du chapitre. Pod Security Admission
en tient compte : pour un Pod avec `hostUsers: false`, il ne vérifie plus `runAsNonRoot`
ni `runAsUser`, même en profil `restricted`, puisque ce root n'en est pas un pour le
nœud. Et elle offre une sortie aux images qui exigent root : plutôt qu'une exception au
durcissement, tu les isoles dans un user namespace.

Elle a aussi des limites nettes. Un Pod avec `hostUsers: false` ne peut demander ni
`hostNetwork`, ni `hostPID`, ni `hostIPC`, ni périphérique en mode bloc. Le noyau reste
partagé : une faille du noyau exploitable sans privilège n'est pas arrêtée. Et rien ne
change pour l'API : un jeton de ServiceAccount volé garde tous ses droits.

## Vérifie-le toi-même

Le laboratoire de ce livre ne sait pas lancer ces Pods : le runtime de ses nœuds échoue
à créer le sandbox du Pod, au moment de monter `/sys`. Le message dit quelle opération
est refusée, pas pourquoi, et ce livre n'en a pas établi la cause. Tu peux constater cet
échec, puis lire la table d'un Pod ordinaire.

```bash
kubectl create namespace demo-sec-userns
kubectl -n demo-sec-userns run isole --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"hostUsers":false}}' -- pause
kubectl -n demo-sec-userns get pod isole
kubectl -n demo-sec-userns get events --field-selector involvedObject.name=isole,reason=FailedCreatePodSandBox -o jsonpath='{.items[0].message}{"\n"}'
```

- `-n demo-sec-userns` : le namespace de travail.
- `--image=...` : l'image de test ; `--` introduit la commande du conteneur.
- `--overrides='...'` : fusionne ce fragment JSON dans le Pod, ici pour demander un user
  namespace.
- `--field-selector ...` : ne garde que les événements de ce Pod et de cette raison.
- `-o jsonpath='...'` : n'affiche que le message du premier événement.

```console
pod/isole created
NAME    READY   STATUS              RESTARTS   AGE
isole   0/1     ContainerCreating   0          8s
Failed to create pod sandbox: rpc error: code = Unknown desc = failed to start sandbox "e3b0bd8f8d562dfc44c518185814726d7dd196dacf2c7fe4611367f4e9c22361": failed to create containerd task: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: error during container init: error mounting "sysfs" to rootfs at "/sys": mount src=sysfs, dst=/sys, dstFd=/proc/thread-self/fd/11, flags=MS_RDONLY|MS_NOSUID|MS_NODEV|MS_NOEXEC: operation not permitted
```

L'API server accepte le Pod, puisque le champ est valide, et c'est le runtime du nœud
qui échoue. Ce livre n'a donc pas observé de Pod en user namespace : la table de la forme
citée plus haut est celle que montre la documentation, sur un nœud qui remplit ses
prérequis. Lis celle d'un Pod ordinaire pour comparer, puis supprime le namespace.

```bash
kubectl -n demo-sec-userns run partage --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-sec-userns wait --for=condition=Ready pod/partage --timeout=60s
kubectl -n demo-sec-userns exec partage -- cat /proc/self/uid_map
kubectl delete namespace demo-sec-userns
```

- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` abandonne au
  bout d'une minute.
- `exec partage --` : exécute la commande qui suit dans le conteneur.
- `/proc/self/uid_map` : la table de correspondance des UID du processus, sous la forme
  « premier UID vu d'ici, premier UID correspondant dehors, taille de la plage ».

```console
         0          0 4294967295
```

## Idée reçue

« Avec un user namespace, plus besoin de `runAsNonRoot` ni de retirer les capabilities. »
Le user namespace limite ce qu'une évasion rapporte, il ne rend pas l'évasion plus
difficile à tenter. Dans le conteneur, le processus reste root : il peut modifier les
fichiers de l'application, lire ses secrets et attaquer le noyau par les appels système
qui lui sont ouverts. Les autres réglages réduisent ces possibilités-là. Les deux
approches se cumulent, et le user namespace est surtout précieux quand root est
inévitable.

## Relances probables

- **Dans quels cas l'actives-tu en premier ?** Pour les charges qui exigent root ou des
  capabilities : images anciennes, outils de build, logiciels qui installent des paquets
  au démarrage. L'annonce de la version stable cite ce cas : des privilèges dans le
  conteneur, confinés au namespace.
- **Pourquoi n'est-ce pas activé pour tous les Pods ?** Parce que le champ est une
  demande explicite du Pod, que tous les nœuds, volumes et runtimes ne le prennent pas en
  charge, et qu'il est incompatible avec les namespaces de l'hôte.
- **Que se passe-t-il pour un fichier dont l'UID sort de la plage ?** Il apparaît comme
  appartenant à l'identifiant de débordement, 65534 le plus souvent, et le conteneur ne
  peut pas le modifier.
- **Quelles évasions cela atténue-t-il ?** Celles où un conteneur atteint le système de
  fichiers ou les processus du nœud, décrites dans [[sec-evasion-conteneur]]. Les
  capabilities et leur portée sont dans [[sec-capabilities-host]].

## Ce qui distingue une réponse senior

Une réponse senior traite la fonctionnalité comme un déploiement, pas comme un champ.
Elle vérifie la chaîne complète avant de promettre quoi que ce soit : version du noyau
des nœuds, runtime, et surtout types de volumes, parce qu'un stockage sans montage à
identifiants traduits fait échouer le Pod au démarrage. Elle prévoit un parc mixte, et
place les Pods concernés sur les nœuds compatibles par les mécanismes habituels du
scheduler. Elle surveille l'adoption avec les métriques du kubelet,
`started_user_namespaced_pods_total` et son compteur d'erreurs. Elle sait enfin ce que la
mesure ne couvre pas : le noyau partagé, pour lequel un sandbox reste la réponse, et les
droits du Pod sur l'API, qui relèvent de RBAC.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/ — User Namespaces : plusieurs failles classées hautes ou critiques n'étaient pas exploitables avec un user namespace actif ; le champ `hostUsers`, les prérequis de noyau, de runtime et de systèmes de fichiers, les plages de 65536 identifiants au-dessus de 65535 et sans recouvrement entre Pods.
- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/#pods-and-userns — même page, section « Understanding user namespaces for pods » : root du conteneur devient un utilisateur sans privilège sur le nœud ; `CAP_SYS_MODULE` sans effet, `CAP_SYS_ADMIN` limité au namespace.
- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/#integration-with-pod-security-admission-checks — même page : les champs `runAsNonRoot` et `runAsUser` ne sont plus contrôlés par Pod Security pour un Pod qui utilise un user namespace.
- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/#limitations — même page, section « Limitations » : incompatibilité avec `hostNetwork`, `hostPID`, `hostIPC` et `volumeDevices` ; NFS non pris en charge ; métriques du kubelet à la section suivante.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/user-namespaces/ — Use a User Namespace With a Pod : l'exemple de `/proc/self/uid_map`, `0 833617920 65536`, relevé dans un Pod `hostUsers: false`.
- #link https://kubernetes.io/blog/2026/04/23/kubernetes-v1-36-userns-ga/ — Kubernetes v1.36: User Namespaces in Kubernetes are finally GA : le passage en version stable, les montages à identifiants traduits et le cas des charges privilégiées confinées.
- #link https://man7.org/linux/man-pages/man7/user_namespaces.7.html — user_namespaces(7) : le mécanisme du noyau, la table `uid_map` et la portée des capabilities dans un user namespace.
