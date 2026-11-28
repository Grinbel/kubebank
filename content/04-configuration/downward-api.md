---
id: cfg-downward-api
titre: "Comment un conteneur peut-il connaître son nom de Pod, son nœud ou ses limites de ressources ?"
niveau: 2
tags: [downward-api, env, volume]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la downward API et que tu ne proposes pas d'appeler l'API
server pour une information que le kubelet peut donner directement. Il écoute aussi si tu
sais quels champs passent par une variable, lesquels par un fichier, et lesquels suivent
une mise à jour.

## Réponse en 30 secondes

Avec la downward API. C'est le mécanisme par lequel le kubelet transmet au conteneur des
champs de son propre Pod, sans que l'application parle à l'API server ni reçoive de droits
RBAC. Elle a deux formes. En variable d'environnement, avec `fieldRef` pour un champ du
Pod comme son nom, son namespace, son adresse IP ou son nœud, et `resourceFieldRef` pour
les requests et les limits d'un conteneur. En fichiers, avec un volume `downwardAPI`, la
seule forme qui expose tous les labels ou toutes les annotations d'un coup. Les fichiers
suivent les changements de labels et d'annotations, les variables restent figées au
démarrage. Seule une liste fermée de champs est disponible.

## Comprendre

Dans le laboratoire, le Pod `moi` porte les labels `app=web` et `version=v1`, et son
conteneur a une limite de 500 millicœurs, soit un demi-cœur de processeur, et de 64 Mio.
Les limits fixent le plafond de CPU et de mémoire d'un conteneur, et les requests la part
qui lui est réservée sur le nœud. Sans rien installer dans l'image,
le conteneur trouve dans son environnement `POD_NAME=moi`, `NODE_NAME=kubebank-worker2`
et `POD_IP=10.244.1.51`, et il lit ses labels dans le fichier `/etc/podinfo/labels`.
Personne n'a écrit ces valeurs à l'avance : la plupart n'existaient pas avant que le
scheduler, le composant qui place chaque Pod, choisisse un nœud et que le réseau attribue une adresse.

C'est le besoin auquel répond la downward API. Beaucoup de programmes veulent savoir qui
ils sont : un nom d'instance à mettre dans leurs journaux, leur adresse à annoncer à
leurs pairs, la mémoire dont ils disposent pour dimensionner un cache. Ces informations
sont dans l'objet Pod, donc dans l'API. L'application pourrait les y lire, mais il lui
faudrait un client Kubernetes et des droits d'accès, ce qui la lie au cluster. Le kubelet
connaît déjà l'objet Pod, puisqu'il le lance. Il lui suffit de recopier les champs
demandés dans le conteneur, d'où le nom : l'information descend de l'API vers le
conteneur.

Les champs disponibles forment une liste fermée, et les deux formes ne donnent pas accès
aux mêmes.

| Champ | Variable | Fichier |
|---|---|---|
| `metadata.name`, `metadata.namespace`, `metadata.uid` | oui | oui |
| `metadata.labels['clé']`, `metadata.annotations['clé']` | oui | oui |
| `metadata.labels`, `metadata.annotations` en entier | non | oui |
| `spec.nodeName`, `spec.serviceAccountName` | oui | non |
| `status.podIP`, `status.podIPs`, `status.hostIP`, `status.hostIPs` | oui | non |
| requests et limits d'un conteneur, par `resourceFieldRef` | oui | oui |

La différence de comportement est la même que pour un ConfigMap. Une variable est fixée à
la création du conteneur. Un fichier du volume est réécrit par le kubelet quand le champ
change, ce qui arrive pour les labels, les annotations, et les ressources d'un conteneur
redimensionné à chaud. Dans l'expérience, le label `version` passe à `v2` : le fichier
suit en une seconde, parce que modifier un Pod réveille immédiatement le kubelet, et la
variable `VERSION` vaut toujours `v1`.

