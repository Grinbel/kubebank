---
id: prod-incidents-garde-fous
titre: "Quels incidents classiques font tomber un cluster entier, et quel garde-fou poses-tu contre chacun ?"
niveau: 5
tags: [incidents, webhook, certificats, etcd]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche l'expérience : as-tu déjà vu un cluster sain la veille refuser toute
écriture le lendemain ? Il attend des pannes précises, avec le symptôme, la cause et le
signal qui aurait prévenu. La réponse qui l'inquiète reste générale, « on met du
monitoring », sans nommer un seul compteur ni un seul seuil.

## Réponse en 30 secondes

Quatre pannes reviennent, et toutes touchent le cluster entier. Un webhook d'admission en
panne avec `failurePolicy: Fail` bloque toutes les écritures qu'il intercepte : je limite
sa portée et je règle un délai court. Un certificat du control plane expiré coupe l'API :
avec kubeadm ils durent un an et se renouvellent à chaque montée de version, donc un
cluster jamais mis à jour tombe à sa date anniversaire. Un etcd qui atteint son quota de
stockage, 2 Gio par défaut, n'accepte plus que lectures et suppressions. Enfin les adresses IP : un bloc par
nœud et une plage de Services finis. Leur point commun est un compteur qui avance en
silence : chacun se surveille avec un seuil d'alerte avant la panne.

## Comprendre

Dans le laboratoire, tu enregistres un webhook d'admission, un service HTTP que l'API
server consulte avant d'accepter un objet, et tu le fais pointer vers un Service qui
n'existe pas. La création d'un simple ConfigMap échoue aussitôt avec une erreur interne.
Aucun composant de Kubernetes n'est en panne : l'API server applique la consigne par
défaut, refuser quand le webhook ne répond pas.

```diagram
type: sequence
caption: Le webhook est sur le chemin de chaque écriture qu'il intercepte. S'il ne répond pas, failurePolicy décide entre refuser l'objet et l'accepter sans contrôle.
actors: [kubectl, kube-apiserver, webhook, etcd]
steps:
  - "kubectl -> kube-apiserver: POST ConfigMap"
  - "note kube-apiserver: authentifie, autorise"
  - "kube-apiserver => webhook: AdmissionReview"
  - "note webhook: introuvable, ou délai dépassé"
  - "kube-apiserver --> kubectl: 500 : failed calling webhook"
  - "== avec failurePolicy Ignore =="
  - "kube-apiserver -> etcd: écrit l'objet, sans contrôle"
  - "kube-apiserver --> kubectl: 201 Created"
```

Cette panne surprend quand le webhook vient d'un module installé par quelqu'un d'autre.
Elle devient grave quand le webhook intercepte ses propres Pods ou
ceux d'un module dont il dépend : il ne peut plus redémarrer, puisque sa propre création
passe par lui. La documentation appelle cela une boucle de dépendance. Le fonctionnement
d'un webhook et ses réglages sont détaillés dans [[ext-webhooks]].

Les trois autres pannes ont la même forme : une ressource finie, consommée lentement.

| Incident | Symptôme | Limite | Signal avant la panne |
|---|---|---|---|
| Webhook en panne | écritures refusées, erreur `failed calling webhook` | délai de 10 s par défaut, 30 s au plus | `apiserver_admission_webhook_rejection_count` |
| Certificat expiré | l'API refuse les connexions, erreurs x509 | 1 an pour les certificats, 10 ans pour les autorités avec kubeadm | `kubeadm certs check-expiration` |
| etcd plein | écritures refusées, `mvcc: database space exceeded` | quota de 2 Gio par défaut, 8 Gio conseillés au plus | `apiserver_storage_size_bytes` |
| Adresses épuisées | Pods sans adresse, Services impossibles à créer | un bloc par nœud, une plage de Services | `kube_apiserver_clusterip_allocator_available_ips` |

