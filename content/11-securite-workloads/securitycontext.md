---
id: sec-securitycontext
titre: "À quoi servent `runAsNonRoot`, `readOnlyRootFilesystem` et `allowPrivilegeEscalation` dans un securityContext ?"
niveau: 1
tags: [securitycontext, pod, durcissement]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'un conteneur a le droit de faire quand tu ne précises
rien, et que tu connais les trois réglages qui retirent l'essentiel. La réponse qui
l'inquiète est « un conteneur est isolé, donc root dedans n'est pas grave », ou une liste
de champs récitée sans dire qui les applique.

## Réponse en 30 secondes

Le `securityContext` est la partie du manifeste qui fixe les privilèges d'un conteneur. Par
défaut, le processus tourne avec l'utilisateur de l'image, très souvent root, il peut
écrire partout dans son système de fichiers, et il peut gagner des privilèges en exécutant
un binaire setuid. Trois champs ferment ces trois portes. `runAsNonRoot: true` demande au
kubelet de refuser de démarrer un conteneur dont l'utilisateur serait root.
`readOnlyRootFilesystem: true` monte le système de fichiers du conteneur en lecture seule,
donc un attaquant ne peut plus y déposer d'outil. `allowPrivilegeEscalation: false` pose le
drapeau `no_new_privs` du noyau, qui interdit au processus et à ses enfants d'obtenir plus
de droits que leur parent.

## Comprendre

Sur le laboratoire, lance un Pod `defaut` sans aucun réglage de sécurité, avec l'image
`agnhost`. La commande `id -u` y répond `0` : le processus est root. Il crée sans erreur
un fichier à la racine, et son drapeau `NoNewPrivs` vaut 0. Rien de tout cela n'est un
choix de ta part : ce sont les valeurs que l'image et le container runtime ont décidées
pour toi. Le `securityContext` sert à reprendre ces décisions.

```diagram
type: blocks
caption: Chacun des trois champs est appliqué par un acteur différent, à un moment différent du démarrage du conteneur.
nodes:
  - {id: spec, label: securityContext, sub: "dans le manifeste du Pod", at: [1, 2], style: ext}
  - {id: kubelet, label: kubelet, sub: "runAsNonRoot : refuse l'UID 0", at: [2, 1]}
  - {id: runtime, label: container runtime, sub: "racine montée en lecture seule", at: [2, 2]}
  - {id: noyau, label: noyau Linux, sub: "no_new_privs sur le processus", at: [2, 3]}
  - {id: app, label: processus du conteneur, sub: "UID 10001, sans élévation", at: [3, 2], style: accent}
edges:
  - spec -> kubelet
  - spec -> runtime
  - spec -> noyau
  - kubelet -> app: vérifie avant de créer
  - runtime -> app: prépare
  - noyau -> app: contraint à chaque exec
```

`runAsNonRoot` est une vérification, pas un changement d'utilisateur. Avant de créer le
conteneur, le kubelet regarde sous quel UID (user identifier, le numéro d'utilisateur
Linux) il démarrerait : celui du champ `runAsUser` s'il est présent, sinon celui que
l'image déclare. Si cet UID vaut 0, il refuse, et le Pod reste en
`CreateContainerConfigError`. Le champ se combine donc presque toujours avec `runAsUser`,
qui choisit l'UID, ou avec une image construite pour un utilisateur ordinaire. L'intérêt
est concret : par défaut, root dans le conteneur porte le même UID 0 que root sur le
nœud, donc une faille qui fait sortir du conteneur donne directement les pleins pouvoirs
sur la machine.

`readOnlyRootFilesystem` s'adresse au container runtime, qui monte alors la racine du
conteneur en lecture seule. Un attaquant qui exécute du code dans l'application ne peut
plus télécharger un binaire, modifier un script ni réécrire une configuration. Beaucoup
d'applications ont pourtant besoin d'écrire quelque part, un cache ou des fichiers
temporaires. Tu leur donnes alors un volume `emptyDir` monté à cet endroit précis : le
reste demeure figé.

`allowPrivilegeEscalation` commande un drapeau du noyau nommé `no_new_privs`. Un binaire
setuid est un programme qui s'exécute avec les droits de son propriétaire et non de celui
qui le lance : c'est ainsi que `su` ou `sudo` deviennent root. Quand le drapeau est posé,
le noyau ignore ce mécanisme pour le processus et pour tous ses descendants. La valeur du
champ est inversée par rapport au drapeau, et sa valeur par défaut est `true`, donc
l'élévation est permise tant que tu n'écris rien.

Ces champs existent à deux endroits. `spec.securityContext` vaut pour tous les conteneurs
du Pod et porte ce qui concerne l'utilisateur, comme `runAsUser` et `runAsNonRoot`.
`spec.containers[].securityContext` vaut pour un conteneur, l'emporte en cas de conflit,
et c'est le seul endroit où s'écrivent `readOnlyRootFilesystem` et
`allowPrivilegeEscalation`.

## Vérifie-le toi-même

Crée un namespace et un Pod sans aucun réglage, puis regarde ce qu'il obtient par défaut.

```bash
kubectl create namespace demo-sec
kubectl -n demo-sec run defaut --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-sec wait --for=condition=Ready pod/defaut --timeout=60s
```

- `-n demo-sec` : le namespace de travail.
- `--image=...` : l'image de test du projet Kubernetes ; sa commande `pause` ne fait
  qu'attendre.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne au bout d'une minute.

```bash
kubectl -n demo-sec exec defaut -- id -u
kubectl -n demo-sec exec defaut -- touch /fichier
kubectl -n demo-sec exec defaut -- grep NoNewPrivs /proc/self/status
```

