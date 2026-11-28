---
id: dbg-502-rollout
titre: "5 % de 502 à chaque déploiement : quelle est la cause et comment la corriges-tu ?"
niveau: 4
tags: [depannage, rollout, readiness, prestop]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre les deux fenêtres où un proxy envoie du trafic à un Pod qui ne
peut pas répondre : au démarrage du nouveau Pod et à l'arrêt de l'ancien. Il attend une
mesure avant et après la correction, pas une conviction. La réponse qui inquiète est
« on augmente `maxUnavailable` à zéro », qui ne touche à aucune des deux fenêtres.

## Réponse en 30 secondes

Pendant un rollout, deux moments produisent des 502. Au démarrage, un Pod sans readiness
probe est déclaré prêt dès que son conteneur tourne, avant que l'application écoute :
le proxy lui envoie des requêtes qui échouent. À l'arrêt, le kubelet envoie SIGTERM au
moment où le proxy et kube-proxy apprennent la suppression du Pod ; s'il s'arrête tout
de suite, les requêtes encore en route tombent sur un port fermé. Je corrige le premier
par une readiness probe qui teste vraiment l'application, et le second par un `preStop`
qui fait attendre quelques secondes avant SIGTERM. Je le prouve en mesurant le taux
d'erreur sous trafic, avant et après.

## Comprendre

Dans le laboratoire, le Deployment `vitrine` a quatre Pods derrière un reverse proxy
nginx, placé dans le même namespace : il reçoit les requêtes HTTP et les relaie au
Service. L'application met huit secondes à ouvrir son port, et sort aussitôt quand elle
reçoit SIGTERM. Dans le relevé du laboratoire, pendant un rollout sous une quinzaine de
requêtes par seconde, 98 requêtes sur 952 ont reçu un 502, soit plus de 10 %.

```diagram
type: sequence
caption: Les deux fenêtres d'erreur. Le nouveau Pod reçoit du trafic avant d'écouter ; l'ancien ferme son port avant que le réseau l'ait oublié.
actors: [proxy, nouveau Pod, kubelet, ancien Pod]
steps:
  - "kubelet -> nouveau Pod: démarre le conteneur"
  - "note nouveau Pod: Ready sans sonde, port fermé 8 s"
  - "proxy => nouveau Pod: requête : 502"
  - "== l'ancien Pod est supprimé =="
  - "kubelet -> ancien Pod: SIGTERM"
  - "note ancien Pod: sort aussitôt"
  - "proxy => ancien Pod: requête en route : 502"
  - "note proxy: kube-proxy retire l'adresse, trop tard"
```

La première fenêtre vient de la readiness. Un Pod entre dans l'EndpointSlice de son
Service, la liste des adresses vers lesquelles kube-proxy répartit le trafic, dès qu'il
est `Ready`. Sans readiness probe, il est `Ready` dès que son conteneur démarre. Le
Deployment le compte aussi comme disponible et supprime un ancien Pod. Pendant huit
secondes, des requêtes sont donc envoyées sur un port où rien n'écoute, et le proxy
répond 502, Bad Gateway, parce que sa connexion vers le Pod est refusée. Une readiness
probe sur `/healthz` retarde l'entrée dans la liste jusqu'à ce que l'application réponde.

La seconde fenêtre vient de l'arrêt. Quand un Pod est supprimé, deux choses se passent
en parallèle : le kubelet lance l'arrêt du conteneur, et le contrôleur des EndpointSlices
retire l'adresse, ce que kube-proxy apprend et applique sur chaque nœud un peu plus tard.
Rien n'ordonne ces deux chemins. Si l'application sort à la réception de SIGTERM, les requêtes
envoyées pendant ce délai de propagation échouent. Le crochet `preStop`, exécuté par le
kubelet avant SIGTERM, comble ce délai : avec l'action `sleep` de cinq secondes, le Pod
continue de servir le temps que tout le monde l'oublie.

