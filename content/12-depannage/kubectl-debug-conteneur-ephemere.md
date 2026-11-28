---
id: dbg-kubectl-debug
titre: "Comment dépannes-tu un conteneur dont l'image n'a ni shell ni outils ?"
niveau: 2
tags: [depannage, kubectl-debug, conteneur-ephemere, distroless]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais `kubectl debug` et les conteneurs éphémères, et que tu sais
ce que l'outil de diagnostic partage avec le conteneur observé. La réponse qui inquiète
est « j'ajoute bash et curl dans l'image de production », qui grossit l'image et sa
surface d'attaque pour un besoin de quelques minutes.

## Réponse en 30 secondes

Une image distroless ne contient que le binaire de l'application, sans shell, donc
`kubectl exec` n'a rien à lancer. J'utilise `kubectl debug` : il ajoute au Pod en cours
d'exécution un conteneur éphémère, construit depuis une image d'outils que je choisis,
sans redémarrer le Pod. Ce conteneur partage le réseau du Pod, donc je vois ses ports et
je peux appeler `localhost`. Avec l'option `--target`, il rejoint aussi l'espace de
processus du conteneur visé : je vois ses processus et j'atteins ses fichiers par
`/proc/1/root`. Si le conteneur plante au démarrage, il n'y a rien à rejoindre : je crée
alors une copie du Pod avec `--copy-to` et une autre commande, que j'inspecte à loisir.

## Comprendre

Dans le laboratoire, le Pod `annuaire` exécute l'image de CoreDNS, qui ne contient que le
binaire `/coredns`. La commande `kubectl exec annuaire -- sh` échoue avec `exec: "sh":
executable file not found`. `kubectl exec` ne transporte aucun programme : il demande au
container runtime de lancer, dans le conteneur, un exécutable qui doit déjà se trouver
dans son image.

Un Pod ne se modifie pas après sa création : tu ne peux pas lui ajouter un conteneur
ordinaire. Le conteneur éphémère est l'exception prévue pour le diagnostic. Il s'ajoute
par une sous-ressource dédiée de l'API, `pods/ephemeralcontainers`, il n'a ni ports ni
sondes ni garantie de ressources, et il n'est jamais redémarré. Une fois ajouté, il ne se
retire plus : il reste dans la description du Pod jusqu'à la suppression de celui-ci.

```diagram
type: blocks
caption: Le conteneur éphémère apporte ses outils. Il partage d'office le réseau du Pod, et l'espace de processus de la cible seulement avec --target.
nodes:
  - {id: app, label: conteneur annuaire, sub: "/coredns, sans shell", at: [1, 1]}
  - {id: pid, label: processus, sub: "partagés par --target", at: [2, 1]}
  - {id: dbg, label: conteneur éphémère, sub: "agnhost : ps, netstat", at: [3, 1], style: accent}
  - {id: net, label: réseau du Pod, sub: "toujours partagé", at: [2, 2]}
groups:
  - {label: "Pod annuaire", from: [1, 1], to: [3, 2]}
edges:
  - app -- pid
  - dbg -> pid: ps
  - app -- net
  - dbg -> net: netstat
```

Ce que le conteneur éphémère voit dépend de ce qu'il partage. Tous les conteneurs d'un Pod
partagent le même espace réseau, donc le conteneur de diagnostic voit les ports ouverts
par l'application et peut l'appeler sur `localhost`. En revanche chaque conteneur a par
défaut son propre espace de processus et son propre système de fichiers. L'option
`--target=annuaire` demande au runtime de placer le conteneur éphémère dans l'espace de
processus du conteneur `annuaire`. Dans l'expérience, `ps` y montre `/coredns` avec le
PID 1. Sans cette option, `ps` ne montre que les processus du conteneur de diagnostic.

