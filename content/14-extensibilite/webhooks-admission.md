---
id: ext-webhooks
titre: "Comment fonctionne un webhook d'admission, et que se passe-t-il quand son serveur tombe ?"
niveau: 3
tags: [admission, webhook, failurepolicy]
verifie: cluster
---

## Ce que l'intervieweur cherche

Un webhook d'admission mal réglé peut bloquer les écritures de tout un cluster. Le jury
vérifie que tu sais où il se place dans le traitement d'une requête, et surtout que tu
mesures la dépendance qu'il crée : l'API server attend la réponse d'un Pod. La réponse
qui l'inquiète décrit la fonctionnalité sans jamais parler de `failurePolicy` ni de
périmètre.

## Réponse en 30 secondes

Un webhook d'admission est un serveur HTTPS que l'API server appelle pendant le traitement
d'une écriture, après l'authentification et l'autorisation et avant le stockage dans etcd.
Les webhooks mutating passent d'abord et peuvent modifier l'objet, les webhooks validating
passent ensuite et peuvent le refuser. Un objet de configuration dit pour quelles
ressources, quelles opérations et quels namespaces l'API server appelle le serveur. Si
l'appel échoue, `failurePolicy` décide : `Fail`, la valeur par défaut, rejette la requête,
`Ignore` la laisse passer sans contrôle. Un webhook en `Fail` qui couvre trop large
transforme donc la panne d'un Pod en panne d'écriture sur l'API. Je limite toujours le
périmètre par `namespaceSelector`, j'exclus `kube-system` et le namespace du webhook, et
je fixe un délai court.

## Comprendre

Sur le laboratoire, la commande qui crée un ConfigMap contenant la clé `webhook-e2e-test`
à la valeur `webhook-disallow` échoue dans le namespace `demo-ext`, avec le message
`admission webhook "configmaps.ext.kubebank.example" denied the request`. La même commande
réussit dans le namespace voisin. Aucun composant de Kubernetes ne connaît cette règle :
l'API server a posé la question à un serveur qui tourne dans un Pod.

```diagram
type: sequence
caption: L'admission se place entre l'autorisation et l'écriture dans etcd. Chaque appel de webhook est une requête HTTPS dont l'API server attend la réponse.
actors: [kubectl, kube-apiserver, serveur de webhook, etcd]
steps:
  - "kubectl -> kube-apiserver: POST ConfigMap"
  - "note kube-apiserver: authentifie, autorise"
  - "kube-apiserver -> serveur de webhook: mutating : AdmissionReview"
  - "serveur de webhook --> kube-apiserver: admis, avec un patch éventuel"
  - "note kube-apiserver: valide le schéma de l'objet"
  - "kube-apiserver => serveur de webhook: validating : AdmissionReview"
  - "serveur de webhook --> kube-apiserver: allowed true ou false"
  - "kube-apiserver -> etcd: écrit si tout est admis"
  - "kube-apiserver --> kubectl: 201 Created ou refus"
```

L'échange porte un objet `AdmissionReview`. L'API server y place la requête : qui la fait,
quelle opération, l'objet soumis et son ancienne version s'il s'agit d'une mise à jour. Le
serveur répond `allowed: true` ou `allowed: false`, et un webhook mutating peut joindre un
patch. Les webhooks mutating passent en premier, parce que les validating doivent juger
l'objet final. Une règle de sécurité se place donc toujours dans un webhook validating.

L'API server ne découvre pas les webhooks seul. Tu les déclares dans un objet
`ValidatingWebhookConfiguration` ou `MutatingWebhookConfiguration`, de portée cluster, qui
contient quatre réglages à connaître. Les `rules` nomment les ressources et les opérations
interceptées. Le `namespaceSelector` restreint les namespaces concernés d'après leurs
labels. Le `clientConfig` désigne le Service à appeler et le `caBundle`, l'autorité de
certification qui permet à l'API server de vérifier le certificat du serveur. Enfin
`timeoutSeconds` borne l'attente, entre 1 et 30 secondes, 10 par défaut.

