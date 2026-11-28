---
id: net-service-mesh
titre: "Qu'apporte un service mesh, quelle différence entre le mode sidecar et le mode sans sidecar, et quand en faut-il un ?"
niveau: 5
tags: [service-mesh, mtls, istio, linkerd]
verifie: docs
---

## Ce que l'intervieweur cherche

La question teste ton jugement plus que ta mémoire. Le jury veut savoir si tu peux dire
quel problème précis un mesh résout que le reste du chapitre ne résout pas, et ce que coûte
chaque architecture. Il écoute aussi si tu sais dire « nous n'en avons pas besoin ». La
réponse qui l'inquiète est une liste de fonctions récitée sans un seul critère de décision.

## Réponse en 30 secondes

Un service mesh place un proxy sur le trajet de chaque appel entre services, et un control
plane qui les configure. Il apporte, sans toucher au code, le TLS mutuel avec une identité
par workload, des autorisations et des métriques au niveau HTTP, et le pilotage du trafic
interne. En mode sidecar, chaque Pod embarque son proxy : le cloisonnement est maximal,
mais chaque Pod en paie le coût. Sans sidecar, comme le mode ambient d'Istio, un proxy par
nœud chiffre et autorise en couche 4, et un proxy partagé s'ajoute seulement là où il faut
du HTTP. J'en déploie un quand une exigence précise le demande, comme chiffrer tous les
flux internes, et pas avant : c'est un second control plane à exploiter.

## Comprendre

Reprends ce que le chapitre a établi sur le laboratoire. Entre le proxy d'entrée et le Pod
`web`, la requête circule en clair. Une NetworkPolicy reconnaît ses pairs à leurs labels,
donc en pratique à des adresses, et s'arrête aux ports. Suppose maintenant l'exigence
suivante : tout appel entre services est chiffré et authentifié, et le service `panier` n'a
le droit d'appeler que `POST /paiements` sur le service `paiement`. Rien de ce que tu as vu
jusqu'ici ne sait l'exprimer. C'est le terrain du service mesh.

Un mesh se compose d'un data plane, des proxies qui voient passer tous les appels entre
services, et d'un control plane, qui leur distribue configuration et certificats. Comme
chaque appel traverse un proxy, le mesh peut faire quatre choses sans que l'application le
sache. Il chiffre et authentifie par **mTLS**, un TLS où le client présente lui aussi un
certificat. Il autorise ou refuse selon l'identité de l'appelant et le contenu de la
requête. Il mesure chaque requête, avec son taux d'erreur et sa latence. Il pilote le
trafic interne : délais, nouvelles tentatives, répartition entre versions.

L'identité est la différence de fond avec une NetworkPolicy. Le control plane délivre à
chaque workload un certificat lié à son ServiceAccount, à courte durée de vie et renouvelé
sans intervention. La documentation de Linkerd indique vingt-quatre heures, et le mTLS y
est actif par défaut entre Pods du mesh. Une règle porte alors sur une identité prouvée par
cryptographie, pas sur une adresse.

```diagram
type: blocks
caption: En mode sidecar le proxy vit dans chaque Pod, en mode ambient d'Istio un proxy par nœud porte le mTLS et un waypoint n'est ajouté que pour le HTTP.
nodes:
  - {id: a1, label: Pod A, sub: "application + proxy", at: [1, 1]}
  - {id: b1, label: Pod B, sub: "proxy + application", at: [4, 1]}
  - {id: a2, label: Pod A, sub: "application seule", at: [1, 2]}
  - {id: z1, label: ztunnel, sub: "nœud de A, couche 4", at: [2, 2], style: accent}
  - {id: z2, label: ztunnel, sub: "nœud de B, couche 4", at: [3, 2]}
  - {id: b2, label: Pod B, sub: "application seule", at: [4, 2]}
  - {id: wp, label: waypoint, sub: "Envoy, couche 7, optionnel", at: [3, 3], style: muted}
groups:
  - {label: "mode sidecar", from: [1, 1], to: [4, 1]}
  - {label: "mode ambient", from: [1, 2], to: [4, 3]}
edges:
  - a1 => b1: mTLS de proxy à proxy
  - a2 -> z1
  - z1 => z2: mTLS
  - z2 -> b2
  - wp -- z2
```

Le mode sidecar est le modèle d'origine. Un conteneur proxy est ajouté à chaque Pod, et des
règles posées au démarrage du Pod détournent vers lui tout le trafic entrant et sortant.
Chez Istio, ce proxy est Envoy, injecté par un webhook d'admission. Chez Linkerd, c'est un
micro-proxy écrit en Rust, déployé par défaut comme sidecar natif de Kubernetes depuis la
version 2.20. L'avantage est le cloisonnement : chaque workload a ses propres clés, et le
traitement HTTP se fait au plus près. Le prix est payé Pod par Pod, en CPU, en mémoire, et
en redémarrages pour injecter ou mettre à jour le proxy. Les Jobs se compliquent aussi,
parce qu'un sidecar à longue durée de vie les empêche de se terminer simplement.

Le mode ambient d'Istio retire le proxy des Pods. Un proxy de couche 4 par nœud, `ztunnel`,
déployé en DaemonSet, assure le mTLS, l'autorisation par identité et la télémétrie de
couche 4. Il ne lit pas le HTTP. Quand un namespace a besoin de fonctions de couche 7, on
lui ajoute un proxy Envoy partagé, le waypoint. Entrer dans le mesh se fait en étiquetant
un namespace, sans redémarrer les Pods. Le tableau comparatif d'Istio donne aussi les
contreparties. L'agent du nœud détient les clés de tous les workloads de son nœud : Istio
qualifie ce modèle de fort, et celui du sidecar de plus fort. Et le mode ambient n'est pris
en charge que sur un seul cluster.

