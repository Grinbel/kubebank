---
id: senior-retour-d-incident
ordre: 6
titre: "Retour d'incident : le certificat d'un webhook expire et plus aucun Pod ne se crée"
profil: senior
duree: 45
poste: "Ingénieur SRE senior, opérateur de services de paiement d'environ quatre cents personnes"
resume: "Le jury remet la main courante d'un incident et le candidat mène l'analyse : la chaîne des causes, les garde-fous qui n'ont pas joué, puis le rapport d'incident sans recherche de coupable."
---

## Le cadre

Le poste est celui d'un ingénieur SRE senior qui animera les revues d'incident de l'équipe.
L'entreprise, un opérateur de services de paiement d'environ quatre cents personnes, exploite
ses applications sur plusieurs clusters. Le jury est fait du responsable de l'équipe SRE et
d'un développeur qui était d'astreinte le soir de l'incident.

Le jury remet au candidat la main courante ci-dessous, puis lui demande de mener l'analyse
comme il le ferait en revue. Il veut savoir si le candidat reconstruit la chaîne des causes
à partir des faits écrits, s'il distingue le déclencheur des causes de fond, et s'il conduit
l'après sans chercher de coupable. L'incident a été rejoué sur le laboratoire du livre : les
sorties citées y ont été relevées, et la section « Rejouer l'incident » donne de quoi le
reproduire.

Niveaux du livre : l'analyse mobilise surtout des questions de niveau 3 et 4 ; les
renvois de niveau 1 et 2 rappellent les mécanismes de base que l'analyse suppose acquis.

| Phase | Contenu | Minutes |
|---|---|---|
| 1 | Lecture de la main courante | 5 |
| 2 | Ce qui s'est passé | 15 |
| 3 | Pourquoi les garde-fous n'ont pas joué | 10 |
| 4 | L'après : causes, actions, rapport | 12 |
| 5 | Questions du candidat | 3 |

## Comment t'en servir

Lis la main courante une seule fois, en cinq minutes, comme en entretien. Cache ensuite tout
le reste et réponds à voix haute à chaque réplique du jury avant de lire la réponse. À deux,
celui qui joue le jury répond aux demandes d'information du candidat avec les sorties de la
main courante, et seulement avec elles.

## La main courante

Extrait remis par le jury, heures en UTC. L'équipe applicative possède le Deployment
`paiement` du namespace `demo-entretien-app`. Un webhook d'admission maison, `garde`,
contrôle chaque création de Pod dans les namespaces applicatifs. Son certificat de service a
été produit à la main un an plus tôt, valable un an.

```text
22:05  Le certificat de service du webhook garde atteint sa date d'expiration. Aucune alerte.
23:05  Livraison d'une nouvelle image de paiement par le pipeline. Le rollout ne crée aucun Pod.
23:06  Perte d'un nœud qui portait deux des trois Pods de paiement. Vers 23:07, un seul Pod sert encore.
23:12  Les deux Pods du nœud perdu sont évincés après cinq minutes ; le ReplicaSet ne les remplace pas.
23:15  Le rollout passe en ProgressDeadlineExceeded. Alerte « paiement sous le minimum de réplicas ».
23:18  L'astreinte lance un rollout undo. Aucun Pod n'est recréé.
23:25  L'astreinte lit les conditions du Deployment : erreur d'appel du webhook garde.
23:28  Les Pods de garde sont Running et prêts. Escalade à l'équipe plateforme.
23:36  Nouveau certificat produit, Secret et caBundle mis à jour, redémarrage de garde.
23:38  Les Pods de paiement sont recréés sans autre geste. Retour à trois réplicas.
```

Ce que l'astreinte a vu à 23:15 :

```console
$ kubectl -n demo-entretien-app get deploy paiement
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
paiement   1/3     0            1           78s
$ kubectl -n demo-entretien-app get deploy paiement -o jsonpath='...'
ReplicaFailure	True	FailedCreate	Internal error occurred: failed calling webhook "pods.garde.kubebank.example": failed to call webhook: Post "https://garde.demo-entretien-garde.svc:443/pods?timeout=5s": tls: failed to verify certificate: x509: certificate has expired or is not yet valid: current time 2026-11-27T23:05:34Z is after 2026-11-27T22:05:12Z
Available	False	MinimumReplicasUnavailable	Deployment does not have minimum availability.
Progressing	False	ProgressDeadlineExceeded	ReplicaSet "paiement-684c7d9bf6" has timed out progressing.
```

