---
id: cfg-command-args
titre: "Comment `command` et `args` d'un conteneur se combinent-ils avec ENTRYPOINT et CMD de l'image ?"
niveau: 3
tags: [conteneur, command, args, env]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la correspondance entre les deux champs de Kubernetes et
les deux instructions du Dockerfile, et surtout les deux pièges : `command` seul efface
le CMD de l'image, et `$(VAR)` n'est pas une syntaxe de shell. Une réponse qui inverse
`command` et CMD est fréquente et se remarque tout de suite.

## Réponse en 30 secondes

`command` remplace l'ENTRYPOINT de l'image, et `args` remplace son CMD. Les noms prêtent
à confusion : le `command` de Kubernetes n'est pas le CMD de Docker. Si tu ne donnes
rien, l'image tourne avec son ENTRYPOINT et son CMD. Si tu donnes seulement `args`,
l'ENTRYPOINT est gardé et reçoit tes arguments. Si tu donnes seulement `command`, le CMD
de l'image est ignoré, ce qui surprend souvent. Aucun shell n'intervient : les deux
champs sont des listes passées telles quelles au processus. La seule substitution
possible est `$(VAR)`, que le kubelet remplace par la valeur d'une variable
d'environnement du conteneur avant de lancer le processus. Un `$VAR` sans parenthèses
reste du texte, sauf si tu lances toi-même un shell.

## Comprendre

L'image du laboratoire, agnhost, déclare `ENTRYPOINT ["/agnhost"]` et `CMD ["pause"]`.
Lancée sans rien préciser, elle exécute donc `/agnhost pause`. Un Pod est l'objet
Kubernetes qui enveloppe un ou plusieurs conteneurs. Quatre Pods construits sur cette
image, avec les quatre combinaisons possibles de `command` et `args`, donnent quatre
processus différents.

| Dans le Pod | Processus lancé | Ce qui s'est passé |
|---|---|---|
| ni `command` ni `args` | `/agnhost pause` | ENTRYPOINT et CMD de l'image |
| `args: ["netexec", "--http-port=8080"]` | `/agnhost netexec --http-port=8080` | ENTRYPOINT gardé, CMD remplacé |
| `command: ["/agnhost"]` | `/agnhost` | ENTRYPOINT remplacé, CMD ignoré |
| `command: ["sleep"]` et `args: ["3600"]` | `sleep 3600` | les deux remplacés |

La troisième ligne est le piège. Le Pod redonne exactement l'ENTRYPOINT de l'image, et
on pourrait croire que rien ne change. Mais dès que `command` est présent, le CMD de
l'image n'est plus utilisé : le processus démarre sans argument, affiche son aide et se
termine. Un Dockerfile suit la même règle : redéfinir ENTRYPOINT par-dessus une image de
base remet à vide le CMD hérité. Cette règle a une logique : les arguments par défaut d'une image
sont écrits pour son programme par défaut, et n'ont pas de sens pour un autre. La
référence d'API prête à confusion sur ce point : elle décrit chaque champ à part et dit
d'`args` que le CMD de l'image sert quand il n'est pas fourni. L'expérience montre que
c'est vrai seulement si `command` est absent lui aussi.

Le second sujet est l'absence de shell. `command` et `args` sont des listes de chaînes
que le container runtime, le logiciel qui exécute les conteneurs sur le nœud, passe
directement à l'appel système qui lance le processus. Il
n'y a donc ni variable de shell, ni redirection, ni tube, ni `&&`. Kubernetes offre une
seule substitution, écrite `$(NOM)` avec des parenthèses. Le kubelet, l'agent du nœud qui
crée le conteneur, la remplace par la valeur de la variable d'environnement `NOM` définie
pour ce conteneur. Si la variable n'existe pas, le texte reste tel quel, sans erreur. Et
`$$(NOM)` produit le texte littéral `$(NOM)`, pour les cas où tu veux vraiment ces
caractères.

L'expérience le montre sur une seule ligne. Avec la variable `CIBLE=monde`, les quatre
arguments `$(CIBLE)`, `$CIBLE`, `$$(CIBLE)` et `$(ABSENTE)` deviennent `monde`, `$CIBLE`,
`$(CIBLE)` et `$(ABSENTE)`. Seul le premier a été substitué. Le deuxième est la syntaxe
d'un shell, et aucun shell n'est là pour l'interpréter.

