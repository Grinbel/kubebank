---
id: acc-chaine-autorisation
titre: "Dans quel ordre l'API server consulte-t-il ses modules d'autorisation, et à quoi servent Node et NodeRestriction ?"
niveau: 4
tags: [autorisation, node-authorizer, noderestriction, webhook]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que RBAC n'est pas seul : plusieurs modules se suivent, et
chacun peut autoriser, refuser ou s'abstenir. Il attend que tu saches dire quel module a
tranché pour une requête donnée, et pourquoi les kubelets ne sont pas gérés par RBAC. La
réponse qui l'inquiète cherche un RoleBinding derrière chaque autorisation.

## Réponse en 30 secondes

L'API server consulte une chaîne de modules d'autorisation, dans l'ordre de l'option
`--authorization-mode`, `Node,RBAC` sur un cluster kubeadm. Chaque module répond
« j'autorise », « je refuse » ou « sans avis ». Le premier qui autorise ou refuse tranche,
et si tous s'abstiennent la requête reçoit un 403. Le module Node ne s'occupe que des
kubelets : il leur accorde l'accès aux Secrets et ConfigMaps des Pods placés sur leur
propre nœud, d'après le graphe des objets, là où RBAC devrait leur ouvrir tous les
Secrets. NodeRestriction est son complément, côté admission : il limite ce qu'un kubelet
écrit à son propre Node et à ses propres Pods. Un webhook peut s'ajouter à la chaîne
pour déléguer la décision à un service externe.

## Comprendre

Sur le cluster jetable, emprunte l'identité du kubelet du nœud `kb-acc-worker` et envoie
cinq requêtes. Le journal d'audit note pour chacune la décision et sa raison :

| Requête du kubelet | Code | Décision | Raison notée dans l'audit |
|---|---|---|---|
| lire le Secret monté par un Pod de son nœud | 200 | allow | vide |
| lire le ConfigMap `kubeadm-config` | 200 | allow | `RBAC: allowed by RoleBinding…` |
| lire un Secret qu'aucun de ses Pods n'utilise | 403 | forbid | `node: no relationship found…` |
| poser un label réservé sur son propre Node | 403 | allow | vide |
| relire ce Secret après un RoleBinding à son nom | 200 | allow | `RBAC: allowed by RoleBinding…` |

Chaque ligne montre un trajet différent dans la chaîne.

```diagram
type: blocks
caption: Le premier module qui autorise ou refuse tranche. Une requête autorisée passe encore par l'admission, qui peut la rejeter.
nodes:
  - {id: req, label: requête, sub: "identité connue", at: [1, 1], style: ext}
  - {id: node, label: Node, sub: "kubelets seulement", at: [2, 1], style: accent}
  - {id: rbac, label: RBAC, sub: "rôles et liaisons", at: [3, 1]}
  - {id: refus, label: "403", sub: "personne n'autorise", at: [4, 1], style: muted}
  - {id: adm, label: admission, sub: "dont NodeRestriction", at: [3, 2]}
  - {id: etcd, label: etcd, at: [4, 2], style: store}
edges:
  - req -> node
  - node -> rbac: sans avis
  - rbac -> refus: sans avis
  - node -> adm: autorise
  - rbac -> adm: autorise
  - adm -> etcd: accepte
```

Le module Node est spécialisé. Il ne reconnaît que les identités du groupe `system:nodes`
dont le nom a la forme `system:node:<nœud>`, celle que porte le certificat de chaque
kubelet. Il tient un graphe des relations entre objets : tel Pod est placé sur tel nœud,
et ce Pod cite tel Secret, tel ConfigMap, tel volume. Un kubelet lit un Secret seulement
s'il existe un chemin de ce Secret à son nœud. C'est la première ligne du tableau, et la
raison est vide parce que ce module n'en écrit pas quand il autorise.

Quand la relation manque, le module Node ne refuse pas : il s'abstient, en laissant une
explication, et la question passe à RBAC, le contrôle d'accès par rôles. La troisième et
la cinquième ligne le prouvent. Le même Secret est d'abord refusé, puis lu dès qu'un
RoleBinding nomme `system:node:kb-acc-worker`. Il faut en retenir une règle de prudence :
toute liaison RBAC vers le groupe `system:nodes` s'ajoute aux droits de tous les kubelets
et annule le cloisonnement par nœud. D'ailleurs le ClusterRoleBinding `system:node`
d'origine n'a aucun sujet : le ClusterRole du même nom n'existe plus que pour la
compatibilité.

