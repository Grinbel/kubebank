---
id: cfg-immutable
titre: "À quoi sert un ConfigMap ou un Secret immutable ?"
niveau: 2
tags: [configmap, secret, immutable]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le champ `immutable`, ses deux bénéfices, et sa
conséquence pratique : on ne modifie plus l'objet, on en crée un autre. Il attend que tu
relies ce champ à une façon de déployer, pas seulement à un verrou.

## Réponse en 30 secondes

Le champ `immutable: true` gèle les données d'un ConfigMap ou d'un Secret. L'API server
refuse ensuite toute modification de `data`, et refuse aussi de retirer le verrou : il ne
reste qu'à supprimer l'objet et à le recréer. On y gagne deux choses. Une sécurité, parce
qu'une modification accidentelle ne peut plus atteindre tous les Pods qui montent cet
objet. Et de la performance sur les très gros clusters, parce que le kubelet n'a plus
besoin de surveiller un objet qui ne changera pas, ce qui soulage l'API server. En
pratique, l'immutabilité va avec des noms versionnés : chaque changement de configuration
crée un nouvel objet, et le Deployment qui le référence fait un rollout.

## Comprendre

Dans le laboratoire, le ConfigMap `regles` contient `mode: strict` et porte
`immutable: true`. Quand tu tentes de passer `mode` à `souple`, l'API server répond
`field is immutable when immutable is set`. Quand tu tentes de remettre `immutable` à
`false`, il donne la même réponse. Le verrou ne se retire pas : c'est ce qui le rend
fiable, puisque personne ne peut le lever « juste pour une fois ».

Le premier bénéfice est la protection contre l'erreur. Un ConfigMap ordinaire monté en
volume est propagé à tous les Pods qui le lisent en une minute et demie environ. Une faute
de frappe dans ce ConfigMap atteint donc toute la flotte presque en même temps, sans
rollout, c'est-à-dire sans le remplacement progressif des Pods qu'orchestre un Deployment,
sans readiness probe pour l'arrêter, et sans révision vers laquelle revenir. Avec
un objet immutable, ce chemin est fermé. Un changement de configuration devient un nouvel
objet, que les Pods ne lisent qu'après un rollout que tu contrôles.

Le second bénéfice concerne la charge du control plane, l'ensemble des composants qui
pilotent le cluster. Pour tenir à jour les volumes, le kubelet de chaque nœud maintient par défaut un watch, une connexion ouverte vers l'API
server, sur chaque ConfigMap et chaque Secret utilisé par ses Pods. Sur un cluster qui
compte des dizaines de milliers de montages distincts, ces watches pèsent sur l'API
server. Quand un objet est marqué immutable, le kubelet sait qu'il ne changera plus et
ferme son watch. La documentation situe le gain à cette échelle : sur un petit cluster,
tu ne le mesureras pas.

Ce second point va de pair avec une conséquence que l'expérience montre : le kubelet ne
suit plus l'objet, et il ne réagit pas non plus à sa suppression. Si tu supprimes un ConfigMap
immutable et que tu en recrées un du même nom avec un autre contenu, les Pods déjà lancés
gardent l'ancien contenu : la documentation prévient qu'ils conservent leur montage vers
l'objet supprimé, et recommande de les recréer. Sur le laboratoire, le Pod lisait toujours
`strict` deux minutes et demie après la recréation, et seul un nouveau Pod a lu `souple`.
Fait avec un ConfigMap ordinaire, le même remplacement est arrivé dans le Pod en
cinquante secondes lors d'un essai et en quarante-sept lors d'un autre. Réutiliser un nom
est donc la mauvaise façon de faire.

La bonne façon est de versionner le nom. Tu crées `regles-v1`, puis `regles-v2` quand le
contenu change, et tu modifies la référence dans le modèle de Pod du Deployment. Ce
changement de modèle déclenche un rollout ordinaire, avec ses sondes, sa progressivité et
son retour arrière : l'ancien ReplicaSet, l'objet qui garde le modèle de Pod de la version
précédente, pointe encore sur `regles-v1`, qui existe toujours. L'immutabilité garantit que `regles-v1` désigne pour toujours le même contenu,
ce qui rend le retour arrière exact.

Deux précisions. Seules les données sont gelées : les labels et les annotations de
l'objet restent modifiables. Et un objet existant peut devenir immutable après coup, par
une simple mise à jour qui ajoute le champ, mais le chemin inverse n'existe pas.

## Vérifie-le toi-même

Crée un ConfigMap immutable.

