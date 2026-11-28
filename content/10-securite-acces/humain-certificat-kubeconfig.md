---
id: acc-humain-certificat
titre: "Comment un humain s'authentifie-t-il auprès d'un cluster, et où Kubernetes range-t-il ses utilisateurs ?"
niveau: 2
tags: [authentification, certificat, kubeconfig]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question contient un piège : Kubernetes ne range ses utilisateurs nulle part. Le jury
vérifie que tu le sais, que tu peux dire d'où vient alors un nom d'utilisateur, et que tu
connais la faiblesse des certificats clients. La réponse qui l'inquiète cherche un
`kubectl create user`.

## Réponse en 30 secondes

Kubernetes n'a pas d'objet User. Un humain prouve son identité avec quelque chose que
l'API server sait vérifier, et le nom d'utilisateur est lu dans cette preuve. Avec un
certificat client X.509 signé par l'autorité du cluster, le nom est le champ CN du
certificat et les groupes sont ses champs O. Avec OIDC, l'utilisateur se connecte chez un
fournisseur d'identité et présente un jeton signé, dont une revendication donne le nom.
Le fichier kubeconfig range côté client l'adresse du cluster, la preuve à présenter et le
contexte qui les associe. En production on préfère OIDC, parce qu'un certificat client ne
se révoque pas : il reste valable jusqu'à son expiration, et ses groupes sont figés dedans.

## Comprendre

Dans le laboratoire, `kubectl get users` répond que le serveur ne connaît pas ce type de
ressource. Pourtant, dix commandes plus loin, l'API server attribue une requête à
l'utilisatrice `acc-alice` et la range dans le groupe `acc-equipe-a`. Personne n'a créé ce compte.
Le nom et le groupe sont écrits dans un certificat que l'autorité du cluster a signé, et
l'API server les y lit à chaque requête.

```diagram
type: sequence
caption: La clé privée ne quitte jamais le poste d'alice. Le cluster ne signe que la demande, après une approbation explicite.
actors: [alice, admin, kube-apiserver, controller-manager]
steps:
  - alice -> alice: clé privée + demande avec CN et O
  - alice -> admin: envoie la demande, jamais la clé
  - admin -> kube-apiserver: crée la CertificateSigningRequest
  - admin => kube-apiserver: kubectl certificate approve
  - controller-manager -> kube-apiserver: signe, écrit status.certificate
  - == plus tard ==
  - alice -> kube-apiserver: requête TLS avec son certificat
  - note kube-apiserver: nom = CN, groupes = O
```

Un certificat X.509 associe une clé publique à un sujet, et une autorité de certification,
ou CA (Certificate Authority), le signe. L'API server reçoit par l'option
`--client-ca-file` le certificat de la CA dont il accepte les signatures. Tout client qui
présente un certificat valide signé par elle est authentifié. Le champ CN (Common Name)
du sujet devient le nom d'utilisateur, et chaque champ O (Organization) devient un groupe.

Le cluster sait signer ces certificats lui-même. L'API CertificateSigningRequest reçoit
une demande de signature, qui contient la clé publique et le sujet voulu, et nomme un
signataire. Le signataire `kubernetes.io/kube-apiserver-client` produit des certificats
clients acceptés par l'API server. Il n'approuve jamais seul : une personne autorisée doit
approuver la demande, parce qu'approuver revient à créer une identité du choix du
demandeur. Le `kube-controller-manager`, qui détient la clé de la CA, signe ensuite.

Le fichier kubeconfig est la partie cliente. Il contient trois listes : `clusters`, avec
l'adresse de l'API server et le certificat de CA qui permet de le vérifier ; `users`, avec
la preuve à présenter, ici un certificat et sa clé ; `contexts`, qui associe un cluster,
un utilisateur et un namespace par défaut. Le nom donné dans `users` est une étiquette
locale. L'API server ne le voit jamais, il ne lit que le certificat.

