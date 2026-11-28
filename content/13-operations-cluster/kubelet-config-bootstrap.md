---
id: ops-kubelet-config-bootstrap
titre: "D'où le kubelet tire-t-il sa configuration et son identité, et qu'est-ce que le TLS bootstrap ?"
niveau: 3
tags: [kubelet, certificats, tls-bootstrap, configuration]
verifie: cluster
---

## Ce que l'intervieweur cherche

Sur un cluster kubeadm, le kubelet est le seul composant de Kubernetes qui ne tourne pas
dans un Pod. Le jury
vérifie que tu sais où il se configure, comment il prouve son identité à l'API server et
qui renouvelle son certificat. La réponse qui l'inquiète est « on modifie le kubelet avec
`kubectl edit` » ou « kubeadm renouvelle ses certificats ».

## Réponse en 30 secondes

Le kubelet est un service systemd. Il lit sa configuration dans un fichier,
`/var/lib/kubelet/config.yaml`, complété par quelques options de ligne de commande
propres au nœud, qui l'emportent sur le fichier. Un changement ne prend effet qu'après un
redémarrage du service. Son identité est un certificat client dont le nom est
`system:node:` suivi du nom du nœud, dans le groupe `system:nodes`. Il ne reçoit pas ce
certificat d'un administrateur : au premier démarrage, il s'authentifie avec un bootstrap
token, envoie une demande de signature, et le controller manager la signe. C'est le TLS
bootstrap. Le kubelet renouvelle ensuite ce certificat seul, avant l'expiration. Son
certificat serveur, lui, est auto-signé par défaut.

## Comprendre

Sur le nœud `kubebank-worker`, le processus `kubelet` tourne avec sept options. Trois
désignent des fichiers : `--config`, `--kubeconfig` et `--bootstrap-kubeconfig`. Les
autres, comme `--node-ip=172.20.0.3`, ne valent que pour ce nœud. Cette ligne de commande
résume les deux sujets de la question : d'où vient la configuration, et d'où vient
l'identité.

```diagram
type: blocks
caption: La configuration descend d'un ConfigMap vers un fichier local, l'identité remonte du kubelet vers l'API par une demande de certificat.
nodes:
  - {id: cm, label: ConfigMap kubelet-config, sub: "commun à tous les nœuds", at: [1, 1], style: ext}
  - {id: cfg, label: config.yaml, sub: "/var/lib/kubelet", at: [2, 1]}
  - {id: flags, label: kubeadm-flags.env, sub: "options du nœud", at: [2, 2]}
  - {id: pem, label: kubelet-client-current.pem, sub: "certificat client", at: [2, 3], style: store}
  - {id: kubelet, label: kubelet, sub: "service systemd", at: [3, 2], style: accent}
  - {id: api, label: kube-apiserver, at: [4, 2]}
groups:
  - {label: "nœud kubebank-worker", from: [2, 1], to: [3, 3]}
edges:
  - cm --> cfg: copié par kubeadm
  - cfg -> kubelet: --config
  - flags -> kubelet: priment
  - pem -> kubelet: identité
  - kubelet => api: CSR
```

La configuration est un objet `KubeletConfiguration` écrit en YAML. kubeadm le range dans
le ConfigMap `kubelet-config`, identique pour tous les nœuds, et en écrit une copie sur
chaque machine. Les options propres au nœud vont dans `kubeadm-flags.env`, que systemd
passe en ligne de commande. Une option de ligne de commande l'emporte sur le fichier. Le
kubelet ne relit rien en cours de route : un changement exige `systemctl restart kubelet`.
Le fichier ne dit pas tout, parce qu'une valeur à zéro y signifie « valeur par défaut ».
Le laboratoire contient `fileCheckFrequency: 0s`, et le kubelet applique en réalité vingt
secondes. La configuration effective se lit sur le point d'accès `configz` du kubelet.

Pour l'identité, le fichier `kubelet.conf` ne contient pas de certificat. Il pointe vers
`/var/lib/kubelet/pki/kubelet-client-current.pem`, un lien symbolique vers le certificat
en cours. Ce certificat porte le sujet `O=system:nodes, CN=system:node:kubebank-worker`.
L'API server s'appuie sur ce nom : son mode d'autorisation Node ne laisse un kubelet lire
que les Secrets et ConfigMaps des Pods placés sur son propre nœud.

Le **TLS bootstrap** est la façon dont le kubelet obtient ce certificat sans qu'un humain
copie une clé. Au premier démarrage, `kubelet.conf` n'existe pas. Le kubelet lit alors
`bootstrap-kubelet.conf`, qui contient un bootstrap token, génère une clé privée locale et
envoie à l'API une demande de signature de certificat, ou CSR. Le controller manager
l'approuve et la signe, parce que kubeadm a lié le groupe des tokens au rôle qui
l'autorise. La clé privée n'a jamais quitté le nœud.