Quand tu as besoin d'un shell, tu le demandes : `command: ["sh", "-c"]` et le script
entier dans un seul élément de `args`. Le shell du conteneur développe alors `$CIBLE`
lui-même, à partir de son environnement. C'est commode, mais le processus principal du
conteneur devient le shell, et un shell ne transmet pas forcément le signal d'arrêt à son
enfant. Terminer le script par `exec mon-programme` remplace le shell par le programme et
règle le problème.

Dernier point : `command` et `args` ne peuvent pas être modifiés sur un Pod existant.
Dans un Deployment, l'objet qui gère un groupe de Pods identiques, les changer modifie le
modèle de Pod et déclenche un rollout, c'est-à-dire le remplacement progressif des Pods.

## Vérifie-le toi-même

Lis d'abord ce que l'image déclare, directement auprès du container runtime d'un nœud.

```bash
docker exec kubebank-worker crictl inspecti -o go-template --template '{{.info.imageSpec.config.Entrypoint}} {{.info.imageSpec.config.Cmd}}' registry.k8s.io/e2e-test-images/agnhost:2.53
```

- `docker exec kubebank-worker` : avec kind, chaque nœud est un conteneur Docker ; cette
  commande exécute la suite dans le nœud `kubebank-worker`.
- `crictl inspecti` : interroge le container runtime du nœud sur une image.
- `-o go-template` : demande une sortie mise en forme par un modèle.
- `--template '...'` : le modèle, qui n'affiche que les champs ENTRYPOINT et CMD.

```console
[/agnhost] [pause]
```

Le runtime ne connaît que les images déjà tirées sur ce nœud. Sur un laboratoire où aucun
Pod agnhost n'a encore tourné sur `kubebank-worker`, la commande répond
`no such image "registry.k8s.io/e2e-test-images/agnhost:2.53" present` : lance d'abord
`docker exec kubebank-worker crictl pull registry.k8s.io/e2e-test-images/agnhost:2.53`,
qui la télécharge, puis relance l'inspection.

Crée les quatre Pods du tableau. Prédis lequel ne restera pas en `Running`.

```bash
kubectl create namespace demo-cfg
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: rien
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
---
apiVersion: v1
kind: Pod
metadata:
  name: args-seuls
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Pod
metadata:
  name: command-seule
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["/agnhost"]
---
apiVersion: v1
kind: Pod
metadata:
  name: les-deux
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sleep"]
    args: ["3600"]
EOF
sleep 8
kubectl -n demo-cfg get pods
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `sleep 8` : laisse huit secondes aux conteneurs pour démarrer.

```console
NAME            READY   STATUS      RESTARTS   AGE
args-seuls      1/1     Running     0          8s
command-seule   0/1     Completed   0          8s
les-deux        1/1     Running     0          8s
rien            1/1     Running     0          8s
```

`command-seule` s'est terminé. Affiche la ligne de commande du premier processus des
trois autres, que le noyau expose dans `/proc/1/cmdline`.

```bash
for p in rien args-seuls les-deux; do kubectl -n demo-cfg exec $p -- sh -c 'tr "\0" " " < /proc/1/cmdline; echo'; done
```

- `exec $p --` : exécute dans le conteneur du Pod la commande qui suit les deux tirets.
- `sh -c '...'` : lance un shell dans le conteneur pour y lire le fichier.
- `tr "\0" " "` : dans ce fichier les arguments sont séparés par un octet nul ; `tr` le
  remplace par une espace pour que la ligne soit lisible.

```console
/agnhost pause 
/agnhost netexec --http-port=8080 
sleep 3600 
```

Les journaux de `command-seule` disent pourquoi il s'est arrêté.

```bash
kubectl -n demo-cfg logs command-seule
```

```console
Usage:
  app [command]

Available Commands:
  audit-proxy                           Listens on port 8080 for incoming audit events
