---
id: acc-oidc-identite-workload
titre: "Comment brancher un fournisseur d'identité OIDC sur un cluster, et comment un Pod prouve-t-il son identité à un service du cloud ?"
niveau: 4
tags: [oidc, jwt, identite, federation]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste si tu vois que ces deux sujets sont le même mécanisme, pris dans les deux
sens : un jeton signé, un émetteur déclaré, des clés publiques publiées. Il attend aussi
que tu saches où la révocation s'arrête. La réponse qui l'inquiète met une clé d'accès
cloud dans un Secret, ou croit que l'API server interroge le fournisseur d'identité à
chaque requête.

## Réponse en 30 secondes

Dans les deux cas, quelqu'un présente un JWT signé, et celui qui le reçoit vérifie la
signature avec les clés publiques de l'émetteur, puis l'émetteur, l'audience et
l'expiration. Pour les humains, le cluster vérifie : je déclare le fournisseur d'identité
dans la configuration d'authentification de l'API server, qui tire le nom et les groupes
des revendications du jeton, et RBAC s'appuie sur ces groupes. Pour les workloads, le
cluster émet : le Pod reçoit un jeton de ServiceAccount projeté, avec l'audience du
service visé, et le cloud, configuré pour faire confiance à l'émetteur du cluster,
l'échange contre des identifiants temporaires. Aucun secret statique n'est stocké. Dans
les deux sens, un jeton ne se révoque pas : il doit être court.

## Comprendre

Le laboratoire publie un document de quelques lignes à l'adresse
`/.well-known/openid-configuration`. Il annonce un émetteur,
`https://kubernetes.default.svc.cluster.local`, et l'adresse d'un jeu de clés publiques,
`/openid/v1/jwks`. Ce document est tout ce dont un système extérieur a besoin pour
vérifier un jeton de ServiceAccount de ce cluster sans jamais lui parler d'autre chose.
Un fournisseur d'identité d'entreprise publie un document de la même forme, plus complet,
et l'API server le lit pour vérifier les jetons des humains.

OIDC (OpenID Connect) est une couche d'identité posée sur OAuth 2. Son apport est le
jeton d'identité, l'`id_token` : un JWT (JSON Web Token) signé par le fournisseur, qui
contient des revendications sur l'utilisateur. Le mécanisme de découverte dit où trouver
les clés publiques de l'émetteur, publiées sous la forme d'un JWKS (JSON Web Key Set).

Premier sens : le cluster vérifie. L'utilisateur se connecte chez le fournisseur
d'identité, obtient un `id_token`, et `kubectl` l'envoie comme jeton porteur. L'API
server vérifie la signature avec les clés qu'il a récupérées par la découverte, puis
l'émetteur, l'audience et l'expiration. Il n'appelle pas le fournisseur à chaque requête,
ce qui rend le mécanisme rapide et sans état. La contrepartie est qu'un jeton émis reste
valable jusqu'à son expiration : la documentation recommande quelques minutes.

La configuration se fait de deux façons. Les options `--oidc-issuer-url`,
`--oidc-client-id`, `--oidc-username-claim` et `--oidc-groups-claim` déclarent un seul
émetteur. Le fichier désigné par `--authentication-config`, stable depuis la version 1.34,
les remplace et va plus loin. Il accepte plusieurs émetteurs, 64 au plus, et plusieurs
audiences par émetteur. Il valide les revendications par des expressions CEL (Common
Expression Language), construit le nom, les groupes et l'UID par d'autres expressions, et
il est relu à chaud. Les deux méthodes s'excluent : l'API server refuse de démarrer si
elles sont combinées.

Deux réglages évitent les accidents. Un préfixe, par exemple `oidc:`, sépare les noms
venus du fournisseur des noms internes. Sans lui, un compte du fournisseur nommé comme un
utilisateur du cluster hériterait de ses liaisons RBAC, le contrôle d'accès par rôles. Une
règle de validation refuse tout nom ou groupe qui commencerait par `system:`. Ensuite,
RBAC se lie aux groupes transmis par le jeton, pas aux personnes : un changement d'équipe
se fait chez le fournisseur et vaut dès le jeton suivant.

Second sens : le cluster émet. Un Pod doit lire un bucket ou une base managée. La
mauvaise solution range une clé d'accès permanente dans un Secret. La bonne s'appuie sur
ce que le Pod possède déjà, son identité de ServiceAccount.

