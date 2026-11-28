---
id: sec-chiffrement-secrets
titre: "Les Secrets sont-ils chiffrés dans etcd, et comment activer le chiffrement au repos ?"
niveau: 3
tags: [secret, etcd, chiffrement, kms]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où un Secret est stocké et sous quelle forme, et que tu ne
confonds pas base64 avec du chiffrement. Il attend aussi que tu dises contre quoi le
chiffrement au repos protège, et contre quoi il ne protège pas. La réponse qui l'inquiète
est « les Secrets sont chiffrés, c'est pour ça qu'ils s'appellent Secrets ».

## Réponse en 30 secondes

Par défaut, non : l'API server écrit les Secrets en clair dans etcd, et quiconque lit la
base ou une sauvegarde lit les mots de passe. Le chiffrement au repos s'active sur
l'API server, avec l'option `--encryption-provider-config` et un fichier
EncryptionConfiguration qui liste les ressources à chiffrer et les fournisseurs de clé.
L'API server chiffre alors à l'écriture et déchiffre à la lecture, sans que les clients
voient de différence. Les Secrets déjà stockés restent en clair tant qu'on ne les a pas
réécrits. Avec une clé locale, la clé dort sur le disque du control plane. En production
je préfère KMS v2, où la clé maîtresse reste dans un service externe : il faut alors
compromettre etcd et ce service pour lire les données.

## Comprendre

Sur un cluster jetable, crée un Secret `avant` qui contient `tres-secret`, puis lis sa
clé directement dans etcd avec `etcdctl`, en contournant l'API server. La valeur
`tres-secret` apparaît en toutes lettres dans la sortie. Active ensuite le chiffrement et
crée un Secret `apres` identique : sa valeur dans etcd commence par
`k8s:enc:secretbox:v1:key1:`, suivie d'octets illisibles. Pendant ce temps,
`kubectl get secret` renvoie la même chose pour les deux.

```diagram
type: blocks
caption: Le chiffrement se fait dans l'API server, juste avant l'écriture. Il protège ce qui est stocké dans etcd, pas ce que l'API renvoie à un client autorisé.
nodes:
  - {id: client, label: kubectl, sub: "voit le Secret en clair", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "chiffre, déchiffre", at: [2, 1], style: accent}
  - {id: etcd, label: etcd, sub: "k8s:enc:secretbox:v1:…", at: [3, 1], style: store}
  - {id: cle, label: fournisseur de clé, sub: "fichier local ou plugin KMS v2", at: [2, 2]}
  - {id: kms, label: KMS externe, sub: "garde la clé maîtresse", at: [3, 2], style: ext}
edges:
  - client <-> api: HTTPS
  - api <-> etcd: données chiffrées
  - api -- cle: demande la clé
  - cle --> kms: KMS v2 seulement
```

Un Secret n'est pas chiffré par nature. Son champ `data` est encodé en base64, un codage
réversible par n'importe qui, prévu pour transporter des octets et non pour les cacher.
Dans etcd, l'objet est rangé sous la clé `/registry/secrets/<namespace>/<nom>`, et sans
réglage l'API server l'y écrit tel quel.

Le fichier EncryptionConfiguration contient une liste de ressources et, pour chacune, une
liste ordonnée de fournisseurs. L'ordre porte toute la logique. Le premier fournisseur
sert à chiffrer chaque écriture. Tous les fournisseurs servent à déchiffrer les lectures :
ceux qui reconnaissent la forme de la valeur stockée tentent leur chance dans l'ordre. Le
fournisseur `identity`, qui ne chiffre rien, se place donc en dernier pendant la migration, pour que
les Secrets encore en clair restent lisibles.

Cette logique explique le piège principal. Activer le chiffrement ne touche à aucune
donnée existante : seules les écritures suivantes sont chiffrées. Dans l'expérience, le
Secret `avant` reste en clair dans etcd après le redémarrage de l'API server. Il faut
réécrire chaque Secret, ce que fait un `kubectl replace` de tous les Secrets sur
eux-mêmes. La rotation d'une clé suit le même principe : tu ajoutes la nouvelle clé en
seconde position, tu la passes en tête, tu réécris tout, puis tu retires l'ancienne.