Ce que l'astreinte a vu à 23:18, après le retour arrière :

```console
$ kubectl -n demo-entretien-app rollout undo deployment/paiement
deployment.apps/paiement rolled back
$ kubectl -n demo-entretien-app get rs
NAME                  DESIRED   CURRENT   READY   AGE
paiement-684c7d9bf6   1         0         0       72s
paiement-8b574489c    3         1         1       84s
```

Ce que l'équipe plateforme a vu à 23:28 :

```console
$ kubectl -n demo-entretien-garde get pods,endpointslices
NAME                         READY   STATUS    RESTARTS   AGE
pod/garde-85d4bf799c-7hx9m   1/1     Running   0          92s
pod/garde-85d4bf799c-v8fxd   1/1     Running   0          92s

NAME                                         ADDRESSTYPE   PORTS   ENDPOINTS                 AGE
endpointslice.discovery.k8s.io/garde-xbqzd   IPv4          8443    10.244.2.32,10.244.3.80   92s
$ kubectl -n demo-entretien-garde logs deploy/garde --tail=2
Found 2 pods, using pod/garde-85d4bf799c-7hx9m
I1127 23:06:01.476008       1 log.go:245] http: TLS handshake error from 172.20.0.2:50837: remote error: tls: bad certificate
I1127 23:06:02.011304       1 log.go:245] http: TLS handshake error from 172.20.0.2:7810: remote error: tls: bad certificate
```

Sur le laboratoire, les âges sont courts et la date limite de progression a été réduite à
30 secondes pour ne pas attendre ; la main courante garde la valeur par défaut, dix minutes.

## Déroulé

### 1. Lecture de la main courante (5 min)

Le jury laisse lire en silence. Un bon candidat prend des notes sur deux colonnes : les faits
datés, et les questions qu'il voudra poser.

### 2. Ce qui s'est passé (15 min)

> **Jury.** Résume l'incident en trois phrases, comme pour le premier message à la direction.

**Une bonne réponse.** De 23:07 à 23:38, le service de paiement a fonctionné sur un seul
réplica sur trois, et aucune livraison ni réparation n'a pu créer de Pod. La cause directe est
le certificat du webhook d'admission `garde`, expiré à 22:05 : l'API server refusait de lui
parler, et comme le webhook est réglé pour refuser en cas d'échec, toute création de Pod dans
les namespaces applicatifs était rejetée. Le service est revenu à trois réplicas après le
renouvellement du certificat, sans perte de données connue à ce stade.

**Ce qui alerte.** Commencer par « l'astreinte aurait dû » ou par une solution. Le premier
message dit l'impact, la durée et l'état actuel.

**Relance.** « Pourquoi rien ne s'est-il passé entre 22:05 et 23:05 ? »

Pour travailler ce point : [[ext-webhooks]], [[prod-incidents-garde-fous]].

> **Jury.** Le certificat expire à 22:05, et rien ne casse avant 23:05. Pourquoi ?

**Une bonne réponse.** Parce que l'admission ne juge que les écritures. Le webhook n'est
appelé qu'à la création d'un Pod, et les Pods déjà en marche ne repassent pas par lui. Entre
22:05 et 23:05, personne n'a créé de Pod dans ces namespaces, donc la panne était latente.
La livraison de 23:05 l'a révélée. La perte du nœud à 23:06 a réduit le service à un Pod
dès que le contrôleur des nœuds a sorti les deux autres des EndpointSlices, et à 23:12, quand
ils ont été évincés au bout des 300 secondes de tolérance, le ReplicaSet n'a pas pu les
remplacer.

**Ce qui alerte.** Attribuer l'incident à la livraison ou à la perte du nœud. Ce sont des
déclencheurs : sans le webhook bloqué, le ReplicaSet aurait recréé les Pods.

**Relance.** « Lis-moi la sortie de 23:15 ligne par ligne. »

Pour travailler ce point : [[ext-admission-policy]], [[acc-authn-authz-admission]],
[[dbg-noeud-notready]].