Voir le PID 1 de l'application ouvre une porte vers ses fichiers. Le noyau expose la
racine du système de fichiers de chaque processus sous `/proc/<pid>/root`. Depuis le
conteneur éphémère, `/proc/1/root/` est donc la racine du conteneur `annuaire`, avec son
binaire et sa configuration. La lecture réussit parce que `kubectl debug` applique par
défaut le profil `general`, qui ajoute au conteneur la capability `SYS_PTRACE`. D'autres
profils existent, de `restricted`, compatible avec une politique de sécurité stricte, à
`sysadmin`, qui donne un conteneur privilégié.

Un conteneur éphémère suppose un Pod qui tourne. Si le conteneur plante au démarrage,
`kubectl debug --copy-to` crée un second Pod, copie du premier, dans lequel tu remplaces
la commande ou l'image. La copie démarre avec `sleep` au lieu de l'application, et tu y
entres pour lire la configuration, tester une connexion ou lancer le binaire à la main.

## Vérifie-le toi-même

Lance un Pod à partir d'une image sans shell et tente d'y ouvrir un shell.

```bash
kubectl -n demo-dbg run annuaire --image=registry.k8s.io/coredns/coredns:v1.14.6
kubectl -n demo-dbg wait --for=condition=Ready pod/annuaire --timeout=90s
kubectl -n demo-dbg exec annuaire -- sh
```

- `-n demo-dbg` : le namespace de travail, à créer avec `kubectl create namespace demo-dbg`.
- `run annuaire --image=...` : crée un Pod nommé `annuaire` avec l'image de CoreDNS.
- `wait --for=condition=Ready` : attend que le Pod soit prêt, pendant 90 secondes au plus
  avec `--timeout=90s`.
- `exec annuaire --` : lance dans le conteneur la commande placée après `--`.

```console
pod/annuaire created
pod/annuaire condition met
error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: failed to start exec "3082db244ce1160450a4027a31b5f55acc5bafcb68610cac3cd9ce91a494f1e7": OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH
```

Ajoute un conteneur éphémère qui vise le conteneur de l'application. Il lance `sleep`
pour rester en vie, et tu y exécutes ensuite tes commandes.

```bash
kubectl -n demo-dbg debug annuaire --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --target=annuaire --container=enquete -- sleep 3600
kubectl -n demo-dbg wait --for=jsonpath='{.status.ephemeralContainerStatuses[0].state.running}' pod/annuaire --timeout=30s
kubectl -n demo-dbg exec annuaire -c enquete -- ps
kubectl -n demo-dbg exec annuaire -c enquete -- netstat -lntup
```

- `debug annuaire --image=...` : ajoute au Pod `annuaire` un conteneur éphémère bâti sur
  l'image d'outils agnhost.
- `--target=annuaire` : rejoint l'espace de processus du conteneur nommé `annuaire`.
- `--container=enquete` : le nom donné au conteneur éphémère.
- `--for=jsonpath='{...running}'` : attend que le statut du premier conteneur éphémère
  contienne un état `running`. Sans cette attente, le `exec` qui suit peut partir avant
  le démarrage et échouer avec `container not found ("enquete")`.
- `-c enquete` : exécute la commande dans ce conteneur-là du Pod.
- `-lntup` : `netstat` liste les ports en écoute (`l`), sans résoudre les noms (`n`), en
  TCP (`t`) et UDP (`u`), avec le processus propriétaire (`p`).

```console
Targeting container "annuaire". If you don't see processes from this container it may be because the container runtime doesn't support this feature.
pod/annuaire condition met
PID   USER     TIME  COMMAND
    1 65532     0:00 /coredns
   38 root      0:00 sleep 3600
   51 root      0:00 ps
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name    
tcp        0      0 :::53                   :::*                    LISTEN      1/coredns
udp        0      0 :::53                   :::*                                1/coredns
```

Le processus de l'application est visible, avec son utilisateur et ses ports. Lis
maintenant ses fichiers à travers `/proc/1/root`, puis regarde ce que le Pod est devenu.

```bash
kubectl -n demo-dbg exec annuaire -c enquete -- ls -l /proc/1/root/
kubectl -n demo-dbg get pod annuaire
kubectl -n demo-dbg get pod annuaire -o jsonpath='{.spec.ephemeralContainers[0].name}{" "}{.spec.ephemeralContainers[0].targetContainerName}{" "}{.spec.ephemeralContainers[0].securityContext}{"\n"}'
```