Ce mécanisme a deux limites, toutes deux visibles dans l'expérience. Kubernetes ne sait
pas révoquer un certificat : une fois émis, il authentifie son porteur jusqu'à la date
`notAfter`, même si tu supprimes la demande d'origine. Et les groupes sont figés dans le
certificat : sortir quelqu'un d'une équipe demande d'attendre l'expiration. Tu ne peux
agir que sur l'autorisation, en supprimant les liaisons RBAC (Role-Based Access Control,
le contrôle d'accès par rôles) qui citent ce nom.

Ces limites expliquent le choix d'OIDC (OpenID Connect) pour les humains. L'utilisateur
s'authentifie auprès du fournisseur d'identité de l'entreprise, qui lui remet un jeton de
quelques minutes. Le départ d'un salarié ou un changement d'équipe se règle chez le
fournisseur, et le cluster le constate au jeton suivant. Les certificats clients restent
l'identité des composants du cluster et l'accès de secours de l'administrateur.

## Vérifie-le toi-même

Travaille dans un dossier vide : les commandes y écrivent une clé privée. Constate d'abord
qu'aucune ressource `users` n'existe, puis crée un namespace.

```bash
kubectl get users
kubectl create namespace demo-acc-humain
```

```console
error: the server doesn't have a resource type "users"
namespace/demo-acc-humain created
```

Crée la clé privée d'alice et sa demande de signature. Le sujet porte le nom et le groupe.

```bash
openssl genrsa -out acc-alice.key 3072
openssl req -new -key acc-alice.key -out acc-alice.csr -subj "/CN=acc-alice/O=acc-equipe-a"
```

- `genrsa 3072` : génère une clé RSA de 3072 bits.
- `-out` : le fichier écrit par la commande.
- `req -new` : crée une demande de signature de certificat.
- `-key` : la clé privée dont la demande porte la partie publique.
- `-subj` : le sujet demandé, avec `CN` pour le nom d'utilisateur et `O` pour un groupe.

Soumets la demande au cluster dans un objet CertificateSigningRequest.

```bash
kubectl apply -f - <<EOF
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: acc-alice
spec:
  request: $(base64 -w0 < acc-alice.csr)
  signerName: kubernetes.io/kube-apiserver-client
  expirationSeconds: 3600
  usages:
    - client auth
EOF
kubectl get csr acc-alice
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`. Le premier `EOF`
  n'est pas entre apostrophes, donc le shell remplace `$(...)` avant l'envoi.
- `base64 -w0` : encode la demande en base64 sur une seule ligne, sans retour à la ligne.
- `expirationSeconds: 3600` : demande un certificat valable une heure.

```console
certificatesigningrequest.certificates.k8s.io/acc-alice created
NAME        AGE   SIGNERNAME                            REQUESTOR          REQUESTEDDURATION   CONDITION
acc-alice   1s    kubernetes.io/kube-apiserver-client   kubernetes-admin   60m                 Pending
```

La demande attend : rien n'est signé sans approbation. Approuve-la, puis relis son état.

```bash
kubectl certificate approve acc-alice
kubectl get csr acc-alice
```

```console
certificatesigningrequest.certificates.k8s.io/acc-alice approved
NAME        AGE   SIGNERNAME                            REQUESTOR          REQUESTEDDURATION   CONDITION
acc-alice   1s    kubernetes.io/kube-apiserver-client   kubernetes-admin   60m                 Approved,Issued
```

Récupère le certificat signé et lis son sujet, son émetteur et ses dates.

```bash
kubectl get csr acc-alice -o jsonpath='{.status.certificate}' | base64 -d > acc-alice.crt
openssl x509 -in acc-alice.crt -noout -subject -issuer -dates
```

- `-o jsonpath='{.status.certificate}'` : n'affiche que le certificat, encodé en base64.
- `base64 -d` : décode le base64.
- `-in` : le certificat à lire.
- `-noout` : n'affiche pas le certificat encodé.
- `-subject`, `-issuer`, `-dates` : affichent le sujet, l'émetteur et la période de validité.

