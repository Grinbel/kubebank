---
id: prod-zero-interruption
titre: "Comment garantis-tu un déploiement sans aucune requête perdue, de bout en bout ?"
niveau: 4
tags: [rollout, disponibilite, readiness, terminaison]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà mesuré un déploiement sous trafic, ou si tu fais
confiance au mot « rolling update ». Il attend deux moments distincts, l'arrivée d'un Pod
et son départ, avec la course qui se joue à chacun. La réponse qui l'inquiète est « le
rolling update de Kubernetes est sans interruption par défaut ».

## Réponse en 30 secondes

Un déploiement perd des requêtes à deux moments. À l'arrivée, un Pod neuf reçoit du trafic
avant que l'application écoute : une readiness probe l'écarte du Service jusqu'à ce qu'il
réponde, et `maxUnavailable: 0` empêche de retirer un ancien Pod avant cela. Au départ, le
Pod reçoit le signal TERM au moment même où le cluster commence à le retirer des règles
réseau des nœuds : pendant un court instant, du trafic arrive encore sur un processus qui
s'arrête. Un hook `preStop` de quelques secondes retarde le signal, et l'application doit
finir ses requêtes en cours dans le délai de grâce. Je ne promets pas zéro sur la foi du
manifeste : je mesure les erreurs pendant un rollout sous charge.

## Comprendre

Dans le laboratoire, un Deployment `web` de trois réplicas sert une application qui met
cinq secondes à démarrer. Un client envoie une vingtaine de requêtes par seconde au Service
pendant soixante secondes, et tu relances le Deployment pendant ce temps. Le même rollout,
mesuré avec trois configurations, donne trois résultats. Ce sont des relevés d'un soir sur
le laboratoire, pas des garanties : une seconde série a donné 78 puis 5 erreurs au lieu
de 108 puis 1.

| Configuration | Requêtes réussies | Requêtes en erreur |
|---|---|---|
| Aucune sonde, aucun hook | 965 | 108 |
| Readiness probe | 1037 | 1 |
| Readiness probe et hook `preStop` de 5 secondes | 1064 | 0 |

Les 108 erreurs de la première ligne viennent de l'arrivée des Pods. Sans readiness probe,
un Pod est déclaré prêt dès que son conteneur a démarré. Le Service lui envoie donc du
trafic pendant les cinq secondes où l'application n'écoute pas encore, et le Deployment,
qui le croit prêt, retire un ancien Pod à sa place. La readiness probe corrige les deux
effets : le Pod neuf n'entre dans les destinations du Service qu'après une réponse, et le
rollout attend ce moment pour continuer.

Les erreurs restantes de la deuxième ligne viennent du départ des Pods, et elles sont plus difficiles à voir
parce qu'aucun réglage du Deployment ne les concerne. Quand un Pod est supprimé, deux
chaînes démarrent en même temps, sans se coordonner.

```diagram
type: sequence
caption: Sans l'étape 2, le signal TERM de l'étape 5 part avant que les nœuds aient retiré l'adresse du Pod, et des requêtes arrivent sur un processus arrêté.
actors: [kube-apiserver, kubelet, conteneur, kube-proxy]
steps:
  - "note kube-apiserver: le Pod est marqué en cours de suppression"
  - "kube-apiserver -> kubelet: watch : Pod à arrêter"
  - "kubelet => conteneur: preStop : attend 5 secondes"
  - "kube-apiserver -> kube-proxy: watch : adresse non prête"
  - "kube-proxy -> kube-proxy: retire l'adresse des règles"
  - "== 5 secondes plus tard =="
  - "kubelet -> conteneur: signal TERM"
  - "note conteneur: finit ses requêtes, puis s'arrête"
```

D'un côté, le kubelet du nœud lance l'arrêt du conteneur. De l'autre, le control plane
marque l'adresse du Pod comme non prête dans l'EndpointSlice, l'objet qui liste les
destinations d'un Service, puis le `kube-proxy` de chaque nœud retire cette adresse de ses
règles. La seconde chaîne traverse l'API et tous les nœuds : elle finit souvent après la
première. Si le processus s'arrête dès le signal TERM, les requêtes envoyées entre-temps
échouent.