- `ls -l` : liste détaillée de la racine du conteneur `annuaire`, vue depuis son PID 1.
- `-o jsonpath='{...}'` : affiche le nom du conteneur éphémère, sa cible et son contexte
  de sécurité.

```console
drwxr-xr-x    2 root     root          4096 May  8  2026 bin
-rwxr-xr-x    1 root     root      75337890 Jul 10 05:28 coredns
drwxr-xr-x    1 root     root          4096 Nov 27 22:14 etc
...
NAME       READY   STATUS    RESTARTS   AGE
annuaire   1/1     Running   0          5s
enquete annuaire {"capabilities":{"add":["SYS_PTRACE"]}}
```

Zéro redémarrage : le Pod n'a pas été touché. Ajoute un second conteneur éphémère sans
`--target` et prédis ce que `ps` affichera.

```bash
kubectl -n demo-dbg debug annuaire --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --container=seul -- sleep 3600
kubectl -n demo-dbg wait --for=jsonpath='{.status.ephemeralContainerStatuses[1].state.running}' pod/annuaire --timeout=30s
kubectl -n demo-dbg exec annuaire -c seul -- ps
```

- `ephemeralContainerStatuses[1]` : le second conteneur éphémère, celui qu'on vient d'ajouter.

```console
pod/annuaire condition met
PID   USER     TIME  COMMAND
    1 root      0:00 sleep 3600
   14 root      0:00 ps
```

L'application a disparu de la liste. Passe au cas du conteneur qui plante : `exec` n'a
aucun conteneur où entrer, la copie du Pod en fournit un.

```bash
kubectl -n demo-dbg run casse --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- sh -c 'echo "erreur fatale au démarrage"; exit 1'
kubectl -n demo-dbg exec casse -- ls /etc/hostname
kubectl -n demo-dbg debug casse --copy-to=casse-copie --container=casse -- sleep 3600
kubectl -n demo-dbg wait --for=condition=Ready pod/casse-copie --timeout=60s
kubectl -n demo-dbg exec casse-copie -- cat /etc/hostname
```

- `--command` : ce qui suit `--` remplace la commande de l'image, pas seulement ses arguments.
- `sh -c '...'` : fait exécuter la chaîne par le shell.
- `--copy-to=casse-copie` : crée un nouveau Pod `casse-copie`, copie de `casse`.
- `--container=casse` : dans la copie, c'est le conteneur `casse` dont la commande est
  remplacée par `sleep 3600`.

```console
pod/casse created
error: unable to upgrade connection: container not found ("casse")
pod/casse-copie condition met
casse-copie
```

Supprime les Pods. C'est la seule façon de faire disparaître un conteneur éphémère.

```bash
kubectl -n demo-dbg delete pod annuaire casse casse-copie
```

Dernier contrôle, celui des droits. Donne le rôle `edit` à un compte de service `dev`,
puis agis sous son identité : `exec` d'abord, `debug` ensuite. Prédis lequel est refusé.

```bash
kubectl -n demo-dbg run cible --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-dbg wait --for=condition=Ready pod/cible
kubectl -n demo-dbg create serviceaccount dev
kubectl -n demo-dbg create rolebinding dev-edit --clusterrole=edit --serviceaccount=demo-dbg:dev
kubectl -n demo-dbg exec cible --as=system:serviceaccount:demo-dbg:dev -- hostname
kubectl -n demo-dbg debug cible --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --as=system:serviceaccount:demo-dbg:dev -- sleep 60
kubectl -n demo-dbg auth can-i patch pods --subresource=ephemeralcontainers \
  --as=system:serviceaccount:demo-dbg:dev
```

