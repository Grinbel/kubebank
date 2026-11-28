---
id: cfg-configmap-ou-secret
titre: "Quelle est la différence entre un ConfigMap et un Secret ?"
niveau: 1
tags: [configmap, secret, configuration]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais à quoi sert chaque objet et ce que le Secret apporte en plus,
sans lui prêter une protection qu'il n'a pas. La réponse qui l'inquiète est « le Secret est
chiffré, le ConfigMap ne l'est pas ».

## Réponse en 30 secondes

Les deux objets rangent des paires clé-valeur à côté de l'image, pour qu'une même image
tourne partout avec une configuration différente. Le ConfigMap porte ce qui n'est pas
confidentiel : un niveau de log, une URL, un fichier de configuration. Le Secret porte ce
qui l'est : un mot de passe, un jeton, une clé privée. Un Pod les consomme de la même
façon, en variables d'environnement ou en fichiers. La différence tient au traitement :
les valeurs d'un Secret sont encodées en base64, `kubectl describe` ne les affiche pas, le
kubelet les garde en mémoire sur le nœud, et les droits d'accès se règlent à part. Le
Secret n'est pas chiffré pour autant, sauf si l'administrateur active le chiffrement au
repos.

## Comprendre

Dans le laboratoire, le namespace `demo-cfg`, un espace de noms qui cloisonne une partie
des objets du cluster, contient un ConfigMap `app-config` avec la clé
`LOG_LEVEL=info`, et un Secret `app-secret` avec la clé `DB_PASSWORD=s3cr3t`. Quand tu
relis les deux objets dans l'API, le premier rend `info` tel quel, et le second rend
`czNjcjN0`. Ce n'est pas un chiffrement : c'est le même texte écrit en base64, un encodage
que n'importe qui inverse sans clé. Il sert à faire tenir des octets quelconques, par
exemple un certificat binaire, dans un champ texte.

Les deux objets répondent au même besoin, qui est de sortir la configuration de l'image.
Une image qui contient l'adresse de sa base de données ne peut tourner que dans un seul
environnement. Une image qui lit cette adresse dans une variable ou dans un fichier tourne
en développement, en recette et en production sans être reconstruite. ConfigMap et Secret
sont deux tiroirs pour ces valeurs, rangés dans un namespace, et un Pod, l'unité qui fait
tourner un ou plusieurs conteneurs, ne peut lire que ceux de son propre namespace.

Ce qui les sépare est la façon dont Kubernetes les traite, parce que l'un des deux est
censé contenir des données sensibles.

| | ConfigMap | Secret |
|---|---|---|
| Contenu prévu | configuration non confidentielle | mots de passe, jetons, clés |
| Valeurs dans l'API | texte clair dans `data` | base64 dans `data` |
| `kubectl describe` | affiche les valeurs | affiche seulement la taille |
| Fichiers montés sur le nœud | sur le disque du nœud | en mémoire, dans un `tmpfs` |
| Champ `type` | non | oui, `Opaque` par défaut |
| Taille maximale | 1 Mio | 1 Mio |

La ligne du `tmpfs` mérite son explication. Un `tmpfs` est un système de fichiers qui vit
en mémoire vive. Le kubelet, l'agent qui lance les Pods sur chaque nœud, y écrit les
fichiers d'un Secret pour que la valeur ne se retrouve jamais sur un disque qu'on pourrait
relire après coup. Un Secret n'est d'ailleurs envoyé qu'aux nœuds qui exécutent un Pod
qui le demande, et le kubelet efface sa copie locale quand ce Pod est supprimé.

L'autre bénéfice vient du contrôle d'accès. ConfigMap et Secret sont deux types de
ressources distincts, donc les droits se donnent séparément : une équipe peut lire tous
les ConfigMaps d'un namespace sans pouvoir lire un seul Secret. C'est la vraie raison de
ranger un mot de passe dans un Secret plutôt que dans un ConfigMap.

Reste la limite à connaître. Par défaut, l'API server, le composant par lequel passent
toutes les lectures et écritures d'objets, enregistre les Secrets en clair dans
etcd, la base de données du cluster. Toute personne qui lit etcd, ou qui a le droit de
lire les Secrets dans l'API, lit les mots de passe. Le chiffrement au repos, qui chiffre
les Secrets avant leur écriture dans etcd, est une option que l'administrateur du cluster
doit activer.

## Vérifie-le toi-même

Crée un namespace, un ConfigMap et un Secret, chacun avec une seule clé.

```bash
kubectl create namespace demo-cfg
kubectl -n demo-cfg create configmap app-config --from-literal=LOG_LEVEL=info
kubectl -n demo-cfg create secret generic app-secret --from-literal=DB_PASSWORD=s3cr3t
```

