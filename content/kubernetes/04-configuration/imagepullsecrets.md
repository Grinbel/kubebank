---
id: cfg-imagepullsecrets
titre: "Comment un Pod tire-t-il une image depuis un registre privé ?"
niveau: 3
tags: [secret, image, registre, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qui s'authentifie auprès du registre, avec quoi, et comment
diagnostiquer un `ImagePullBackOff`. Il attend aussi que tu connaisses une autre voie que
le Secret copié à la main dans chaque namespace.

## Réponse en 30 secondes

Ce n'est pas le Pod qui tire l'image, c'est le kubelet du nœud, à travers le container
runtime. Pour un registre privé, il lui faut des identifiants. La voie standard est un
Secret de type `kubernetes.io/dockerconfigjson`, qui contient l'adresse du registre et
ses identifiants, et que le Pod désigne dans `imagePullSecrets`. Le Secret
doit être dans le namespace du Pod. Pour ne pas le répéter dans chaque manifeste, on
l'attache au compte de service : tout Pod créé avec ce compte le reçoit automatiquement.
Les autres voies sont au niveau du nœud : des identifiants dans la configuration du
runtime, ou un credential provider, un programme que le kubelet appelle pour obtenir des
identifiants de courte durée, la voie habituelle pour les registres des fournisseurs de
cloud.

## Comprendre

Dans le laboratoire, le Pod `sans-secret` demande l'image
`gcr.io/k8s-authenticated-test/agnhost:2.6`, une image protégée que le projet Kubernetes
utilise pour ses propres tests. Le Pod reste en `ImagePullBackOff`, et l'événement se
termine par `failed to fetch anonymous token: ... 403 Forbidden`. Le nœud s'est présenté
au registre sans identifiants, comme un anonyme, et le registre a refusé. Sur le nœud, deux
logiciels sont en jeu : le kubelet, l'agent de Kubernetes qui lance les Pods, et le
container runtime, ici containerd, qui télécharge et exécute les images.

Le schéma montre le trajet des identifiants quand le Pod désigne un Secret.

```diagram
type: sequence
caption: Le kubelet lit le Secret désigné par le Pod et passe les identifiants au container runtime, qui s'authentifie auprès du registre.
actors: [kube-apiserver, kubelet, containerd, registre]
steps:
  - "kube-apiserver -> kubelet: watch : Pod avec imagePullSecrets"
  - "kubelet -> kube-apiserver: lit le Secret regcred"
  - "kubelet => containerd: PullImage, avec identifiants"
  - "containerd -> registre: demande un jeton d'accès"
  - "registre --> containerd: jeton, ou 401 Unauthorized"
  - "containerd -> registre: télécharge l'image"
```

Le Secret a un type réservé, `kubernetes.io/dockerconfigjson`, et une seule clé,
`.dockerconfigjson`. Son contenu a le format du fichier que `docker login` écrit sur un
poste : une table `auths` qui associe une adresse de registre à un utilisateur et un mot
de passe. À l'étape 2, le kubelet lit ce Secret dans l'API. Il y cherche les entrées dont
l'adresse correspond à celle de l'image, et à l'étape 3 il les transmet au container
runtime avec la demande de téléchargement. Le Pod lui-même ne voit jamais ces
identifiants : ils ne sont ni montés ni injectés dans le conteneur.

L'expérience le prouve par la négative. Avec un Secret qui porte de faux identifiants
pour `gcr.io`, l'échec change de nature : le message devient `failed to fetch oauth
token: ... 401 Unauthorized`. Le runtime ne se présente plus en anonyme, il présente les
identifiants du Secret, et le registre les rejette. Ce changement de message est un outil
de diagnostic. Un refus adressé à un anonyme signifie que les identifiants ne sont pas
arrivés jusqu'au runtime : Secret absent, mal nommé, dans un autre namespace, ou adresse
de registre qui ne correspond pas. Un 401 sur une demande de jeton signifie qu'ils sont
arrivés et qu'ils sont faux ou expirés.

Ne retiens pas le texte exact ni le code HTTP. Ils appartiennent au registre et au
container runtime, pas à Kubernetes, et un autre registre répond à un anonyme avec un
autre code et un autre message. Ce qui se transpose d'un registre à l'autre est la comparaison : le runtime s'est-il présenté en anonyme, et le message change-t-il
quand le Pod désigne le Secret ?

Un Secret introuvable ne bloque pas la création du Pod. Le kubelet publie un événement
`FailedToRetrieveImagePullSecret`, tente quand même le téléchargement sans identifiants,
et échoue comme un anonyme. Il faut donc lire les événements, pas seulement le statut.

Désigner le Secret dans chaque Pod est fastidieux. Le compte de service, l'identité sous
laquelle tourne un Pod, porte lui aussi un champ `imagePullSecrets`. Quand un Pod est créé
avec ce compte sans désigner lui-même de Secret, le contrôleur d'admission ServiceAccount, un
module de l'API server qui complète les objets à leur création, recopie la liste dans le
Pod. En l'attachant au compte `default` d'un namespace, tous les Pods du namespace en
bénéficient.

Reste une question de sécurité propre aux images déjà présentes sur un nœud. Longtemps,
une image privée tirée par un Pod pouvait être réutilisée par n'importe quel autre Pod du
même nœud, sans identifiants. Depuis la v1.35, la fonctionnalité
`KubeletEnsureSecretPulledImages` est en beta et active par défaut : le kubelet vérifie
qu'un Pod a le droit d'utiliser une image tirée avec des identifiants, même si elle est
déjà sur le nœud. Par défaut, les images préchargées sur le nœud sans passer par le
kubelet échappent à ce contrôle.

## Vérifie-le toi-même

Lance un Pod sur l'image protégée, sans aucun identifiant, et laisse-lui vingt secondes.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg run sans-secret --image=gcr.io/k8s-authenticated-test/agnhost:2.6
sleep 20
kubectl -n demo-cfg get pod sans-secret
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `run sans-secret --image=...` : crée un Pod d'un seul conteneur sur cette image.

```console
NAME          READY   STATUS             RESTARTS   AGE
sans-secret   0/1     ImagePullBackOff   0          20s
```

Lis la raison exacte dans les événements du Pod.

```bash
kubectl -n demo-cfg get events --field-selector involvedObject.name=sans-secret,reason=Failed -o jsonpath='{range .items[*]}{.message}{"\n"}{end}'
```

- `--field-selector involvedObject.name=sans-secret,reason=Failed` : ne garde que les
  événements de ce Pod dont la raison est `Failed`.
- `-o jsonpath='{range .items[*]}{.message}{"\n"}{end}'` : affiche le message de chaque
  événement, un par ligne.

```console
Failed to pull image "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to pull and unpack image "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to resolve reference "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://gcr.io/v2/token?scope=repository%3Ak8s-authenticated-test%2Fagnhost%3Apull&scope=repository%3Ak8s-authenticated-test%2Fgcr.io%2Fagnhost%3Apull&service=gcr.io: 403 Forbidden
Error: ErrImagePull
Error: ImagePullBackOff
```

Le mot à repérer est `anonymous`. Crée maintenant un Secret d'identifiants pour ce
registre, avec un utilisateur et un mot de passe inventés, puis décode son contenu.

```bash
kubectl -n demo-cfg create secret docker-registry regcred --docker-server=gcr.io --docker-username=demo --docker-password=faux-mot-de-passe
kubectl -n demo-cfg get secret regcred
kubectl -n demo-cfg get secret regcred -o jsonpath='{.data.\.dockerconfigjson}' | base64 -d; echo
```

- `docker-registry` : crée un Secret de type `kubernetes.io/dockerconfigjson`.
- `--docker-server=gcr.io` : l'adresse du registre auquel ces identifiants s'appliquent.
- `--docker-username=demo` et `--docker-password=...` : l'utilisateur et le mot de passe.
- `-o jsonpath='{.data.\.dockerconfigjson}'` : n'affiche que la clé `.dockerconfigjson` ;
  la barre oblique inverse protège le point qui fait partie du nom de la clé.
- `base64 -d` : décode la valeur ; `echo` ajoute le retour à la ligne final.

```console
secret/regcred created
NAME      TYPE                             DATA   AGE
regcred   kubernetes.io/dockerconfigjson   1      0s
{"auths":{"gcr.io":{"username":"demo","password":"faux-mot-de-passe","auth":"ZGVtbzpmYXV4LW1vdC1kZS1wYXNzZQ=="}}}
```

Le mot de passe est lisible par quiconque peut lire ce Secret. Crée deux Pods : l'un
désigne ce Secret, l'autre un Secret qui n'existe pas. Prédis en quoi leurs événements
vont différer.

```bash
kubectl apply -n demo-cfg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: avec-secret
spec:
  containers:
  - name: agnhost
    image: gcr.io/k8s-authenticated-test/agnhost:2.6
  imagePullSecrets:
  - name: regcred
---
apiVersion: v1
kind: Pod
metadata:
  name: secret-absent
spec:
  containers:
  - name: agnhost
    image: gcr.io/k8s-authenticated-test/agnhost:2.6
  imagePullSecrets:
  - name: oubli
EOF
sleep 20
kubectl -n demo-cfg get events --field-selector involvedObject.name=avec-secret,reason=Failed -o jsonpath='{range .items[*]}{.message}{"\n"}{end}'
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
pod/avec-secret created
pod/secret-absent created
Failed to pull image "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to pull and unpack image "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to resolve reference "gcr.io/k8s-authenticated-test/agnhost:2.6": failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://gcr.io/v2/token?scope=repository%3Ak8s-authenticated-test%2Fagnhost%3Apull&scope=repository%3Ak8s-authenticated-test%2Fgcr.io%2Fagnhost%3Apull&service=gcr.io: 401 Unauthorized
Error: ErrImagePull
Error: ImagePullBackOff
```

Le message ne parle plus d'anonyme : les faux identifiants ont été présentés, et refusés
par un `401`. Regarde les événements du Pod dont le Secret n'existe pas.

```bash
kubectl -n demo-cfg get events --field-selector involvedObject.name=secret-absent -o custom-columns=TYPE:.type,REASON:.reason,MESSAGE:.message
```

- `-o custom-columns=...` : garde trois colonnes, le type, la raison et le message.

```console
TYPE      REASON                            MESSAGE
Normal    Scheduled                         Successfully assigned demo-cfg/secret-absent to kubebank-worker2
Normal    Pulling                           Pulling image "gcr.io/k8s-authenticated-test/agnhost:2.6"
Warning   Failed                            Failed to pull image "gcr.io/k8s-authenticated-test/agnhost:2.6": [...] failed to fetch anonymous token: [...] 403 Forbidden
Warning   Failed                            Error: ErrImagePull
Warning   FailedToRetrieveImagePullSecret   Unable to retrieve some image pull secrets (oubli); attempting to pull the image may not succeed.
Normal    BackOff                           Back-off pulling image "gcr.io/k8s-authenticated-test/agnhost:2.6"
Warning   Failed                            Error: ImagePullBackOff
```

Le Pod a été accepté et planifié. L'avertissement `FailedToRetrieveImagePullSecret` nomme
le Secret manquant, et le téléchargement a été tenté en anonyme. La troisième ligne est
raccourcie ici, les crochets remplacent le texte déjà vu plus haut.

Attache enfin le Secret au compte de service `default`, puis crée un Pod qui ne mentionne
aucun Secret.

```bash
kubectl -n demo-cfg patch serviceaccount default -p '{"imagePullSecrets":[{"name":"regcred"}]}'
kubectl -n demo-cfg run automatique --image=gcr.io/k8s-authenticated-test/agnhost:2.6
kubectl -n demo-cfg get pod automatique -o jsonpath='{.spec.imagePullSecrets}{"\n"}'
```

- `-p '{...}'` : le correctif appliqué au compte de service, ici la liste de ses
  `imagePullSecrets`.
- `-o jsonpath='{.spec.imagePullSecrets}{"\n"}'` : n'affiche que ce champ du Pod.

```console
serviceaccount/default patched
pod/automatique created
[{"name":"regcred"}]
```

Le champ a été rempli à l'admission. Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« J'ai créé le Secret du registre, donc tous mes Pods peuvent tirer l'image. » Un Secret
ne sert qu'aux Pods de son namespace qui le désignent, directement ou par leur compte de
service. Il faut le créer dans chaque namespace concerné. C'est l'oubli classique lors de
la création d'un nouvel environnement : les manifestes sont identiques, l'image est la
même, et les Pods restent en `ImagePullBackOff` parce que personne n'a recopié le Secret.

## Relances probables

- **Comment éviter de copier un mot de passe de registre dans chaque namespace ?** En
  sortant les identifiants des Secrets. Un credential provider du kubelet obtient des
  identifiants de courte durée auprès du fournisseur de cloud, pour tout le nœud ou, depuis
  la v1.33, au nom du compte de service du Pod. Sinon, un opérateur de synchronisation de
  secrets recopie le Secret pour toi, voir [[cfg-secrets-production]].
- **Que signifie exactement `ImagePullBackOff` ?** Que le téléchargement a échoué et que
  le kubelet attend avant de réessayer. Le délai grandit à chaque échec jusqu'à un plafond
  de cinq minutes. `ErrImagePull` est l'échec lui-même, `ImagePullBackOff` est l'attente.
  La démarche complète de diagnostic est dans [[dbg-imagepullbackoff]].
- **Une image a deux registres possibles dans le Secret, lequel est choisi ?** Le kubelet
  retient toutes les entrées dont l'adresse correspond à l'image, y compris par préfixe de
  chemin, et il les essaie l'une après l'autre.
- **Quel est le type de ce Secret et que valide l'API ?** Voir [[cfg-secret-base64]] pour
  les types de Secrets et ce que l'API server vérifie.

## Sources

- #link https://kubernetes.io/docs/concepts/containers/images/#using-a-private-registry — Images, section « Using a private registry » : les façons de fournir des identifiants, par `imagePullSecrets`, par la configuration des nœuds, par un credential provider du kubelet ou par des images préchargées.
- #link https://kubernetes.io/docs/concepts/containers/images/#specifying-imagepullsecrets-on-a-pod — Images, section « Specifying imagePullSecrets on a Pod » : les Secrets doivent être dans le namespace du Pod et de type `kubernetes.io/dockercfg` ou `kubernetes.io/dockerconfigjson`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/pull-image-private-registry/ — Pull an Image from a Private Registry : la création du Secret, son contenu décodé, et l'événement `FailedToRetrieveImagePullSecret` quand le Secret est introuvable.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#add-imagepullsecrets-to-a-service-account — Configure Service Accounts for Pods, section « Add ImagePullSecrets to a service account » : les Pods créés avec le compte de service reçoivent automatiquement son champ `imagePullSecrets`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/#serviceaccount-admission-controller — Managing Service Accounts, section « ServiceAccount admission controller » : si le Pod ne contient aucun `imagePullSecrets`, le contrôleur d'admission recopie ceux du compte de service.
- #link https://kubernetes.io/docs/concepts/containers/images/#legacy-built-in-kubelet-credential-provider — Images, section « Legacy built-in kubelet credential provider » : l'intégration directe avec les registres ACR, ECR et GCR a été retirée en v1.26 au profit du credential provider.
- #link https://kubernetes.io/docs/concepts/containers/images/#config-json — Images, section « Interpretation of config.json » : la correspondance par motif et par préfixe de chemin, et l'essai successif de chaque identifiant trouvé.
- #link https://kubernetes.io/docs/concepts/containers/images/#imagepullbackoff — Images, section « ImagePullBackOff » : le délai croissant entre les tentatives, plafonné à 300 secondes.
- #link https://kubernetes.io/docs/concepts/containers/images/#ensureimagepullcredentialverification — Images, section « Ensure image pull credential verification » : le kubelet vérifie les identifiants même pour une image déjà présente sur le nœud, sauf par défaut pour les images préchargées hors du kubelet (`NeverVerifyPreloadedImages`).
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `KubeletEnsureSecretPulledImages` est en beta et activé par défaut depuis la v1.35.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubelet-credential-provider/ — Configure a kubelet image credential provider : le kubelet appelle un programme externe pour obtenir des identifiants de courte durée, et peut lui transmettre un jeton du compte de service du Pod depuis la v1.33.