Le hook `preStop` inverse l'ordre d'arrivée. Le kubelet l'exécute avant d'envoyer TERM :
une action `sleep` de cinq secondes laisse le Pod servir normalement pendant que les nœuds
mettent leurs règles à jour. Le délai de grâce, `terminationGracePeriodSeconds`, doit
couvrir le hook plus l'arrêt de l'application, sinon le conteneur est tué avant d'avoir
fini. Le côté application de cet arrêt est détaillé dans [[pod-arret-sans-perte]].

## Vérifie-le toi-même

Déploie l'application lente, sans sonde ni hook, et son Service.

```bash
kubectl create namespace demo-prod-rollout
kubectl apply -n demo-prod-rollout -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          command: ["sh", "-c", "sleep 5; exec /agnhost netexec --http-port=8080"]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
    - {port: 80, targetPort: 8080}
EOF
kubectl -n demo-prod-rollout rollout status deployment/web
```

- `-n demo-prod-rollout` : le namespace de l'expérience.
- `-f -` : lit les manifestes sur l'entrée standard, entre les deux `EOF`.

Lance le client, puis relance le Deployment dès que le client tourne. Prédis le nombre
d'erreurs avant de lire le résultat.

```bash
kubectl -n demo-prod-rollout run charge --restart=Never --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- sh -c 'ok=0; ko=0; end=$(( $(date +%s) + 60 )); while [ $(date +%s) -lt $end ]; do if curl -sf -o /dev/null --max-time 1 http://web/hostname; then ok=$((ok+1)); else ko=$((ko+1)); fi; sleep 0.05; done; echo "ok=$ok ko=$ko"'
kubectl -n demo-prod-rollout wait --for=condition=Ready pod/charge --timeout=30s
kubectl -n demo-prod-rollout rollout restart deployment/web
kubectl -n demo-prod-rollout wait --for=jsonpath='{.status.phase}'=Succeeded pod/charge --timeout=90s
kubectl -n demo-prod-rollout logs charge
```

- `--restart=Never` : crée un Pod simple, qui ne redémarre pas quand le script se termine.
- `--image=...` : l'image agnhost contient `curl` et un shell.
- `--command --` : ce qui suit remplace la commande de l'image.
- `sh -c '...'` : `-c` fait exécuter au shell le script entre apostrophes, une boucle de
  soixante secondes qui compte les succès dans `ok` et les échecs dans `ko`.
- `-lt` : l'opérateur « inférieur à » du test, qui arrête la boucle à l'heure de fin.
- `-sf` : `-s` rend curl silencieux, `-f` lui fait rendre un code d'erreur sur une réponse HTTP d'échec.
- `-o /dev/null` : jette le corps de la réponse ; `--max-time 1` : abandonne après une seconde.
- `--for=condition=Ready` : attend que le Pod client tourne ; `--timeout=30s` borne l'attente.
- `--for=jsonpath='{.status.phase}'=Succeeded` : attend la fin du script.

```console
pod/charge created
pod/charge condition met
deployment.apps/web restarted
pod/charge condition met
ok=965 ko=108
```

Ajoute la readiness probe. Le patch déclenche lui-même un rollout : attends sa fin et une
dizaine de secondes de plus, le temps que les anciens Pods disparaissent.

```bash
kubectl -n demo-prod-rollout delete pod charge
kubectl -n demo-prod-rollout patch deployment web --patch-file /dev/stdin <<'EOF'
spec:
  template:
    spec:
      containers:
        - name: web
          readinessProbe:
            httpGet: {path: /healthz, port: 8080}
            periodSeconds: 1
EOF
kubectl -n demo-prod-rollout rollout status deployment/web
```

- `--patch-file /dev/stdin` : lit le fragment à fusionner dans le Deployment sur l'entrée
  standard ; seuls les champs cités changent.

Rejoue alors le bloc du client, à l'identique. Le résultat relevé :

```console
ok=1037 ko=1
```

Ajoute enfin le hook `preStop`, attends de la même façon, et rejoue le bloc du client une
troisième fois.

```bash
kubectl -n demo-prod-rollout delete pod charge
kubectl -n demo-prod-rollout patch deployment web --patch-file /dev/stdin <<'EOF'
spec:
  template:
    spec:
      containers:
        - name: web
          lifecycle:
            preStop:
              sleep: {seconds: 5}
EOF
kubectl -n demo-prod-rollout rollout status deployment/web
```

