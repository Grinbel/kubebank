---
id: cfg-volumes-projetes
titre: "Qu'est-ce qu'un volume projeté, et où en utilises-tu déjà un sans le savoir ?"
niveau: 3
tags: [volume, projected, serviceaccount]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le volume `projected` et sa raison d'être, et il espère
que tu fasses le lien avec le jeton de compte de service monté dans chaque Pod. Citer la
source `serviceAccountToken`, avec son audience et sa durée de vie, distingue une réponse
confirmée.

## Réponse en 30 secondes

Un volume projeté réunit plusieurs sources dans un seul dossier du conteneur. Les sources
possibles sont un ConfigMap, un Secret, la downward API, un jeton de compte de service,
et depuis peu des certificats. Il répond à une contrainte simple : on ne peut pas monter deux volumes au même endroit, donc sans
lui une application qui veut sa configuration et son mot de passe côte à côte n'y arrive
pas. Chaque Pod en utilise déjà un : le volume `kube-api-access`, ajouté automatiquement,
projette le jeton du compte de service, le certificat de l'autorité du cluster et le nom
du namespace. La source jeton est aussi le moyen d'obtenir un jeton court, renouvelé par
le kubelet et limité à une audience précise.

## Comprendre

Dans le laboratoire, le Pod `tout` monte un seul volume dans `/etc/tout`. Le dossier
contient pourtant quatre fichiers d'origines différentes : `app.properties` vient d'un
ConfigMap, `creds/password` d'un Secret, `labels` de la downward API, et `token` est un
jeton que le kubelet, l'agent de Kubernetes qui lance les Pods sur le nœud, a demandé pour
ce Pod. L'application lit un seul dossier et ignore
tout de ces origines.

```diagram
type: blocks
caption: Quatre sources, un seul montage. Le kubelet assemble les fichiers dans un même dossier et le tient à jour.
nodes:
  - {id: cm, label: ConfigMap, sub: "app-config", at: [1, 1]}
  - {id: sec, label: Secret, sub: "app-secret", at: [1, 2]}
  - {id: dapi, label: downwardAPI, sub: "labels du Pod", at: [1, 3]}
  - {id: sat, label: serviceAccountToken, sub: "audience coffre, 600 s", at: [1, 4]}
  - {id: vol, label: volume projected, sub: "assemblé par le kubelet", at: [2, 2], style: accent}
  - {id: dir, label: "/etc/tout", sub: "app.properties, creds/password, labels, token", at: [3, 2], w: 2}
edges:
  - cm -> vol
  - sec -> vol
  - dapi -> vol
  - sat -> vol
  - vol => dir: un seul montage
```

Sans volume projeté, il faudrait quatre volumes et quatre points de montage distincts,
parce que l'API refuse deux montages sur le même chemin dans un conteneur. L'astuce
courante, monter chaque fichier séparément avec `subPath`, fonctionne mais coûte cher : un fichier
monté par `subPath` ne reçoit plus les mises à jour. Le volume projeté garde la mise à
jour automatique de toutes ses sources.

Sa syntaxe reprend celle des volumes d'origine, sous une liste `sources`, avec deux
écarts à connaître. Pour un Secret, le champ s'appelle `name` et non `secretName`. Et les
permissions par défaut, `defaultMode`, se règlent une fois pour tout le volume, chaque
fichier pouvant ensuite recevoir son propre `mode`. Toutes les sources doivent être dans
le namespace du Pod.

La source `serviceAccountToken` mérite qu'on s'y arrête, parce qu'elle a changé la
sécurité des clusters. Elle fait demander par le kubelet, à l'API server, un jeton signé
au nom du compte de service du Pod, l'identité sous laquelle ce Pod parle à l'API. Ce jeton porte trois limites. Une durée de vie, une
heure par défaut et dix minutes au minimum : le kubelet le remplace avant son expiration,
dès qu'il a dépassé 80 % de sa durée ou vingt-quatre heures d'âge. Une audience,
c'est-à-dire le nom du service à qui il est destiné, et qu'un destinataire correct vérifie avant de l'accepter. Et un lien avec
le Pod : le jeton cesse d'être valable quand le Pod est supprimé.

