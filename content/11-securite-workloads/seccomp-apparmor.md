---
id: sec-seccomp-apparmor
titre: "À quoi servent seccomp et AppArmor, et qu'obtient un Pod quand il ne précise rien ?"
niveau: 3
tags: [seccomp, apparmor, noyau, securitycontext]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les protections du noyau qui restent quand un attaquant
exécute déjà du code dans le conteneur, et que tu sais lesquelles sont actives par
défaut. La réponse qui l'inquiète suppose que seccomp protège tous les Pods d'office, ou
confond le filtrage des appels système avec le contrôle d'accès aux fichiers.

## Réponse en 30 secondes

Seccomp et AppArmor sont deux mécanismes du noyau Linux qui limitent un processus, même
root. Seccomp filtre les appels système : le profil dit quels appels le conteneur a le
droit de faire, et le noyau refuse les autres. AppArmor restreint l'accès aux
ressources, programme par programme : chemins de fichiers, réseau, capabilities. Dans
Kubernetes, les deux se règlent dans le `securityContext`, avec trois types : le profil
par défaut du runtime, un profil chargé sur le nœud, ou aucun. Le piège est le défaut de
seccomp : sans réglage, un Pod tourne sans aucun filtre, sauf si le kubelet est lancé
avec `seccompDefault`. J'écris donc `seccompProfile: RuntimeDefault` partout, ce que le
profil `restricted` exige de toute façon.

## Comprendre

Sur le laboratoire, deux Pods identiques ne diffèrent que par une ligne. Dans le premier,
sans réglage, le fichier `/proc/self/status` affiche `Seccomp: 0`, et la commande
`unshare -U`, qui crée un user namespace, réussit. Dans le second, qui demande
`seccompProfile.type: RuntimeDefault`, le même fichier affiche `Seccomp: 2`, et la même
commande échoue avec `Operation not permitted`. L'utilisateur, l'image et les
capabilities sont les mêmes. Seul le filtre du noyau a changé.

```diagram
type: blocks
caption: Seccomp juge l'appel système lui-même, AppArmor ou SELinux jugent la ressource visée. Un processus root passe par les deux.
nodes:
  - {id: proc, label: processus du conteneur, sub: "même root", at: [1, 1], style: ext}
  - {id: seccomp, label: filtre seccomp, sub: "cet appel est-il permis ?", at: [2, 1], style: accent}
  - {id: lsm, label: AppArmor ou SELinux, sub: "sur cette ressource ?", at: [3, 1]}
  - {id: res, label: ressource, sub: "fichier, réseau, montage", at: [4, 1], style: store}
  - {id: refus, label: Operation not permitted, at: [2, 2], style: muted}
groups:
  - {label: "noyau Linux du nœud", from: [2, 1], to: [3, 1]}
edges:
  - proc -> seccomp: appel système
  - seccomp -> lsm: permis
  - lsm -> res: permis
  - seccomp --> refus: hors profil
```

Un appel système est la demande qu'un programme adresse au noyau pour ouvrir un fichier,
créer un processus ou monter un disque. Une application courante n'utilise qu'une
partie de ceux que le noyau propose. Seccomp, pour secure computing mode,
attache au processus un filtre qui examine chaque appel. Son intérêt est de réduire la
surface d'attaque : une faille du noyau logée dans un appel que le profil refuse devient
inatteignable depuis le conteneur. La documentation cite l'appel `unshare`, utilisé par
une faille de 2022, et c'est celui que tu viens de voir bloqué.

Le champ `seccompProfile` accepte trois types. `Unconfined` n'applique aucun filtre.
`RuntimeDefault` applique le profil fourni par le container runtime, pensé pour ne gêner
aucune application ordinaire. `Localhost` applique un fichier JSON que tu as déposé sur le
nœud, dans le dossier `seccomp` du répertoire du kubelet. Quand le Pod ne dit rien, le
kubelet choisit `Unconfined`, à moins d'avoir été lancé avec l'option `seccompDefault`,
stable depuis la version 1.27 mais désactivée par défaut. Sur notre nœud, elle vaut
`false`. Un conteneur `privileged` tourne toujours sans filtre, quel que soit le profil
demandé.

AppArmor répond à une autre question. C'est un module de sécurité du noyau qui confine un
programme selon un profil : quels chemins il lit ou écrit, quel accès réseau, quelles
capabilities. Le champ `appArmorProfile` accepte les mêmes trois types. La différence
tient au défaut : sur un nœud où AppArmor est actif, un Pod qui ne dit rien reçoit le
profil par défaut du runtime. SELinux joue le même rôle sur d'autres distributions, avec
des labels au lieu de chemins, et un nœud utilise en général l'un ou l'autre.