- `--clusterrole=edit` : le rôle par défaut des développeurs d'un namespace.
- `--serviceaccount=demo-dbg:dev` : le compte qui reçoit ce rôle.
- `--as=system:serviceaccount:demo-dbg:dev` : exécute la commande sous l'identité de ce compte.
- `auth can-i patch pods` : demande à l'API si l'identité a le droit de modifier un Pod.
- `--subresource=ephemeralcontainers` : pose la question pour cette sous-ressource. Écrire
  `pods/ephemeralcontainers` interrogerait un Pod nommé `ephemeralcontainers`.

```console
pod/cible condition met
cible
Defaulting debug container name to debugger-mxftp.
Error from server (Forbidden): pods "cible" is forbidden: User "system:serviceaccount:demo-dbg:dev" cannot patch resource "pods/ephemeralcontainers" in API group "" in the namespace "demo-dbg"
no
```

Le rôle `edit` autorise `exec` et refuse `debug`. Nettoie.

```bash
kubectl -n demo-dbg delete pod cible
kubectl -n demo-dbg delete rolebinding dev-edit
kubectl -n demo-dbg delete serviceaccount dev
```

Dans un vrai dépannage, tu ajoutes `-it` à `kubectl debug` et tu remplaces `sleep 3600`
par `sh` : la commande t'attache alors directement à un shell interactif dans le
conteneur éphémère.

## Idée reçue

« Avec le rôle `edit` ou `admin` sur le namespace, je peux lancer `kubectl debug`. »
L'ajout d'un conteneur éphémère passe par la sous-ressource `pods/ephemeralcontainers`,
que les rôles par défaut `edit` et `admin` ne contiennent volontairement pas. Dans
l'expérience, le compte `dev` exécute `kubectl exec` et se voit refuser `kubectl debug`.
Ajouter un conteneur dans un Pod en production, avec l'accès à ses processus et à ses
fichiers, est un pouvoir qu'un administrateur doit accorder explicitement.

## Relances probables

- **`kubectl debug` répond `Forbidden`. Que demandes-tu à l'administrateur ?** Le verbe
  `patch` sur la sous-ressource `pods/ephemeralcontainers`, que le message d'erreur nomme
  exactement. La lecture d'un refus d'autorisation est détaillée dans [[acc-can-i-forbidden]].
- **Le problème est sur le nœud, pas dans le Pod. Que proposes-tu ?** `kubectl debug
  node/<nom>` crée un Pod sur ce nœud, dans les espaces réseau et de processus de l'hôte,
  avec le système de fichiers du nœud monté sous `/host`. C'est le recours quand je n'ai
  pas d'accès SSH au nœud.
- **Pourquoi ne pas garder un conteneur d'outils en sidecar dans chaque Pod ?** Il
  consommerait des ressources en permanence et offrirait un shell à tout attaquant entré
  dans le Pod. Le conteneur éphémère n'existe que le temps du diagnostic.
- **Le conteneur plante avant que tu puisses agir. Par quoi commences-tu ?** Par son code
  de sortie et ses logs précédents, selon [[dbg-crashloopbackoff]], avant de copier le Pod.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/ — Ephemeral Containers : stables depuis la v1.25, sans ports ni sondes, jamais redémarrés, impossibles à modifier ou à retirer une fois ajoutés ; la section « Access control » explique l'absence de la sous-ressource dans les rôles `admin` et `edit`.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/#ephemeral-container — Debug Running Pods, section « Debugging with an ephemeral debug container » : l'usage avec une image sans shell, l'option `--target` et l'attachement par `-i`.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/#debugging-using-a-copy-of-the-pod — Debug Running Pods, section « Debugging using a copy of the Pod » : `--copy-to` pour changer la commande ou l'image d'un Pod qui plante au démarrage.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/#node-shell-session — Debug Running Pods, section « Debugging via a shell on the node » : `kubectl debug node/…`, les espaces de l'hôte et le montage sous `/host`.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_debug/ — kubectl debug : la liste des options, dont `--profile`, qui vaut `general` par défaut.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/ — Share Process Namespace between Containers in a Pod : par défaut chaque conteneur a son espace de processus ; le partager donne accès aux fichiers des autres par `/proc/$pid/root`.
