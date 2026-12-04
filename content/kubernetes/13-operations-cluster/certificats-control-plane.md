---
id: ops-certificats-control-plane
titre: "Les certificats du control plane expirent dans un an : comment le vois-tu, et comment les renouvelles-tu ?"
niveau: 3
tags: [certificats, kubeadm, pki]
verifie: cluster
---

## Ce que l'intervieweur cherche

Un cluster kubeadm qu'on ne met jamais à jour cesse de fonctionner le jour de son premier
anniversaire. Le jury veut savoir si tu connais cette échéance, l'outil qui la montre et
le geste qui la repousse. La réponse qui l'inquiète est « les certificats se renouvellent
tout seuls » sans distinguer le kubelet du control plane.

## Réponse en 30 secondes

kubeadm crée trois autorités de certification valables dix ans, et des certificats
valables un an pour l'API server, etcd, le front proxy et les kubeconfig des composants.
`kubeadm certs check-expiration` affiche l'échéance de chacun. Une mise à jour avec
`kubeadm upgrade` les renouvelle tous ; un cluster mis à jour au moins une fois par an ne
voit donc jamais l'échéance. Sinon, `kubeadm certs renew all` les signe à nouveau avec la
même autorité, sur chaque nœud du control plane, puis on redémarre les static Pods pour
que chaque composant charge son nouveau certificat. Le kubelet est à part : il renouvelle
seul son certificat client. Les autorités, elles, ne se renouvellent pas avec kubeadm.

## Comprendre

Sur un laboratoire jetable créé à 22 h 27, `kubeadm certs check-expiration` affiche onze
certificats qui expirent le 27 novembre 2027 à 22 h 27, et trois autorités qui expirent en
2036. Après `kubeadm certs renew apiserver`, le certificat de l'API server change de
numéro de série et son échéance avance de quelques minutes. Ces deux chiffres, un an et
dix ans, sont les valeurs par défaut de la configuration kubeadm.

```diagram
type: blocks
caption: Trois autorités valables dix ans signent des certificats valables un an ; le certificat du kubelet suit un autre chemin.
nodes:
  - {id: ca, label: ca, sub: "10 ans", at: [1, 1], style: store}
  - {id: etcdca, label: etcd-ca, sub: "10 ans", at: [1, 2], style: store}
  - {id: fpca, label: front-proxy-ca, sub: "10 ans", at: [1, 3], style: store}
  - {id: leaf1, label: "apiserver, *.conf", sub: "1 an, kubeadm certs renew", at: [2, 1], style: accent}
  - {id: leaf2, label: "etcd-server, etcd-peer", sub: "1 an, kubeadm certs renew", at: [2, 2]}
  - {id: leaf3, label: front-proxy-client, sub: "1 an, kubeadm certs renew", at: [2, 3]}
  - {id: kubelet, label: kubelet, sub: "renouvelé par lui-même", at: [3, 1], style: muted}
edges:
  - ca -> leaf1: signe
  - etcdca -> leaf2: signe
  - fpca -> leaf3: signe
  - leaf1 -- kubelet: même CA, autre chemin
```

La liste couvre les certificats rangés dans `/etc/kubernetes/pki` et ceux qui sont
intégrés aux kubeconfig `admin.conf`, `controller-manager.conf`, `scheduler.conf` et
`super-admin.conf`. Elle ne contient pas `kubelet.conf`. Le kubelet obtient son
certificat client par une demande de signature à l'API, et le renouvelle seul quand
l'échéance approche. kubeadm ne s'en occupe pas.

Le renouvellement automatique de kubeadm se fait pendant une mise à jour : `kubeadm
upgrade apply` et `kubeadm upgrade node` renouvellent tous les certificats du nœud, sauf si tu
passes `--certificate-renewal=false`. C'est pour cela qu'un cluster mis à jour chaque
trimestre ne rencontre jamais l'échéance, et qu'un cluster oublié la rencontre.

Le renouvellement manuel se fait avec `kubeadm certs renew`, suivi du nom d'un certificat
ou de `all`. La commande reprend les noms et les adresses du certificat existant, et le
signe avec la clé de l'autorité présente sur le disque. Elle agit seulement sur le nœud
où elle tourne : avec trois nœuds de control plane, tu la lances trois fois.