> **Jury.** Que te dit chaque ligne des conditions du Deployment ?

**Une bonne réponse.** `ReplicaFailure` à `True` avec `FailedCreate` dit que le contrôleur de
ReplicaSets essaie de créer des Pods et que l'API les refuse ; le message porte la vraie
cause, l'erreur x509 de l'appel au webhook. `Available` à `False` dit que le Deployment est
sous son minimum de réplicas disponibles. `Progressing` à `False` avec
`ProgressDeadlineExceeded` dit que le nouveau ReplicaSet n'a pas avancé pendant la date limite,
dix minutes par défaut. La première ligne était la seule utile au diagnostic, et l'erreur
qu'elle cite date de 23:05.

**Ce qui alerte.** S'arrêter à `ProgressDeadlineExceeded` et chercher du côté de l'image ou
des sondes. Le jury vérifie que le candidat lit le message jusqu'au bout.

**Relance.** « Pourquoi le rollout undo de 23:18 n'a-t-il rien réparé ? »

Pour travailler ce point : [[wl-rollout-bloque]], [[wl-deployment-replicaset-pod]].

> **Jury.** Pourquoi le retour arrière n'a-t-il servi à rien ?

**Une bonne réponse.** Le retour arrière modifie le Deployment, et cette écriture-là n'est
pas couverte par le webhook, d'où « rolled back ». Mais remettre l'ancien modèle de Pod
demande toujours de créer des Pods, et c'est cette création que le webhook bloque. On le voit
dans la sortie : l'ancien ReplicaSet veut trois Pods et n'en a qu'un. Le retour arrière est le
bon réflexe quand la nouvelle version est en cause ; ici la panne était sous le Deployment,
et l'astreinte a perdu sept minutes à le découvrir.

**Ce qui alerte.** « Il fallait revenir en arrière par Helm, ou par Git. » Toute voie aboutit
à créer des Pods, donc au même refus.

**Relance.** « Les Pods de garde étaient prêts. Comment est-ce possible ? »

Pour travailler ce point : [[wl-rollback]], [[wl-deployment-replicaset-pod]].

> **Jury.** À 23:28, les Pods du webhook sont `Running` et prêts, et le Service a ses deux adresses. Qu'est-ce qui cloche ?

**Une bonne réponse.** Le serveur tourne et répond ; c'est la poignée de main TLS qui échoue,
côté client. L'API server vérifie le certificat présenté, le trouve expiré, et abandonne :
les journaux du serveur le montrent avec « remote error: tls: bad certificate », venue d'une
adresse du control plane. Dans ce Deployment, aucune sonde ne vérifie le certificat ; une
readiness probe HTTP vérifierait d'ailleurs que le processus répond, pas que l'API server
accepte son certificat. Tous les signaux de santé du webhook étaient donc verts pendant que
plus aucun appel ne réussissait.

**Ce qui alerte.** Chercher une panne réseau ou une NetworkPolicy alors que l'erreur dit
explicitement x509 et expiration.

**Relance.** « Tu es l'équipe plateforme. Quelles sont tes options pour rétablir le service ? »

Pour travailler ce point : [[ext-webhooks]], [[pod-probes]], [[dbg-service-muet]].

> **Jury.** Quelles options avais-tu à 23:28 pour rétablir le service, et laquelle prends-tu ?

**Une bonne réponse.** Trois. Renouveler le certificat, mettre à jour le Secret et le
`caBundle`, redémarrer le serveur : c'est la vraie réparation, mais elle prend du temps si
personne ne connaît la procédure. Passer temporairement `failurePolicy` à `Ignore` : les
créations repassent, sans contrôle pendant la fenêtre. Supprimer la configuration du
webhook : même effet, plus difficile à remettre exactement. Sur un service de paiement à un
réplica, je passerais à `Ignore` tout de suite, en le notant dans la main courante, je
renouvellerais ensuite, puis je remettrais `Fail`. Le choix dépend de ce que contrôle le
webhook : s'il bloque une faille de sécurité grave, j'accepterais de rester plus longtemps
dégradé.

**Ce qui alerte.** Une seule option, ou un contournement sans trace ni retour à l'état initial.