C'est exactement ce que fait le volume `kube-api-access` que tu trouves dans chaque Pod.
Le contrôleur d'admission ServiceAccount, un module de l'API server qui complète les Pods
à leur création, l'ajoute, avec trois sources : un
jeton dont l'audience est l'API server, le certificat de l'autorité du cluster tiré du
ConfigMap `kube-root-ca.crt`, et le nom du namespace par la downward API. Avant ce
mécanisme, chaque compte de service avait un jeton sans date d'expiration, stocké dans un
Secret. Un jeton volé restait valable indéfiniment.

Tu ajoutes ta propre source jeton quand un Pod doit prouver son identité à un autre
système que l'API server, un coffre de secrets par exemple. Le jeton d'audience `coffre`
du laboratoire ne sert à rien d'autre : si le coffre est compromis, il ne peut pas
rejouer ce jeton contre l'API du cluster.

## Vérifie-le toi-même

Crée un ConfigMap, un Secret, puis un Pod qui les projette avec ses labels et un jeton.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create configmap app-config --from-literal=app.properties=mode=strict
kubectl -n demo-cfg create secret generic app-secret --from-literal=password=s3cr3t
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-literal=CLÉ=valeur` : crée une clé ; ici la clé `app.properties` a pour valeur
  le texte `mode=strict`.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: tout
  labels:
    app: web
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    volumeMounts:
    - name: tout
      mountPath: /etc/tout
      readOnly: true
  volumes:
  - name: tout
    projected:
      sources:
      - configMap:
          name: app-config
      - secret:
          name: app-secret
          items:
          - key: password
            path: creds/password
            mode: 0400
      - downwardAPI:
          items:
          - path: labels
            fieldRef:
              fieldPath: metadata.labels
      - serviceAccountToken:
          path: token
          audience: coffre
          expirationSeconds: 600
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/tout --timeout=60s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.

Liste le dossier monté et son sous-dossier.

```bash
kubectl -n demo-cfg exec tout -- ls -l /etc/tout /etc/tout/creds/
```

- `exec tout --` : exécute dans le conteneur du Pod la commande qui suit les deux tirets.
- `-l` : format long, avec les permissions et la cible des liens symboliques.

```console
/etc/tout:
total 0
lrwxrwxrwx    1 root     root            21 Nov 27 21:26 app.properties -> ..data/app.properties
lrwxrwxrwx    1 root     root            12 Nov 27 21:26 creds -> ..data/creds
lrwxrwxrwx    1 root     root            13 Nov 27 21:26 labels -> ..data/labels
lrwxrwxrwx    1 root     root            12 Nov 27 21:26 token -> ..data/token

/etc/tout/creds/:
total 4
-r--------    1 root     root             6 Nov 27 21:26 password
```

Quatre entrées, une par source, et le fichier du Secret porte bien le mode `0400` demandé.
Les liens symboliques vers `..data` sont le mécanisme de mise à jour, le même que pour un
ConfigMap seul. Décode maintenant la partie centrale du jeton, qui est du JSON encodé en
base64. Prédis ce que vaut la différence entre `exp` et `iat`.

```bash
kubectl -n demo-cfg exec tout -- sh -c 'cut -d. -f2 /etc/tout/token | base64 -d; echo'
```

- `sh -c '...'` : lance un shell dans le conteneur pour y enchaîner les commandes.
- `cut -d. -f2` : découpe le jeton sur les points, `-d.`, et garde le deuxième morceau,
  `-f2`, celui qui porte les informations.
- `base64 -d` : décode ce morceau.

```console
{"aud":["coffre"],"exp":1795815418,"iat":1795814818,"iss":"https://kubernetes.default.svc.cluster.local","jti":"51563a17-1ffa-429a-88c8-9b9eb8760147","kubernetes.io":{"namespace":"demo-cfg","node":{"name":"kubebank-worker2","uid":"840622d8-603a-45eb-b06b-c43897a590ac"},"pod":{"name":"tout","uid":"c17dfb39-cc1d-48db-a8f2-a487edb91eaf"},"serviceaccount":{"name":"default","uid":"c33c1f9a-492e-4221-b0e3-163bef178180"}},"nbf":1795814818,"sub":"system:serviceaccount:demo-cfg:default"}
```

L'audience `aud` vaut `coffre`. La date d'expiration `exp` dépasse la date d'émission
`iat` de 600 secondes exactement. Le jeton nomme le Pod `tout` et son nœud : il est lié à
ce Pod précis. Regarde enfin les volumes du Pod tels que l'API les a enregistrés.

```bash
kubectl -n demo-cfg get pod tout -o yaml
```

- `-o yaml` : affiche l'objet complet ; cherche la section `volumes`.

```console
  - name: kube-api-access-r9pk5
    projected:
      defaultMode: 420
      sources:
      - serviceAccountToken:
          expirationSeconds: 3607
          path: token
      - configMap:
          items:
          - key: ca.crt
            path: ca.crt
          name: kube-root-ca.crt
      - downwardAPI:
          items:
          - fieldRef:
              apiVersion: v1
              fieldPath: metadata.namespace
            path: namespace