Le choix du fournisseur décide de ce que vaut la protection. Avec une clé locale, comme
`secretbox` ici, la clé est écrite dans le fichier de configuration, sur le disque de
chaque nœud du control plane. Tu es protégé contre le vol d'une sauvegarde d'etcd ou de
son disque, pas contre quelqu'un qui tient le nœud. La documentation juge d'ailleurs
`aescbc` déconseillé, et `aesgcm` acceptable seulement avec une rotation automatisée.
Elle classe `secretbox` comme fort, en notant que ses algorithmes récents peuvent ne pas
être admis là où l'on exige un haut niveau de revue.

KMS v2, stable depuis la version 1.29, sépare les clés. KMS signifie Key Management
Service, un service qui garde des clés et chiffre à la demande, comme celui d'un
fournisseur de cloud. L'API server chiffre les données avec une clé de données, et cette
clé est elle-même chiffrée par une clé maîtresse qui ne quitte jamais le KMS : c'est le
chiffrement par enveloppe. L'API server parle à un plugin installé sur le nœud du control
plane, par gRPC sur un socket Unix, et le plugin parle au service distant. La version 1
de cette interface est dépréciée depuis la 1.28 et désactivée par défaut depuis la 1.29.

## Vérifie-le toi-même

L'expérience modifie l'API server : fais-la sur le cluster jetable `kb-sec`, créé comme
dans [[sec-capabilities-host]]. Crée un Secret, puis lis-le dans etcd.

```bash
kubectl create namespace demo-sec-chiffre
kubectl -n demo-sec-chiffre create secret generic avant --from-literal=mot-de-passe=tres-secret
kubectl -n kube-system exec etcd-kb-sec-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key get /registry/secrets/demo-sec-chiffre/avant | hexdump -C
```

- `-n demo-sec-chiffre` : le namespace de travail.
- `--from-literal=mot-de-passe=tres-secret` : une entrée du Secret, donnée en clair.
- `-n kube-system exec etcd-kb-sec-control-plane --` : exécute la suite dans le Pod etcd.
- `--cacert`, `--cert`, `--key` : l'autorité et le certificat client qu'etcd exige.
- `get /registry/secrets/...` : lit la valeur brute stockée sous cette clé.
- `hexdump -C` : affiche les octets en hexadécimal avec leur équivalent texte à droite.

```console
00000000  2f 72 65 67 69 73 74 72  79 2f 73 65 63 72 65 74  |/registry/secret|
00000010  73 2f 64 65 6d 6f 2d 73  65 63 2d 63 68 69 66 66  |s/demo-sec-chiff|
00000020  72 65 2f 61 76 61 6e 74  0a 6b 38 73 00 0a 0c 0a  |re/avant.k8s....|
00000100  0a 0c 6d 6f 74 2d 64 65  2d 70 61 73 73 65 12 0b  |..mot-de-passe..|
00000110  74 72 65 73 2d 73 65 63  72 65 74 1a 06 4f 70 61  |tres-secret..Opa|
00000120  71 75 65 1a 00 22 00 0a                           |que.."..|
```

La sortie est raccourcie, il y manque les lignes du milieu. Le mot de passe se lit dans la
colonne de droite, sans aucun droit sur l'API. Écris maintenant la configuration de
chiffrement sur le nœud, avec une clé de 32 octets tirée au hasard.

```bash
CLE=$(head -c 32 /dev/urandom | base64)
docker exec -i kb-sec-control-plane sh -c 'mkdir -p /etc/kubernetes/enc && cat > /etc/kubernetes/enc/enc.yaml && chmod 600 /etc/kubernetes/enc/enc.yaml' <<EOF
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
    providers:
      - secretbox:
          keys:
            - name: key1
              secret: $CLE
      - identity: {}
EOF
```

- `head -c 32 /dev/urandom` : lit 32 octets aléatoires ; `base64` les encode pour le fichier.
- `docker exec -i kb-sec-control-plane` : exécute la commande dans le nœud ; `-i` lui
  transmet l'entrée standard, donc le texte du fichier.
- `sh -c '...'` : lance un shell dans le nœud pour enchaîner les commandes.
- `mkdir -p` : crée le dossier s'il manque.
- `chmod 600` : réserve la lecture du fichier à root, puisqu'il contient la clé.

