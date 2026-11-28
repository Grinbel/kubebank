---
id: sec-pod-security-admission
titre: "Que sont les Pod Security Standards, et comment Pod Security Admission les fait-il respecter ?"
niveau: 2
tags: [pod-security, admission, namespace]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais le mécanisme intégré qui a remplacé les
PodSecurityPolicy, et si tu sépares la norme de l'outil qui l'applique. La réponse qui
l'inquiète cite encore PodSecurityPolicy comme une solution actuelle, ou ne sait pas
expliquer pourquoi un Deployment est accepté alors qu'aucun de ses Pods ne démarre.

## Réponse en 30 secondes

Les Pod Security Standards sont trois profils qui décrivent ce qu'un Pod a le droit de
demander. `privileged` n'interdit rien. `baseline` bloque les élévations de privilèges
connues : conteneur privilégié, namespaces de l'hôte, volumes `hostPath`. `restricted`
ajoute les bonnes pratiques de durcissement : pas de root, pas d'élévation, toutes les
capabilities retirées, un profil seccomp. Pod Security Admission est l'admission
controller intégré qui applique ces profils, stable depuis la version 1.25. Il se règle par
des labels sur le namespace, avec trois modes : `enforce` rejette le Pod, `warn` renvoie un
avertissement à l'utilisateur, `audit` annote le journal d'audit. Il vérifie, il ne corrige
rien, et le mode `enforce` ne s'applique qu'aux Pods, pas aux Deployments.

## Comprendre

Sur le laboratoire, le namespace `demo-sec-psa` porte trois labels : `enforce=baseline`,
`warn=restricted` et `audit=restricted`. Un Pod qui demande `hostNetwork: true` y est
refusé, avec le message `violates PodSecurity "baseline:latest"`. Un Pod ordinaire, sans
aucun `securityContext`, y est créé, mais `kubectl` affiche un avertissement qui énumère
quatre manquements au profil `restricted`. Le même namespace applique donc deux profils à
la fois, l'un qui bloque et l'autre qui prévient.

Il faut séparer deux choses. Les Pod Security Standards sont une norme, c'est-à-dire une
liste de champs du Pod avec, pour chacun, les valeurs permises. Pod Security Admission, ou
PSA, est un admission controller : un module de l'API server qui examine chaque Pod avant
son enregistrement et qui compare ses champs à cette norme.

| Profil | Ce qu'il interdit | Pour qui |
|---|---|---|
| `privileged` | rien | les composants du système : plugin réseau, agents de stockage |
| `baseline` | notamment `privileged`, `hostNetwork`, `hostPID`, `hostIPC`, `hostPath`, `hostPort`, les capabilities hors de la liste par défaut, seccomp `Unconfined` | une application courante, sans effort d'adaptation |
| `restricted` | tout `baseline`, plus : tourner en root, l'élévation de privilèges, toute capability sauf `NET_BIND_SERVICE`, l'absence de profil seccomp, les volumes hors d'une liste courte | les applications sensibles et les équipes en qui tu as moins confiance |

Le choix se fait namespace par namespace, par un label
`pod-security.kubernetes.io/<mode>: <profil>`. Un namespace sans label est traité en
`privileged` : par défaut, PSA est actif et ne bloque rien. Les trois modes sont
indépendants, ce qui permet de bloquer à un niveau et d'observer au niveau suivant, comme
dans notre namespace.

Le point qui piège en entretien concerne les objets qui créent des Pods. Tu ne crées
presque jamais un Pod toi-même : tu crées un Deployment, et un contrôleur crée les Pods à
ta place. Les modes `warn` et `audit` s'appliquent au modèle de Pod du Deployment, pour
te prévenir tôt. Le mode `enforce`, lui, ne s'applique qu'aux Pods.

```diagram
type: sequence
caption: En mode enforce, le Deployment est accepté et c'est le Pod créé par le contrôleur qui est refusé. Le refus n'arrive donc jamais jusqu'à ton terminal.
actors: [kubectl, kube-apiserver, admission PodSecurity, replicaset-controller]
steps:
  - "kubectl -> kube-apiserver: POST Deployment web"
  - "kube-apiserver -> admission PodSecurity: modèle de Pod : warn et audit"
  - "kube-apiserver --> kubectl: 201 Created, avec un Warning"
  - "== le contrôleur crée le Pod =="
  - "replicaset-controller -> kube-apiserver: POST Pod web-75bbbb76bc-…"
  - "kube-apiserver => admission PodSecurity: Pod : enforce restricted"
  - "kube-apiserver --> replicaset-controller: 403 Forbidden"
```

Le refus de l'étape 6 est renvoyé au contrôleur de ReplicaSets, pas à toi. Ta commande a
réussi, ton pipeline est vert, et le Deployment reste à zéro Pod. Le message se trouve
dans les événements du ReplicaSet, et l'avertissement de l'étape 3 était le seul signal
visible dans ton terminal.

PSA a deux limites voulues. Il valide et ne modifie rien : il n'ajoutera jamais
`runAsNonRoot` à ta place. Il ne connaît que trois profils et ne lit que les champs de la
norme : une règle maison, comme « les images viennent de notre registre », relève d'un
autre outil.

## Vérifie-le toi-même

Crée le namespace et pose les trois labels.

```bash
kubectl create namespace demo-sec-psa
kubectl label namespace demo-sec-psa pod-security.kubernetes.io/enforce=baseline pod-security.kubernetes.io/warn=restricted pod-security.kubernetes.io/audit=restricted
```

