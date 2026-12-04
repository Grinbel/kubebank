---
id: acc-pki-certificats
titre: "Quels certificats font tourner un cluster, et qui les renouvelle ?"
niveau: 3
tags: [pki, certificats, kubeadm, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a déjà vu un cluster tomber un matin, un an jour pour jour
après son installation. Il attend que tu saches quelles autorités existent, lesquels des
certificats se renouvellent seuls, et lesquels ne se renouvellent pas. La réponse qui
l'inquiète est « tout est automatique ».

## Réponse en 30 secondes

Les composants du cluster se parlent en TLS et s'authentifient par certificat, donc
chacun a le sien. Sur un cluster kubeadm, trois autorités de certification les signent : la CA du cluster
pour l'API server et tous ses clients, une CA pour etcd, et une CA pour le front proxy de
la couche d'agrégation. S'y ajoute une paire de clés sans certificat, `sa.key` et
`sa.pub`, qui signe les jetons de ServiceAccount. Les CA durent dix ans, les autres
certificats un an. Le kubelet renouvelle seul son certificat client, par l'API
CertificateSigningRequest. Les certificats du control plane ne sont renouvelés que lors
d'une montée de version par kubeadm, ou à la main avec `kubeadm certs renew`. Un cluster
jamais mis à jour expire donc au bout d'un an.

## Comprendre

Sur le nœud `kubebank-control-plane`, le dossier `/etc/kubernetes/pki` contient vingt-deux
fichiers. La commande `kubeadm certs check-expiration` en résume l'état : onze
certificats qui expirent dans 364 jours, et trois autorités qui expirent dans neuf ans.
Sur un worker, le dossier `/var/lib/kubelet/pki` contient autre chose : le certificat
client du kubelet, sous un nom daté, et un lien symbolique qui pointe vers lui.

```diagram
type: blocks
caption: Trois autorités indépendantes. Un certificat signé par la CA d'etcd ne vaut rien auprès de l'API server, et inversement.
nodes:
  - {id: ca, label: ca, sub: "CA du cluster, 10 ans", at: [2, 1], style: accent}
  - {id: etcdca, label: etcd-ca, sub: "CA d'etcd", at: [3, 1]}
  - {id: fpca, label: front-proxy-ca, sub: "CA de l'agrégation", at: [4, 1]}
  - {id: api, label: apiserver, sub: "certificat serveur", at: [1, 2]}
  - {id: clients, label: clients de l'API, sub: "admin, kubelets, scheduler", at: [2, 2]}
  - {id: etcd, label: etcd, sub: "server, peer, clients", at: [3, 2], style: store}
  - {id: fp, label: front-proxy-client, sub: "API d'extension", at: [4, 2]}
edges:
  - ca -> api: signe
  - ca -> clients: signe
  - etcdca -> etcd: signe
  - fpca -> fp: signe
```

Une PKI (Public Key Infrastructure) est l'ensemble des autorités et des certificats
qu'elles signent. La CA du cluster, dont le sujet est `CN=kubernetes`, joue deux rôles.
Elle signe le certificat serveur de l'API server, celui que ton `kubectl` vérifie. Elle
signe aussi les certificats clients : celui de l'administrateur, du scheduler, du
controller manager, et de chaque kubelet. L'API server fait confiance à tout certificat
client qu'elle a signé. La clé privée `ca.key` est donc le secret le plus sensible du
cluster : qui la détient se fabrique un certificat du groupe `system:masters`.

Les deux autres CA cloisonnent. etcd a sa propre autorité pour que seul l'API server,
muni du certificat `apiserver-etcd-client`, puisse lui parler : un certificat client
ordinaire du cluster n'ouvre pas la base. La CA du front proxy sert à la couche
d'agrégation, quand l'API server relaie une requête vers une API d'extension. Les fichiers
`sa.key` et `sa.pub` ne sont pas des certificats : c'est la paire de clés qui signe et
vérifie les jetons de ServiceAccount.

Le renouvellement suit deux régimes. Le kubelet se débrouille seul. À son premier
démarrage, il s'authentifie avec un jeton d'amorçage, le bootstrap token, et dépose une
CertificateSigningRequest pour le signataire `kubernetes.io/kube-apiserver-client-kubelet`.
Le controller manager l'approuve et la signe automatiquement. Avec `rotateCertificates:
true`, le kubelet refait une demande quand il reste entre 30 % et 10 % de la durée de
validité, et bascule sur le nouveau certificat sans redémarrer.

Les certificats du control plane ne suivent pas ce régime. kubeadm les renouvelle tous
lors d'une montée de version du control plane, ce qui suffit si tu mets à jour au moins
une fois par an. Sinon il faut lancer `kubeadm certs renew all` sur chaque nœud du control
plane, puis redémarrer les Pods statiques, qui ne relisent pas tous leurs certificats à
chaud. Les CA ne sont jamais renouvelées par kubeadm : leur rotation est une procédure
manuelle. Ton fichier `admin.conf` contient lui aussi un certificat d'un an, d'où le
`kubectl` qui cesse de fonctionner le jour anniversaire du cluster.

Un dernier certificat échappe aux deux régimes. Le certificat serveur du kubelet, celui
qu'il présente quand l'API server l'appelle pour `kubectl logs` ou `exec`, est auto-signé
par défaut avec kubeadm. Pour qu'il soit signé par la CA du cluster, il faut activer
`serverTLSBootstrap: true`, et approuver ces demandes soi-même : le controller manager ne
les approuve pas.

## Vérifie-le toi-même

Toutes les commandes sont des lectures. Liste d'abord la PKI du control plane.

```bash
docker exec kubebank-control-plane ls /etc/kubernetes/pki /etc/kubernetes/pki/etcd
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control
  plane, qui est un conteneur Docker avec kind.

```console
/etc/kubernetes/pki:
apiserver-etcd-client.crt
apiserver-etcd-client.key
apiserver-kubelet-client.crt
apiserver-kubelet-client.key
apiserver.crt
apiserver.key
ca.crt
ca.key
etcd
front-proxy-ca.crt
front-proxy-ca.key
front-proxy-client.crt
front-proxy-client.key
sa.key
sa.pub

/etc/kubernetes/pki/etcd:
ca.crt
ca.key
healthcheck-client.crt
healthcheck-client.key
peer.crt
peer.key
server.crt
server.key
```

Lis le sujet et les dates de la CA, puis le certificat serveur de l'API server avec ses
noms alternatifs. Prédis l'écart entre les deux durées de validité.

```bash
docker exec kubebank-control-plane openssl x509 -in /etc/kubernetes/pki/ca.crt -noout -subject -dates
docker exec kubebank-control-plane openssl x509 -in /etc/kubernetes/pki/apiserver.crt -noout -subject -issuer -dates -ext subjectAltName,extendedKeyUsage
```

- `-in` : le certificat à lire.
- `-noout` : n'affiche pas le certificat encodé.
- `-subject`, `-issuer`, `-dates` : affichent le sujet, l'émetteur et la période de validité.
- `-ext subjectAltName,extendedKeyUsage` : affiche ces deux extensions, les noms pour
  lesquels le certificat vaut et l'usage auquel il est limité.

```console
subject=CN=kubernetes
notBefore=Nov 28 00:01:39 2026 GMT
notAfter=Nov 25 00:06:39 2036 GMT
subject=CN=kube-apiserver
issuer=CN=kubernetes
notBefore=Nov 28 00:01:39 2026 GMT
notAfter=Nov 28 00:06:39 2027 GMT
X509v3 Extended Key Usage: 
    TLS Web Server Authentication
X509v3 Subject Alternative Name: 
    DNS:kubebank-control-plane, DNS:kubernetes, DNS:kubernetes.default, DNS:kubernetes.default.svc, DNS:kubernetes.default.svc.cluster.local, DNS:localhost, IP Address:10.96.0.1, IP Address:172.20.0.2, IP Address:127.0.0.1
```

Dix ans pour la CA, un an pour le certificat. Les noms alternatifs listent toutes les
adresses par lesquelles l'API server est joint : le nom `kubernetes.default.svc` que les
Pods utilisent, l'adresse du Service `10.96.0.1`, l'adresse du nœud. Demande maintenant
le résumé à kubeadm.

```bash
docker exec kubebank-control-plane kubeadm certs check-expiration
```

```console
CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                 Nov 28, 2027 00:06 UTC   364d            ca                      no      
apiserver                  Nov 28, 2027 00:06 UTC   364d            ca                      no      
apiserver-etcd-client      Nov 28, 2027 00:06 UTC   364d            etcd-ca                 no      
apiserver-kubelet-client   Nov 28, 2027 00:06 UTC   364d            ca                      no      
controller-manager.conf    Nov 28, 2027 00:06 UTC   364d            ca                      no      
etcd-healthcheck-client    Nov 28, 2027 00:06 UTC   364d            etcd-ca                 no      
etcd-peer                  Nov 28, 2027 00:06 UTC   364d            etcd-ca                 no      
etcd-server                Nov 28, 2027 00:06 UTC   364d            etcd-ca                 no      
front-proxy-client         Nov 28, 2027 00:06 UTC   364d            front-proxy-ca          no      
scheduler.conf             Nov 28, 2027 00:06 UTC   364d            ca                      no      
super-admin.conf           Nov 28, 2027 00:06 UTC   364d            ca                      no      

CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Nov 25, 2036 00:06 UTC   9y              no      
etcd-ca                 Nov 25, 2036 00:06 UTC   9y              no      
front-proxy-ca          Nov 25, 2036 00:06 UTC   9y              no      
```

La colonne `CERTIFICATE AUTHORITY` montre les trois chaînes. Les lignes en `.conf` sont
des certificats clients rangés dans des fichiers kubeconfig. Le kubelet n'apparaît pas :
kubeadm ne gère pas son certificat. Va le lire sur un worker.

```bash
docker exec kubebank-worker ls -l /var/lib/kubelet/pki
docker exec kubebank-worker openssl x509 -in /var/lib/kubelet/pki/kubelet-client-current.pem -noout -subject -issuer -dates
```

- `ls -l` : affiche les détails de chaque fichier, dont la cible des liens symboliques.

```console
total 12
-rw------- 1 root root 1122 Nov 27 20:30 kubelet-client-2026-11-27-20-30-27.pem
lrwxrwxrwx 1 root root   59 Nov 27 20:30 kubelet-client-current.pem -> /var/lib/kubelet/pki/kubelet-client-2026-11-27-20-30-27.pem
-rw-r--r-- 1 root root 2315 Nov 27 20:30 kubelet.crt
-rw------- 1 root root 1675 Nov 27 20:30 kubelet.key
subject=O=system:nodes, CN=system:node:kubebank-worker
issuer=CN=kubernetes
notBefore=Nov 27 20:25:27 2026 GMT
notAfter=Nov 27 20:25:27 2027 GMT
```

Le sujet donne l'identité du nœud : le nom `system:node:kubebank-worker` et le groupe
`system:nodes`. À chaque rotation, le kubelet écrit un nouveau fichier daté et déplace le
lien `kubelet-client-current.pem`. Regarde le certificat serveur du kubelet, puis le
réglage de rotation.

```bash
docker exec kubebank-worker openssl x509 -in /var/lib/kubelet/pki/kubelet.crt -noout -subject -issuer -dates
docker exec kubebank-worker grep -n -i "rotate\|serverTLS\|clientCAFile" /var/lib/kubelet/config.yaml
```

- `grep -n` : affiche le numéro de chaque ligne trouvée.
- `-i` : ignore la casse dans le motif.

```console
subject=CN=kubebank-worker@1795811427
issuer=CN=kubebank-worker-ca@1795811427
notBefore=Nov 27 19:30:27 2026 GMT
notAfter=Nov 27 19:30:27 2027 GMT
9:    clientCAFile: /etc/kubernetes/pki/ca.crt
48:rotateCertificates: true
```

L'émetteur n'est pas `CN=kubernetes` : ce certificat est auto-signé par le kubelet, et
aucune ligne `serverTLSBootstrap` n'existe dans sa configuration. La rotation du
certificat client, elle, est active. Retrouve enfin la trace des demandes de certificats
des kubelets dans l'API.

```bash
kubectl get csr
```

```console
NAME        AGE   SIGNERNAME                                    REQUESTOR                            REQUESTEDDURATION   CONDITION
csr-59h6z   62m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
csr-bjnvw   62m   kubernetes.io/kube-apiserver-client-kubelet   system:node:kubebank-control-plane   <none>              Approved,Issued
csr-mrhwd   62m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
csr-ptvvq   62m   kubernetes.io/kube-apiserver-client-kubelet   system:bootstrap:abcdef              <none>              Approved,Issued
```

Quatre demandes, une par nœud, approuvées sans intervention. Les trois workers les ont
déposées sous l'identité `system:bootstrap:abcdef`, celle du jeton d'amorçage. Ces objets
ne sont pas conservés : selon la documentation, un contrôleur de nettoyage passe
périodiquement et supprime les demandes approuvées depuis plus d'une heure. Une demande
peut donc rester listée au-delà d'une heure : dans le laboratoire, elles étaient encore
présentes 90 minutes après leur création, et elles avaient disparu dix minutes plus tard.
Ne t'étonne donc pas de trouver une liste vide sur un cluster installé depuis plus d'une
heure ou deux.

## Idée reçue

« kubeadm renouvelle les certificats automatiquement. » Il les renouvelle pendant
`kubeadm upgrade`, et à ce moment-là seulement. Aucun processus ne surveille les dates
d'expiration du control plane. Un cluster stable, que personne ne met à jour pendant
douze mois cesse de fonctionner le jour où `apiserver.crt` expire, parce que les clients
qui vérifient ce certificat, `kubectl` et les kubelets compris, refusent alors la
connexion TLS. Seul le certificat client
du kubelet se renouvelle sans action de ta part.

## Relances probables

- **Comment révoquer un certificat compromis ?** Kubernetes ne le permet pas. Il faut
  retirer les droits RBAC du nom qu'il porte, ou remplacer la CA, ce qu'explique
  [[acc-humain-certificat]].
- **Que contient le certificat d'un kubelet, et que permet-il ?** Le nom
  `system:node:<nœud>` et le groupe `system:nodes`. Ce que l'API accorde à cette identité
  est le sujet de [[acc-chaine-autorisation]] et de [[acc-noeud-compromis]].
- **À quoi sert `super-admin.conf` ?** C'est un certificat du groupe `system:masters`, qui
  passe outre RBAC. kubeadm le crée à part de `admin.conf` pour qu'il reste un accès de
  secours, rangé hors du nœud.
- **Que se passe-t-il si le certificat client d'un kubelet expire ?** Le kubelet ne peut
  plus s'authentifier, donc il ne renouvelle plus le bail de son nœud, qui passe
  `NotReady`. La rotation automatique l'évite, à condition que le
  kubelet tourne pendant la fenêtre de renouvellement.

## Sources

- #link https://kubernetes.io/docs/setup/best-practices/certificates/ — PKI certificates and requirements : les certificats serveur et client dont un cluster a besoin, les trois CA et la paire de clés `sa.key`, `sa.pub`.
- #link https://kubernetes.io/docs/setup/best-practices/certificates/#configure-certificates-for-user-accounts — PKI certificates and requirements, section « Configure certificates for user accounts » : les sujets de `admin.conf`, `super-admin.conf` et `kubelet.conf`, et le groupe `system:masters`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#choosing-cert-validity-period — Certificate Management with kubeadm, section « Choosing certificate validity period » : un an par défaut pour les certificats, dix ans pour les CA.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#check-certificate-expiration — Certificate Management with kubeadm, section « Certificate expiry and management » : la commande `check-expiration`, et l'absence de `kubelet.conf` dans sa liste.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#automatic-certificate-renewal — Certificate Management with kubeadm, section « Automatic certificate renewal » : le renouvellement a lieu pendant la montée de version du control plane.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#manual-certificate-renewal — Certificate Management with kubeadm, section « Manual certificate renewal » : `kubeadm certs renew` et le redémarrage nécessaire des Pods statiques.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#kubelet-serving-certs — Certificate Management with kubeadm, section « Enabling signed kubelet serving certificates » : le certificat serveur du kubelet est auto-signé par défaut, et `serverTLSBootstrap` demande une approbation manuelle.
- #link https://kubernetes.io/docs/tasks/tls/certificate-rotation/ — Configure Certificate Rotation for the Kubelet : la demande de renouvellement entre 30 % et 10 % de la durée restante, approuvée et signée par le controller manager.
- #link https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/#request-signing-process — Certificates and Certificate Signing Requests, section « Request signing process » : le contrôleur de nettoyage qui passe périodiquement et supprime les demandes approuvées depuis plus d'une heure.