**Relance.** Le jury fait remarquer que les Pods sont revenus deux minutes après la
réparation, sans geste, et demande pourquoi ce délai. Le jury attend ici « je ne sais pas
exactement » : le candidat suppose que le contrôleur espace ses nouvelles tentatives après des
échecs répétés, et dit qu'il vérifierait le mécanisme dans le code du contrôleur avant de
l'écrire dans le rapport.

Pour travailler ce point : [[ext-webhooks]], [[ext-controleur]].

### 3. Pourquoi les garde-fous n'ont pas joué (10 min)

> **Jury.** Fais la liste des garde-fous qui auraient dû éviter ou raccourcir cet incident, et dis pourquoi chacun a manqué.

**Une bonne réponse.** Je vois quatre garde-fous absents ou mal réglés. Pas de surveillance de
l'échéance du certificat : il a expiré sans alerte, alors qu'il était produit à la main avec
une durée connue. Pas d'alerte sur les échecs d'appel au webhook : l'API server les compte dans
`apiserver_admission_webhook_rejection_count` avec `error_type="calling_webhook_error"`, et une
alerte sur ce compteur aurait sonné dès 23:05. Une portée trop large : le webhook couvrait tous
les namespaces applicatifs avec `failurePolicy: Fail`, donc sa panne bloquait tout. Pas de
procédure : l'astreinte applicative ne savait pas qu'un webhook pouvait bloquer la création de
Pods.

**Ce qui alerte.** « Il fallait mettre `failurePolicy: Ignore`. » Ce n'est pas un garde-fou
mais l'abandon du contrôle : le jury attend que le candidat pèse ce que protège le webhook.

**Relance.** « Est-ce que ce contrôle devait être un webhook ? »

Pour travailler ce point : [[prod-incidents-garde-fous]], [[ext-webhooks]].

> **Jury.** Ce webhook vérifie des règles simples sur les Pods. Que changerais-tu dans sa conception même ?

**Une bonne réponse.** Si la règle se décide à partir de l'objet et de son namespace, je la
réécrirais en ValidatingAdmissionPolicy : une règle CEL évaluée dans l'API server, sans
serveur, sans certificat et sans appel réseau, donc sans cette panne. Je l'introduirais
d'abord avec `validationActions: [Warn, Audit]` pour mesurer ce qu'elle refuserait, puis en
`Deny`. Si la règle dépend d'un système externe, je garde le webhook, avec un délai court, une
portée limitée par `namespaceSelector`, et `kube-system` exclu.

**Ce qui alerte.** Ne pas connaître d'alternative au webhook, ou proposer d'ajouter des
réplicas au serveur : deux réplicas avec le même certificat expiré échouent ensemble, comme
la main courante le montre.

**Relance.** « Raconte un incident que tu as vécu où une dépendance commune a fait tomber
plusieurs choses à la fois. » Le jury cherche un récit personnel et la leçon qui en est sortie.

Pour travailler ce point : [[ext-admission-policy]], [[sec-validating-admission-policy]].

### 4. L'après : causes, actions, rapport (12 min)

> **Jury.** Classe les actions correctives que tu proposes.

**Une bonne réponse.** Je donne à chaque action un type et un propriétaire, comme l'exemple de
rapport du livre SRE de Google, qui distingue les actions qui atténuent de celles qui
préviennent. Pour atténuer : une procédure d'astreinte qui dit comment reconnaître un webhook
bloquant et comment passer en `Ignore` puis revenir. Pour détecter : une alerte sur l'échéance
de tout certificat de webhook, et une alerte sur `calling_webhook_error`. Pour prévenir : un
renouvellement automatique du certificat, la migration des règles simples vers une
ValidatingAdmissionPolicy, et un inventaire des webhooks installés. Je commence par les
alertes, parce qu'elles coûtent peu et couvrent aussi les autres webhooks.

**Ce qui alerte.** Une liste sans propriétaire ni priorité, ou une action du type « être plus
vigilant ».

**Relance.** « Qu'écris-tu dans la section des causes, et comment l'écris-tu ? »

Pour travailler ce point : [[prod-incidents-garde-fous]], [[acc-pki-certificats]].

> **Jury.** Qu'est-ce qu'un rapport d'incident sans recherche de coupable, et que contient-il ?