Les certificats d'abord. Ceux que kubeadm génère pour le control plane expirent au bout
d'un an. kubeadm les renouvelle tous à chaque montée de version du control plane, donc un
cluster mis à jour régulièrement ne voit jamais le problème. Le cluster oublié, lui, tombe
un an jour pour jour après sa création. Le certificat client du kubelet suit un autre
chemin : il se renouvelle automatiquement. Le renouvellement manuel est décrit dans
[[ops-certificats-control-plane]].

etcd ensuite. Il garde l'historique des modifications, et il s'impose un quota de taille.
Quand la base l'atteint, il lève une alarme et n'accepte plus que les lectures et les
suppressions, jusqu'à ce qu'on ait compacté l'historique, défragmenté et levé l'alarme. Le cluster continue de servir, mais
plus rien ne peut changer, comme dans une panne de control plane.

Les adresses enfin. Dans le laboratoire, chaque nœud reçoit un bloc `/24` taillé dans une
plage `/16` : 256 adresses pour 110 Pods au plus, et 256 blocs, donc 256 nœuds au plus.
Les Services ont leur propre plage, ici un `/16`. Ces tailles se choisissent à la
création du cluster, et la plage des Pods ne s'agrandit pas après coup aussi simplement
que celle des Services.

## Vérifie-le toi-même

Enregistre un webhook limité à ton namespace, qui vise un Service absent, puis crée un
ConfigMap. Sur un cluster partagé, ne retire jamais le `namespaceSelector`.

```bash
kubectl create namespace demo-prod-incident
kubectl apply -f - <<'EOF'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata:
  name: prod-webhook-en-panne
webhooks:
  - name: garde.prod.kubebank.example
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: demo-prod-incident
    rules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: ["CREATE"]
        resources: ["configmaps"]
    clientConfig:
      service:
        namespace: demo-prod-incident
        name: garde
        path: /validate
    failurePolicy: Fail
    timeoutSeconds: 2
    sideEffects: None
    admissionReviewVersions: ["v1"]
EOF
kubectl -n demo-prod-incident create configmap essai --from-literal=cle=valeur
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-n demo-prod-incident` : le seul namespace que le webhook intercepte.
- `--from-literal=cle=valeur` : le contenu du ConfigMap, une clé et sa valeur.

```console
namespace/demo-prod-incident created
validatingwebhookconfiguration.admissionregistration.k8s.io/prod-webhook-en-panne created
error: failed to create configmap: Internal error occurred: failed calling webhook "garde.prod.kubebank.example": failed to call webhook: Post "https://garde.demo-prod-incident.svc:443/validate?timeout=2s": service "garde" not found
```

Passe la consigne à `Ignore`, recommence, puis lis ce que l'API server a compté.

```bash
kubectl patch validatingwebhookconfiguration prod-webhook-en-panne --type=json -p '[{"op":"replace","path":"/webhooks/0/failurePolicy","value":"Ignore"}]'
kubectl -n demo-prod-incident create configmap essai --from-literal=cle=valeur
kubectl get --raw /metrics | grep -E '^apiserver_admission_webhook_(fail_open|rejection)_count' | grep 'garde.prod'
```

- `--type=json` : le patch est une liste d'opérations JSON Patch ; `-p` en donne le contenu.
- `--raw /metrics` : affiche les métriques brutes de l'API server.
- `-E` : active les expressions régulières étendues de `grep`.

```console
validatingwebhookconfiguration.admissionregistration.k8s.io/prod-webhook-en-panne patched
configmap/essai created
apiserver_admission_webhook_fail_open_count{name="garde.prod.kubebank.example",type="validating"} 2
apiserver_admission_webhook_rejection_count{error_type="calling_webhook_error",name="garde.prod.kubebank.example",operation="CREATE",rejection_code="503",type="validating"} 2
```

Un refus puis un passage sans contrôle : les deux compteurs existent pour être mis en
alerte. Ils cumulent depuis le démarrage de l'API server : le relevé montre 2 parce que
l'expérience avait déjà été jouée une fois sur ce cluster, et ta valeur dépend du nombre
d'essais faits depuis ce démarrage. Regarde maintenant les trois autres compteurs. Les certificats se lisent sur le
nœud du control plane.

