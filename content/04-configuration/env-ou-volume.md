---
id: cfg-env-ou-volume
titre: "Comment injecter une configuration dans un conteneur, et que se passe-t-il quand elle change ?"
niveau: 1
tags: [configmap, env, volume]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre les deux façons de consommer un ConfigMap ou un Secret, et surtout
ce qui les distingue quand la valeur change. La réponse qui l'inquiète est « je modifie le
ConfigMap et l'application prend la nouvelle valeur », sans dire laquelle des deux façons
le permet.

## Réponse en 30 secondes

Il y a deux portes d'entrée. La première est la variable d'environnement : le kubelet lit
la valeur au moment où il crée le conteneur et la lui passe, comme le ferait `docker run
-e`. La seconde est le volume : chaque clé du ConfigMap devient un fichier dans un dossier
du conteneur. La différence se voit à la mise à jour. Une variable d'environnement est
fixée au démarrage du processus et ne change plus jamais, il faut recréer le Pod. Un
fichier monté est réécrit par le kubelet sans redémarrage, avec un délai qui va de
quelques secondes à une minute et demie. Encore faut-il que l'application relise son
fichier : Kubernetes change le fichier, il ne prévient pas le processus.

## Comprendre

Dans le laboratoire, le ConfigMap `app-config`, l'objet Kubernetes qui range des paires
clé-valeur de configuration hors de l'image, contient `LOG_LEVEL=info`. Le Pod
`deux-portes`, l'unité qui fait tourner son conteneur, le reçoit deux fois : dans une
variable d'environnement `LOG_LEVEL`, et dans un fichier `/etc/config/LOG_LEVEL`. Tu passes la valeur à `debug` dans le ConfigMap. Un
peu plus tard, le fichier contient `debug` et la variable vaut toujours `info`. Les deux
chemins partent du même objet et n'arrivent pas au même résultat.

```diagram
type: blocks
caption: Le kubelet copie la valeur dans la variable une seule fois, à la création du conteneur. Après chaque changement du ConfigMap, il réécrit le fichier à sa synchronisation suivante du Pod.
nodes:
  - {id: cm, label: ConfigMap app-config, sub: "LOG_LEVEL: debug", at: [1, 1], style: ext}
  - {id: kubelet, label: kubelet, sub: "sur le nœud du Pod", at: [2, 1], style: accent}
  - {id: env, label: "variable LOG_LEVEL", sub: "info, figée", at: [3, 1]}
  - {id: file, label: "/etc/config/LOG_LEVEL", sub: "debug, tenu à jour", at: [3, 2]}
groups:
  - {label: "conteneur", from: [3, 1], to: [3, 2]}
edges:
  - kubelet -> cm: watch
  - kubelet -> env: au démarrage
  - kubelet => file: à la synchro suivante
```

La variable d'environnement se déclare dans le conteneur, avec le champ `env` et une
référence `configMapKeyRef` pour une clé précise, ou avec `envFrom` pour importer toutes
les clés d'un coup. Pour un Secret, la référence s'appelle `secretKeyRef`. Le kubelet,
l'agent qui lance les conteneurs sur le nœud, résout ces références quand il crée le
conteneur et passe le résultat au container runtime, le logiciel qui exécute réellement
les conteneurs. À partir de là, la valeur vit dans
la mémoire du processus, qui l'a reçue à son lancement comme tout programme Unix reçoit
son environnement. Kubernetes n'a aucun moyen de la rafraîchir ensuite : seul un nouveau
conteneur lira la nouvelle valeur.

Le volume fonctionne autrement. Tu déclares un volume de type `configMap` dans le Pod et
tu le montes dans le conteneur avec `volumeMounts`. Le kubelet écrit alors un fichier par
clé dans un dossier du nœud, et ce dossier apparaît dans le conteneur. Comme le kubelet
garde la main sur ce dossier, il peut le réécrire quand le ConfigMap change. Il le fait
lors de ses synchronisations périodiques du Pod, ce qui explique le délai : le fichier
change entre quelques secondes et une minute et demie après la modification.

Le choix entre les deux dépend de ce que l'application sait faire. Une variable convient
à une valeur simple que le programme lit une fois au démarrage, et elle rend le
comportement prévisible : le Pod garde la configuration avec laquelle il est né. Un
fichier convient à une configuration structurée, à un certificat, ou à une valeur que tu
veux changer sans redémarrer. Mais le fichier mis à jour ne sert à rien si le programme
ne le relit pas. Il doit surveiller le fichier, le relire à intervalles réguliers, ou
recevoir un signal qui lui demande de recharger.

Deux cas échappent à la mise à jour automatique et piègent régulièrement : un fichier
monté avec `subPath`, et un ConfigMap déclaré immutable. Ils sont traités à part, dans
[[cfg-limites-pannes]] et [[cfg-immutable]].

## Vérifie-le toi-même