**Une bonne réponse.** Le livre SRE de Google le décrit ainsi : le rapport cherche les causes
qui ont contribué à l'incident sans mettre en accusation une personne ou une équipe, et
suppose que chacun a agi de bonne foi avec l'information qu'il avait. La raison est pratique :
si l'on punit, les gens cachent les problèmes. Ici, je n'écris pas « l'ingénieur n'a pas
renouvelé le certificat » mais « le certificat était renouvelé à la main, sans rappel ni
alerte ». Le rapport contient un résumé, l'impact, les causes et le déclencheur, la
résolution, la détection, les actions avec propriétaire, les leçons, dont ce qui a bien
marché, ce qui a mal marché et où l'on a eu de la chance, et la chronologie. Le même livre
ajoute qu'un rapport que personne ne relit n'a pas plus de valeur que s'il n'existait pas.

**Ce qui alerte.** Confondre « sans coupable » et « sans responsabilité ». Les actions ont
chacune un propriétaire ; c'est la recherche d'un fautif qui disparaît.

**Relance.** « Où avons-nous eu de la chance ce soir-là ? » Un bon candidat note qu'un réplica
a survécu à la perte du nœud, et que la panne s'est révélée pendant une livraison suivie
plutôt qu'au milieu de la nuit sans personne pour regarder.

Pour travailler ce point : [[prod-observabilite-slo]], [[prod-plateforme-interne]].

### 5. Questions du candidat (3 min)

Un bon candidat demande comment l'équipe suit les actions décidées en revue, et s'il existe un
inventaire des webhooks et des certificats sur les autres clusters.

## Rejouer l'incident

Tu peux rejouer la panne sur un cluster de test. Le webhook est limité à un seul namespace
par `namespaceSelector`, il ne touche donc ni `kube-system` ni le reste du cluster. Le script
Python ci-dessous, qui demande le paquet `cryptography`, produit une autorité de
certification et un certificat de service expiré depuis une heure. Enregistre-le sous le nom
`gen.py`, puis lance-le.

```text
import datetime as dt
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
def key(): return rsa.generate_private_key(public_exponent=65537, key_size=2048)
now = dt.datetime.now(dt.timezone.utc)
ck = key(); cn = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "garde-ca")])
ca = (x509.CertificateBuilder().subject_name(cn).issuer_name(cn).public_key(ck.public_key())
      .serial_number(1).not_valid_before(now - dt.timedelta(days=400))
      .not_valid_after(now + dt.timedelta(days=3000))
      .add_extension(x509.BasicConstraints(ca=True, path_length=None), True)
      .sign(ck, hashes.SHA256()))
sk = key(); name = "garde.demo-entretien-garde.svc"
srv = (x509.CertificateBuilder()
       .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]))
       .issuer_name(cn).public_key(sk.public_key()).serial_number(2)
       .not_valid_before(now - dt.timedelta(days=366))
       .not_valid_after(now - dt.timedelta(hours=1))
       .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), False)
       .sign(ck, hashes.SHA256()))
open("ca.crt", "wb").write(ca.public_bytes(serialization.Encoding.PEM))
open("tls.crt", "wb").write(srv.public_bytes(serialization.Encoding.PEM))
open("tls.key", "wb").write(sk.private_bytes(serialization.Encoding.PEM,
    serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))
```

```bash
python3 gen.py
```

- `gen.py` : le script ci-dessus, qui écrit `ca.crt`, `tls.crt` et `tls.key` dans le dossier courant.

Crée les deux namespaces et le Secret du serveur.

```bash
kubectl create namespace demo-entretien-garde
kubectl create namespace demo-entretien-app
kubectl -n demo-entretien-garde create secret tls garde-tls --cert=tls.crt --key=tls.key
```

- `-n demo-entretien-garde` : le namespace du serveur de webhook.
- `--cert`, `--key` : le certificat expiré et sa clé, rangés dans un Secret de type TLS.

Déploie le serveur de webhook de test d'agnhost, dont le chemin `/pods` admet les Pods
ordinaires.

