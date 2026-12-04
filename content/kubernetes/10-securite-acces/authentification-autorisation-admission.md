---
id: acc-authn-authz-admission
titre: "Par quelles étapes passe une requête avant que l'API server l'accepte ?"
niveau: 1
tags: [authentification, autorisation, admission]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares trois questions que l'API server pose dans un ordre fixe :
qui es-tu, as-tu le droit, et l'objet que tu envoies est-il acceptable. La réponse qui
l'inquiète confond les trois, ou range RBAC dans l'authentification.

## Réponse en 30 secondes

Une requête traverse trois contrôles dans l'API server, toujours dans le même ordre.
L'authentification établit qui parle, à partir d'un certificat client ou d'un jeton, et
répond 401 si la preuve est invalide. L'autorisation décide si cette identité a le droit de
faire ce verbe sur cette ressource, le plus souvent avec RBAC, et répond 403 sinon. Le
contrôle d'admission regarde enfin le contenu de l'objet : il peut le compléter ou le
refuser, et il n'intervient jamais sur les lectures. Si aucun module ne refuse, l'objet
est enregistré dans etcd. Les deux premières étapes ne lisent jamais le corps de la
requête, la troisième est la seule à le voir.

## Comprendre

Sur le laboratoire, envoie trois requêtes mal formées de trois façons différentes. La
première porte un jeton inventé et reçoit `401 Unauthorized`. La deuxième ne porte aucune
preuve d'identité et reçoit `403 Forbidden` au nom de l'utilisateur `system:anonymous`. La
troisième vient de l'administrateur, demande un Pod qui cite un compte de service absent,
et reçoit elle aussi un refus, avec un message qui ne parle plus de droits. Chaque refus
vient d'une étape différente.

```diagram
type: blocks
caption: Chaque étape répond à une seule question et peut arrêter la requête. Seule l'admission lit l'objet envoyé.
nodes:
  - {id: client, label: kubectl, sub: "certificat ou jeton", at: [1, 1], style: ext}
  - {id: authn, label: Authentification, sub: "qui es-tu ? sinon 401", at: [2, 1]}
  - {id: authz, label: Autorisation, sub: "as-tu le droit ? sinon 403", at: [3, 1], style: accent}
  - {id: adm, label: Admission, sub: "l'objet est-il acceptable ?", at: [4, 1]}
  - {id: etcd, label: etcd, sub: "objet enregistré", at: [4, 2], style: store}
groups:
  - {label: kube-apiserver, from: [2, 1], to: [4, 1]}
edges:
  - client -> authn: HTTPS
  - authn -> authz: nom, groupes
  - authz -> adm: hors lectures
  - adm -> etcd: validé
```

L'authentification transforme une preuve en identité. L'API server accepte plusieurs
modules à la fois : certificats clients X.509, jetons de comptes de service, jetons
OIDC (OpenID Connect, le protocole des fournisseurs d'identité d'entreprise). Le premier
module qui reconnaît la preuve fixe un nom d'utilisateur et une liste de groupes. Une
preuve présentée mais invalide donne 401. Une requête sans aucune preuve n'est pas
rejetée à ce stade : elle reçoit l'identité `system:anonymous` et le groupe
`system:unauthenticated`, et c'est l'étape suivante qui la refusera.

L'autorisation reçoit cette identité et quelques attributs de la requête : le verbe, le
groupe d'API, la ressource, le namespace, le nom de l'objet. Elle ne reçoit pas le corps.
C'est la raison pour laquelle RBAC (Role-Based Access Control, le contrôle d'accès par
rôles) sait dire « alice peut créer des Pods dans ce namespace », mais ne sait pas dire
« seulement des Pods non privilégiés ». L'accès est refusé par défaut : sans règle qui
autorise, la réponse est 403.

Le contrôle d'admission comble ce manque. C'est une suite de modules, les admission
controllers, qui reçoivent l'objet complet. Les modules de mutation passent d'abord et
peuvent le modifier, par exemple ajouter le compte de service `default` à un Pod qui n'en
cite aucun. Les modules de validation passent ensuite et peuvent seulement refuser. Un
seul refus suffit à rejeter la requête. Les lectures ne passent pas par l'admission,
puisqu'il n'y a aucun objet à examiner. Elle traite les créations, les modifications, les
suppressions et les connexions à un objet, comme celle qu'ouvre `kubectl exec`.