Ces protections dépendent du nœud, et le laboratoire le montre. Les nœuds de kind sont
eux-mêmes des conteneurs, et leur kubelet considère qu'AppArmor n'est pas disponible. Un
Pod qui ne demande rien y tourne sans confinement. Un Pod qui demande explicitement
`appArmorProfile.type: RuntimeDefault` reste bloqué, avec l'événement `Cannot enforce
AppArmor`. La documentation décrit ce comportement : demander un profil est un
engagement, et le kubelet préfère refuser le Pod que le lancer sans la protection exigée.

## Vérifie-le toi-même

L'expérience dépose un fichier sur un nœud : fais-la sur le cluster jetable `kb-sec`,
créé comme dans [[sec-capabilities-host]]. Lance les deux Pods jumeaux.

```bash
kubectl create namespace demo-sec-seccomp
kubectl apply -n demo-sec-seccomp -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sans-profil
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: v1
kind: Pod
metadata:
  name: runtime-default
spec:
  securityContext:
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-sec-seccomp wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-sec-seccomp` : le namespace de travail.
- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que les Pods soient prêts ; `--all` les vise tous ;
  `--timeout=60s` abandonne au bout d'une minute.

Prédis la valeur de la ligne `Seccomp` dans chacun, puis le résultat de `unshare`.

```bash
kubectl -n demo-sec-seccomp exec sans-profil -- grep Seccomp /proc/self/status
kubectl -n demo-sec-seccomp exec runtime-default -- grep Seccomp /proc/self/status
kubectl -n demo-sec-seccomp exec sans-profil -- unshare -U id -u
kubectl -n demo-sec-seccomp exec runtime-default -- unshare -U id -u
```

- `exec sans-profil --` : exécute la commande qui suit dans le conteneur du Pod.
- `unshare -U` : lance la commande suivante dans un nouveau user namespace, ce qui passe
  par l'appel système `unshare`.
- `id -u` : affiche le numéro de l'utilisateur courant.

```console
Seccomp:	0
Seccomp_filters:	0
Seccomp:	2
Seccomp_filters:	1
65534
unshare: unshare(0x10000000): Operation not permitted
command terminated with exit code 1
```

Le mode 0 signifie que seccomp est désactivé, le mode 2 qu'un filtre est en place. Sans
filtre, l'appel réussit et `id` affiche 65534, l'utilisateur « personne » du nouveau
namespace. Avec le profil du runtime, le noyau refuse l'appel. Écris maintenant ton
propre profil, qui laisse tout passer sauf les appels qui changent des permissions, et
dépose-le sur le nœud.

```bash
docker exec -i kb-sec-control-plane sh -c 'mkdir -p /var/lib/kubelet/seccomp/profiles && cat > /var/lib/kubelet/seccomp/profiles/sec-sans-chmod.json' <<'EOF'
{
  "defaultAction": "SCMP_ACT_ALLOW",
  "syscalls": [
    {
      "names": ["chmod", "fchmod", "fchmodat", "fchmodat2"],
      "action": "SCMP_ACT_ERRNO"
    }
  ]
}
EOF
```

- `docker exec -i kb-sec-control-plane` : exécute la commande dans le nœud ; `-i` lui
  transmet l'entrée standard, donc le texte du profil.
- `sh -c '...'` : lance un shell dans le nœud pour enchaîner les deux commandes.
- `mkdir -p` : crée le dossier et ses parents s'ils manquent.

```bash
kubectl apply -n demo-sec-seccomp -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sur-mesure
spec:
  securityContext:
    seccompProfile:
      type: Localhost
      localhostProfile: profiles/sec-sans-chmod.json
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-sec-seccomp wait --for=condition=Ready pod/sur-mesure --timeout=60s
kubectl -n demo-sec-seccomp exec sans-profil -- chmod 700 /tmp
kubectl -n demo-sec-seccomp exec sur-mesure -- chmod 700 /tmp
```

- `chmod 700 /tmp` : réserve le répertoire `/tmp` à son propriétaire.

```console
pod/sur-mesure created
pod/sur-mesure condition met
chmod: /tmp: Operation not permitted
command terminated with exit code 1
```

Le premier `chmod` a réussi en silence. Le second est refusé à root par ton profil, dont
le chemin est relatif au dossier `seccomp` du kubelet. Passe à AppArmor : regarde le
confinement du Pod sans réglage, puis demande explicitement le profil du runtime.

```bash
kubectl -n demo-sec-seccomp exec sans-profil -- cat /proc/self/attr/current
kubectl -n demo-sec-seccomp run apparmor-explicite --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"securityContext":{"appArmorProfile":{"type":"RuntimeDefault"}}}}' -- pause
kubectl -n demo-sec-seccomp get pod apparmor-explicite
kubectl -n demo-sec-seccomp get events --field-selector reason=AppArmor -o custom-columns=FROM:.reportingComponent,MESSAGE:.message
```

- `/proc/self/attr/current` : le profil de sécurité sous lequel tourne le processus.
- `--image=...` : l'image de test ; `--` introduit la commande du conteneur.
- `--overrides='...'` : fusionne ce fragment JSON dans le Pod, ici pour demander le profil
  AppArmor par défaut du runtime.
- `--field-selector reason=AppArmor` : ne garde que les événements de cette raison.
- `-o custom-columns=...` : affiche le composant émetteur et le message.

```console
unconfined
pod/apparmor-explicite created
NAME                 READY   STATUS     RESTARTS   AGE
apparmor-explicite   0/1     AppArmor   0          5s
FROM      MESSAGE
kubelet   Cannot enforce AppArmor: AppArmor is not enabled on the host
```

Sur ce nœud, AppArmor n'est pas utilisable : le Pod ordinaire tourne `unconfined`, et
celui qui exige un profil est bloqué par le kubelet. Sur un nœud où AppArmor est actif, la
première commande afficherait le profil par défaut du runtime, que la documentation
montre sous la forme `cri-containerd.apparmor.d (enforce)`. Supprime le namespace.

```bash
kubectl delete namespace demo-sec-seccomp
```

## Idée reçue

« Les conteneurs sont protégés par seccomp par défaut. » C'est vrai avec Docker seul, pas
avec Kubernetes. Le kubelet demande `Unconfined` pour tout Pod qui ne précise rien, et
l'expérience le montre : `Seccomp: 0`. Le profil du runtime ne s'applique que si le
manifeste le demande, ou si l'administrateur a activé `seccompDefault` sur chaque nœud.
Lis la configuration de tes kubelets avant de supposer.

## Relances probables

- **Comment activer seccomp pour tout un cluster ?** En lançant chaque kubelet avec
  `--seccomp-default` ou le champ `seccompDefault: true` de sa configuration. La
  documentation conseille de commencer par quelques nœuds, parce qu'une application peut
  dépendre d'un appel que le profil refuse.
- **Comment écrire un profil sur mesure sans casser l'application ?** En partant d'un
  profil dont l'action est `SCMP_ACT_LOG`, qui journalise les appels au lieu de les
  refuser, puis en n'autorisant que ceux observés. À grande échelle, la documentation
  renvoie au Security Profiles Operator pour distribuer les profils sur les nœuds.
- **Seccomp arrête-t-il un attaquant qui exploite un appel autorisé ?** Non, et la
  documentation le dit. Pour une charge qui exécute du code non fiable, elle recommande un
  sandbox comme gVisor, décrit dans [[sec-evasion-conteneur]].
- **Que demande Pod Security Admission sur ce point ?** `baseline` interdit seulement
  `Unconfined` écrit explicitement, `restricted` exige `RuntimeDefault` ou `Localhost`.
  Les deux profils sont dans [[sec-pod-security-admission]].

## Sources

- #link https://kubernetes.io/docs/concepts/security/linux-kernel-security-constraints/#seccomp — Linux kernel security constraints for Pods and containers, section « seccomp » : le filtrage des appels système, le profil par défaut du runtime, et la recommandation d'un sandbox pour une isolation plus forte.
- #link https://kubernetes.io/docs/concepts/security/linux-kernel-security-constraints/#summary — même page, tableau « Summary of features » : l'exemple de l'appel `unshare` et de la faille CVE-2022-0185 ; le rôle respectif de seccomp, AppArmor et SELinux.
- #link https://kubernetes.io/docs/tutorials/security/seccomp/#enable-the-use-of-runtimedefault-as-the-default-seccomp-profile-for-all-workloads — Restrict a Container's Syscalls with seccomp : sans l'option `--seccomp-default` du kubelet, le mode par défaut est `Unconfined` ; l'option est stable depuis la v1.27 et s'active nœud par nœud.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-seccomp-profile-for-a-container — Configure a Security Context, section « Set the Seccomp Profile for a Container » : les types `RuntimeDefault`, `Unconfined` et `Localhost`, et le chemin relatif au dossier du kubelet.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-apparmor-profile-for-a-container — même page, section « Set the AppArmor Profile for a Container » : un Pod qui demande explicitement `RuntimeDefault` n'est pas admis sur un nœud sans AppArmor, alors qu'un Pod qui ne dit rien l'est.
- #link https://kubernetes.io/docs/tutorials/security/apparmor/ — Restrict a Container's Access to Resources with AppArmor : les prérequis côté nœud, le champ `appArmorProfile` et la vérification par `/proc/1/attr/current`.
- #link https://kubernetes.io/docs/concepts/security/linux-kernel-security-constraints/#kernel-security-features-privileged-containers — même page que la première, section « Kernel-level security features and privileged containers » : un conteneur privilégié tourne en seccomp `Unconfined` et ignore AppArmor.
- #link https://docs.docker.com/engine/security/seccomp/ — Docker, Seccomp security profiles for Docker : Docker applique un profil seccomp par défaut à ses conteneurs.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html — proc_pid_status(5) : la ligne `Seccomp` vaut 0 pour désactivé, 1 pour le mode strict, 2 pour le mode filtre.
