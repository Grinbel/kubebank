---
id: ext-kubectl
titre: "Comment explores-tu une API que tu ne connais pas, et comment ajoutes-tu une commande à `kubectl` ?"
niveau: 3
tags: [kubectl, decouverte, openapi, plugins]
verifie: cluster
---

## Ce que l'intervieweur cherche

Tu arrives sur un cluster où trente CRD sont installées et personne ne t'a donné de
documentation. Le jury veut voir si tu sais interroger le cluster lui-même, et si tu
comprends pourquoi `kubectl` connaît des types qui n'existaient pas quand il a été compilé.
La réponse qui l'inquiète part chercher un tutoriel sur le web.

## Réponse en 30 secondes

`kubectl` ne contient pas la liste des types : il la demande à l'API server. La découverte,
servie sous `/api` et `/apis`, donne les types, leur portée et leurs verbes, et c'est ce
qu'affiche `kubectl api-resources`. Le schéma OpenAPI, servi sous `/openapi/v3`, donne les
champs de chaque type, et c'est ce que lit `kubectl explain`. Les deux couvrent les
ressources personnalisées dès que leur CRD est créée. Pour voir les appels réels, j'ajoute
`-v=6`, et pour appeler un chemin moi-même, `kubectl get --raw`. Étendre `kubectl` ne
demande aucun SDK : un exécutable nommé `kubectl-quelquechose` placé dans le `PATH` devient
la commande `kubectl quelquechose`. Un plugin est un programme quelconque qui agit avec mes
droits, donc je lis ce que j'installe.

## Comprendre

Une CRD, pour CustomResourceDefinition, est un objet qui déclare un nouveau type auprès de
l'API server : une fois créée, ce type se lit et s'écrit comme un Pod. Sur le laboratoire,
quelqu'un a installé la CRD `sites.ext.kubebank.example`. Tu ne sais rien de ce type. Trois commandes suffisent pour apprendre qu'il s'appelle `Site`, qu'il vit
dans un namespace, qu'il accepte la mise à l'échelle, et que sa `spec` contient quatre
champs dont un obligatoire. Aucune de ces informations n'est dans le binaire `kubectl` :
elles viennent toutes du cluster.

```diagram
type: blocks
caption: kubectl interroge le serveur. La découverte dit quels types existent, OpenAPI dit quels champs ils portent, et un plugin n'est qu'un exécutable que kubectl lance.
nodes:
  - {id: plugin, label: kubectl-inventaire, sub: "exécutable du PATH", at: [1, 2], style: ext}
  - {id: kubectl, label: kubectl, sub: "découvre les types", at: [2, 2], style: accent}
  - {id: disco, label: "/api et /apis", sub: "types, portée, verbes", at: [3, 1], w: 2}
  - {id: openapi, label: "/openapi/v3", sub: "champs et types de champs", at: [3, 2], w: 2}
  - {id: rest, label: "/apis/groupe/version/…", sub: "les objets", at: [3, 3], w: 2}
groups:
  - {label: kube-apiserver, from: [3, 1], to: [4, 3]}
edges:
  - kubectl -> disco: api-resources
  - kubectl -> openapi: explain
  - kubectl -> rest: get, apply
  - kubectl --> plugin: lance
```

La première source est la découverte. L'API server publie la liste de ses groupes, de
leurs versions et de leurs ressources, avec pour chacune son nom, sa portée et les verbes
admis. `kubectl` lit cette liste pour traduire `sites` en un chemin d'URL. Quand tu crées
une CRD, l'API server ajoute le type à la découverte, et `kubectl get sites` fonctionne
sans mise à jour du client. La découverte montre aussi les sous-ressources, donc elle te
dit si un type expose `status` et `scale`.

La deuxième source est le schéma. L'API server publie une description OpenAPI v3 de chaque
groupe et version, schémas de CRD compris. `kubectl explain` y lit les champs, leurs types
et leurs descriptions, et descend dans la structure avec une notation pointée. La
conséquence concerne l'auteur d'une CRD : le texte que voient ses utilisateurs est celui
du champ `description` de son schéma. Un schéma sans descriptions donne `<no description>`
à chaque ligne.

La troisième source est la requête elle-même. Chaque commande `kubectl` est une suite
d'appels HTTP. L'option `-v=6` les affiche, ce qui montre le chemin exact d'une ressource,
et `kubectl get --raw` envoie un GET sur le chemin de ton choix avec ton authentification.
C'est le moyen le plus direct de comprendre une sous-ressource, un point d'accès de
métriques ou une API agrégée.