Le cinquième réglage est celui que le jury attend. `failurePolicy` dit quoi faire quand
l'appel lui-même échoue : serveur injoignable, délai dépassé, réponse invalide. Avec
`Fail`, la requête est rejetée. Avec `Ignore`, elle continue comme si le webhook n'existait
pas. Ce réglage ne concerne pas un refus : quand le serveur répond `allowed: false`, la
requête est refusée dans les deux cas.

Le choix est un arbitrage entre sécurité et disponibilité. `Fail` garantit que rien ne
passe sans contrôle, mais toutes les écritures du périmètre dépendent d'un Pod. Si ce
périmètre inclut les Pods de `kube-system` ou ceux du webhook lui-même, une panne du
serveur empêche de recréer les Pods qui la répareraient : c'est un interblocage, et la
documentation demande d'exclure ces namespaces. `Ignore` protège la disponibilité, mais
pendant la panne la règle n'est plus appliquée et rien ne le signale à l'utilisateur.

Trois autres pièges reviennent en production. Chaque webhook ajoute sa latence à toutes
les requêtes qu'il intercepte. Un webhook mutating doit être idempotent, parce qu'il peut
être rappelé sur un objet qu'il a déjà modifié. Et `sideEffects: None` est une promesse :
le serveur ne doit rien changer ailleurs, puisque l'objet admis peut encore être refusé
par un autre contrôle et ne jamais être écrit.

## Vérifie-le toi-même

L'image agnhost contient un serveur de webhook de test, dont le chemin `/configmaps`
refuse tout ConfigMap portant `webhook-e2e-test: webhook-disallow`. Il lui faut un
certificat au nom DNS de son Service. Crée le namespace du serveur, le certificat
autosigné et le Secret qui le porte.

```bash
kubectl create namespace demo-ext-wh
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout tls.key -out tls.crt \
  -subj "/CN=ext-webhook.demo-ext-wh.svc" \
  -addext "subjectAltName=DNS:ext-webhook.demo-ext-wh.svc"
kubectl -n demo-ext-wh create secret tls ext-webhook-tls --cert=tls.crt --key=tls.key
```

- `-x509` : produit directement un certificat autosigné au lieu d'une demande de signature.
- `-newkey rsa:2048` : génère en même temps une clé RSA de 2048 bits.
- `-nodes` : ne chiffre pas la clé privée par un mot de passe.
- `-days 30` : la durée de validité du certificat.
- `-keyout`, `-out` : les fichiers où écrire la clé et le certificat.
- `-subj` : le sujet du certificat, ici le nom DNS du Service.
- `-addext` : ajoute l'extension `subjectAltName`, que l'API server exige pour vérifier le nom.
- `-n demo-ext-wh` : le namespace du serveur de webhook.
- `--cert`, `--key` : les deux fichiers rangés dans le Secret de type TLS.

Déploie le serveur et son Service, puis attends qu'il soit prêt.

```bash
kubectl apply -n demo-ext-wh -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ext-webhook
spec:
  replicas: 1
  selector:
    matchLabels:
      app: ext-webhook
  template:
    metadata:
      labels:
        app: ext-webhook
    spec:
      containers:
        - name: webhook
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args:
            - webhook
            - --tls-cert-file=/tls/tls.crt
            - --tls-private-key-file=/tls/tls.key
            - --port=8443
          readinessProbe:
            httpGet:
              path: /readyz
              port: 8443
              scheme: HTTPS
          volumeMounts:
            - name: tls
              mountPath: /tls
              readOnly: true
      volumes:
        - name: tls
          secret:
            secretName: ext-webhook-tls
---
apiVersion: v1
kind: Service
metadata:
  name: ext-webhook
spec:
  selector:
    app: ext-webhook
  ports:
    - port: 443
      targetPort: 8443
EOF
kubectl -n demo-ext-wh rollout status deployment/ext-webhook
```

- `-f -` : lit les manifestes sur l'entrée standard, entre les deux `EOF`.

Déclare maintenant le webhook. Le `namespaceSelector` le limite au namespace `demo-ext`,
que tu crées avec `kubectl create namespace demo-ext` s'il n'existe pas ; le serveur vit
dans un autre namespace, donc il ne peut pas se bloquer lui-même.