```bash
kubectl create namespace demo-cfg
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: regles
immutable: true
data:
  mode: strict
EOF
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Tente trois modifications : la donnée, le verrou lui-même, puis un label. Prédis
lesquelles passent.

```bash
kubectl -n demo-cfg patch configmap regles --type merge -p '{"data":{"mode":"souple"}}'
kubectl -n demo-cfg patch configmap regles --type merge -p '{"immutable":false}'
kubectl -n demo-cfg label configmap regles equipe=paiement
```

- `--type merge` : le correctif est un fragment JSON fusionné dans l'objet existant.
- `-p '{...}'` : le correctif lui-même.

```console
The ConfigMap "regles" is invalid: data: Forbidden: field is immutable when `immutable` is set
The ConfigMap "regles" is invalid: immutable: Forbidden: field is immutable when `immutable` is set
configmap/regles labeled
```

Les données et le verrou sont gelés, les métadonnées ne le sont pas. Monte maintenant ce
ConfigMap dans un Pod et lis le fichier.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: lecteur
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    volumeMounts:
    - name: regles
      mountPath: /etc/regles
  volumes:
  - name: regles
    configMap:
      name: regles
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/lecteur --timeout=60s
kubectl -n demo-cfg exec lecteur -- cat /etc/regles/mode
```

- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.
- `exec lecteur --` : exécute dans le conteneur du Pod la commande qui suit les deux tirets.

```console
strict
```

Fais ce qu'il ne faut pas faire : supprime le ConfigMap et recrée-le sous le même nom avec
un autre contenu. Attends deux minutes et demie, bien plus que le délai de propagation
d'un ConfigMap ordinaire, puis relis le fichier.

```bash
kubectl -n demo-cfg delete configmap regles
kubectl -n demo-cfg create configmap regles --from-literal=mode=souple
sleep 150
kubectl -n demo-cfg exec lecteur -- cat /etc/regles/mode
```

- `--from-literal=mode=souple` : crée la clé `mode` avec la valeur `souple`.

```console
configmap "regles" deleted from demo-cfg namespace
configmap/regles created
strict
```

Le Pod lit toujours `strict`, alors qu'aucun ConfigMap du cluster ne contient plus cette
valeur. Recrée le Pod à partir de sa définition : le nouveau lit le nouveau contenu.

```bash
kubectl -n demo-cfg get pod lecteur -o yaml | kubectl replace --force -f -
kubectl -n demo-cfg wait --for=condition=Ready pod/lecteur --timeout=60s
kubectl -n demo-cfg exec lecteur -- cat /etc/regles/mode
```

- `-o yaml` : sort la définition complète du Pod, que la commande suivante relit.
- `replace --force` : supprime l'objet puis le recrée à partir du manifeste reçu.

```console
pod "lecteur" deleted from demo-cfg namespace
pod/lecteur replaced
pod/lecteur condition met
souple
```

Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Immutable veut dire que la configuration ne peut plus jamais changer. » C'est l'objet
qui ne change plus, pas la configuration de l'application. Tu changes de configuration en
créant un nouvel objet et en déplaçant la référence, exactement comme tu changes de
version d'application en poussant une nouvelle image sous un nouveau tag plutôt qu'en
réécrivant l'ancienne.

## Relances probables

- **Comment enchaîner un rollout à chaque nouvelle version du ConfigMap ?** En mettant le
  nom versionné, ou une empreinte du contenu, dans le modèle de Pod. Kustomize et Helm
  savent le faire, voir [[cfg-rollout-configmap]].
- **Que deviennent les anciens objets `regles-v1`, `regles-v2` ?** Rien ne les supprime
  automatiquement. Il faut les nettoyer toi-même, en gardant ceux que référencent encore
  les anciens ReplicaSets si tu veux pouvoir revenir en arrière.
- **Pourquoi le kubelet surveille-t-il les ConfigMaps ?** Pour réécrire les fichiers des
  volumes quand l'objet change. Le mécanisme est dans [[cfg-propagation-kubelet]].

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/configmap/#configmap-immutable — ConfigMaps, section « Immutable ConfigMaps » : la fonctionnalité est stable depuis la v1.21, protège des mises à jour accidentelles, réduit la charge de l'API server en fermant les watches, et ne se retire pas : il faut supprimer et recréer l'objet, puis recréer les Pods qui gardent un montage vers l'objet supprimé.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#secret-immutable — Secrets, section « Immutable Secrets » : le même champ pour les Secrets, le kubelet n'ayant plus à maintenir de watch sur un Secret immutable, et la possibilité de rendre immutable un Secret existant.
- #link https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically — ConfigMaps, section « Mounted ConfigMaps are updated automatically » : le kubelet propage par défaut les changements par watch, avec un délai lié à sa période de synchronisation.