```console
ok=1064 ko=0
```

Tes nombres différeront, parce que les erreurs dépendent d'une course : sans sonde, on
en compte des dizaines à une centaine ; avec la sonde seule, de zéro à quelques unités.
Zéro avec le hook n'est pas une garantie, c'est ce que deux séries ont relevé. Supprime le namespace pour finir.

```bash
kubectl delete namespace demo-prod-rollout
```

## Idée reçue

« `maxUnavailable: 0` suffit à garantir zéro interruption. » Ce réglage dit seulement au
Deployment de ne pas retirer un ancien Pod avant qu'un nouveau soit prêt. Il ne vaut que
ce que vaut le mot « prêt » : sans readiness probe, un Pod est prêt dès que son conteneur
démarre. Dans l'expérience, la valeur par défaut de 25 % arrondie à l'entier inférieur
donnait déjà zéro pour trois réplicas, et 108 requêtes ont pourtant échoué.

## Relances probables

- **Pourquoi ne pas traiter le signal TERM dans l'application plutôt qu'un `sleep` ?** Les
  deux se complètent. L'application doit finir ses requêtes en cours à la réception de
  TERM. Le `sleep` couvre le temps où des requêtes neuves arrivent encore, ce que
  l'application ne peut pas savoir seule.
- **Et les connexions longues, gRPC ou WebSocket ?** Retirer l'adresse des règles n'agit
  que sur les connexions nouvelles. Une connexion déjà ouverte reste attachée au Pod
  jusqu'à ce que l'application la ferme : c'est à elle de demander au client de se reconnecter.
- **Que se passe-t-il si la nouvelle version ne devient jamais prête ?** Le rollout
  s'arrête de lui-même, les anciens Pods continuent de servir, et le Deployment finit par
  signaler un dépassement de délai, comme le décrit [[wl-rollout-bloque]].
- **Comment le Deployment choisit-il son rythme ?** Par `maxSurge` et `maxUnavailable`,
  détaillés dans [[wl-rolling-update]].

## Ce qui distingue une réponse senior

Une réponse senior dimensionne le délai au lieu de recopier « cinq secondes ». Le délai de
grâce par défaut est de 30 secondes et couvre le hook et l'arrêt : un `preStop` de 5
secondes laisse 25 secondes aux requêtes en cours, et un traitement plus long impose
d'augmenter `terminationGracePeriodSeconds`. Derrière un load balancer externe, elle ne
suppose pas que cinq secondes suffisent : le retrait d'une cible passe alors par un système
de plus, et le `sleep` se règle sur le délai de retrait mesuré, pas sur une valeur recopiée, ce
qu'illustre [[dbg-502-rollout]].
Elle rappelle aussi qu'une readiness probe qui répond vrai trop tôt déplace le problème
sans le résoudre, et que `minReadySeconds`, qui vaut zéro par défaut, impose un temps
d'observation avant de compter un Pod comme disponible. Elle termine par la mesure : un
nombre d'erreurs relevé pendant un rollout sous charge, et non une lecture du manifeste.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : le kubelet exécute le hook `preStop` puis envoie TERM, pendant que le control plane retire le Pod des EndpointSlices « at the same time » ; délai de grâce de 30 secondes par défaut.
- #link https://kubernetes.io/docs/tutorials/services/pods-and-endpoint-termination-flow/ — Explore Termination Behavior for Pods And Their Endpoints : le tutoriel officiel qui montre un Pod en terminaison et l'état de son adresse dans l'EndpointSlice.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#conditions — EndpointSlices, section « Conditions » : les conditions `ready`, `serving` et `terminating` d'une adresse, et leur usage par les proxys de Service.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/ — Container Lifecycle Hooks : le hook `preStop` doit se terminer avant l'envoi du signal TERM, et le délai de grâce couvre le hook et l'arrêt.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#max-unavailable — Deployments, section « Max Unavailable » : valeur par défaut de 25 %, convertie en nombre de Pods par arrondi à l'entier inférieur.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#min-ready-seconds — Deployments, section « Min Ready Seconds » : le temps pendant lequel un Pod neuf doit rester prêt avant d'être compté comme disponible.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#readiness-probe — Liveness, Readiness, and Startup Probes, section « Readiness probe » : un Pod qui échoue à sa readiness probe est retiré des destinations des Services.