La quatrième ligne est la plus instructive : décision `allow`, code 403. L'autorisation a
dit oui, parce qu'un kubelet a le droit de modifier son objet Node. Le refus vient
ensuite, du module d'admission NodeRestriction. Il ne pouvait pas venir de l'autorisation,
qui ne voit pas le corps de la requête, donc pas le label demandé. NodeRestriction
interdit à un kubelet de toucher un autre Node que le sien, de modifier les taints du
sien, et d'y poser les labels préfixés `node-restriction.kubernetes.io/` ou
`node-role.kubernetes.io/`.

Deux éléments complètent la chaîne. Le groupe `system:masters` passe avant elle : ses
membres sont autorisés sans consulter RBAC ni aucun webhook. Dans l'audit, leur requête
est notée `allow` avec une raison vide, sans la mention d'un ClusterRoleBinding. On ne
retire donc pas ce pouvoir en supprimant une liaison, ce qui réserve ce groupe à l'accès
de secours. Le mode `Webhook`, lui, envoie chaque question à un service HTTP sous la forme
d'un objet SubjectAccessReview. Le service répond qu'il autorise, qu'il n'a pas d'avis, ou
qu'il refuse, et ce refus explicite arrête la chaîne, ce que RBAC ne sait pas faire.

La chaîne se décrit aussi dans un fichier, désigné par `--authorization-config`, à la
place de `--authorization-mode` ; cette fonction est stable depuis la version 1.32. Ce
fichier permet plusieurs webhooks, un ordre libre et des conditions écrites en CEL
(Common Expression Language, un langage d'expressions), qui évitent d'appeler un webhook
pour rien. Il fixe aussi un `failurePolicy` par webhook : `NoOpinion` ou `Deny` quand le
webhook ne répond pas.

## Vérifie-le toi-même

L'expérience emprunte l'identité d'un kubelet : fais-la sur le cluster jetable `kb-acc`
créé dans [[acc-audit]], depuis le même dossier, jamais sur un cluster partagé. Lis
d'abord les modules configurés, puis les sujets de la liaison `system:node`.

```bash
export KUBECONFIG=$PWD/kb-acc.kubeconfig
kubectl -n kube-system get pod kube-apiserver-kb-acc-control-plane -o yaml | grep -E "authorization-mode|enable-admission"
kubectl get clusterrolebinding system:node -o jsonpath='{.roleRef.name}{" : "}{.subjects}{"\n"}'
```

- `-n kube-system` : le namespace du Pod de l'API server.
- `-o yaml` : affiche l'objet complet ; `grep -E` y cherche l'un des deux motifs.
- `-o jsonpath='...'` : affiche le rôle cité par la liaison, puis la liste de ses sujets.

```console
    - --authorization-mode=Node,RBAC
    - --enable-admission-plugins=NodeRestriction
system:node : 
```

La liste des sujets est vide : les kubelets ne tiennent pas leurs droits de RBAC. Crée
deux Secrets et un Pod placé sur le worker, qui ne monte que le premier.

```bash
kubectl create namespace demo-acc-chaine
kubectl -n demo-acc-chaine create secret generic acc-monte --from-literal=cle=a
kubectl -n demo-acc-chaine create secret generic acc-orphelin --from-literal=cle=b
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sur-worker
  namespace: demo-acc-chaine
spec:
  nodeName: kb-acc-worker
  containers:
    - name: agnhost
      image: registry.k8s.io/e2e-test-images/agnhost:2.53
      args: ["pause"]
      volumeMounts:
        - name: secret
          mountPath: /etc/secret
  volumes:
    - name: secret
      secret:
        secretName: acc-monte
EOF
kubectl -n demo-acc-chaine wait --for=condition=Ready pod/sur-worker --timeout=180s
```

- `--from-literal` : la clé et la valeur du Secret.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=180s` : pendant trois
  minutes au plus.

```console
namespace/demo-acc-chaine created
secret/acc-monte created
secret/acc-orphelin created
pod/sur-worker created
pod/sur-worker condition met
```

Définis une fonction qui lance `kubectl` dans le nœud avec le kubeconfig du kubelet, puis
vérifie l'identité obtenue.

```bash
noeud() { docker exec kb-acc-worker kubectl --kubeconfig /etc/kubernetes/kubelet.conf "$@"; }
noeud auth whoami
```

- `docker exec kb-acc-worker` : exécute la commande dans le nœud, qui est un conteneur
  Docker avec kind.
- `--kubeconfig /etc/kubernetes/kubelet.conf` : le fichier d'accès du kubelet, qui pointe
  vers son certificat client.

```console
ATTRIBUTE                                           VALUE
Username                                            system:node:kb-acc-worker
Groups                                              [system:nodes system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=53ec13cd3b03a2b9787f11ed41683eb582804807be19463c31bf717f21d9c1ae]
```

Envoie les quatre premières requêtes du tableau. Prédis pour chacune si elle passe, et
quel module répond.

```bash
noeud -n demo-acc-chaine get secret acc-monte
noeud -n kube-system get configmap kubeadm-config
noeud -n demo-acc-chaine get secret acc-orphelin
noeud label node kb-acc-worker node-restriction.kubernetes.io/acc-zone=sensible
```

```console
NAME        TYPE     DATA   AGE
acc-monte   Opaque   1      4s
NAME             DATA   AGE
kubeadm-config   1      35s
Error from server (Forbidden): secrets "acc-orphelin" is forbidden: User "system:node:kb-acc-worker" cannot get resource "secrets" in API group "" in the namespace "demo-acc-chaine": node: no relationship found between node 'kb-acc-worker' and this object
Error from server (Forbidden): nodes "kb-acc-worker" is forbidden: is not allowed to modify labels: node-restriction.kubernetes.io/acc-zone
```

Les deux refus n'ont pas la même forme. Le premier dit `cannot get resource` : c'est
l'autorisation. Le second ne parle pas de droit, il décrit ce qui ne va pas dans l'objet :
c'est l'admission. Donne maintenant au nœud, par RBAC, le droit de lire le Secret
orphelin, et rejoue la lecture.

```bash
kubectl -n demo-acc-chaine create role acc-lit-orphelin --verb=get --resource=secrets --resource-name=acc-orphelin
kubectl -n demo-acc-chaine create rolebinding acc-noeud-lit-orphelin --role=acc-lit-orphelin --user=system:node:kb-acc-worker
noeud -n demo-acc-chaine get secret acc-orphelin
```

- `--verb`, `--resource` : le verbe et la ressource que le rôle autorise.
- `--resource-name` : restreint la règle à cet objet.
- `--role` : le rôle que la liaison accorde ; `--user` : l'identité qui le reçoit.

```console
role.rbac.authorization.k8s.io/acc-lit-orphelin created
rolebinding.rbac.authorization.k8s.io/acc-noeud-lit-orphelin created
NAME           TYPE     DATA   AGE
acc-orphelin   Opaque   1      4s
```

Le module Node s'était donc abstenu, pas opposé. Fais une dernière requête au nom d'un
membre de `system:masters`, puis lis dans le journal d'audit ce qui a été noté pour
chacune.

```bash
kubectl get nodes --as=acc-secours --as-group=system:masters
docker exec kb-acc-control-plane cat /var/log/kubernetes/kube-apiserver-audit.log > audit.log
jq -r 'select(.userAgent | startswith("kubectl")) | select(.user.username == "system:node:kb-acc-worker" or .impersonatedUser.username == "acc-secours") | select(.objectRef.resource != null and .verb != "create") | [.verb, .objectRef.resource, .objectRef.name // "-", .responseStatus.code, .annotations["authorization.k8s.io/decision"], .annotations["authorization.k8s.io/reason"]] | @tsv' audit.log
```

- `--as`, `--as-group` : font la requête au nom de cet utilisateur et de ce groupe, par
  impersonation.
- `jq -r` : affiche du texte brut. Les trois `select` gardent les requêtes faites avec
  `kubectl`, par le kubelet emprunté ou par `acc-secours`, sur une ressource.
- `@tsv` : met le verbe, la ressource, le nom, le code, la décision et la raison sur une
  ligne, séparés par des tabulations.

```console
NAME                   STATUS   ROLES           AGE   VERSION
kb-acc-control-plane   Ready    control-plane   36s   v1.37.0
kb-acc-worker          Ready    <none>          22s   v1.37.0
get	secrets	acc-monte	200	allow	
get	configmaps	kubeadm-config	200	allow	RBAC: allowed by RoleBinding "kubeadm:nodes-kubeadm-config/kube-system" of Role "kubeadm:nodes-kubeadm-config" to Group "system:nodes"
get	secrets	acc-orphelin	403	forbid	node: no relationship found between node 'kb-acc-worker' and this object
get	nodes	kb-acc-worker	200	allow	
patch	nodes	kb-acc-worker	403	allow	
get	secrets	acc-orphelin	200	allow	RBAC: allowed by RoleBinding "acc-noeud-lit-orphelin/demo-acc-chaine" of Role "acc-lit-orphelin" to User "system:node:kb-acc-worker"
list	nodes	-	200	allow	
```

La cinquième ligne est le label refusé : `allow`, puis 403 par l'admission. La dernière
est la requête de `system:masters` : autorisée, sans aucune liaison RBAC citée. Supprime
le namespace, et garde le cluster pour [[acc-noeud-compromis]].

```bash
kubectl delete namespace demo-acc-chaine
```

```console
namespace "demo-acc-chaine" deleted
```

## Idée reçue

« Si RBAC ne l'autorise pas, c'est interdit. » RBAC n'est qu'un maillon. Une requête
qu'aucun rôle ne couvre peut être autorisée avant lui par le module Node ou par
l'appartenance à `system:masters`, ou après lui par un webhook. À l'inverse, RBAC ne
refuse jamais : il s'abstient. Pour comprendre une autorisation inattendue, la source
fiable est l'annotation `authorization.k8s.io/reason` du journal d'audit, pas la liste
des RoleBindings.

## Relances probables

- **Pourquoi ne pas donner aux kubelets un ClusterRole RBAC ?** Parce que RBAC ne sait
  pas dire « seulement les Secrets des Pods de ton nœud ». Le rôle `system:node`
  d'origine donnait la lecture de tous les Secrets, donc un nœud compromis livrait tout
  le cluster. Ce scénario est déroulé dans [[acc-noeud-compromis]].
- **À quoi sert le préfixe `node-restriction.kubernetes.io/` ?** À poser sur un nœud un
  label que son kubelet ne peut ni ajouter ni modifier. Un `nodeSelector` qui s'appuie
  dessus ne peut pas être trompé par un nœud qui s'étiquetterait lui-même.
- **Que se passe-t-il si le webhook d'autorisation est en panne ?** Cela dépend de son
  `failurePolicy` : `NoOpinion` laisse la suite de la chaîne décider, `Deny` refuse tout
  ce qui lui était destiné. On place donc Node et RBAC avant lui, pour que les composants
  du cluster ne dépendent pas d'un service externe.
- **Comment tester la chaîne entière sans faire la requête ?** Avec `kubectl auth can-i`,
  qui interroge l'API server et non les seuls rôles, comme l'explique
  [[acc-can-i-forbidden]].

## Ce qui distingue une réponse senior

Une réponse senior raisonne sur l'ordre et sur les pannes. Elle sait que les réponses
d'un webhook sont mises en cache, cinq minutes par défaut pour une autorisation et trente
secondes pour un refus, donc qu'un droit retiré dans le service d'autorisation externe
reste effectif quelques minutes. Elle limite les appels par des `matchConditions`, pour que les
requêtes des composants du cluster n'attendent jamais un service distant. Elle traite
`system:masters` comme un secret à part : aucun utilisateur nominatif dedans, puisque ni
RBAC ni un webhook ne peuvent le restreindre, et que le certificat qui le porte ne se
révoque pas. Elle retient enfin la leçon de la quatrième ligne du tableau : une règle qui
dépend du contenu de l'objet ne se fait pas en RBAC, elle se fait à l'admission.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#determine-whether-a-request-is-allowed-or-denied — Authorization, section « Authorization verdicts » : les modules sont consultés dans l'ordre, le premier qui approuve ou refuse tranche, et l'absence d'avis de tous vaut refus.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#authorization-modules — Authorization, section « Authorization modes » : les modes Node, RBAC et Webhook, et le fait que RBAC n'a pas de règle de refus.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#the-system-masters-group — Authorization, section « The system:masters group » : ce groupe passe outre les restrictions de RBAC et des webhooks.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#using-configuration-file-for-authorization — Authorization, section « Configuring the API Server using an authorization config file » : le fichier `--authorization-config`, plusieurs webhooks, `failurePolicy`, `matchConditions` et les durées de cache par défaut.
- #link https://kubernetes.io/docs/reference/access-authn-authz/node/ — Using Node Authorization : ce que le module Node accorde aux kubelets, et l'identité `system:node:<nodeName>` du groupe `system:nodes` qu'il exige.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#noderestriction — Admission Control in Kubernetes, section « NodeRestriction » : un kubelet ne modifie que son Node et ses Pods, ni ses taints ni les labels des préfixes réservés.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#core-component-roles — Using RBAC Authorization, section « Core component roles » : le rôle `system:node` sans liaison par défaut, conservé pour la compatibilité, qui donnait la lecture de tous les Secrets.
- #link https://kubernetes.io/docs/reference/access-authn-authz/webhook/ — Webhook Mode : la question posée sous forme de SubjectAccessReview, et les trois réponses possibles du service.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/audit-annotations/#authorization-k8s-io-reason — Audit Annotations, section « authorization.k8s.io/reason » : l'annotation qui donne la raison de la décision d'autorisation.