Le même mécanisme sert au renouvellement. Avec `rotateCertificates: true`, le kubelet
envoie un nouveau CSR quand il reste entre 30 % et 10 % de la durée de vie du certificat.
Il s'authentifie cette fois avec son certificat encore valide, et un second lien RBAC
autorise l'approbation automatique. Un nouveau fichier daté apparaît dans le dossier `pki`
et le lien symbolique bascule.

Le kubelet est aussi un serveur HTTPS, sur le port 10250, que l'API server appelle pour
`kubectl logs` et `kubectl exec`. Son certificat serveur, `kubelet.crt`, est auto-signé
par défaut avec kubeadm. Un client ne peut donc pas vérifier à qui il parle. L'option
`serverTLSBootstrap: true` fait demander ce certificat à l'autorité du cluster, mais ces
demandes ne sont pas approuvées automatiquement : il faut un approbateur ou une validation
manuelle.

## Vérifie-le toi-même

Toutes les commandes sont en lecture seule. Commence par la ligne de commande du kubelet.

```bash
docker exec kubebank-worker ps -o args= -C kubelet
```

- `docker exec kubebank-worker` : exécute la commande dans le conteneur qui tient lieu de
  nœud worker.
- `-o args=` : n'affiche que la ligne de commande complète, sans ligne d'en-tête.
- `-C kubelet` : sélectionne les processus dont le nom est `kubelet`.

```console
/usr/bin/kubelet --bootstrap-kubeconfig=/etc/kubernetes/bootstrap-kubelet.conf --kubeconfig=/etc/kubernetes/kubelet.conf --config=/var/lib/kubelet/config.yaml --node-ip=172.20.0.3 --provider-id=kind://docker/kubebank/kubebank-worker --node-labels=topology.kubernetes.io/zone=zone-a --runtime-cgroups=/system.slice/containerd.service
```