```diagram
type: sequence
caption: Le Pod n'a aucun secret permanent. Le service du cloud vérifie le jeton avec les clés publiques du cluster, puis rend des identifiants de courte durée.
actors: [kubelet, Pod, IAM, kube-apiserver]
steps:
  - kubelet -> kube-apiserver: TokenRequest, audience du service visé
  - kubelet -> Pod: jeton projeté, renouvelé avant expiration
  - Pod => IAM: présente le jeton
  - IAM -> kube-apiserver: lit la découverte, puis le JWKS
  - note IAM: vérifie signature, iss, aud, sub, exp
  - IAM --> Pod: identifiants temporaires
```

Entre les étapes 4 et 5, le service de gestion des identités du cloud, noté IAM, applique
une règle de confiance écrite à l'avance : tel émetteur, telle audience, et tel sujet, de
la forme `system:serviceaccount:<namespace>:<nom>`. Le namespace et le nom du
ServiceAccount deviennent ainsi la clé d'accès. Ce modèle, appelé fédération d'identité de
workload, a deux conditions pratiques. L'émetteur doit être une URL `https` que le service
extérieur peut joindre. Dans le laboratoire, il porte un nom interne au cluster, donc rien
d'extérieur ne pourrait le vérifier. Quand l'API server n'est pas exposé, l'option
`--service-account-jwks-uri` fait pointer le document de découverte vers une copie
publique des clés.

La limite est celle de toute vérification hors ligne. Le service extérieur contrôle la
signature et les dates, mais il ne sait pas que le Pod a été supprimé : seul l'API
TokenReview le dit. Le jeton reste donc accepté dehors jusqu'à son expiration. On le
demande court, dix minutes étant le minimum admis pour un jeton projeté.

## Vérifie-le toi-même

La partie « émetteur » se lit sur le laboratoire, sans rien modifier. Affiche le document
de découverte, puis l'identifiant de la clé publique publiée.

```bash
kubectl get --raw /.well-known/openid-configuration | jq .
kubectl get --raw /openid/v1/jwks | jq '.keys[] | {kty, alg, use, kid}'
```

- `--raw` : envoie une requête GET sur ce chemin de l'API server et affiche la réponse
  telle quelle.

```console
{
  "issuer": "https://kubernetes.default.svc.cluster.local",
  "jwks_uri": "https://172.20.0.2:6443/openid/v1/jwks",
  "response_types_supported": [
    "id_token"
  ],
  "subject_types_supported": [
    "public"
  ],
  "id_token_signing_alg_values_supported": [
    "RS256"
  ]
}
{
  "kty": "RSA",
  "alg": "RS256",
  "use": "sig",
  "kid": "r9UPFmm45SihzOHxYtKLkSUonjIv2u_wPGl5FOsukmc"
}
```

L'émetteur et l'adresse des clés sont internes au cluster : ce laboratoire ne pourrait
pas être fédéré tel quel. La valeur `kid` est celle que porte l'en-tête de chaque jeton
de ServiceAccount, ce qui permet au vérificateur de choisir la bonne clé. Regarde enfin
qui a le droit de lire ces deux documents.

```bash
kubectl get clusterrolebinding system:service-account-issuer-discovery -o jsonpath='{.subjects}{"\n"}'
```

- `-o jsonpath='{.subjects}{"\n"}'` : n'affiche que les sujets de la liaison.

```console
[{"apiGroup":"rbac.authorization.k8s.io","kind":"Group","name":"system:serviceaccounts"}]
```

Par défaut, seuls les ServiceAccounts du cluster lisent la découverte. Pour qu'un système
extérieur y accède sans jeton, un administrateur doit lier ce rôle au groupe
`system:unauthenticated`, ou publier les clés ailleurs.

## Idée reçue

« Avec OIDC, je désactive le compte au fournisseur d'identité et l'utilisateur perd
l'accès au cluster. » Il le perd à l'expiration de son jeton, pas avant. L'API server ne
rappelle pas le fournisseur : il vérifie une signature. Si les jetons durent une heure,
un compte désactivé agit encore une heure. La durée du jeton d'identité est donc ton
délai de révocation, et elle se règle chez le fournisseur.

## Relances probables

- **Comment `kubectl` obtient-il le jeton ?** Kubernetes n'a pas d'écran de connexion :
  la session s'ouvre d'abord chez le fournisseur. Ensuite, soit l'authentificateur `oidc`
  de `kubectl` reçoit l'`id_token` et le jeton de rafraîchissement et renouvelle le
  premier, soit un plugin d'identification externe, déclaré dans le kubeconfig, s'en
  charge. Le kubeconfig est décrit dans [[acc-humain-certificat]].