Écrire un nouveau fichier ne suffit pas toujours. Un composant qui a chargé son
certificat au démarrage continue de présenter l'ancien. La documentation demande donc de
redémarrer les static Pods du control plane après un renouvellement, en sortant leur
manifeste de `/etc/kubernetes/manifests` puis en l'y remettant. L'API server fait
exception pour son certificat serveur : son code charge le fichier de `--tls-cert-file`
par un composant qui surveille le fichier et le relit quand il change. Le laboratoire le
confirme, puisque l'API server sert le nouveau numéro de série sans redémarrer. Le
controller manager et le scheduler, eux, lisent leur kubeconfig au démarrage.

Enfin, les autorités valent dix ans et kubeadm ne sait pas les remplacer. Leur rotation
est une procédure manuelle, longue, qui fait cohabiter l'ancienne et la nouvelle autorité
le temps de redistribuer la confiance à tous les clients.

## Vérifie-le toi-même

Le renouvellement modifie des fichiers du control plane. Joue-le sur un laboratoire que tu
peux casser et recréer avec `sh lab/down.sh && sh lab/up.sh`. Commence par l'échéance.

```bash
docker exec kubebank-control-plane kubeadm certs check-expiration
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control plane.
- `certs check-expiration` : affiche l'échéance de chaque certificat géré par kubeadm.

```console
CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                 Nov 27, 2027 22:27 UTC   364d            ca                      no      
apiserver                  Nov 27, 2027 22:27 UTC   364d            ca                      no      
apiserver-etcd-client      Nov 27, 2027 22:27 UTC   364d            etcd-ca                 no      
apiserver-kubelet-client   Nov 27, 2027 22:27 UTC   364d            ca                      no      
controller-manager.conf    Nov 27, 2027 22:27 UTC   364d            ca                      no      
etcd-healthcheck-client    Nov 27, 2027 22:27 UTC   364d            etcd-ca                 no      
etcd-peer                  Nov 27, 2027 22:27 UTC   364d            etcd-ca                 no      
etcd-server                Nov 27, 2027 22:27 UTC   364d            etcd-ca                 no      
front-proxy-client         Nov 27, 2027 22:27 UTC   364d            front-proxy-ca          no      
scheduler.conf             Nov 27, 2027 22:27 UTC   364d            ca                      no      
super-admin.conf           Nov 27, 2027 22:27 UTC   364d            ca                      no      

CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Nov 24, 2036 22:27 UTC   9y              no      
etcd-ca                 Nov 24, 2036 22:27 UTC   9y              no      
front-proxy-ca          Nov 24, 2036 22:27 UTC   9y              no      
```

La sortie est raccourcie des deux lignes d'en-tête. Note le numéro de série du
certificat de l'API server, puis renouvelle-le.

```bash
docker exec kubebank-control-plane openssl x509 -in /etc/kubernetes/pki/apiserver.crt -noout -serial -startdate -enddate
docker exec kubebank-control-plane kubeadm certs renew apiserver
```

- `openssl x509` : lit un certificat X.509.
- `-in` : le fichier à lire.
- `-noout` : n'affiche pas le certificat encodé.
- `-serial`, `-startdate`, `-enddate` : le numéro de série et les deux bornes de validité.
- `certs renew apiserver` : signe à nouveau le seul certificat serveur de l'API.

```console
serial=0921BEE6C0A114AD
notBefore=Nov 27 22:22:01 2026 GMT
notAfter=Nov 27 22:27:01 2027 GMT
certificate for serving the Kubernetes API renewed
```

Prédis maintenant deux numéros de série : celui du fichier, et celui que l'API server
présente sur le port 6443.

```bash
docker exec kubebank-control-plane openssl x509 -in /etc/kubernetes/pki/apiserver.crt -noout -serial -startdate -enddate
docker exec kubebank-control-plane sh -c 'openssl s_client -connect 127.0.0.1:6443 </dev/null 2>/dev/null | openssl x509 -noout -serial'
```

- `sh -c '…'` : lance la suite de commandes dans un shell du nœud, pour que le tube y reste.
- `openssl s_client` : ouvre une connexion TLS et affiche le certificat du serveur.
- `-connect 127.0.0.1:6443` : l'adresse de l'API server, depuis le nœud.
- `</dev/null` : ferme la connexion aussitôt la poignée de main terminée.
- `2>/dev/null` : masque les messages de diagnostic.

```console
serial=6FD4485F5FD58E68
notBefore=Nov 27 22:28:06 2026 GMT
notAfter=Nov 27 22:33:06 2027 GMT
serial=6FD4485F5FD58E68
```

Le fichier a un nouveau numéro de série et une échéance repoussée à 22 h 33. Son début de
validité est daté cinq minutes avant l'instant du renouvellement. L'API server présente
déjà le nouveau certificat sans avoir redémarré, parce qu'il surveille ce fichier. N'en
fais pas une règle : la documentation rappelle que tous les composants ne rechargent pas
leurs certificats, et demande de redémarrer les static Pods.

## Idée reçue

« Les certificats Kubernetes se renouvellent tout seuls. » Seul le certificat client du
kubelet se renouvelle seul. Ceux du control plane ne bougent que lors d'un `kubeadm
upgrade` ou d'un `kubeadm certs renew`. Un cluster laissé un an sans mise à jour voit
ses composants refuser de se parler, et `kubectl` échoue avec une erreur de certificat
expiré.

## Relances probables

- **Les certificats ont déjà expiré et `kubectl` ne répond plus : que fais-tu ?**
  `kubeadm certs renew all` fonctionne sans l'API : il signe avec la clé de l'autorité
  posée sur le disque, et quand il ne peut pas lire la configuration du cluster il
  l'annonce et prend la configuration par défaut. Tu redémarres ensuite les static Pods
  et tu recopies le nouvel `admin.conf` à la place de ton kubeconfig.
- **Pourquoi ne pas mettre des certificats de dix ans ?** Parce qu'un certificat volé reste
  utilisable jusqu'à son échéance, et que Kubernetes ne consulte aucune liste de
  révocation. La durée courte limite la fenêtre d'abus ; la configuration kubeadm permet
  de la changer avec `certificateValidityPeriod`.
- **Comment surveiller l'échéance sans y penser ?** En lançant `kubeadm certs
  check-expiration` dans une tâche planifiée, ou en alertant sur l'échéance mesurée par ton
  outil de supervision. La chaîne de confiance qui relie ces certificats est détaillée dans
  [[acc-pki-certificats]].
- **Et le certificat du kubelet ?** Il suit le TLS bootstrap puis la rotation automatique,
  décrits dans [[ops-kubelet-config-bootstrap]].

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#check-certificate-expiration — Certificate Management with kubeadm, section « Certificate expiry and management » : `check-expiration`, les fichiers couverts, l'absence de `kubelet.conf`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#automatic-certificate-renewal — même page, section « Automatic certificate renewal » : renouvellement pendant `kubeadm upgrade`, désactivable par `--certificate-renewal=false`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#manual-certificate-renewal — même page, section « Manual certificate renewal » : `kubeadm certs renew`, à lancer sur chaque nœud du control plane, puis le redémarrage des static Pods.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#choosing-cert-validity-period — même page, section « Choosing certificate validity period » : un an pour les certificats et dix ans pour les autorités par défaut.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#certificate-authority-rotation — même page, section « Certificate authority (CA) rotation » : kubeadm ne prend pas en charge la rotation des autorités.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#x509-client-certificates-k8s — Authenticating, section « Kubernetes-compatible client certificates » : Kubernetes ne prend pas en charge la révocation, un certificat émis reste valide jusqu'à son échéance.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/staging/src/k8s.io/apiserver/pkg/server/options/serving.go — Code source de l'API server v1.37.0, `serving.go` : le certificat de `--tls-cert-file` est chargé par `NewDynamicServingContentFromFiles`.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/staging/src/k8s.io/apiserver/pkg/server/dynamiccertificates/dynamic_serving_content.go — Code source v1.37.0, `dynamic_serving_content.go` : ce composant surveille le certificat et la clé et les recharge quand les fichiers changent.
- #link https://kubernetes.io/docs/tasks/tls/manual-rotation-of-ca-certificates/ — Manual Rotation of CA Certificates : la procédure de remplacement d'une autorité.