- `exec defaut --` : exécute la commande qui suit dans le conteneur du Pod `defaut`.
- `id -u` : affiche seulement le numéro de l'utilisateur courant.
- `/proc/self/status` : le fichier où le noyau décrit le processus qui le lit.

```console
0
NoNewPrivs:	0
```

Le processus est root, `touch` a réussi sans rien afficher, et l'élévation de privilèges
est permise. Demande maintenant `runAsNonRoot` seul, sans choisir d'utilisateur, et prédis
ce que devient le Pod.

```bash
kubectl apply -n demo-sec -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: nonroot-seul
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    securityContext:
      runAsNonRoot: true
EOF
sleep 5
kubectl -n demo-sec get pod nonroot-seul
kubectl -n demo-sec get pod nonroot-seul -o jsonpath='{.status.containerStatuses[0].state.waiting.message}{"\n"}'
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `sleep 5` : laisse au scheduler et au kubelet quelques secondes pour traiter le Pod ;
  lu tout de suite, il serait encore en `ContainerCreating`.
- `-o jsonpath='...'` : n'affiche que le message d'attente du premier conteneur, suivi
  d'un retour à la ligne.

```console
pod/nonroot-seul created
NAME           READY   STATUS                       RESTARTS   AGE
nonroot-seul   0/1     CreateContainerConfigError   0          5s
container has runAsNonRoot and image will run as root (pod: "nonroot-seul_demo-sec(cfed9adb-9e45-46b6-91ba-2294b1109e55)", container: app)
```

L'API server a accepté le Pod, le scheduler l'a placé, et c'est le kubelet qui refuse de
créer le conteneur : l'image tournerait en root. Écris maintenant le Pod complet, avec un
utilisateur choisi et un volume pour `/tmp`.

```bash
kubectl apply -n demo-sec -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: durci
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    securityContext:
      runAsNonRoot: true
      runAsUser: 10001
      readOnlyRootFilesystem: true
      allowPrivilegeEscalation: false
    volumeMounts:
    - name: tmp
      mountPath: /tmp
  volumes:
  - name: tmp
    emptyDir: {}
EOF
kubectl -n demo-sec wait --for=condition=Ready pod/durci --timeout=60s
```

```bash
kubectl -n demo-sec exec durci -- id -u
kubectl -n demo-sec exec durci -- touch /fichier
kubectl -n demo-sec exec durci -- touch /tmp/fichier
kubectl -n demo-sec exec durci -- grep NoNewPrivs /proc/self/status
```

```console
10001
touch: /fichier: Read-only file system
command terminated with exit code 1
NoNewPrivs:	1
```

Les trois portes sont fermées : l'utilisateur est 10001, la racine refuse l'écriture, le
volume `/tmp` l'accepte en silence, et le noyau a posé `no_new_privs`. Supprime le
namespace.

```bash
kubectl delete namespace demo-sec
```

## Idée reçue

« `runAsNonRoot: true` fait tourner le conteneur avec un utilisateur non root. » Le champ
ne change aucun utilisateur. Il demande au kubelet de vérifier l'UID prévu et de refuser
le démarrage s'il vaut 0, comme le montre le Pod `nonroot-seul` resté en
`CreateContainerConfigError`. C'est `runAsUser`, ou l'instruction `USER` de l'image, qui
choisit l'utilisateur. `runAsNonRoot` est le garde-fou qui empêche une image mise à jour
de revenir à root sans que personne le remarque.

## Relances probables

- **Un conteneur non root a-t-il encore des capabilities ?** Dans le Pod `durci`, la ligne
  `CapEff` de `/proc/self/status` vaut zéro : les capabilities accordées par le runtime ne
  sont effectives que pour root. Le détail est dans [[sec-capabilities-host]].
- **Comment imposer ces champs à toute une équipe ?** Par un contrôle à l'admission : le
  profil `restricted` de Pod Security Admission exige `runAsNonRoot` et
  `allowPrivilegeEscalation: false`, ce que décrit [[sec-pod-security-admission]].
- **Peut-on écrire `allowPrivilegeEscalation: false` sur un conteneur `privileged` ?** Non,
  l'API server refuse le Pod avec le message « cannot set `allowPrivilegeEscalation` to
  false and `privileged` to true ». Un conteneur privilégié, ou qui possède
  `CAP_SYS_ADMIN`, peut toujours gagner des privilèges, donc la combinaison n'a pas de sens.

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/ — Configure a Security Context for a Pod or Container : `allowPrivilegeEscalation` commande le drapeau `no_new_privs`, vaut `true` par défaut et ne se combine pas avec `privileged` ; `readOnlyRootFilesystem` monte la racine en lecture seule.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-security-context-for-a-container — même page, section « Set the security context for a Container » : les réglages du conteneur l'emportent sur ceux du Pod.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/#SecurityContext — Référence de l'API Pod, type SecurityContext : avec `runAsNonRoot`, le kubelet valide l'image au démarrage et refuse de lancer le conteneur s'il tournerait avec l'UID 0.
- #link https://kubernetes.io/docs/concepts/security/linux-kernel-security-constraints/#run-without-root — Linux kernel security constraints for Pods and containers, section « Run workloads without root privileges » : fixer l'utilisateur dans le manifeste l'emporte sur celui de l'image.
- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/#pods-and-userns — User Namespaces, section « Understanding user namespaces for pods » : un Pod n'a pas de user namespace par défaut ; seul un user namespace fait de root du conteneur un utilisateur sans privilège sur l'hôte, ce qui limite ce que peut faire un conteneur évadé.
- #link https://www.kernel.org/doc/html/latest/userspace-api/no_new_privs.html — Documentation du noyau Linux, « No New Privileges Flag » : avec ce drapeau, `execve` n'accorde plus de privilèges, les bits setuid et setgid ne changent plus l'UID, et le drapeau est hérité par les processus enfants.