- **Pourquoi l'`id_token` et pas l'`access_token` ?** Parce que l'API server a besoin
  d'un jeton qu'il vérifie seul et dont il lit les revendications. La documentation
  précise que c'est l'`id_token` qui sert de jeton porteur.
- **Quelle différence avec le jeton monté d'office dans le Pod ?** L'audience. Le jeton
  d'office est destiné à l'API server. Pour un service extérieur, on demande un second
  jeton projeté avec l'audience de ce service, comme dans [[acc-jetons-serviceaccount]].
- **Que devient l'accès de secours si le fournisseur d'identité tombe ?** Les nouveaux
  jetons ne peuvent plus être émis. Il reste un certificat client d'administration,
  gardé hors ligne, dont la nature est décrite dans [[acc-pki-certificats]].

## Ce qui distingue une réponse senior

Une réponse senior traite la confiance comme une configuration à auditer. Côté humains,
elle demande qui contrôle la revendication de groupes chez le fournisseur, puisque celui
qui peut s'ajouter au bon groupe devient administrateur du cluster sans toucher à RBAC.
Elle borne la durée des jetons par une règle CEL sur `exp` et `nbf` plutôt que de faire
confiance au fournisseur. Côté workloads, elle écrit la règle de confiance la plus
étroite possible : un émetteur, une audience, un sujet exact, jamais un motif qui
couvrirait tout un namespace. Elle sait que cette règle délègue au cluster le pouvoir de
créer des identités cloud : quiconque peut créer un Pod sous ce ServiceAccount, ou
demander un jeton en son nom, obtient les droits cloud associés. Elle prévoit enfin la
rotation de la clé de signature : l'API server accepte plusieurs clés de vérification à
la fois, ce qui permet de faire coexister l'ancienne et la nouvelle pendant la transition.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#openid-connect-tokens — Authenticating, section « OpenID Connect tokens » : l'`id_token` utilisé comme jeton porteur, la vérification sans appel au fournisseur, et l'absence de révocation qui impose des jetons de quelques minutes.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#json-web-token-authentication — Authenticating, section « JSON Web Token authentication » : les revendications minimales d'un jeton accepté, et la clé publique trouvée par la découverte OIDC.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#using-authentication-configuration — Authenticating, section « Authentication configuration from a file » : le fichier `--authentication-config`, plusieurs émetteurs et audiences, les règles CEL, le rechargement à chaud et l'exclusion avec les options `--oidc-*`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#configuring-the-api-server — Authenticating, section « Configuring the API Server » : les options `--oidc-issuer-url`, `--oidc-client-id`, `--oidc-username-claim`, `--oidc-groups-claim` et leurs préfixes.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#StructuredAuthenticationConfiguration — Feature Gates : `StructuredAuthenticationConfiguration`, stable depuis Kubernetes 1.34.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#service-account-issuer-discovery — Configure Service Accounts for Pods, section « Service account issuer discovery » : le cluster comme fournisseur d'identité, les deux documents publiés, le rôle par défaut et l'option `--service-account-jwks-uri`.
- #link https://kubernetes.io/docs/concepts/security/service-accounts/#authenticating-in-code — Service Accounts, section « Authenticating service account credentials in your own code » : la validation OIDC hors ligne accepte un jeton jusqu'à son expiration, contrairement à TokenReview.
- #link https://kubernetes.io/docs/concepts/storage/projected-volumes/#serviceaccounttoken — Projected Volumes, section « serviceAccountToken projected volumes » : l'audience du jeton projeté, et sa durée d'une heure par défaut, dix minutes au minimum.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#using-kubectl — Authenticating, section « Using kubectl » : l'authentificateur `oidc` de kubectl, qui renouvelle l'`id_token` avec le jeton de rafraîchissement, et l'option `--token`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#client-go-credential-plugins — Authenticating, section « client-go credential plugins » : la commande externe que `kubectl` exécute pour obtenir des identifiants.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#serviceaccount-token-volume-projection — Configure Service Accounts for Pods, section « ServiceAccount token volume projection » : l'option `--service-account-key-file`, qui accepte plusieurs clés de vérification.
- #link https://www.rfc-editor.org/rfc/rfc7519.html — RFC 7519, JSON Web Token : la structure du jeton et les revendications `iss`, `sub`, `aud` et `exp`.