Crée le ConfigMap, puis un Pod qui le reçoit par les deux portes à la fois.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create configmap app-config --from-literal=LOG_LEVEL=info
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-literal=LOG_LEVEL=info` : crée la clé `LOG_LEVEL` avec la valeur `info`.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: deux-portes
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    env:
    - name: LOG_LEVEL
      valueFrom:
        configMapKeyRef:
          name: app-config
          key: LOG_LEVEL
    volumeMounts:
    - name: config
      mountPath: /etc/config
  volumes:
  - name: config
    configMap:
      name: app-config
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/deux-portes --timeout=60s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.

Affiche la variable et le fichier côte à côte. Cette commande resservira deux fois.

```bash
kubectl -n demo-cfg exec deux-portes -- sh -c 'echo "variable : $LOG_LEVEL"; echo "fichier  : $(cat /etc/config/LOG_LEVEL)"'
```

- `exec deux-portes --` : exécute dans le conteneur du Pod la commande qui suit les deux
  tirets.
- `sh -c '...'` : lance un shell dans le conteneur et lui donne le texte entre apostrophes
  à exécuter, pour que `$LOG_LEVEL` soit lu dans le conteneur et pas sur ta machine.

```console
variable : info
fichier  : info
```

Change la valeur dans le ConfigMap, puis attends que le fichier la reflète. Prédis avant
de regarder ce que vaudront la variable et le fichier.

```bash
kubectl -n demo-cfg patch configmap app-config --type merge -p '{"data":{"LOG_LEVEL":"debug"}}'
kubectl -n demo-cfg exec deux-portes -- sh -c 'until grep -q debug /etc/config/LOG_LEVEL; do sleep 1; done'
```

- `--type merge` : le correctif est un fragment JSON fusionné dans l'objet existant.
- `-p '{...}'` : le correctif lui-même, ici la nouvelle valeur de la clé `LOG_LEVEL`.
- `grep -q` : cherche le mot sans rien afficher ; la boucle `until` recommence chaque
  seconde tant que le fichier ne contient pas `debug`.

La boucle rend la main quand le fichier a changé. Sur le laboratoire, les mesures de
[[cfg-propagation-kubelet]] vont de seize à soixante-dix-sept secondes selon le moment de
la modification. Relance alors la commande d'affichage.

```console
variable : info
fichier  : debug
```

Le fichier a suivi, la variable non. Pour que la variable change, il faut un nouveau
conteneur. Recrée le Pod à partir de sa propre définition, puis affiche une dernière fois.

```bash
kubectl -n demo-cfg get pod deux-portes -o yaml | kubectl replace --force -f -
kubectl -n demo-cfg wait --for=condition=Ready pod/deux-portes --timeout=60s
```

- `-o yaml` : sort la définition complète du Pod, que la commande suivante relit.
- `replace --force` : supprime l'objet puis le recrée à partir du manifeste reçu.

```console
pod "deux-portes" deleted from demo-cfg namespace
pod/deux-portes replaced
pod/deux-portes condition met
```

```console
variable : debug
fichier  : debug
```

Le namespace ne sert plus, tu peux le supprimer.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Quand je modifie un ConfigMap, Kubernetes redémarre les Pods qui l'utilisent. » Rien ne
redémarre. Le ConfigMap n'est pas dans le modèle de Pod du Deployment, l'objet qui gère un
groupe de Pods identiques, donc le modifier ne déclenche aucun rollout, c'est-à-dire aucun
remplacement des Pods. Les fichiers montés changent en silence, les variables
d'environnement gardent l'ancienne valeur, et tu te retrouves avec des Pods qui ne lisent
pas tous la même configuration selon leur date de naissance.

## Relances probables

- **Comment forcer les Pods à prendre la nouvelle valeur ?** Par un rollout, que tu
  déclenches à la main ou en liant le modèle de Pod au contenu du ConfigMap. Les
  techniques sont dans [[cfg-rollout-configmap]].
- **Pourquoi le fichier met-il parfois plus d'une minute à changer ?** Parce que le
  kubelet ne réécrit le volume que lorsqu'il resynchronise le Pod, toutes les 60 à 90
  secondes. Le mécanisme complet est dans
  [[cfg-propagation-kubelet]].
- **Un mot de passe, plutôt en variable ou en fichier ?** Plutôt en fichier. La
  documentation de Kubernetes note qu'une variable d'environnement fuit plus facilement,
  par exemple dans un rapport de plantage écrit dans les journaux, alors qu'un fichier
  est protégé par ses permissions.
- **Et si le ConfigMap n'existe pas au démarrage ?** Le conteneur ne démarre pas, sauf si
  la référence est marquée `optional`. Voir [[cfg-limites-pannes]].

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/configmap/#configmaps-and-pods — ConfigMaps, section « ConfigMaps and Pods » : les façons de consommer un ConfigMap, dont les variables d'environnement et les fichiers d'un volume en lecture seule.
- #link https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically — ConfigMaps, section « Mounted ConfigMaps are updated automatically » : les fichiers montés sont mis à jour par le kubelet avec un délai, les variables d'environnement ne le sont pas et demandent un redémarrage du Pod.
- #link https://kubernetes.io/docs/concepts/configuration/configmap/#using-configmaps-as-environment-variables — ConfigMaps, section « Using Configmaps as environment variables » : les champs `env[].valueFrom.configMapKeyRef` et `envFrom`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/ — Configure a Pod to Use a ConfigMap : les manifestes complets pour chaque façon d'injecter un ConfigMap.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/#secrets — Security Checklist, section « Secrets » : la méthode par variable d'environnement est plus exposée aux fuites que les fichiers, protégés par des permissions.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#using-secrets-as-environment-variables — Secrets, section « Using Secrets as environment variables » : le champ `env[].valueFrom.secretKeyRef`.