Les deux corrections ensemble ont ramené les erreurs à zéro dans ce relevé : 999
requêtes, toutes en 200, pendant un rollout identique. C'est une mesure, pas une
garantie : la pause couvre un délai de propagation qui varie, et les séries de mesures
de [[prod-zero-interruption]] montrent une forte baisse des échecs plutôt qu'une
disparition. Le délai de grâce
par défaut, 30 secondes, englobe la pause de `preStop` ; une pause plus longue demande
d'allonger `terminationGracePeriodSeconds`.

## Vérifie-le toi-même

Crée le Deployment fautif, son Service, un reverse proxy nginx placé devant lui, et un
Pod qui enverra la charge. Tout tient dans le namespace de la question : le laboratoire
n'a besoin d'aucun composant installé en plus.

```bash
kubectl create namespace demo-dbg-502
kubectl apply -n demo-dbg-502 -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vitrine
spec:
  replicas: 4
  selector:
    matchLabels: {app: vitrine}
  template:
    metadata:
      labels: {app: vitrine}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "sleep 8; exec /agnhost netexec --http-port=8080"]
---
apiVersion: v1
kind: Service
metadata:
  name: vitrine
spec:
  selector: {app: vitrine}
  ports:
  - port: 80
    targetPort: 8080
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: proxy
data:
  default.conf: |
    server {
      listen 8080;
      location / {
        proxy_pass http://vitrine.demo-dbg-502.svc.cluster.local;
      }
    }
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: proxy
spec:
  replicas: 1
  selector:
    matchLabels: {app: proxy}
  template:
    metadata:
      labels: {app: proxy}
    spec:
      containers:
      - name: nginx
        image: docker.io/library/nginx:1.27-alpine
        ports:
        - containerPort: 8080
        volumeMounts:
        - {name: conf, mountPath: /etc/nginx/conf.d}
      volumes:
      - name: conf
        configMap: {name: proxy}
---
apiVersion: v1
kind: Service
metadata:
  name: proxy
spec:
  selector: {app: proxy}
  ports:
  - port: 80
    targetPort: 8080
---
apiVersion: v1
kind: Pod
metadata: {name: charge}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-dbg-502 rollout status deployment/vitrine
kubectl -n demo-dbg-502 rollout status deployment/proxy --timeout=120s
```

- `-n demo-dbg-502` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard.
- `sleep 8; exec ...` : attend huit secondes avant de lancer le serveur, comme une
  application lente à démarrer.
- `--http-port=8080` : le port du serveur de test.
- `proxy_pass` : la directive nginx qui relaie chaque requête vers le Service `vitrine`.
- `--timeout=120s` : laisse deux minutes pour tirer l'image nginx.

Le rollout est annoncé terminé avant que les serveurs écoutent : c'est déjà le défaut.
Après une dizaine de secondes, vérifie que le proxy répond.

```bash
kubectl -n demo-dbg-502 exec charge -- curl -s -o /dev/null -w '%{http_code}\n' http://proxy/hostname
```

- `curl -s` : n'affiche ni progression ni erreur.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{http_code}\n'` : affiche seulement le code HTTP.

```console
200
```

Dans un premier terminal, envoie des requêtes en continu pendant une minute, avec une
pause de 50 ms entre deux, et compte les codes obtenus.

```bash
kubectl -n demo-dbg-502 exec charge -- sh -c 'end=$(($(date +%s)+60)); while [ $(date +%s) -lt $end ]; do curl -s -o /dev/null -w "%{http_code}\n" -m 2 http://proxy/hostname; sleep 0.05; done | sort | uniq -c'
```

- `sh -c '...'` : fait exécuter la boucle par le shell du Pod ; `[ $(date +%s) -lt $end ]`
  reste vrai tant que l'heure courante, en secondes, est inférieure à l'heure de fin,
  avec `-lt` pour « plus petit que ».
- `-m 2` : abandonne une requête après deux secondes, notée `000`.
- `sleep 0.05` : une pause de 50 ms entre deux requêtes.
- `sort | uniq -c` : regroupe les codes identiques et les compte.

Cinq secondes plus tard, dans un second terminal, lance un rollout. Prédis le
pourcentage d'erreurs.

```bash
kubectl -n demo-dbg-502 rollout restart deployment/vitrine
kubectl -n demo-dbg-502 rollout status deployment/vitrine
```

```console
      1 000
    853 200
     98 502