Les ressources ont un piège d'unité. Le champ `divisor` vaut 1 par défaut, ce qui
signifie des cœurs entiers pour le CPU et des octets pour la mémoire. Une limite de 500
millicœurs devient alors `1`, arrondie au cœur supérieur. Pour obtenir `500`, il faut
écrire `divisor: 1m`. Et si le conteneur n'a pas de limite, le kubelet expose à la place
la capacité allouable du nœud, ce qui évite à l'application un cas particulier.

Le fichier `labels` du laboratoire contient une ligne que tu n'as pas écrite,
`topology.kubernetes.io/zone="zone-b"`. Elle vient du contrôleur d'admission
`PodTopologyLabels`, un module de l'API server qui modifie les objets avant leur
enregistrement. Son interrupteur de fonctionnalité, la feature gate
`PodTopologyLabelsAdmission`, est en beta et actif par défaut depuis la v1.35. Quand un
Pod est attribué à un nœud, ce module recopie sur le Pod les labels de zone et de région
du nœud. La
downward API ne sait lire que les champs du Pod, pas ceux du nœud, et cette recopie rend
la zone accessible au conteneur.

## Vérifie-le toi-même

Crée un Pod qui se décrit lui-même par sept variables et un fichier.

```bash
kubectl create namespace demo-cfg
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: moi
  labels:
    app: web
    version: v1
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    resources:
      limits:
        cpu: 500m
        memory: 64Mi
    env:
    - name: POD_NAME
      valueFrom:
        fieldRef:
          fieldPath: metadata.name
    - name: POD_IP
      valueFrom:
        fieldRef:
          fieldPath: status.podIP
    - name: NODE_NAME
      valueFrom:
        fieldRef:
          fieldPath: spec.nodeName
    - name: VERSION
      valueFrom:
        fieldRef:
          fieldPath: metadata.labels['version']
    - name: CPU_LIMIT
      valueFrom:
        resourceFieldRef:
          resource: limits.cpu
    - name: CPU_LIMIT_MILLI
      valueFrom:
        resourceFieldRef:
          resource: limits.cpu
          divisor: 1m
    - name: MEMORY_LIMIT
      valueFrom:
        resourceFieldRef:
          resource: limits.memory
    volumeMounts:
    - name: podinfo
      mountPath: /etc/podinfo
  volumes:
  - name: podinfo
    downwardAPI:
      items:
      - path: labels
        fieldRef:
          fieldPath: metadata.labels
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/moi --timeout=60s
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.

Prédis la valeur de `CPU_LIMIT` pour une limite de `500m`, puis affiche les variables.

```bash
kubectl -n demo-cfg exec moi -- sh -c 'env | grep -E "^(POD|NODE|VERSION|CPU|MEMORY)" | sort'
```

- `exec moi --` : exécute dans le conteneur du Pod la commande qui suit les deux tirets.
- `sh -c '...'` : lance un shell dans le conteneur pour y enchaîner les trois commandes.
- `grep -E` : active les expressions régulières étendues, pour garder les lignes qui
  commencent par l'un des cinq préfixes.

```console
CPU_LIMIT=1
CPU_LIMIT_MILLI=500
MEMORY_LIMIT=67108864
NODE_NAME=kubebank-worker2
POD_IP=10.244.1.51
POD_NAME=moi
VERSION=v1
```

`CPU_LIMIT` vaut 1 et non 0,5 : avec le diviseur par défaut, la valeur est arrondie au
cœur supérieur. La mémoire est en octets, 64 fois 1 048 576. Lis maintenant le fichier.

```bash
kubectl -n demo-cfg exec moi -- cat /etc/podinfo/labels
```

```console
app="web"
topology.kubernetes.io/zone="zone-b"
version="v1"
```

Change le label `version`, attends que le fichier le reflète, puis compare le fichier et
la variable.

```bash
kubectl -n demo-cfg label pod moi version=v2 --overwrite
kubectl -n demo-cfg exec moi -- sh -c 'until grep -q v2 /etc/podinfo/labels; do sleep 1; done'
kubectl -n demo-cfg exec moi -- sh -c 'cat /etc/podinfo/labels; echo; echo "VERSION=$VERSION"'
```

- `--overwrite` : autorise le remplacement d'un label qui existe déjà.
- `grep -q` : cherche sans rien afficher ; la boucle `until` recommence chaque seconde
  tant que le fichier ne contient pas `v2`.

```console
pod/moi labeled
app="web"
topology.kubernetes.io/zone="zone-b"
version="v2"
VERSION=v1
```

La boucle a rendu la main au bout d'une seconde. Le fichier porte `v2`, la variable est
restée à `v1`. Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« La downward API donne accès à tous les champs du Pod. » Elle n'en donne qu'une liste
fermée, et un champ hors liste est refusé à la création du Pod : sur le laboratoire, un
`fieldPath` qui vise `spec.containers[0].image` reçoit l'erreur `field label not
supported`. Tu ne peux pas lire par ce moyen les labels du nœud, l'image d'un conteneur
ou le nom du Deployment propriétaire. Pour le reste, il faut un label ou une annotation posé sur le Pod par celui qui le crée, ou un
vrai client de l'API avec les droits correspondants.

## Relances probables

- **Pourquoi ne pas simplement lire le nom du Pod dans le hostname ?** Le hostname vaut le
  nom du Pod par défaut, mais ce défaut se change avec `spec.hostname`, et il ne donne ni
  le namespace, ni le nœud, ni l'adresse IP. La downward API est explicite et couvre tous
  ces champs.
- **Comment une application apprend-elle sa limite mémoire ?** Par `resourceFieldRef` sur
  `limits.memory`, en variable ou en fichier. Elle peut ainsi régler la taille de son tas
  ou de son cache sur la limite du conteneur plutôt que sur la mémoire du nœud.
  Ce que la limite change pour le conteneur est expliqué dans [[res-requests-limits]].
- **Les fichiers de la downward API se mettent-ils à jour comme ceux d'un ConfigMap ?**
  Oui, par le même remplacement atomique de lien symbolique, décrit dans
  [[cfg-propagation-kubelet]]. Et comme pour un ConfigMap, un montage `subPath` ne suit
  pas.
- **Peut-on mélanger ces fichiers avec ceux d'un ConfigMap dans un même dossier ?** Oui,
  avec un volume projeté, sujet de [[cfg-volumes-projetes]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/downward-api/ — Downward API : la définition, et l'intérêt de ne pas coupler l'application au client Kubernetes.
- #link https://kubernetes.io/docs/concepts/workloads/pods/downward-api/#available-fields — Downward API, section « Available fields » : la liste des champs, ceux réservés aux variables, ceux réservés au volume, et la valeur de repli quand un conteneur n'a pas de limite.
- #link https://kubernetes.io/docs/tasks/inject-data-application/environment-variable-expose-pod-information/ — Expose Pod Information to Containers Through Environment Variables : les champs `fieldRef` et `resourceFieldRef` dans `env`.
- #link https://kubernetes.io/docs/tasks/inject-data-application/downward-api-volume-expose-pod-information/ — Expose Pod Information to Containers Through Files : le volume `downwardAPI`, sa mise à jour par lien symbolique, le diviseur qui vaut 1 par défaut, et l'absence de mise à jour avec `subPath`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#podtopologylabels — Admission Control in Kubernetes, section « PodTopologyLabels » : le contrôleur d'admission qui recopie sur le Pod les labels de zone et de région du nœud, pour les rendre lisibles par la downward API.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-hostname-and-subdomain-field — DNS for Services and Pods, section « Pod's hostname and subdomain fields » : le hostname d'un Pod vaut son nom, sauf si `spec.hostname` le remplace.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `PodTopologyLabelsAdmission` est en beta et activé par défaut depuis la v1.35.