```console
subject=O = acc-equipe-a, CN = acc-alice
issuer=CN = kubernetes
notBefore=Nov 27 21:19:21 2026 GMT
notAfter=Nov 27 22:24:21 2026 GMT
```

Construis maintenant le kubeconfig d'alice dans un fichier séparé, pour ne pas toucher au
tien. Il lui faut l'adresse de l'API server et le certificat de la CA du cluster.

```bash
APISERVER=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
kubectl config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > ca.crt
kubectl --kubeconfig=acc-alice.kubeconfig config set-cluster kubebank --server="$APISERVER" --certificate-authority=ca.crt --embed-certs=true
kubectl --kubeconfig=acc-alice.kubeconfig config set-credentials acc-alice --client-key=acc-alice.key --client-certificate=acc-alice.crt --embed-certs=true
kubectl --kubeconfig=acc-alice.kubeconfig config set-context acc-alice --cluster=kubebank --user=acc-alice --namespace=demo-acc-humain
kubectl --kubeconfig=acc-alice.kubeconfig config use-context acc-alice
```

- `--minify` : ne garde du kubeconfig que le contexte courant.
- `--raw` : affiche les données de certificat au lieu de les masquer.
- `--kubeconfig` : le fichier kubeconfig que la commande lit et modifie.
- `--server` : l'URL de l'API server.
- `--certificate-authority` : le certificat de CA avec lequel le client vérifie le serveur.
- `--embed-certs=true` : copie le contenu des fichiers dans le kubeconfig au lieu d'y
  écrire leur chemin.
- `--client-key`, `--client-certificate` : la clé privée et le certificat d'alice.
- `--cluster`, `--user`, `--namespace` : les trois éléments que le contexte associe ;
  `--user` désigne ici l'entrée `users` du fichier, pas le nom vu par l'API.

```console
Cluster "kubebank" set.
User "acc-alice" set.
Context "acc-alice" created.
Switched to context "acc-alice".
```

Demande à l'API server qui il voit avec ce fichier, puis tente une lecture. Prédis le
résultat : alice est authentifiée, et aucun rôle ne la cite.

```bash
kubectl --kubeconfig=acc-alice.kubeconfig auth whoami
kubectl --kubeconfig=acc-alice.kubeconfig get pods
```

```console
ATTRIBUTE                                           VALUE
Username                                            acc-alice
Groups                                              [acc-equipe-a system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=04c07f54d1bab883ef61ab4f41e5cccbbd91d61e7b916491d9dd1ec2bc38486f]
Error from server (Forbidden): pods is forbidden: User "acc-alice" cannot list resource "pods" in API group "" in the namespace "demo-acc-humain"
```

Le nom et le groupe viennent du certificat. Donne à alice le rôle de lecture dans son
namespace, avec ton propre kubeconfig, puis rejoue ses lectures.

```bash
kubectl -n demo-acc-humain create rolebinding acc-alice-view --clusterrole=view --user=acc-alice
kubectl --kubeconfig=acc-alice.kubeconfig get pods
kubectl --kubeconfig=acc-alice.kubeconfig get secrets
```

- `-n demo-acc-humain` : le namespace de la liaison.
- `--clusterrole=view` : le ClusterRole de lecture fourni par Kubernetes.
- `--user=acc-alice` : dans cette commande, le nom d'utilisateur vu par l'API, donc le CN.

```console
rolebinding.rbac.authorization.k8s.io/acc-alice-view created
No resources found in demo-acc-humain namespace.
Error from server (Forbidden): secrets is forbidden: User "acc-alice" cannot list resource "secrets" in API group "" in the namespace "demo-acc-humain"
```

Le rôle `view` ne donne pas accès aux Secrets. Retire maintenant tout ce qui concerne
alice côté cluster, y compris sa demande de certificat, puis repose la question
d'identité avec son fichier.

```bash
kubectl -n demo-acc-humain delete rolebinding acc-alice-view
kubectl --kubeconfig=acc-alice.kubeconfig get pods
kubectl delete csr acc-alice
kubectl delete namespace demo-acc-humain
kubectl --kubeconfig=acc-alice.kubeconfig auth whoami
```