Deux points d'API pour finir. Chez Istio, le mode de mTLS par défaut est `PERMISSIVE` : le
proxy accepte le mTLS et le trafic en clair, ce qui sert pendant une migration. Tant que
personne n'est passé à `STRICT`, « on a un mesh » ne veut pas dire « tout est chiffré ».
Et la configuration du mesh rejoint celle de l'entrée : avec l'initiative GAMMA, une
HTTPRoute de Gateway API s'attache à un Service au lieu d'une Gateway, et s'applique alors
aux appels entre services.

## Idée reçue

« Avec le mTLS du mesh, les NetworkPolicy ne servent plus à rien. » Les deux contrôles ne
se trouvent pas au même endroit. La documentation d'Istio précise qu'il n'est pas sûr de
compter sur une capture inconditionnelle de tout le trafic par le mesh : la frontière
garantie est qu'un client ne contourne pas le proxy du Pod qu'il appelle. Elle recommande
d'empiler des NetworkPolicy par-dessus, en défense en profondeur. La NetworkPolicy est
appliquée sur le nœud, hors du Pod, et limite ce qu'un Pod compromis peut atteindre, mesh
ou pas.

## Relances probables

- **Que change le mTLS par rapport au TLS de l'ingress ?** Le TLS de l'ingress protège
  l'arrivée depuis l'extérieur et n'authentifie que le serveur, comme le décrit
  [[net-tls-terminaison]]. Le mTLS du mesh protège chaque appel interne et authentifie les
  deux côtés, ce qui donne à chaque service l'identité de son appelant.
- **Peut-on avoir le chiffrement sans payer le traitement HTTP ?** Oui, c'est l'argument du
  mode ambient : la couche 4 seule donne le mTLS et l'autorisation par identité. Le
  tableau d'Istio annonce une latence de 0,16 à 0,20 ms pour ce mode, contre 0,63 à
  0,88 ms pour le sidecar, aux 90e et 99e centiles.
- **Comment une application rejoint-elle le mesh sans modification ?** Par un détournement
  transparent du trafic réseau du Pod vers le proxy. En mode sidecar, il est posé au
  démarrage du Pod, par un conteneur d'initialisation ou par un plugin CNI. Le trajet
  ordinaire, sans mesh, est celui de [[net-trajet-requete]].
- **Le mesh remplace-t-il l'ingress controller ?** Non. L'entrée dans le cluster reste une
  Gateway ou un Ingress. Avec Gateway API, les mêmes objets de route décrivent les deux
  trafics, ce qui prolonge [[net-gateway-api]].

## Ce qui distingue une réponse senior

Une réponse senior part de l'exigence et non de l'outil. Elle demande d'abord ce qui est
réellement requis. Si c'est « limiter qui parle à qui », des NetworkPolicy suffisent et ne
coûtent rien à exploiter. Si c'est « chiffrer et authentifier tous les flux internes »,
souvent pour une conformité, un mesh de couche 4 répond au besoin. Si c'est « autoriser par
méthode et par chemin » ou « mesurer chaque requête de la même façon dans vingt services
écrits en cinq langages », il faut la couche 7. Elle chiffre ensuite le coût. Il y a un
control plane de plus à mettre à jour, et une autorité de certification interne dont il
faut suivre l'expiration. Il y a aussi un proxy de plus à diagnostiquer sur chaque appel,
et de la mémoire par Pod en mode sidecar. Elle connaît le piège de la migration, un mode
permissif jamais durci. Elle sait enfin qu'un mesh se déploie par étapes, namespace par
namespace, en mesurant la latence avant et après.

## Sources

- #link https://istio.io/latest/docs/overview/dataplane-modes/ — Istio, « Sidecar or ambient? » : la définition des deux modes, le tableau comparatif des coûts, de la latence, du modèle de sécurité et de la prise en charge, et les fonctions disponibles en couche 4 et en couche 7.
- #link https://istio.io/latest/docs/ambient/overview/ — Istio, « Ambient mode overview » : ztunnel, proxy de couche 4 par nœud qui ne lit pas le HTTP, et le waypoint, proxy Envoy optionnel pour la couche 7.
- #link https://istio.io/latest/docs/concepts/security/ — Istio, « Security » : le mTLS entre proxies, l'identité portée par le certificat, et les modes `PERMISSIVE`, `STRICT` et `DISABLE` de PeerAuthentication, `PERMISSIVE` étant le défaut.
- #link https://istio.io/latest/docs/ops/best-practices/security/ — Istio, « Security Best Practices » : ne pas compter sur une capture inconditionnelle du trafic, et superposer des NetworkPolicy en défense en profondeur.
- #link https://linkerd.io/docs/features/automatic-mtls/ — Linkerd, « Automatic mTLS » : mTLS actif par défaut entre Pods du mesh, certificats liés au ServiceAccount, valables vingt-quatre heures et renouvelés automatiquement.
- #link https://linkerd.io/docs/reference/architecture/ — Linkerd, « Architecture » : des micro-proxies en Rust déployés en sidecar, par défaut comme sidecars natifs depuis la version 2.20, et l'interception du trafic par un conteneur d'initialisation ou un plugin CNI.
- #link https://gateway-api.sigs.k8s.io/docs/mesh/mesh-overview/ — Gateway API, « Gateway API for Service Mesh » : avec GAMMA, une route s'attache directement à un Service par `parentRefs`, dans le canal standard depuis la version 1.1.0.
- #link https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/ — Sidecar Containers : le sidecar natif de Kubernetes, un conteneur d'initialisation qui reste en fonctionnement pendant la vie du Pod.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/ — Security Checklist : utiliser un service mesh, si c'est approprié, pour chiffrer les communications internes au cluster.