```

Plus de 10 % de 502 en une minute, et une requête sans réponse. Écris le correctif dans
un fichier : une readiness probe sur `/healthz` et une pause `preStop` de cinq secondes.

```bash
cat > correctif.yaml <<'EOF'
spec:
  template:
    spec:
      containers:
      - name: web
        readinessProbe:
          httpGet: {path: /healthz, port: 8080}
          periodSeconds: 2
        lifecycle:
          preStop:
            sleep: {seconds: 5}
EOF
kubectl -n demo-dbg-502 patch deployment vitrine --patch-file correctif.yaml
kubectl -n demo-dbg-502 rollout status deployment/vitrine
```

- `--patch-file correctif.yaml` : lit le patch dans ce fichier ; sans `--type`, c'est un
  patch stratégique, qui fusionne le conteneur `web` par son nom.

Relance exactement la même mesure : la charge dans le premier terminal, puis le
`rollout restart` dans le second.

```console
    999 200
```

Aucune erreur. Supprime le namespace et le fichier.

```bash
kubectl delete namespace demo-dbg-502
rm correctif.yaml
```

## Idée reçue

« Avec `maxUnavailable: 0`, un rollout ne coupe jamais le trafic. » Ce réglage garantit
qu'on ne descend jamais sous quatre Pods prêts, mais il fait confiance à la readiness :
sans sonde, un Pod qui n'écoute pas compte comme prêt. Et il ne change rien à l'arrêt,
où l'ancien Pod ferme son port avant que le réseau l'ait retiré. Les deux fenêtres
restent ouvertes.

## Relances probables

- **Pourquoi ne pas gérer SIGTERM dans l'application, plutôt qu'un `preStop` ?**
  L'application doit le gérer, en finissant ses requêtes en cours. Mais si elle ferme
  son port dès SIGTERM, le délai de propagation reste : la pause est là pour le couvrir,
  comme le détaille [[pod-arret-sans-perte]].
- **Le Deployment reste bloqué après l'ajout de la sonde.** C'est que la sonde échoue :
  le rollout attend des Pods prêts, comme dans [[wl-rollout-bloque]].
- **Comment mesures-tu cela en production ?** Par le taux de réponses 5xx du proxy placé
  devant l'application, découpé par version, sur la fenêtre du rollout, et par les
  métriques de requêtes annulées de l'application.

## Ce qui distingue une réponse senior

Un senior chiffre le problème avant de le corriger : dans le relevé du laboratoire, 98
erreurs sur 952 requêtes, puis zéro sur 999, avec la même charge et le même rollout. Il
sait que l'arrêt et la mise à jour des endpoints sont deux chemins parallèles sans ordre garanti, et que la
pause de `preStop` est une estimation du délai de propagation, pas une garantie : elle
se règle sur le délai observé entre la suppression d'un Pod et l'arrêt du trafic vers
lui. Il vérifie enfin que la
readiness teste la vraie capacité à servir, pas seulement un port ouvert.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-probes — Pod Lifecycle, section « Container probes » : la readiness probe décide si le conteneur reçoit du trafic des Services.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/ — Pod Termination : le kubelet exécute `preStop` avant d'envoyer SIGTERM, dans le délai de grâce de 30 secondes par défaut, pendant que le Pod est retiré des endpoints.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#hook-handler-implementations — Container Lifecycle Hooks, section « Hook handler implementations » : l'action `sleep`, qui suspend le conteneur pendant la durée donnée ; la section suivante, « Hook handler execution », précise qu'elle est exécutée par le kubelet.
- #link https://kubernetes.io/docs/tutorials/services/pods-and-endpoint-termination-flow/ — Explore Termination Behavior for Pods And Their Endpoints : la mise à jour des endpoints pendant l'arrêt d'un Pod.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_patch/ — kubectl patch : l'option `--patch-file` et le patch stratégique par défaut.