```bash
CA=$(base64 -w0 tls.crt)
kubectl apply -f - <<EOF
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata:
  name: ext-refus-configmaps
webhooks:
  - name: configmaps.ext.kubebank.example
    admissionReviewVersions: ["v1"]
    sideEffects: None
    failurePolicy: Fail
    timeoutSeconds: 5
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: demo-ext
    rules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["configmaps"]
        scope: Namespaced
    clientConfig:
      service:
        namespace: demo-ext-wh
        name: ext-webhook
        path: /configmaps
        port: 443
      caBundle: ${CA}
EOF
```

- `-w0` : `base64` écrit le certificat encodé sur une seule ligne, comme l'exige le champ
  `caBundle`.
- `<<EOF` sans apostrophes : le shell remplace `${CA}` par sa valeur dans le manifeste.

Laisse deux ou trois secondes à l'API server pour prendre la configuration en compte, puis
crée trois ConfigMaps. Prédis lequel est refusé.

```bash
kubectl -n demo-ext create configmap propre --from-literal=couleur=bleu
kubectl -n demo-ext create configmap interdit --from-literal=webhook-e2e-test=webhook-disallow
kubectl -n demo-ext-wh create configmap interdit --from-literal=webhook-e2e-test=webhook-disallow
```

- `--from-literal=clé=valeur` : ajoute une entrée au ConfigMap depuis la ligne de commande.

```console
configmap/propre created
error: failed to create configmap: admission webhook "configmaps.ext.kubebank.example" denied the request: the configmap contains unwanted key and value
configmap/interdit created
```

Le même contenu est refusé dans `demo-ext` et accepté dans `demo-ext-wh`, hors périmètre.
Arrête maintenant le serveur et tente une création tout à fait légitime.

```bash
kubectl -n demo-ext-wh scale deployment ext-webhook --replicas=0
kubectl -n demo-ext-wh wait --for=delete pod -l app=ext-webhook --timeout=60s
kubectl -n demo-ext create configmap pendant-la-panne --from-literal=couleur=vert
kubectl -n demo-ext-wh create configmap hors-perimetre --from-literal=couleur=vert
```

- `--replicas=0` : arrête le seul Pod du serveur.
- `--for=delete` : attend que l'objet désigné ait disparu.
- `-l app=ext-webhook` : désigne les Pods par leur label.
- `--timeout=60s` : abandonne l'attente après une minute.

```console
deployment.apps/ext-webhook scaled
pod/ext-webhook-7f7bf7f895-7s9d2 condition met
error: failed to create configmap: Internal error occurred: failed calling webhook "configmaps.ext.kubebank.example": failed to call webhook: Post "https://ext-webhook.demo-ext-wh.svc:443/configmaps?timeout=5s": dial tcp 10.96.167.27:443: connect: no route to host
configmap/hors-perimetre created
```

Avec `failurePolicy: Fail`, plus aucun ConfigMap ne se crée dans `demo-ext`, même
irréprochable. Le namespace voisin n'est pas touché : c'est le `namespaceSelector` qui a
contenu la panne. Passe la politique à `Ignore` et recommence, y compris avec le contenu
interdit.

```bash
kubectl patch validatingwebhookconfiguration ext-refus-configmaps --type=json \
  -p '[{"op":"replace","path":"/webhooks/0/failurePolicy","value":"Ignore"}]'
kubectl -n demo-ext create configmap pendant-la-panne --from-literal=couleur=vert
kubectl -n demo-ext create configmap interdit --from-literal=webhook-e2e-test=webhook-disallow
```

- `--type=json` : envoie un JSON patch, une liste d'opérations qui désignent chacune un
  chemin dans l'objet.
- `-p '...'` : l'opération, ici remplacer `failurePolicy` du premier webhook de la liste.

```console
validatingwebhookconfiguration.admissionregistration.k8s.io/ext-refus-configmaps patched
configmap/pendant-la-panne created
configmap/interdit created
```

Le ConfigMap interdit est entré, sans erreur ni avertissement. L'API server a pourtant
compté ces passages sans contrôle, dans ses métriques.

```bash
kubectl get --raw /metrics | grep -E '^apiserver_admission_webhook_(rejection_count|fail_open_count)' | grep ext.kubebank
```

- `--raw /metrics` : lit le point d'accès des métriques de l'API server.
- `-E` : active les expressions régulières étendues, pour l'alternative entre parenthèses.