- `label namespace demo-sec-psa` : ajoute des labels à l'objet Namespace.
- `pod-security.kubernetes.io/enforce=baseline` : rejette les Pods hors du profil `baseline`.
- `pod-security.kubernetes.io/warn=restricted` : avertit pour ce qui sort du profil `restricted`.
- `pod-security.kubernetes.io/audit=restricted` : annote le journal d'audit au même niveau.

Prédis le sort de deux Pods : le premier demande le réseau du nœud, le second ne demande rien.

```bash
kubectl -n demo-sec-psa run hote --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"hostNetwork":true}}' -- pause
kubectl -n demo-sec-psa run simple --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
```

- `-n demo-sec-psa` : le namespace visé.
- `--image=...` : l'image de test ; sa commande `pause` ne fait qu'attendre.
- `--overrides='...'` : fusionne ce fragment JSON dans le Pod généré, ici pour demander
  le réseau du nœud.
- `--` : ce qui suit est la commande du conteneur.

```console
Error from server (Forbidden): pods "hote" is forbidden: violates PodSecurity "baseline:latest": host namespaces (hostNetwork=true)
Warning: would violate PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "simple" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "simple" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "simple" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "simple" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
pod/simple created
```

Le premier Pod est rejeté par `enforce`. Le second est créé, et l'avertissement te donne
la liste exacte des quatre champs à écrire pour atteindre `restricted`. Écris-les.

```bash
kubectl apply -n demo-sec-psa -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: conforme
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop: ["ALL"]
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
pod/conforme created
```

Aucun avertissement cette fois. Passe maintenant `enforce` à `restricted`, puis crée un
Deployment sans `securityContext` et prédis ce que tu verras.

```bash
kubectl label namespace demo-sec-psa --overwrite pod-security.kubernetes.io/enforce=restricted
kubectl -n demo-sec-psa create deployment web --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-sec-psa get deployment web
```

- `--overwrite` : autorise le remplacement d'un label qui existe déjà.

```console
Warning: existing pods in namespace "demo-sec-psa" violate the new PodSecurity enforce level "restricted:latest"
Warning: simple: allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile
namespace/demo-sec-psa labeled
Warning: would violate PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "agnhost" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "agnhost" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "agnhost" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "agnhost" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
deployment.apps/web created
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    0/1     0            0           4s
```

Le Deployment existe et n'a aucun Pod. Le refus est dans les événements du ReplicaSet.

```bash
kubectl -n demo-sec-psa get events --field-selector reason=FailedCreate -o jsonpath='{.items[0].message}{"\n"}'
```

- `--field-selector reason=FailedCreate` : ne garde que les événements de cette raison.
- `-o jsonpath='{.items[0].message}{"\n"}'` : n'affiche que le message du premier
  événement, suivi d'un retour à la ligne.

```console
Error creating: pods "web-75bbbb76bc-b6wr9" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "agnhost" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "agnhost" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "agnhost" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "agnhost" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
```

Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-sec-psa
```

## Idée reçue

« Avec `enforce=restricted`, un Deployment non conforme est refusé à la création. » Il est
accepté, comme le montre `deployment.apps/web created` ci-dessus. Le mode `enforce` ne
s'applique qu'aux Pods, et ce sont les Pods que le contrôleur tente de créer qui sont
rejetés, sans qu'aucune erreur ne remonte à `kubectl`. Un pipeline qui se contente de
`kubectl apply` ne voit rien. Il lui faut `kubectl rollout status`, qui attend des Pods
prêts et finit par échouer.

## Relances probables

- **Que sont devenues les PodSecurityPolicy ?** Elles ont été retirées en version 1.25. La
  documentation présente l'admission controller PodSecurity comme leur remplaçant, plus
  simple : trois profils fixes au lieu de règles liées à des comptes par RBAC.
- **Le Pod `simple`, déjà là, est-il supprimé quand le namespace passe à `restricted` ?**
  Non, PSA ne contrôle que les créations et les modifications, et il s'est contenté d'un
  avertissement. La façon d'amener un namespace existant à un profil plus strict est dans
  [[sec-psa-migration]].
- **Comment exprimer une règle que les trois profils ne couvrent pas ?** Par une politique
  d'admission à toi : une ValidatingAdmissionPolicy, écrite en CEL (Common Expression
  Language), ou un moteur comme Kyverno, ce que compare [[sec-validating-admission-policy]].
- **Que signifient exactement les champs réclamés par `restricted` ?** Les trois premiers
  sont détaillés dans [[sec-securitycontext]], les capabilities dans
  [[sec-capabilities-host]] et le profil seccomp dans [[sec-seccomp-apparmor]].

## Sources

- #link https://kubernetes.io/docs/concepts/security/pod-security-standards/ — Pod Security Standards : la définition des trois profils et, pour `baseline` et `restricted`, la liste des champs contrôlés avec leurs valeurs permises.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#pod-security-admission-labels-for-namespaces — Pod Security Admission, section « Pod Security Admission labels for namespaces » : les modes `enforce`, `audit` et `warn`, et la forme des labels.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#workload-resources-and-pod-templates — même page, section « Workload resources and Pod templates » : `audit` et `warn` s'appliquent aux objets qui portent un modèle de Pod, `enforce` seulement aux Pods.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-admission-controller/#configure-the-admission-controller — Enforce Pod Security Standards by Configuring the Built-in Admission Controller : le niveau par défaut d'un namespace sans label est `privileged`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#podsecurity — Admission Control in Kubernetes, section « PodSecurity » : un admission controller de validation, stable depuis la v1.25, qui a remplacé PodSecurityPolicy.
- #link https://kubernetes.io/docs/concepts/security/pod-security-policy/ — PodSecurityPolicy : la page d'archive, qui indique le retrait en v1.25.