- `-n demo-cfg` : travaille dans le namespace `demo-cfg`.
- `--from-literal=CLÉ=valeur` : crée une clé à partir d'une valeur écrite sur la ligne de
  commande.

Prédis ce que l'API rend pour le champ `data` de chacun, puis relis-les.

```bash
kubectl -n demo-cfg get configmap app-config -o jsonpath='{.data}{"\n"}'
kubectl -n demo-cfg get secret app-secret -o jsonpath='{.data}{"\n"}'
```

- `-o jsonpath='{.data}{"\n"}'` : n'affiche que le champ `data` de l'objet, suivi d'un
  retour à la ligne.

```console
{"LOG_LEVEL":"info"}
{"DB_PASSWORD":"czNjcjN0"}
```

La valeur du Secret est encodée, celle du ConfigMap ne l'est pas. La commande `describe`
fait une autre différence : elle masque la valeur d'un Secret et n'en donne que la taille.

```bash
kubectl -n demo-cfg describe secret app-secret
```

```console
Name:         app-secret
Namespace:    demo-cfg
Labels:       <none>
Annotations:  <none>

Type:  Opaque

Data
====
DB_PASSWORD:  6 bytes
```

Monte maintenant les deux objets dans un Pod, chacun dans son dossier.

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
    - name: config
      mountPath: /etc/config
    - name: secret
      mountPath: /etc/secret
  volumes:
  - name: config
    configMap:
      name: app-config
  - name: secret
    secret:
      secretName: app-secret
EOF
kubectl -n demo-cfg wait --for=condition=Ready pod/lecteur --timeout=60s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `--timeout=60s` : abandonne si le Pod n'est pas prêt après soixante secondes.

Le conteneur voit deux dossiers qui se ressemblent. Demande le type de système de fichiers
de chacun.

```bash
kubectl -n demo-cfg exec lecteur -- stat -f -c '%n : %T' /etc/config /etc/secret
```

- `exec lecteur --` : exécute dans le conteneur du Pod `lecteur` la commande qui suit les
  deux tirets.
- `-f` : `stat` décrit le système de fichiers qui porte le chemin, plutôt que le fichier.
- `-c '%n : %T'` : choisit le format de sortie, le chemin `%n` puis le type de système de
  fichiers `%T`.

```console
/etc/config : ext2/ext3
/etc/secret : tmpfs
```

Le ConfigMap est posé sur le disque du nœud, ici un système de fichiers de la famille ext.
Le Secret est dans un `tmpfs`, donc en mémoire. Le fichier lui-même contient la valeur
décodée : `cat /etc/secret/DB_PASSWORD` dans le conteneur affiche `s3cr3t`.

Supprime le namespace quand tu as fini.

```bash
kubectl delete namespace demo-cfg
```

## Idée reçue

« Un Secret est un ConfigMap chiffré. » Rien n'est chiffré par défaut. La valeur `czNjcjN0`
se décode d'une commande, `base64 -d`, et l'API server l'écrit telle quelle dans etcd. Ce
que le Secret apporte, c'est un type de ressource à part pour les droits d'accès, un
affichage masqué et un stockage en mémoire sur les nœuds. Le chiffrement dans etcd existe,
mais il ne vient pas avec l'objet : c'est l'administrateur du cluster qui l'active.

## Relances probables

- **Comment un Pod consomme-t-il ces objets ?** De deux façons, en variables
  d'environnement ou en fichiers dans un volume, et les deux ne réagissent pas de la même
  manière à une mise à jour. C'est le sujet de [[cfg-env-ou-volume]].
- **Alors un Secret est-il sûr ?** Seulement si l'accès à l'API et à etcd l'est. Le détail
  de ce que base64 protège et ne protège pas est dans [[cfg-secret-base64]].
- **Peut-on y mettre un gros fichier ?** Non, un ConfigMap ou un Secret est limité à 1 Mio.
  Les autres limites et les pannes classiques sont dans [[cfg-limites-pannes]].

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/configmap/ — ConfigMaps : un ConfigMap sépare la configuration de l'image, n'apporte ni secret ni chiffrement, et ses données ne dépassent pas 1 Mio.
- #link https://kubernetes.io/docs/concepts/configuration/secret/ — Secrets : un Secret porte une petite quantité de données sensibles, et il est par défaut enregistré non chiffré dans etcd.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#information-security-for-secrets — Secrets, section « Information security for Secrets » : un Secret n'est envoyé qu'aux nœuds dont un Pod le demande, le kubelet le garde dans un tmpfs et l'efface quand le Pod est supprimé.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#restriction-data-size — Secrets, section « Size limit » : un Secret est limité à 1 Mio.
- #link https://kubernetes.io/docs/concepts/security/secrets-good-practices/ — Good practices for Kubernetes Secrets : chiffrement au repos à configurer, droits d'accès aux Secrets à restreindre, et base64 qui n'est pas un chiffrement.