```

Lancé sans le `pause` du CMD, le programme a affiché son aide et rendu la main. Passe à
la substitution, avec un Pod qui affiche quatre écritures différentes d'une variable.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: expansion
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    env:
    - name: CIBLE
      value: monde
    command: ["echo"]
    args: ["1: $(CIBLE)", "2: $CIBLE", "3: $$(CIBLE)", "4: $(ABSENTE)"]
EOF
sleep 5
kubectl -n demo-cfg logs expansion
```

```console
pod/expansion created
1: monde 2: $CIBLE 3: $(CIBLE) 4: $(ABSENTE)
```

Refais l'écriture numéro 2 en passant par un shell.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: avec-shell
spec:
  restartPolicy: Never
  containers:
  - name: c
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    env:
    - name: CIBLE
      value: monde
    command: ["sh", "-c"]
    args: ["echo 2: $CIBLE"]
EOF
sleep 5
kubectl -n demo-cfg logs avec-shell
```

```console
pod/avec-shell created
2: monde
```

Cette fois c'est le shell du conteneur qui a remplacé `$CIBLE`. Supprime le namespace
quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« `command` dans Kubernetes, c'est le CMD du Dockerfile. » C'est l'inverse, et les noms en
sont responsables : `command` correspond à ENTRYPOINT, `args` correspond à CMD. La
conséquence pratique est qu'écrire `command: ["--verbose"]` pour ajouter une option à une
image ne lui ajoute rien du tout. Le runtime essaie d'exécuter un programme nommé
`--verbose` : sur le laboratoire, le Pod passe en `StartError` avec le message
`exec: "--verbose": executable file not found in $PATH`. Pour passer des options au
programme de l'image, c'est `args` qu'il faut.

## Relances probables

- **Une variable peut-elle en référencer une autre dans `env` ?** Oui, avec la même
  syntaxe `$(NOM)`, mais seulement une variable définie plus haut dans la liste. L'ordre
  compte : une référence vers une variable définie plus bas reste du texte.
- **Peut-on utiliser dans `args` une valeur venue d'un ConfigMap ?** Oui, en deux temps :
  la clé du ConfigMap alimente une variable d'environnement avec `configMapKeyRef`, et
  `args` la reprend avec `$(NOM)`. Comme toute variable, elle est fixée au démarrage, ce
  que détaille [[cfg-env-ou-volume]].
- **Pourquoi mon conteneur met-il trente secondes à s'arrêter ?** Souvent parce que le
  processus principal est un shell lancé par `sh -c`, qui ne relaie pas le signal d'arrêt
  au programme. Le kubelet attend la fin du délai de grâce puis tue le conteneur.

## Sources

- #link https://kubernetes.io/docs/tasks/inject-data-application/define-command-argument-container/ — Define a Command and Arguments for a Container : `command` correspond à ENTRYPOINT et `args` à CMD, `args` seul garde la commande par défaut, la syntaxe `$(VAR)` et le recours à un shell.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/#Container — Pod, référence de l'API, type « Container », champs `command` et `args` : non exécutés dans un shell, non modifiables, référence non résolue laissée telle quelle, et `$$` pour échapper la syntaxe ; la page dit aussi que le CMD de l'image sert quand `args` n'est pas fourni, sans préciser le cas où `command` est donné seul.
- #link https://docs.docker.com/reference/dockerfile/#understand-how-cmd-and-entrypoint-interact — Dockerfile reference, section « Understand how CMD and ENTRYPOINT interact » : le CMD fournit les arguments par défaut de l'ENTRYPOINT, et redéfinir ENTRYPOINT remet à vide le CMD de l'image de base.
- #link https://docs.docker.com/reference/dockerfile/#entrypoint — Dockerfile reference, section « ENTRYPOINT » : un programme lancé par `/bin/sh -c` n'est pas le processus 1 du conteneur et ne reçoit pas le signal d'arrêt.
- #link https://kubernetes.io/docs/tasks/inject-data-application/define-interdependent-environment-variables/ — Define Dependent Environment Variables : une variable peut référencer une variable définie avant elle dans la liste, et l'ordre compte.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination — Pod Lifecycle, section « Termination of Pods » : le signal d'arrêt est envoyé au processus principal de chaque conteneur, puis le conteneur est tué à la fin du délai de grâce.