```bash
kubectl apply -n demo-entretien-garde -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata: {name: garde}
spec:
  replicas: 2
  selector: {matchLabels: {app: garde}}
  template:
    metadata: {labels: {app: garde}}
    spec:
      containers:
        - name: webhook
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: [webhook, --tls-cert-file=/tls/tls.crt, --tls-private-key-file=/tls/tls.key, --port=8443]
          volumeMounts: [{name: tls, mountPath: /tls, readOnly: true}]
      volumes: [{name: tls, secret: {secretName: garde-tls}}]
---
apiVersion: v1
kind: Service
metadata: {name: garde}
spec:
  selector: {app: garde}
  ports: [{port: 443, targetPort: 8443}]
EOF
```

- `-f -` : lit les manifestes sur l'entrée standard, entre les deux `EOF`.

Déploie ensuite l'application témoin, avant de déclarer le webhook.

```bash
kubectl apply -n demo-entretien-app -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata: {name: paiement}
spec:
  replicas: 3
  progressDeadlineSeconds: 30
  selector: {matchLabels: {app: paiement}}
  template:
    metadata: {labels: {app: paiement}}
    spec:
      containers:
        - name: app
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: [netexec, --http-port=8080]
EOF
```

- `-n demo-entretien-app` : le namespace de l'application témoin.
- `-f -` : le manifeste vient de l'entrée standard ; `progressDeadlineSeconds: 30` raccourcit
  la date limite pour ne pas attendre dix minutes.

Déclare le webhook, limité au namespace de l'application et réglé en `Fail`.

```bash
CA=$(base64 -w0 ca.crt)
kubectl apply -f - <<EOF
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata: {name: demo-entretien-garde-pods}
webhooks:
  - name: pods.garde.kubebank.example
    admissionReviewVersions: ["v1"]
    sideEffects: None
    failurePolicy: Fail
    timeoutSeconds: 5
    namespaceSelector:
      matchLabels: {kubernetes.io/metadata.name: demo-entretien-app}
    rules:
      - {apiGroups: [""], apiVersions: ["v1"], operations: ["CREATE"], resources: ["pods"], scope: Namespaced}
    clientConfig:
      service: {namespace: demo-entretien-garde, name: garde, path: /pods, port: 443}
      caBundle: ${CA}
EOF
```

- `-w0` : écrit le certificat de l'autorité encodé sur une seule ligne, comme l'exige `caBundle`.
- `<<EOF` sans apostrophes : le shell remplace `${CA}` par sa valeur.

Déclenche une livraison, supprime deux des trois Pods pour simuler la perte d'un nœud, lis
les conditions, puis tente le retour arrière. Prédis ce qu'il donnera.

```bash
kubectl -n demo-entretien-app set image deployment/paiement app=registry.k8s.io/e2e-test-images/agnhost:2.52
kubectl -n demo-entretien-app get pods -l app=paiement -o name | head -n 2 | xargs kubectl -n demo-entretien-app delete --wait=false
kubectl -n demo-entretien-app get deploy paiement -o jsonpath='{range .status.conditions[*]}{.type}{"\t"}{.status}{"\t"}{.reason}{"\t"}{.message}{"\n"}{end}'
kubectl -n demo-entretien-app rollout undo deployment/paiement
```

- `set image deployment/paiement app=...` : change l'image du conteneur `app`, ce qui lance un rollout.
- `-l app=paiement -o name` : liste les Pods de l'application par leur label, sous la forme `pod/<nom>`.
- `head -n 2 | xargs ... delete` : garde les deux premiers noms et les passe à `kubectl delete`.
- `--wait=false` : rend la main sans attendre la fin de la suppression.
- `-o jsonpath=...` : affiche chaque condition sur une ligne, champs séparés par des tabulations.
- `rollout undo` : remet le modèle de Pod de la révision précédente. Il affiche aussi un
  avertissement sur l'annotation `last-applied-configuration`, parce que le Deployment a été
  créé par `kubectl apply` ; il est sans effet ici.

Attends une trentaine de secondes : `get deploy paiement` affiche alors `1/3`, et la condition
`Progressing` passe à `ProgressDeadlineExceeded`.

Répare avec un certificat neuf, valable un an.

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout tls.key -out tls.crt \
  -subj "/CN=garde.demo-entretien-garde.svc" -addext "subjectAltName=DNS:garde.demo-entretien-garde.svc"