Reste l'extension de `kubectl` lui-même. Quand tu tapes une sous-commande qu'il ne connaît
pas, `kubectl` cherche dans le `PATH` un exécutable nommé `kubectl-` suivi de cette
sous-commande, et le lance avec les arguments restants et son environnement. Le langage
est libre : un script shell de cinq lignes est un plugin valide. Deux limites sont à
connaître. Un plugin ne peut pas remplacer une commande existante : un fichier
`kubectl-version` ne sera jamais appelé. Et il ne peut pas ajouter de sous-commande à une
commande existante, sauf sous `kubectl create`.

Un plugin n'a aucun privilège particulier et aucune restriction non plus. Il s'exécute
sur ta machine, avec ton kubeconfig. La documentation précise que les plugins de l'index
Krew, le gestionnaire de plugins de la communauté, ne sont pas audités.

## Vérifie-le toi-même

L'expérience suppose la CRD `sites` de [[ext-crd-schema]] et un objet `vitrine` dans le
namespace `demo-ext`. Commence par la découverte.

```bash
kubectl api-resources --api-group=ext.kubebank.example -o wide
```

- `--api-group=ext.kubebank.example` : ne liste que les types de ce groupe.
- `-o wide` : ajoute les colonnes des verbes et des catégories.

```console
NAME    SHORTNAMES   APIVERSION                NAMESPACED   KIND   VERBS                                                        CATEGORIES
sites                ext.kubebank.example/v1   true         Site   delete,deletecollection,get,list,patch,create,update,watch   
```

Demande ensuite le schéma. Prédis quel champ sera marqué obligatoire.

```bash
kubectl explain site.spec
```

```console
GROUP:      ext.kubebank.example
KIND:       Site
VERSION:    v1

FIELD: spec <Object>

DESCRIPTION:
    <empty>
FIELDS:
  domaine	<string>
    <no description>

  image	<string> -required-
    <no description>

  public	<boolean>
    <no description>

  replicas	<integer>
    <no description>
```

`kubectl` n'a jamais entendu parler de `Site` : il a lu le schéma publié par l'API server.
Lis toi-même le document de découverte du groupe, puis l'entrée du groupe dans l'index
OpenAPI.

```bash
kubectl get --raw /apis/ext.kubebank.example/v1
kubectl get --raw /openapi/v3 | tr ',' '\n' | grep ext.kubebank
```

- `--raw` : envoie un GET au chemin donné et affiche la réponse brute.
- `tr ',' '\n'` : coupe le JSON à chaque virgule pour que `grep` isole une entrée.

```console
{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"ext.kubebank.example/v1","resources":[{"name":"sites","singularName":"site","namespaced":true,"kind":"Site","verbs":["delete","deletecollection","get","list","patch","create","update","watch"],"storageVersionHash":"LGDl0WJ5vI0="},{"name":"sites/status","singularName":"","namespaced":true,"kind":"Site","verbs":["get","patch","update"]},{"name":"sites/scale","singularName":"","namespaced":true,"group":"autoscaling","version":"v1","kind":"Scale","verbs":["get","patch","update"]}]}
"apis/ext.kubebank.example/v1":{"serverRelativeURL":"/openapi/v3/apis/ext.kubebank.example/v1?hash=B1E178A63F12C9BD469C76B2D1B0555B8F6734189882A60E765F2CD10473F7036EBCC9DBAF5164B223FB5BEFB0C1359C28655F777EC7D55C76283D2F68FDBBFB"}
```

La découverte liste trois ressources : `sites`, et les sous-ressources `sites/status` et
`sites/scale`, cette dernière de type `Scale`. Regarde maintenant l'appel que fait un
simple `get`.

```bash
kubectl -n demo-ext get sites -v=6 2>&1 | grep -E 'Response|vitrine'
```

- `-n demo-ext` : le namespace interrogé.
- `-v=6` : niveau de journalisation qui affiche chaque requête HTTP et son code de retour.
- `2>&1` : joint la sortie d'erreur, où s'écrit le journal, à la sortie standard.
- `-E` : active les expressions régulières étendues, pour l'alternative `|`.

```console
I1127 22:29:37.018657  238014 round_trippers.go:632] "Response" verb="GET" url="https://127.0.0.1:25845/apis/ext.kubebank.example/v1/namespaces/demo-ext/sites?limit=500" status="200 OK" milliseconds=10
vitrine   1                          1s
```

Écris enfin un plugin. `kubectl get all` ne montre pas tout, et la découverte permet de
faire mieux en cinq lignes.