```console
apiserver_admission_webhook_fail_open_count{name="configmaps.ext.kubebank.example",type="validating"} 2
apiserver_admission_webhook_rejection_count{error_type="calling_webhook_error",name="configmaps.ext.kubebank.example",operation="CREATE",rejection_code="503",type="validating"} 1
apiserver_admission_webhook_rejection_count{error_type="no_error",name="configmaps.ext.kubebank.example",operation="CREATE",rejection_code="400",type="validating"} 1
```

Deux passages en `fail_open`, un rejet pour erreur d'appel pendant la panne, un rejet
décidé par le webhook. Ces compteurs s'additionnent depuis le démarrage de l'API server :
si tu rejoues l'expérience, ils doublent. Supprime la configuration en premier, puis le
reste.

```bash
kubectl delete validatingwebhookconfiguration ext-refus-configmaps
kubectl delete namespace demo-ext-wh
kubectl -n demo-ext delete configmap propre interdit pendant-la-panne
rm tls.key tls.crt
```

La dernière ligne efface la clé et le certificat créés dans ton dossier courant.

## Idée reçue

« Avec `failurePolicy: Ignore`, un webhook ne présente aucun risque. » Il ne bloque plus
les écritures, mais il devient une règle de sécurité qui cesse de s'appliquer dès que son
serveur est lent ou arrêté. L'expérience le montre : le ConfigMap interdit est accepté
pendant la panne. Un webhook en `Ignore` se surveille par la métrique
`apiserver_admission_webhook_fail_open_count`, sinon personne ne sait qu'il a laissé passer.

## Relances probables

- **Pourquoi les webhooks mutating passent-ils avant les validating ?** Parce qu'un
  validating doit juger l'objet tel qu'il sera stocké. Un contrôle placé dans un mutating
  peut être défait par le mutating suivant.
- **Comment éviter qu'un webhook bloque tout le cluster ?** En excluant `kube-system` et son
  propre namespace par `namespaceSelector`, en ne visant que les ressources utiles, en
  faisant tourner plusieurs réplicas du serveur et en fixant un `timeoutSeconds` court.
- **Peut-on se passer du serveur ?** Pour une règle exprimable sur l'objet lui-même, oui :
  une ValidatingAdmissionPolicy s'exécute dans l'API server. Voir [[ext-admission-policy]].
- **Un Deployment est accepté mais ses Pods n'apparaissent pas : pourquoi ?** Les Pods sont
  créés par un contrôleur, et l'admission s'applique à cette création aussi. Le refus se
  lit dans les événements du ReplicaSet. Voir [[arch-apply-au-conteneur]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#what-are-admission-webhooks — Dynamic Admission Control, section « What are admission webhooks? » : les mutating sont appelés d'abord, puis l'objet est validé, puis les validating ; une règle qui doit voir l'état final va dans un validating.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#failure-policy — même page, section « Failure policy » : `Fail` par défaut, les erreurs d'appel concernées, et le fait qu'un refus explicite s'applique quelle que soit la politique.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#timeouts — même page, section « Timeouts » : délai entre 1 et 30 secondes, 10 par défaut.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#matching-requests-namespaceselector — même page, section « Matching requests: namespaceSelector » : le filtrage par labels du namespace.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#side-effects — même page, section « Side effects » : un objet admis n'est pas forcément écrit, d'où l'exigence sur les effets de bord.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#reinvocation-policy — même page, section « Reinvocation policy » : un webhook mutating doit être idempotent.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#webhook-limit-scope — Admission Webhook Good Practices, section « Limit the scope of each webhook » : éviter `kube-system`, limiter chaque webhook par `namespaceSelector`.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#avoid-self-mutation — même page, section « Avoid self-mutations » : l'interblocage d'un webhook qui intercepte ses propres Pods.
- #link https://github.com/kubernetes/kubernetes/blob/master/test/images/agnhost/webhook/configmap.go — Source du serveur de webhook d'agnhost, fichier `configmap.go` : la fonction servie sur le chemin `/configmaps` (déclaré dans `main.go` du même dossier) refuse la clé `webhook-e2e-test` à la valeur `webhook-disallow`.