```

- `-x509` : produit un certificat autosigné plutôt qu'une demande de signature.
- `-newkey rsa:2048` : génère une nouvelle clé RSA de 2048 bits.
- `-nodes` : ne chiffre pas la clé privée.
- `-days 365` : la durée de validité.
- `-keyout`, `-out` : les fichiers de la clé et du certificat.
- `-subj` : le sujet, le nom DNS du Service.
- `-addext` : l'extension `subjectAltName` que l'API server vérifie.

Mets à jour le Secret et le `caBundle`, puis redémarre le serveur.

```bash
kubectl -n demo-entretien-garde create secret tls garde-tls --cert=tls.crt --key=tls.key --dry-run=client -o yaml | kubectl apply -f -
kubectl patch validatingwebhookconfiguration demo-entretien-garde-pods --type=json -p "[{\"op\":\"replace\",\"path\":\"/webhooks/0/clientConfig/caBundle\",\"value\":\"$(base64 -w0 tls.crt)\"}]"
kubectl -n demo-entretien-garde rollout restart deployment/garde
```

- `--dry-run=client -o yaml` : fabrique le Secret sans l'envoyer et l'écrit en YAML, que `kubectl apply -f -` applique.
- `--type=json -p` : un patch JSON qui remplace le seul champ `caBundle`.
- `rollout restart` : recrée les Pods du serveur, qui relisent le Secret.

Sur le laboratoire, les Pods de `paiement` sont revenus à trois sans autre geste, entre une
trentaine de secondes et deux minutes après la réparation selon les essais. Nettoie ensuite, en retirant le webhook en premier pour qu'il ne
bloque plus rien.

```bash
kubectl delete validatingwebhookconfiguration demo-entretien-garde-pods
kubectl delete namespace demo-entretien-garde demo-entretien-app
```

- `delete validatingwebhookconfiguration` : retire la configuration du webhook ; l'API server cesse de l'appeler.

## Grille d'évaluation

| Critère | Insuffisant | Attendu | Au-dessus du niveau |
|---|---|---|---|
| Reconstruction des faits | Raconte une histoire que la main courante ne dit pas. | Relie chaque étape à une ligne de la main courante ou d'une sortie. | Explique la panne latente entre 22:05 et 23:05. |
| Déclencheur et causes | Accuse la livraison ou le nœud perdu. | Sépare déclencheurs et causes de fond. | Montre pourquoi le retour arrière ne pouvait pas marcher. |
| Garde-fous | Propose `Ignore` partout. | Cite surveillance de l'échéance, alerte sur les échecs d'appel, portée réduite. | Propose la ValidatingAdmissionPolicy et un plan de migration mesuré. |
| Conduite de l'après | Liste vague, ou recherche d'un fautif. | Actions classées avec propriétaire, rapport sans coupable. | Cite ce qui a eu de la chance et prévoit la relecture du rapport. |

## Ce que le jury retient

Le jury retient surtout la discipline du raisonnement : un candidat qui revient sans cesse aux
faits écrits, qui nomme la panne latente et qui explique l'échec du retour arrière a compris
l'incident. Il retient ensuite le ton : la revue d'incident est un exercice collectif, et un
senior qui écrit « le processus permettait » plutôt que « untel a oublié » montre qu'il saura
animer ces revues sans que l'équipe cache ses erreurs.

## Sources

- #link https://sre.google/sre-book/postmortem-culture/#googles-postmortem-philosophy — Site Reliability Engineering, chapitre « Postmortem Culture », section « Google's Postmortem Philosophy » : un rapport sans recherche de coupable cherche les causes sans accuser personne et suppose que chacun a agi de bonne foi ; la peur de la punition fait cacher les problèmes.
- #link https://sre.google/sre-book/postmortem-culture/#best-practice-no-postmortem-left-unreviewed — Même chapitre, section « Best Practice: No Postmortem Left Unreviewed » : un rapport non relu « might as well never have existed ».
- #link https://sre.google/sre-book/example-postmortem/ — Site Reliability Engineering, annexe « Example Postmortem » : les rubriques d'un rapport (résumé, impact, causes, déclencheur, résolution, détection, actions typées avec propriétaire, leçons, chance, chronologie).