Ajoute ensuite l'option et le montage du dossier au manifeste de l'API server. C'est un
Pod statique : le kubelet le relance dès que le fichier change.

```bash
docker exec kb-sec-control-plane sed -i -e '/^    - kube-apiserver$/a\    - --encryption-provider-config=/etc/kubernetes/enc/enc.yaml' -e '/^    volumeMounts:$/a\    - mountPath: /etc/kubernetes/enc\n      name: enc\n      readOnly: true' -e '/^  volumes:$/a\  - hostPath:\n      path: /etc/kubernetes/enc\n      type: DirectoryOrCreate\n    name: enc' /etc/kubernetes/manifests/kube-apiserver.yaml
```

- `sed -i` : modifie le fichier sur place.
- `-e '/motif/a\texte'` : ajoute le texte après la ligne qui correspond au motif. Les
  trois expressions ajoutent l'option, le point de montage et le volume `hostPath`.
- `--encryption-provider-config=...` : l'option de l'API server qui désigne le fichier de
  configuration du chiffrement.

Attends une trentaine de secondes que l'API server redémarre, puis vérifie qu'il répond
et qu'il a bien reçu l'option.

```bash
kubectl get --raw /readyz
docker exec kb-sec-control-plane pgrep -a kube-apiserver | grep -o 'encryption-provider-config=[^ ]*'
```

- `get --raw /readyz` : interroge directement le point de contrôle de l'API server.
- `pgrep -a kube-apiserver` : affiche la ligne de commande complète du processus.
- `grep -o '...'` : n'en garde que l'option cherchée.

```console
okencryption-provider-config=/etc/kubernetes/enc/enc.yaml
```

La réponse `ok` de `/readyz` ne se termine pas par un retour à la ligne, d'où les deux
résultats collés sur une ligne.

Prédis ce que contient etcd pour un Secret créé maintenant, puis pour le Secret `avant`.

```bash
kubectl -n demo-sec-chiffre create secret generic apres --from-literal=mot-de-passe=tres-secret
kubectl -n kube-system exec etcd-kb-sec-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key get /registry/secrets/demo-sec-chiffre/apres | hexdump -C | head -6
kubectl -n kube-system exec etcd-kb-sec-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key get /registry/secrets/demo-sec-chiffre/avant | hexdump -C | head -4
```

- `head -6`, `head -4` : ne gardent que les premières lignes de la sortie.

```console
secret/apres created
00000000  2f 72 65 67 69 73 74 72  79 2f 73 65 63 72 65 74  |/registry/secret|
00000010  73 2f 64 65 6d 6f 2d 73  65 63 2d 63 68 69 66 66  |s/demo-sec-chiff|
00000020  72 65 2f 61 70 72 65 73  0a 6b 38 73 3a 65 6e 63  |re/apres.k8s:enc|
00000030  3a 73 65 63 72 65 74 62  6f 78 3a 76 31 3a 6b 65  |:secretbox:v1:ke|
00000040  79 31 3a 7c 49 23 a5 17  cc ba 46 22 14 04 81 7a  |y1:|I#....F"...z|
00000050  92 86 d1 b5 7d 5d d0 db  c6 99 82 32 73 1e fe b2  |....}].....2s...|
00000000  2f 72 65 67 69 73 74 72  79 2f 73 65 63 72 65 74  |/registry/secret|
00000010  73 2f 64 65 6d 6f 2d 73  65 63 2d 63 68 69 66 66  |s/demo-sec-chiff|
00000020  72 65 2f 61 76 61 6e 74  0a 6b 38 73 00 0a 0c 0a  |re/avant.k8s....|
00000030  02 76 31 12 06 53 65 63  72 65 74 12 e5 01 0a bd  |.v1..Secret.....|
```

Le Secret `apres` porte le préfixe `k8s:enc:secretbox:v1:key1:`, qui nomme le fournisseur
et la clé. Le Secret `avant` n'a pas bougé : il commence toujours par `k8s` suivi d'un
octet nul, la forme en clair. Réécris tous les Secrets, puis relis-le.

