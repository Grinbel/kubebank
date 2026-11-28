---
id: sec-capabilities-host
titre: "Que donnent à un Pod les capabilities, `privileged`, `hostNetwork`, `hostPID` et `hostPath` ?"
niveau: 2
tags: [capabilities, privileged, hostpath, isolation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu mesures ce que chacun de ces champs retire à l'isolation d'un
conteneur, et si tu sais demander le minimum. La réponse qui l'inquiète est « j'ai mis
`privileged: true` parce que ça ne marchait pas sinon », sans pouvoir dire quelle
permission manquait.

## Réponse en 30 secondes

Sous Linux, le pouvoir de root est découpé en une quarantaine de capabilities, et le
container runtime n'en donne qu'une quinzaine à un conteneur. Le champ `capabilities` du
`securityContext` en retire ou en ajoute : la bonne pratique est `drop: ["ALL"]`, puis
d'ajouter seulement celle dont l'application a besoin. `privileged: true` fait l'inverse :
il donne toutes les capabilities, l'accès à tous les périphériques du nœud, et désactive
seccomp et AppArmor. Les champs `host*` retirent chacun une cloison : `hostNetwork` place
le Pod dans le réseau du nœud, `hostPID` lui montre tous les processus du nœud, et un
volume `hostPath` lui ouvre un répertoire du disque du nœud. Aucun n'a sa place dans une
application ordinaire, et le profil `baseline` les interdit tous.

## Comprendre

Sur un cluster jetable, lance quatre Pods et lis dans chacun la ligne `CapEff` de
`/proc/self/status`, qui est le masque des capabilities effectives du processus. Le Pod
sans réglage affiche `00000000a80425fb`. Le Pod qui écrit `drop: ["ALL"]` affiche des
zéros. Le Pod `privileged` affiche `000001ffffffffff`. Ces trois nombres résument la
question.

Une capability est une fraction du pouvoir de root. Historiquement, un processus était
root et pouvait tout, ou ne l'était pas. Le noyau a découpé ce pouvoir en unités nommées :
`CAP_CHOWN` pour changer le propriétaire d'un fichier, `CAP_NET_BIND_SERVICE` pour
écouter sur un port inférieur à 1024, `CAP_SYS_ADMIN` pour monter un système de fichiers
et bien d'autres opérations d'administration. Le masque `a80425fb` décode en quatorze
capabilities : c'est la liste par défaut de containerd, celle d'un conteneur root sans
réglage. Root dans un conteneur est donc déjà un root diminué, qui ne peut ni charger un
module du noyau ni monter un disque.

Tu peux diminuer encore. Dans le Pod `sans-cap`, la commande `id -u` répond 0, et pourtant
`chown` échoue avec `Operation not permitted` : sans `CAP_CHOWN`, root ne peut plus
changer un propriétaire. C'est pour cela que le profil `restricted` exige `drop: ["ALL"]`
et ne tolère qu'un seul ajout, `NET_BIND_SERVICE`.

| Champ | Ce qu'il change | Ce que tu observes dans l'expérience |
|---|---|---|
| `capabilities.drop: ["ALL"]` | retire toutes les capabilities | `CapEff` à zéro, `chown` refusé à root |
| `privileged: true` | toutes les capabilities, tous les périphériques, ni seccomp ni AppArmor | `CapEff` plein, 285 entrées dans `/dev` au lieu de 16 |
| `hostNetwork: true` | le Pod utilise le réseau du nœud | `hostname` renvoie le nom du nœud |
| `hostPID: true` | le Pod voit les processus du nœud | `pgrep` trouve le kubelet |
| volume `hostPath` | un répertoire du nœud est monté dans le Pod | `/etc/kubernetes` du nœud est lisible |

`privileged` n'est pas une capability de plus, c'est la levée de presque toutes les
protections à la fois. Le conteneur reçoit toutes les capabilities, voit les
périphériques de la machine, dont ses disques, et tourne sans profil seccomp ni AppArmor.
La référence de l'API le dit sans détour : un processus dans un conteneur privilégié
équivaut, pour l'essentiel, à root sur le nœud.

Les trois champs `host*` agissent autrement. Un conteneur est isolé par des namespaces
Linux, des cloisons du noyau qui donnent à un groupe de processus sa propre vue du réseau,
des processus ou des fichiers. `hostNetwork` et `hostPID` renoncent à l'une de ces
cloisons et placent le Pod dans le namespace du nœud. Avec `hostNetwork`, le Pod peut
écouter sur les ports de la machine et joindre ce qui n'écoute que sur son adresse locale.
Avec `hostPID`, il voit les processus de tous les autres Pods, avec leur ligne de
commande. `hostPath` perce le système de fichiers : la documentation prévient qu'il peut
exposer les identifiants du kubelet ou le socket du container runtime, et que cela suffit
pour sortir du conteneur.

Ces champs ont des usages légitimes, tous du côté de l'infrastructure : un plugin réseau a
besoin de `hostNetwork`, un collecteur de journaux d'un `hostPath` en lecture seule. Ils
se cantonnent à des namespaces réservés, et le reste du cluster les interdit à l'admission.

## Vérifie-le toi-même

Ces Pods touchent au nœud : crée un cluster jetable d'un seul nœud, jamais un cluster
partagé.

```bash
kind create cluster --name kb-sec --image "$NODE_IMAGE" --kubeconfig kb-sec.kubeconfig
export KUBECONFIG=$PWD/kb-sec.kubeconfig
kubectl create namespace demo-sec-cap
```

- `--name kb-sec` : le nom du cluster jetable.
- `--image "$NODE_IMAGE"` : l'image de nœud du laboratoire ; la variable est définie dans
  le fichier `lab/versions.env` du dépôt, à charger avant avec la commande `source`.
- `--kubeconfig` : le fichier où kind écrit l'accès au nouveau cluster, pour ne pas
  toucher à ton kubeconfig habituel.

```bash
kubectl apply -n demo-sec-cap -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: defaut
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: v1
kind: Pod
metadata:
  name: sans-cap
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    securityContext:
      capabilities:
        drop: ["ALL"]
---
apiVersion: v1
kind: Pod
metadata:
  name: privilegie
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    securityContext:
      privileged: true
---
apiVersion: v1
kind: Pod
metadata:
  name: hote
spec:
  hostNetwork: true
  hostPID: true
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: racine
      mountPath: /noeud
      readOnly: true
  volumes:
  - name: racine
    hostPath:
      path: /
EOF
kubectl -n demo-sec-cap wait --for=condition=Ready pod --all --timeout=180s
```

- `-n demo-sec-cap` : le namespace de travail.
- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand les Pods sont prêts ; `--all` les vise tous.
- `--timeout=180s` : laisse trois minutes, le temps de tirer l'image sur un nœud neuf.

Lis le masque des capabilities dans trois des Pods, puis fais décoder le premier par
l'outil `capsh`, présent sur le nœud.

```bash
kubectl -n demo-sec-cap exec defaut -- grep CapEff /proc/self/status
kubectl -n demo-sec-cap exec sans-cap -- grep CapEff /proc/self/status
kubectl -n demo-sec-cap exec privilegie -- grep CapEff /proc/self/status
docker exec kb-sec-control-plane capsh --decode=00000000a80425fb
```

- `exec defaut --` : exécute la commande qui suit dans le conteneur du Pod.
- `docker exec kb-sec-control-plane` : exécute la commande dans le nœud, qui est un
  conteneur Docker avec kind.
- `--decode=...` : traduit un masque hexadécimal en noms de capabilities.

```console
CapEff:	00000000a80425fb
CapEff:	0000000000000000
CapEff:	000001ffffffffff
0x00000000a80425fb=cap_chown,cap_dac_override,cap_fowner,cap_fsetid,cap_kill,cap_setgid,cap_setuid,cap_setpcap,cap_net_bind_service,cap_net_raw,cap_sys_chroot,cap_mknod,cap_audit_write,cap_setfcap
```

Prédis maintenant ce que donne `chown` lancé par root dans le Pod `sans-cap`.

```bash
kubectl -n demo-sec-cap exec sans-cap -- id -u
kubectl -n demo-sec-cap exec defaut -- chown 1000 /tmp
kubectl -n demo-sec-cap exec sans-cap -- chown 1000 /tmp
```

- `id -u` : affiche le numéro de l'utilisateur courant.
- `chown 1000 /tmp` : donne le répertoire `/tmp` à l'utilisateur 1000.

```console
0
chown: /tmp: Operation not permitted
command terminated with exit code 1
```

Le Pod `defaut` a exécuté `chown` sans rien afficher. Dans `sans-cap`, l'utilisateur est
toujours root et l'opération est refusée. Compare ensuite ce que voient le Pod privilégié
et le Pod `hote`.

```bash
kubectl -n demo-sec-cap exec defaut -- sh -c 'ls /dev | wc -l'
kubectl -n demo-sec-cap exec privilegie -- sh -c 'ls /dev | wc -l'
kubectl -n demo-sec-cap exec defaut -- hostname
kubectl -n demo-sec-cap exec hote -- hostname
kubectl -n demo-sec-cap exec hote -- pgrep -l kubelet
kubectl -n demo-sec-cap exec hote -- ls /noeud/etc/kubernetes
```

- `sh -c '...'` : lance un shell dans le conteneur pour y utiliser le tube.
- `wc -l` : compte les lignes, donc les entrées de `/dev`.
- `pgrep -l kubelet` : cherche un processus nommé kubelet et affiche son numéro et son nom.

```console
16
285
defaut
kb-sec-control-plane
786 /usr/bin/kubelet
admin.conf
controller-manager.conf
kubelet.conf
manifests
pki
scheduler.conf
super-admin.conf
```

Le conteneur privilégié voit tous les périphériques de la machine, et le nombre dépend
de ton matériel. Le Pod `hote` porte le nom du nœud, voit son kubelet, et liste le
répertoire où le control plane range ses certificats et le kubeconfig de
l'administrateur. Ce qu'un attaquant en fait est décrit dans [[sec-evasion-conteneur]].
Garde le cluster pour les questions suivantes, ou supprime-le.

```bash
kind delete cluster --name kb-sec
```

## Idée reçue

« Mon conteneur tourne en root, donc il peut tout faire dans son conteneur. » Root y est
borné par ses capabilities. Dans l'expérience, le Pod `sans-cap` est root et ne peut pas
changer le propriétaire d'un répertoire. À l'inverse, retirer root sans retirer
`privileged` ne protège de rien. L'utilisateur et les capabilities sont deux réglages
distincts, et un Pod durci règle les deux.

## Relances probables

- **Une application doit écouter sur le port 80 : que lui donnes-tu ?** `drop: ["ALL"]`
  puis `add: ["NET_BIND_SERVICE"]`, la seule capability que le profil `restricted`
  accepte en ajout. Plus simple encore, tu la fais écouter sur 8080 et tu laisses le
  Service exposer le port 80.
- **Un Pod non root a-t-il des capabilities ?** Par défaut, non : pour un utilisateur
  ordinaire, la liste accordée par le runtime n'est pas effective, et `CapEff` vaut zéro,
  comme dans le Pod `durci` de [[sec-securitycontext]].
- **Comment empêcher une équipe de créer un Pod `privileged` ?** Par l'admission : le
  profil `baseline` de [[sec-pod-security-admission]] refuse `privileged`, les namespaces
  de l'hôte et `hostPath`. RBAC ne le peut pas, parce qu'il ne lit pas le contenu du Pod.
- **`hostPath` en lecture seule est-il sans danger ?** Non. La lecture suffit à voler le
  kubeconfig du kubelet ou les clés du control plane, comme le montre la liste ci-dessus.

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-capabilities-for-a-container — Configure a Security Context for a Pod or Container, section « Set capabilities for a Container » : le champ `capabilities` ajoute ou retire des capabilities Linux à un conteneur.
- #link https://man7.org/linux/man-pages/man7/capabilities.7.html — capabilities(7) : le découpage du pouvoir de root en unités, et le rôle de `CAP_CHOWN`, `CAP_NET_BIND_SERVICE` et `CAP_SYS_ADMIN`.
- #link https://kubernetes.io/docs/concepts/security/linux-kernel-security-constraints/#privileged-containers — Linux kernel security constraints for Pods and containers, section « Privileged containers » : un conteneur privilégié reçoit toutes les capabilities et ignore les profils seccomp et AppArmor.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/#SecurityContext — Référence de l'API Pod, type SecurityContext : « processes in privileged containers are essentially equivalent to root on the host » ; par défaut, les capabilities sont celles du container runtime.
- #link https://kubernetes.io/docs/reference/storage/volume-types/#hostpath — Volume Types, section « hostPath » : l'avertissement sur les identifiants du kubelet et le socket du runtime, y compris pour un montage en lecture seule.
- #link https://kubernetes.io/docs/concepts/security/pod-security-standards/#baseline — Pod Security Standards, profil Baseline : interdiction de `privileged`, des namespaces de l'hôte et de `hostPath`, et liste des capabilities permises en ajout ; le profil Restricted exige `drop: ["ALL"]`.