```bash
kubectl -n demo-ext get all
mkdir -p /tmp/kubebank-plugins
cat > /tmp/kubebank-plugins/kubectl-inventaire <<'EOF'
#!/bin/sh
# kubectl inventaire <namespace> : tous les objets du namespace, sauf les événements.
for type in $(kubectl api-resources --verbs=list --namespaced -o name | grep -v events); do
  kubectl get "$type" -n "$1" -o name --ignore-not-found
done
EOF
chmod +x /tmp/kubebank-plugins/kubectl-inventaire
export PATH="/tmp/kubebank-plugins:$PATH"
kubectl plugin list
kubectl inventaire demo-ext
```

- `-p` : `mkdir` ne signale pas d'erreur si le dossier existe déjà.
- `+x` : rend le fichier exécutable, condition pour que `kubectl` le reconnaisse.

Le script, placé entre les deux `EOF`, utilise quatre options de `kubectl`. `--verbs=list`
ne garde que les types qu'on peut lister, et `--namespaced` ceux qui vivent dans un
namespace. `-o name` réduit la sortie aux noms, et `--ignore-not-found` évite une erreur
quand un type n'a aucun objet. `grep -v events` retire les lignes qui contiennent `events`.

```console
No resources found in demo-ext namespace.
The following compatible plugins are available:

/tmp/kubebank-plugins/kubectl-inventaire
configmap/kube-root-ca.crt
Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice
serviceaccount/default
site.ext.kubebank.example/vitrine
```

`get all` ne voit rien, et le plugin trouve trois objets, dont le `Site`. `kubectl` a
reconnu `inventaire` sans aucune déclaration : le nom du fichier a suffi. Supprime le
dossier `/tmp/kubebank-plugins` quand tu as fini.

## Idée reçue

« `kubectl get all` liste tous les objets d'un namespace. » Le mot `all` désigne une
catégorie, c'est-à-dire un groupe de types déclaré dans la découverte. Un ConfigMap, un
Secret ou un ServiceAccount n'en font pas partie, et une ressource personnalisée n'y entre
que si sa CRD déclare `categories: [all]`. Pour un inventaire réel, il faut parcourir les
types donnés par `kubectl api-resources`, comme le fait le plugin ci-dessus.

## Relances probables

- **Pourquoi `kubectl` reconnaît-il un type créé il y a dix secondes ?** Parce qu'il
  interroge la découverte de l'API server, qu'il garde ensuite en cache sur le disque. Une
  CRD est une donnée du serveur, pas du client. Voir [[ext-crd]].
- **D'où vient le texte de `kubectl explain` pour une CRD ?** Du champ `description` de son
  schéma OpenAPI, publié par l'API server sous `/openapi/v3`. C'est la documentation que
  l'auteur de la CRD doit à ses utilisateurs.
- **Comment distribuer un plugin à une équipe ?** Par Krew, le gestionnaire de plugins du
  SIG CLI, par un paquet du système, ou en copiant l'exécutable dans le `PATH`. Les plugins
  de l'index Krew ne sont pas audités : ils se lisent avant de s'installer.
- **Et pour modifier le comportement du cluster plutôt que celui du client ?** Cela relève
  de l'admission ou d'un contrôleur, voir [[ext-webhooks]] et [[ext-controleur]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/kubernetes-api/#discovery-api — The Kubernetes API, section « Discovery API » : l'API server publie groupes, versions, ressources, portée et verbes sous `/api` et `/apis`.
- #link https://kubernetes.io/docs/concepts/overview/kubernetes-api/#openapi-v3 — même page, section « OpenAPI V3 » : l'index `/openapi/v3` et ses chemins par groupe et version.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_explain/ — kubectl explain : la commande lit la description des champs auprès du serveur, au format OpenAPI.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#publish-validation-schema-in-openapi — Extend the Kubernetes API with CustomResourceDefinitions, section « Publish Validation Schema in OpenAPI » : le schéma d'une CRD est publié avec celui des types natifs.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#categories — même page, section « Categories » : `all` est une catégorie, qu'une CRD rejoint par le champ `categories`.
- #link https://kubernetes.io/docs/reference/kubectl/quick-reference/#kubectl-output-verbosity-and-debugging — kubectl Quick Reference, section « Kubectl output verbosity and debugging » : le niveau `--v=6` affiche les ressources demandées.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_api-resources/ — kubectl api-resources : les options `--verbs`, `--namespaced` et `--api-group`, et le cache local de la découverte, par défaut dans `$HOME/.kube/cache`.
- #link https://kubernetes.io/docs/tasks/extend-kubectl/kubectl-plugins/ — Extend kubectl with plugins : un plugin est un exécutable du `PATH` dont le nom commence par `kubectl-` ; limites sur les commandes existantes ; avertissement sur l'index Krew.