```bash
docker exec kubebank-control-plane kubeadm certs check-expiration
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control plane.

```console
CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                 Nov 27, 2027 20:30 UTC   364d            ca                      no      
apiserver                  Nov 27, 2027 21:01 UTC   364d            ca                      no      
apiserver-etcd-client      Nov 27, 2027 20:30 UTC   364d            etcd-ca                 no      
etcd-server                Nov 27, 2027 20:30 UTC   364d            etcd-ca                 no      

CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Nov 24, 2036 20:30 UTC   9y              no      
```

La sortie, raccourcie ici, donne 364 jours aux certificats et neuf ans aux autorités.
Lis enfin la taille d'etcd et l'état des adresses.

```bash
kubectl get --raw /metrics | grep '^apiserver_storage_size_bytes'
kubectl get nodes -o custom-columns=NODE:.metadata.name,PODCIDR:.spec.podCIDR,MAXPODS:.status.allocatable.pods
kubectl get --raw /metrics | grep -E '^kube_apiserver_clusterip_allocator_(allocated|available)_ips'
kubectl delete validatingwebhookconfiguration prod-webhook-en-panne
kubectl delete namespace demo-prod-incident
```

- `-o custom-columns=...` : affiche pour chaque nœud son bloc d'adresses de Pods et son
  nombre maximal de Pods.

```console
apiserver_storage_size_bytes{storage_cluster_id="etcd-0"} 6.586368e+07
NODE                     PODCIDR         MAXPODS
kubebank-control-plane   10.244.0.0/24   110
kubebank-worker          10.244.2.0/24   110
kubebank-worker2         10.244.1.0/24   110
kubebank-worker3         10.244.3.0/24   110
kube_apiserver_clusterip_allocator_allocated_ips{cidr="10.96.0.0/16"} 18
kube_apiserver_clusterip_allocator_available_ips{cidr="10.96.0.0/16"} 65516
```

La base d'etcd pèse environ 63 Mio, à peine plus de 3 % du quota par défaut de 2 Gio. Les
Services ont consommé 18 adresses sur plus de 65 000. Ces deux nombres dépendent de ce qui
tourne sur le cluster au moment du relevé.

## Idée reçue

« Il suffit de mettre `failurePolicy: Ignore` partout. » Pour un webhook de validation
qui applique une règle de sécurité, `Ignore` signifie que la règle disparaît chaque fois
que le webhook est indisponible, et un attaquant peut chercher à provoquer cette
indisponibilité. La documentation recommande l'ouverture en cas d'échec pour les webhooks
de mutation, avec un contrôle de validation derrière. Pour une règle qui doit tenir, le
garde-fou est ailleurs : une portée réduite, plusieurs réplicas, un délai court, ou une
ValidatingAdmissionPolicy, évaluée dans l'API server sans appel réseau.

## Relances probables

- **Comment sortir d'un cluster où un webhook bloque tout, y compris sa propre réparation ?**
  En supprimant l'objet ValidatingWebhookConfiguration ou MutatingWebhookConfiguration
  avec un compte administrateur : ces objets de configuration ne passent pas eux-mêmes par
  les webhooks d'admission. Ensuite seulement tu répares le service.
- **Que se passe-t-il pour les applications quand etcd est en lecture seule ?** Elles
  continuent de servir, mais rien ne se répare ni ne se déploie : c'est le scénario de
  [[arch-panne-control-plane]].
- **Les certificats des kubelets expirent-ils aussi ?** Leur certificat client se
  renouvelle automatiquement, c'est pourquoi `check-expiration` ne les liste pas.
- **Comment détecter ces dérives avant la panne ?** Par des alertes sur les compteurs du
  tableau, intégrées à la supervision décrite dans [[prod-observabilite-slo]].

## Ce qui distingue une réponse senior

Une réponse senior donne un seuil à chaque compteur et classe les garde-fous par coût.
Pour les certificats, la règle est mécanique : une validité d'un an et un renouvellement
à chaque montée de version signifient qu'une montée par an au moins suffit, et qu'une
alerte à trente jours de l'échéance rattrape le reste. Pour etcd, elle alerte bien avant
le quota, parce que la sortie d'alarme demande trois opérations manuelles, compaction,
défragmentation, levée de l'alarme, et elle sait que le quota conseillé plafonne à 8 Gio.
Pour les adresses, elle fait le calcul à la création : un `/16` découpé en `/24` donne
256 nœuds, et ce plafond se découvre sinon le jour où l'autoscaler ajoute le 257e. Pour
les webhooks, elle exclut `kube-system` de leur portée, comme le demande la
documentation, et elle tient un inventaire de ceux qui sont installés, parce qu'un
opérateur peut en installer sans que l'équipe le remarque.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#failure-policy — Dynamic Admission Control, section « Failure policy » : `failurePolicy` vaut `Fail` par défaut, et `Ignore` laisse passer la requête quand l'appel au webhook échoue.
- #link https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/#timeouts — Dynamic Admission Control, section « Timeouts » : délai de 10 secondes par défaut, entre 1 et 30 secondes.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#avoid-dependency-loops — Admission Webhook Good Practices, section « Avoid dependency loops » : un webhook qui intercepte ses propres dépendances ne peut plus redémarrer ; préférer une ValidatingAdmissionPolicy ou exclure des namespaces.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#webhook-limit-scope — Admission Webhook Good Practices, section « Limit the scope of each webhook » : éviter `kube-system`, limiter chaque webhook à des namespaces précis.
- #link https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/#fail-open-validate-final-state — Admission Webhook Good Practices, section « Fail open and validate the final state » : ouvrir en cas d'échec pour les webhooks de mutation et valider ensuite.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#check-certificate-expiration — Certificate Management with kubeadm, section « Certificate expiry and management » : la commande `check-expiration` et le certificat du kubelet renouvelé automatiquement ; l'introduction de la page précise que les certificats clients générés par kubeadm expirent après un an.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/#automatic-certificate-renewal — Certificate Management with kubeadm, section « Automatic certificate renewal » : kubeadm renouvelle tous les certificats pendant la montée de version du control plane.
- #link https://etcd.io/docs/v3.7/faq/#what-does-mvcc-database-space-exceeded-mean-and-how-do-i-fix-it — etcd FAQ, section « What does "mvcc: database space exceeded" mean and how do I fix it? » : l'alarme de quota bloque les écritures ; il faut compacter, défragmenter, puis lever l'alarme.
- #link https://etcd.io/docs/v3.7/op-guide/maintenance/#space-quota — etcd Maintenance, section « Space quota » : l'alarme NOSPACE met le cluster en mode où seules les lectures et les suppressions sont acceptées.
- #link https://etcd.io/docs/v3.7/faq/#system-requirements — etcd FAQ, section « System requirements » : quota de stockage de 2 Go par défaut, 8 Go conseillés au plus.
- #link https://kubernetes.io/docs/reference/kubernetes-api/admissionregistration/validating-webhook-configuration-v1/ — ValidatingWebhookConfiguration, champ `rules` : les webhooks d'admission ne sont jamais appelés sur les objets ValidatingWebhookConfiguration et MutatingWebhookConfiguration, pour que le cluster reste réparable.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : l'option `--node-cidr-mask-size`, 24 par défaut en IPv4, fixe la taille du bloc d'adresses de chaque nœud.
- #link https://kubernetes.io/docs/tasks/network/extend-service-ip-ranges/ — Extend Service IP Ranges : l'objet ServiceCIDR permet d'ajouter une plage d'adresses de Services à un cluster existant.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : les métriques `apiserver_admission_webhook_rejection_count`, `apiserver_storage_size_bytes` et `kube_apiserver_clusterip_allocator_available_ips`.