```bash
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
kubectl -n kube-system exec etcd-kb-sec-control-plane -- etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key get /registry/secrets/demo-sec-chiffre/avant | hexdump -C | head -4
```

- `--all-namespaces -o json` : sort tous les Secrets du cluster en JSON.
- `replace -f -` : réécrit chaque objet lu sur l'entrée standard, à l'identique.

```console
secret/apres replaced
secret/avant replaced
secret/bootstrap-token-abcdef replaced
00000000  2f 72 65 67 69 73 74 72  79 2f 73 65 63 72 65 74  |/registry/secret|
00000010  73 2f 64 65 6d 6f 2d 73  65 63 2d 63 68 69 66 66  |s/demo-sec-chiff|
00000020  72 65 2f 61 76 61 6e 74  0a 6b 38 73 3a 65 6e 63  |re/avant.k8s:enc|
00000030  3a 73 65 63 72 65 74 62  6f 78 3a 76 31 3a 6b 65  |:secretbox:v1:ke|
```

Le Secret `avant` est maintenant chiffré lui aussi. Supprime le cluster quand tu as fini.

```bash
kind delete cluster --name kb-sec
```

- `--name kb-sec` : le nom du cluster jetable à supprimer.

## Idée reçue

« Avec le chiffrement au repos, mes Secrets sont protégés. » Ils le sont contre une seule
menace : la lecture d'etcd, de son disque ou de ses sauvegardes. Quiconque a le droit
`get` sur les Secrets par l'API les reçoit déchiffrés, et tout nœud qui monte un Secret
dans un Pod l'a en clair dans ses fichiers. Le chiffrement au repos complète RBAC et
l'isolation des nœuds, il ne les remplace pas.

## Relances probables

- **Comment savoir si un cluster chiffre déjà ses Secrets ?** Tu cherches l'option
  `--encryption-provider-config` de l'API server, puis tu regardes le premier fournisseur
  du fichier : si c'est `identity`, rien n'est chiffré. Cela ne dit pas si les anciens
  Secrets ont été réécrits, et seule une lecture dans etcd le prouve.
- **Que se passe-t-il si tu perds la clé ?** Les ressources chiffrées deviennent
  illisibles, et la documentation ne laisse qu'une issue : les supprimer directement dans
  etcd. La clé se sauvegarde donc, et à part : rangée avec les sauvegardes d'etcd, elle
  annulerait la protection.
- **Peut-on chiffrer autre chose que les Secrets ?** Oui, toute ressource de l'API, les
  ConfigMaps ou des ressources personnalisées, et même toutes avec le motif `*.*`.
- **Que reste-t-il à un attaquant qui tient un nœud worker ?** Les Secrets montés sur ce
  nœud, en clair, ce que détaille [[acc-noeud-compromis]].

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#determining-whether-encryption-at-rest-is-already-enabled — Encrypting Confidential Data at Rest : par défaut l'API server stocke les ressources en clair dans etcd ; l'option `--encryption-provider-config` et le cas du fournisseur `identity` en tête.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#providers — même page, tableau « Available providers » : `identity`, `aescbc` déconseillé, `aesgcm`, `secretbox`, KMS v1 déprécié depuis la v1.28, KMS v2 stable depuis la v1.29.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#key-storage — même page, section « Key storage » : une clé locale protège d'une compromission d'etcd mais pas de celle de l'hôte ; avec KMS il faut compromettre etcd et le service de clés.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#use-the-new-encryption-configuration-file — même page : le fichier `/etc/kubernetes/enc/enc.yaml`, l'option et le volume à ajouter au Pod statique de l'API server.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#ensure-all-secrets-are-encrypted — même page : les données existantes ne sont chiffrées qu'une fois réécrites, par `kubectl get secrets --all-namespaces -o json | kubectl replace -f -`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#rotating-a-decryption-key — même page, section « Rotate a decryption key » : l'ordre des étapes d'une rotation de clé.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kms-provider/ — Using a KMS provider for data encryption : le chiffrement par enveloppe, le plugin gRPC sur un socket Unix, et le statut des versions 1 et 2.
- #link https://kubernetes.io/docs/concepts/configuration/secret/ — Secrets : les valeurs du champ `data` sont encodées en base64, et les Secrets sont stockés sans chiffrement dans etcd par défaut.