```

Tu n'as pas écrit ce second volume. Il a été ajouté à l'admission, et c'est un volume
projeté à trois sources. Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Le jeton du compte de service est un Secret monté dans le Pod. » C'était le mécanisme
d'origine. Les jetons courts sont l'approche recommandée depuis la v1.22, et depuis la
v1.24 Kubernetes ne crée plus de Secret de jeton pour un compte de service. Le jeton est
demandé par le kubelet pour chaque Pod, il expire, il est renouvelé, et il n'apparaît dans aucun
objet de l'API. Celui qui cherche le jeton d'un Pod avec `kubectl get secrets` ne trouve
rien, et c'est voulu.

## Relances probables

- **Comment empêcher le montage automatique du jeton ?** Avec
  `automountServiceAccountToken: false`, dans le Pod ou dans le compte de service. Un Pod
  qui ne parle pas à l'API server n'a aucune raison de porter un jeton.
  Le contenu de ce jeton et ce qu'il garantit sont détaillés dans
  [[acc-jetons-serviceaccount]].
- **Que doit faire l'application quand le jeton est renouvelé ?** Le relire. Le kubelet
  remplace le fichier, mais un programme qui a lu le jeton une fois au démarrage
  continuera d'envoyer l'ancien jusqu'à son expiration. La documentation suggère une
  relecture périodique, par exemple toutes les cinq minutes.
- **Les sources d'un volume projeté se mettent-elles à jour ?** Oui, comme les volumes
  d'origine, sauf si le fichier est monté avec `subPath`. Le mécanisme est décrit dans
  [[cfg-propagation-kubelet]].
- **Quelles sources sont arrivées récemment ?** `clusterTrustBundle`, qui projette un lot
  de certificats d'autorité, et `podCertificate`, qui fournit au Pod une clé privée et un
  certificat renouvelés par le kubelet. Leurs feature gates sont notés stables depuis la
  v1.37.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/projected-volumes/ — Projected Volumes : la liste des sources, l'obligation d'être dans le namespace du Pod, le champ `name` pour un Secret et `defaultMode` réglé au niveau du volume.
- #link https://kubernetes.io/docs/concepts/storage/projected-volumes/#serviceaccounttoken — Projected Volumes, section « serviceAccountToken projected volumes » : l'audience, la durée d'une heure par défaut et de dix minutes au minimum, et l'absence de mise à jour avec `subPath`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#bound-service-account-token-volume — Managing Service Accounts, section « Bound service account token volume mechanism » : le volume projeté à trois sources ajouté à chaque Pod par le contrôleur d'admission ServiceAccount, qui remplace l'ancien Secret sans expiration.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#launch-a-pod-using-service-account-token-projection — Configure Service Accounts for Pods, section « Launch a Pod using service account token projection » : le kubelet renouvelle le jeton passé 80 % de sa durée de vie, et l'application doit le relire.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#opt-out-of-api-credential-automounting — Configure Service Accounts for Pods, section « Opt out of API credential automounting » : le champ `automountServiceAccountToken`.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#serviceaccount-token-secrets — Secrets, section « ServiceAccount token Secrets » : le Secret de jeton est un mécanisme ancien, remplacé depuis la v1.22 par les jetons courts de l'API TokenRequest.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#auto-generated-legacy-serviceaccount-token-clean-up — Managing Service Accounts, section « Auto-generated legacy ServiceAccount token clean up » : avant la v1.24, Kubernetes générait automatiquement un Secret de jeton par compte de service.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `ClusterTrustBundleProjection` et `PodCertificateRequest` sont au stade stable à partir de la v1.37.