Cet ordre a une conséquence pratique pour le diagnostic. Un 401 se corrige dans le
kubeconfig ou chez le fournisseur d'identité. Un 403 dont le message dit `cannot list
resource` se corrige par un rôle. Un refus dont le message décrit l'objet se corrige dans
le manifeste, et aucun rôle supplémentaire n'y changera rien.

## Vérifie-le toi-même

Crée un namespace de travail, puis relève l'adresse de l'API server dans ton kubeconfig
pour l'interroger directement avec `curl`.

```bash
kubectl create namespace demo-acc
APISERVER=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
```

- `--minify` : ne garde du kubeconfig que le contexte courant.
- `-o jsonpath='{.clusters[0].cluster.server}'` : n'affiche que l'URL de l'API server.

Prédis le code HTTP de chacune des deux requêtes suivantes : la première présente un faux
jeton, la seconde ne présente rien.

```bash
curl -s -k -H "Authorization: Bearer faux-jeton" "$APISERVER/api/v1/namespaces/demo-acc/pods"; echo
curl -s -k "$APISERVER/api/v1/namespaces/demo-acc/pods"; echo
```

- `-s` : curl n'affiche pas sa barre de progression.
- `-k` : curl ne vérifie pas le certificat du serveur, ce qui suffit pour cette lecture.
- `-H` : ajoute un en-tête HTTP, ici le jeton présenté comme preuve d'identité.
- `; echo` : ajoute le retour à la ligne que la réponse de l'API ne contient pas.

```console
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "Unauthorized",
  "reason": "Unauthorized",
  "code": 401
}
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "pods is forbidden: User \"system:anonymous\" cannot list resource \"pods\" in API group \"\" in the namespace \"demo-acc\"",
  "reason": "Forbidden",
  "details": {
    "kind": "pods"
  },
  "code": 403
}
```

Le faux jeton s'arrête à l'authentification. La requête sans preuve la traverse sous le
nom `system:anonymous` et s'arrête à l'autorisation. Demande maintenant, en tant
qu'administrateur, un Pod qui cite un ServiceAccount inexistant.

```bash
kubectl -n demo-acc run fantome --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"serviceAccountName":"absent"}}' -- pause
```

- `-n demo-acc` : le namespace visé.
- `--image` : l'image du conteneur.
- `--overrides` : fusionne ce fragment JSON dans le Pod généré, ici pour fixer son compte
  de service.

```console
Error from server (Forbidden): pods "fantome" is forbidden: error looking up service account demo-acc/absent: serviceaccount "absent" not found
```

L'administrateur a tous les droits, et il est refusé quand même : le message ne dit pas
`cannot create`, il décrit un défaut de l'objet. C'est le module d'admission
`ServiceAccount` qui parle. Le même module sait aussi modifier : crée un Pod sans rien
préciser et lis ce qui a été ajouté.

```bash
kubectl -n demo-acc run temoin --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-acc get pod temoin -o jsonpath='{.spec.serviceAccountName}{"\n"}{.spec.volumes[*].name}{"\n"}'
```

- `-o jsonpath='...'` : affiche le compte de service du Pod, puis le nom de ses volumes.

```console
pod/temoin created
default
kube-api-access-pkwl9
```

Tu n'avais demandé ni compte de service ni volume. L'admission les a ajoutés avant
l'enregistrement. Supprime le namespace, ce qui supprime le Pod.

```bash
kubectl delete namespace demo-acc
```

```console
namespace "demo-acc" deleted
```

## Idée reçue

« Une requête sans identifiants reçoit un 401. » Sur un cluster par défaut, elle reçoit un
403. L'accès anonyme est activé dès que le mode d'autorisation n'est pas `AlwaysAllow` :
la requête devient celle de `system:anonymous`, et c'est RBAC qui la refuse faute de règle.
Le 401 est réservé à une preuve présentée et invalide, comme un jeton expiré. La nuance
compte en dépannage : un 403 anonyme signifie que ton client n'a envoyé aucun identifiant.

## Relances probables

- **Pourquoi RBAC ne peut-il pas interdire les Pods privilégiés ?** Parce que l'autorisation
  ne voit que le verbe, la ressource et le namespace, jamais le contenu du Pod. Cette règle
  porte sur un champ de l'objet, donc elle relève de l'admission, par exemple d'une
  ValidatingAdmissionPolicy ([[ext-admission-policy]]).
- **Comment sont représentés les utilisateurs dans l'API ?** Les applications ont un objet
  ServiceAccount, décrit dans [[acc-serviceaccount]]. Les humains n'ont aucun objet :
  leur nom vient de la preuve qu'ils présentent, comme le montre [[acc-humain-certificat]].
- **Que se passe-t-il si plusieurs modules d'autorisation sont configurés ?** Ils sont
  consultés dans l'ordre, et le premier qui autorise ou refuse tranche. Le détail de cette
  chaîne est dans [[acc-chaine-autorisation]].
- **Où une requête laisse-t-elle une trace ?** Dans le journal d'audit de l'API server,
  quand il est activé, ce que décrit [[acc-audit]].

## Sources

- #link https://kubernetes.io/docs/concepts/security/controlling-access/ — Controlling Access to the Kubernetes API : les étapes d'authentification, d'autorisation et d'admission, le code 401, le code 403, et le fait que l'admission traite les créations, modifications, suppressions et connexions, jamais les lectures.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#anonymous-requests — Authenticating, section « Anonymous requests » : l'identité `system:anonymous`, activée par défaut hors du mode `AlwaysAllow`, et le 401 pour un jeton invalide.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#determine-whether-a-request-is-allowed-or-denied — Authorization, section « Authorization verdicts » : l'accès est refusé par défaut, et l'admission n'a lieu qu'après une autorisation accordée.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#request-attributes-used-in-authorization — Authorization, section « Request attributes used in authorization » : la liste des attributs examinés, qui ne contient pas le corps de la requête.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#admission-control-phases — Admission Control in Kubernetes, section « Admission control phases » : la phase de mutation précède la phase de validation, et un seul refus rejette la requête.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#serviceaccount — Admission Control in Kubernetes, section « ServiceAccount » : le module, de type mutation et validation, qui automatise les comptes de service des Pods.