Compare ensuite la configuration effective à celle du fichier. Le fichier contient
`fileCheckFrequency: 0s` : prédis la valeur que le kubelet applique.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | jq '.kubeletconfig | {staticPodPath, fileCheckFrequency, maxPods, rotateCertificates, serverTLSBootstrap}'
```

- `--raw` : envoie une requête GET sur ce chemin de l'API et affiche la réponse brute.
  Le chemin demande à l'API server de relayer la requête vers le kubelet du nœud.
- `jq '.kubeletconfig | {…}'` : ne garde que cinq champs de la réponse JSON.

```console
{
  "staticPodPath": "/etc/kubernetes/manifests",
  "fileCheckFrequency": "20s",
  "maxPods": 110,
  "rotateCertificates": true,
  "serverTLSBootstrap": null
}
```

Le zéro du fichier est devenu vingt secondes, et `serverTLSBootstrap` n'est pas activé.
Regarde maintenant l'identité du kubelet.

```bash
docker exec kubebank-worker ls -l /var/lib/kubelet/pki
docker exec kubebank-worker openssl x509 -in /var/lib/kubelet/pki/kubelet-client-current.pem -noout -subject -issuer -enddate
```

- `ls -l` : liste détaillée, qui montre la cible du lien symbolique.
- `openssl x509` : lit un certificat X.509.
- `-in` : le fichier à lire.
- `-noout` : n'affiche pas le certificat encodé.
- `-subject`, `-issuer`, `-enddate` : affichent le sujet, l'émetteur et la date
  d'expiration.

```console
total 12
-rw------- 1 root root 1122 Nov 27 20:30 kubelet-client-2026-11-27-20-30-27.pem
lrwxrwxrwx 1 root root   59 Nov 27 20:30 kubelet-client-current.pem -> /var/lib/kubelet/pki/kubelet-client-2026-11-27-20-30-27.pem
-rw-r--r-- 1 root root 2315 Nov 27 20:30 kubelet.crt
-rw------- 1 root root 1675 Nov 27 20:30 kubelet.key
subject=O=system:nodes, CN=system:node:kubebank-worker
issuer=CN=kubernetes
notAfter=Nov 27 20:25:27 2027 GMT
```

Le certificat client est signé par l'autorité du cluster, `CN=kubernetes`, pour un an.
Compare avec le certificat serveur.

```bash
docker exec kubebank-worker openssl x509 -in /var/lib/kubelet/pki/kubelet.crt -noout -subject -issuer
```

```console
subject=CN=kubebank-worker@1795811427
issuer=CN=kubebank-worker-ca@1795811427
```

L'émetteur est une autorité que le kubelet a fabriquée pour lui-même : aucun autre
composant ne la connaît. Termine par les deux liens RBAC qui rendent l'approbation
automatique.

```bash
kubectl get clusterrolebinding kubeadm:node-autoapprove-bootstrap kubeadm:node-autoapprove-certificate-rotation -o wide
```

- `-o wide` : ajoute les colonnes qui montrent à quels utilisateurs et groupes le rôle
  est accordé.

```console
NAME                                            ROLE                                                                               AGE   USERS   GROUPS                                            SERVICEACCOUNTS
kubeadm:node-autoapprove-bootstrap              ClusterRole/system:certificates.k8s.io:certificatesigningrequests:nodeclient       93m           system:bootstrappers:kubeadm:default-node-token
kubeadm:node-autoapprove-certificate-rotation   ClusterRole/system:certificates.k8s.io:certificatesigningrequests:selfnodeclient   93m           system:nodes
```

Le premier lien couvre la première demande, faite avec un token. Le second couvre les
renouvellements, faits par un nœud déjà membre du groupe `system:nodes`.

## Idée reçue

« `kubeadm certs renew all` renouvelle aussi le certificat du kubelet. » Non. La commande
ne traite que les certificats du control plane, et `kubelet.conf` n'apparaît pas dans la
sortie de `kubeadm certs check-expiration`. Le kubelet se renouvelle seul, à condition de
tourner et de joindre l'API. Un nœud éteint plus longtemps que la validité restante de son
certificat revient avec une identité expirée, et personne ne l'aura renouvelée pour lui.

## Relances probables

- **Un nœud revient après un long arrêt et l'API refuse son certificat : que fais-tu ?**
  Tu supprimes `kubelet.conf` et les fichiers `kubelet-client*` du nœud, puis tu génères
  un nouveau kubeconfig depuis un nœud du control plane avec `kubeadm kubeconfig user
  --org system:nodes --client-name system:node:<nom>`. Tu le copies sur le nœud et tu
  redémarres le kubelet, qui recrée `kubelet-client-current.pem`. Tu fais enfin pointer
  `kubelet.conf` vers ce lien au lieu du certificat intégré, et tu redémarres une seconde
  fois pour que la rotation reprenne.
- **Comment changer un paramètre du kubelet sur tous les nœuds ?** Tu modifies le
  ConfigMap `kubelet-config`, puis sur chaque nœud tu lances `kubeadm upgrade node phase
  kubelet-config` et tu redémarres le kubelet. Une modification faite seulement dans
  `config.yaml` est écrasée à la mise à jour suivante.
- **Pourquoi le sujet du certificat compte-t-il autant ?** Parce que l'autorisation Node
  et le plugin d'admission `NodeRestriction` s'appuient sur le nom `system:node:<nom>`
  pour limiter chaque kubelet à son nœud. La chaîne de confiance complète est dans
  [[acc-pki-certificats]].
- **Où le bootstrap token est-il créé ?** Par `kubeadm init`, dont les phases sont
  déroulées dans [[ops-kubeadm-init-join]].

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/kubelet-config-file/ — Set Kubelet Parameters Via A Configuration File : le fichier `KubeletConfiguration`, l'ordre de fusion où la ligne de commande l'emporte, et la lecture de la configuration effective par `configz`.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/kubelet-integration/ — Configuring each kubelet in your cluster using kubeadm : le ConfigMap `kubelet-config`, sa copie dans `/var/lib/kubelet/config.yaml` et le fichier `kubeadm-flags.env`.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : les champs et leurs valeurs par défaut, dont `fileCheckFrequency` à 20 secondes.
- #link https://kubernetes.io/docs/reference/access-authn-authz/kubelet-tls-bootstrapping/ — TLS bootstrapping : les étapes du bootstrap, les rôles `nodeclient` et `selfnodeclient`, le certificat serveur et le refus d'approuver automatiquement ses demandes.
- #link https://kubernetes.io/docs/tasks/tls/certificate-rotation/ — Configure Certificate Rotation for the Kubelet : le kubelet redemande un certificat quand il reste entre 30 % et 10 % de sa durée de vie.
- #link https://kubernetes.io/docs/reference/access-authn-authz/node/ — Using Node Authorization : ce qu'un kubelet identifié `system:node:<nom>` a le droit de lire et d'écrire.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#kubelet-serving-certs — Certificate Management with kubeadm, section « Enabling signed kubelet serving certificates » : le certificat serveur du kubelet est auto-signé par défaut, et `serverTLSBootstrap` change cela.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/troubleshooting-kubeadm/#kubelet-client-cert — Troubleshooting kubeadm, section « Kubelet client certificate rotation fails » : la procédure de réparation d'un certificat client expiré.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-reconfigure/ — Reconfiguring a kubeadm cluster : modifier `kubelet-config`, relancer `kubeadm upgrade node phase kubelet-config`, redémarrer le kubelet.