```console
rolebinding.rbac.authorization.k8s.io "acc-alice-view" deleted from demo-acc-humain namespace
Error from server (Forbidden): pods is forbidden: User "acc-alice" cannot list resource "pods" in API group "" in the namespace "demo-acc-humain"
certificatesigningrequest.certificates.k8s.io "acc-alice" deleted
namespace "demo-acc-humain" deleted
ATTRIBUTE                                           VALUE
Username                                            acc-alice
Groups                                              [acc-equipe-a system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=04c07f54d1bab883ef61ab4f41e5cccbbd91d61e7b916491d9dd1ec2bc38486f]
```

Alice n'a plus aucun droit, mais elle est toujours authentifiée : le certificat reste
valable jusqu'à `notAfter`, une heure ici. Supprime son dossier de travail pour finir.

## Idée reçue

« Pour retirer l'accès de quelqu'un, je supprime son certificat. » Il n'y a rien à
supprimer côté cluster : le certificat est chez son porteur, et l'API server ne tient
aucune liste de révocation. La documentation l'écrit sans détour, un certificat émis
reste valable jusqu'à son expiration. Les seuls leviers sont de retirer ses droits RBAC,
d'émettre des certificats courts, ou de changer la CA du cluster, ce qui invalide tous
les certificats d'un coup.

## Relances probables

- **Que vaut le kubeconfig `admin.conf` créé par kubeadm ?** C'est un certificat client au
  nom `kubernetes-admin`, dans un groupe lié à `cluster-admin`. Il ne se révoque pas non
  plus, donc il se garde hors des postes de travail. La PKI du cluster est décrite dans
  [[acc-pki-certificats]].
- **Qui a le droit d'approuver une demande de certificat ?** Celui qui a le verbe
  `approve` sur le signataire et `update` sur la sous-ressource `approval`. Ce droit
  permet de se fabriquer n'importe quelle identité, d'où sa place dans
  [[acc-escalade-rbac]].
- **Comment brancher un fournisseur d'identité ?** L'API server vérifie des jetons JWT
  émis par un émetteur déclaré dans sa configuration d'authentification. Le détail est
  dans [[acc-oidc-identite-workload]].
- **Et pour une application ?** Elle utilise un ServiceAccount, qui est un objet du
  cluster, comme l'explique [[acc-serviceaccount]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#users-in-kubernetes — Authenticating, section « Users in Kubernetes » : Kubernetes n'a pas d'objet représentant un utilisateur ordinaire, et un certificat signé par la CA du cluster suffit à authentifier.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#x509-client-certificates — Authenticating, section « X.509 client certificates » : l'option `--client-ca-file`, le nom lu dans le CN, les groupes lus dans les champs O, et l'absence de révocation.
- #link https://kubernetes.io/docs/tasks/tls/certificate-issue-client-csr/ — Issue a Certificate for a Kubernetes API Client Using a CertificateSigningRequest : la procédure suivie ici, de la clé privée au kubeconfig.
- #link https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/#kubernetes-signers — Certificates and Certificate Signing Requests, section « Kubernetes signers » : le signataire `kubernetes.io/kube-apiserver-client`, jamais approuvé automatiquement, et la durée bornée par `expirationSeconds`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/#authorization — Certificates and Certificate Signing Requests, section « Certificate signing authorization » : les verbes requis pour créer, approuver et signer une demande.
- #link https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/ — Organizing Cluster Access Using kubeconfig Files : les clusters, les utilisateurs et les contextes d'un fichier kubeconfig.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#openid-connect-tokens — Authenticating, section « OpenID Connect tokens » : le jeton `id_token` présenté à l'API server, de courte durée parce qu'il ne se révoque pas.
- #link https://kubernetes.io/docs/tasks/tls/manual-rotation-of-ca-certificates/ — Manual Rotation of CA Certificates : la procédure de remplacement de la CA du cluster, au terme de laquelle l'ancienne CA est retirée et ses certificats ne sont plus acceptés.
