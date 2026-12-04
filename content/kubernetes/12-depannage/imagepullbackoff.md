---
id: dbg-imagepullbackoff
titre: "Un Pod reste en ImagePullBackOff : que signifie cet état et comment trouves-tu la cause ?"
niveau: 1
tags: [depannage, image, registre, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire le message d'erreur du registre au lieu de deviner. Il
attend aussi la différence entre `ErrImagePull` et `ImagePullBackOff`, que beaucoup de
candidats prennent pour deux pannes différentes. La réponse qui inquiète est « je relance
le Pod », qui ne change rien puisque l'image reste introuvable.

## Réponse en 30 secondes

`ImagePullBackOff` veut dire que le kubelet n'a pas réussi à télécharger l'image du
conteneur et qu'il attend avant de réessayer. `ErrImagePull` est l'échec lui-même,
`ImagePullBackOff` est la pause entre deux essais, et cette pause s'allonge jusqu'à cinq
minutes. Le conteneur n'a jamais démarré, donc il n'y a pas de logs : la cause est dans
les événements du Pod, que j'obtiens avec `kubectl describe pod`. Le message du runtime
distingue les trois causes courantes. `not found` signale un nom ou un tag faux. Une
erreur 401 ou 403 signale un registre privé sans `imagePullSecrets` valide. `no such host`
ou un timeout signale que le nœud ne joint pas le registre. Je corrige l'image ou le
secret, et le kubelet reprend au prochain essai.

## Comprendre

Dans le laboratoire, le Deployment `vitrine` tourne avec l'image `agnhost:2.53`. Quelqu'un
le met à jour vers `agnhost:2.530`, un tag qui n'existe pas. Une minute plus tard, un
nouveau Pod affiche `ImagePullBackOff` et les deux anciens tournent toujours. Le service
n'est pas interrompu, parce que la mise à jour progressive ne retire un ancien Pod que
lorsqu'un nouveau est prêt, et le nouveau ne le sera jamais.

Pour démarrer un conteneur, le kubelet demande au container runtime, ici containerd, de
tirer l'image. Le runtime doit réussir trois choses dans l'ordre, et chacune échoue avec
un message différent.

```diagram
type: sequence
caption: Tirer une image demande de joindre le registre, d'avoir le droit de lire le dépôt, puis de trouver le tag. Chaque échec a son message.
actors: [kubelet, containerd, registre]
steps:
  - "kubelet -> containerd: tire agnhost:2.530"
  - "containerd -> registre: résout le nom et se connecte"
  - "note registre: échec : no such host, timeout"
  - "containerd -> registre: demande le droit de lire le dépôt"
  - "note registre: échec : 401 Unauthorized, 403 Forbidden"
  - "containerd => registre: demande le manifeste du tag"
  - "registre --> containerd: not found"
  - "containerd --> kubelet: erreur"
  - "note kubelet: ErrImagePull, puis ImagePullBackOff"
```

Le kubelet reçoit l'erreur et place le conteneur dans l'état `Waiting` avec la raison
`ErrImagePull`. Il ne réessaie pas tout de suite : il attend un délai qui grandit à chaque
échec, et pendant cette attente la raison devient `ImagePullBackOff`. Les deux mots
décrivent donc la même panne à deux instants. La documentation fixe le plafond de ce délai
à 300 secondes, ce qui a une conséquence pratique : après avoir corrigé un secret, le Pod
peut rester jusqu'à cinq minutes dans cet état avant le prochain essai.

Le message d'erreur complet se lit à deux endroits. Les événements du Pod le contiennent,
et `kubectl describe pod` les affiche. Le champ `status.containerStatuses[].state.waiting`
du Pod le contient aussi, ce qui sert quand les événements ont plus d'une heure et ont été
supprimés par l'API server.

Le diagnostic se fait sur le message, pas sur l'état. Dans le laboratoire, trois images
fausses donnent trois messages. Le tag inexistant renvoie `not found`. Un dépôt privé ou
inexistant sur un registre qui exige une authentification renvoie `403 Forbidden` au
moment de demander le droit de lecture. Un nom de registre qui ne se résout pas renvoie
`no such host`, et il nomme le serveur DNS interrogé : c'est celui du nœud, pas celui du
cluster, parce que c'est le nœud qui télécharge l'image.

Une fois la cause connue, la correction dépend d'elle. Un nom ou un tag faux se corrige
dans le Deployment. Un refus d'authentification demande un Secret de type
`kubernetes.io/dockerconfigjson` référencé par `imagePullSecrets` dans le Pod ou dans son
ServiceAccount. Un registre injoignable se traite sur le nœud : DNS, proxy, pare-feu ou
certificat de l'autorité qui a signé le registre.

## Vérifie-le toi-même

Crée d'abord deux Pods dont l'image ne peut pas être tirée, pour deux raisons différentes,
puis un Deployment sain que tu casseras ensuite.

```bash
kubectl -n demo-dbg run prive --image=ghcr.io/kubebank-inexistant/app:1.0
kubectl -n demo-dbg run faute --image=registre.invalid/app:1.0
kubectl -n demo-dbg create deployment vitrine --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-dbg rollout status deployment/vitrine
```

- `-n demo-dbg` : le namespace de travail, à créer avec `kubectl create namespace demo-dbg`.
- `run prive --image=...` : crée un Pod nommé `prive` avec cette image.
- `--replicas=2` : deux Pods pour le Deployment.
- `--` : ce qui suit est la commande du conteneur ; `--http-port=8080` est le port
  d'écoute du serveur de test.

Mets à jour l'image avec un tag fautif, attends une minute et regarde les Pods. Prédis
combien de Pods tournent encore.

```bash
kubectl -n demo-dbg set image deployment/vitrine agnhost=registry.k8s.io/e2e-test-images/agnhost:2.530
kubectl -n demo-dbg get pods -l app=vitrine
```

- `set image deployment/vitrine agnhost=...` : remplace l'image du conteneur nommé
  `agnhost` dans le modèle de Pod du Deployment.
- `-l app=vitrine` : ne liste que les Pods qui portent ce label.

```console
NAME                       READY   STATUS             RESTARTS   AGE
vitrine-6d84b8d99f-4p2cf   0/1     ImagePullBackOff   0          50s
vitrine-7b89b6b655-h2kts   1/1     Running            0          50s
vitrine-7b89b6b655-wclxb   1/1     Running            0          50s
```

Les deux anciens Pods servent toujours. Lis les événements du nouveau, en remplaçant le
nom par celui que tu as obtenu.

```bash
kubectl -n demo-dbg describe pod vitrine-6d84b8d99f-4p2cf
```

```console
Events:
  Type     Reason     Age                From               Message
  ----     ------     ----               ----               -------
  Normal   Scheduled  50s                default-scheduler  Successfully assigned demo-dbg/vitrine-6d84b8d99f-4p2cf to kubebank-worker2
  Normal   BackOff    23s (x2 over 48s)  kubelet            spec.containers{agnhost}: Back-off pulling image "registry.k8s.io/e2e-test-images/agnhost:2.530"
  Warning  Failed     23s (x2 over 48s)  kubelet            spec.containers{agnhost}: Error: ImagePullBackOff
  Normal   Pulling    11s (x3 over 49s)  kubelet            spec.containers{agnhost}: Pulling image "registry.k8s.io/e2e-test-images/agnhost:2.530"
  Warning  Failed     11s (x3 over 49s)  kubelet            spec.containers{agnhost}: Failed to pull image "registry.k8s.io/e2e-test-images/agnhost:2.530": rpc error: code = NotFound desc = failed to pull and unpack image "registry.k8s.io/e2e-test-images/agnhost:2.530": failed to resolve reference "registry.k8s.io/e2e-test-images/agnhost:2.530": registry.k8s.io/e2e-test-images/agnhost:2.530: not found
  Warning  Failed     11s (x3 over 49s)  kubelet            spec.containers{agnhost}: Error: ErrImagePull
```

En 49 secondes le kubelet a tenté trois fois (`Pulling`, x3) et attendu deux fois
(`BackOff`, x2). Le message utile est le plus long : `not found`. Le même texte est
enregistré dans l'état du Pod.

```bash
kubectl -n demo-dbg get pod vitrine-6d84b8d99f-4p2cf -o jsonpath='{.status.containerStatuses[0].state}{"\n"}'
```

- `-o jsonpath='{...}{"\n"}'` : n'affiche que l'état du premier conteneur, suivi d'un
  retour à la ligne.

```console
{"waiting":{"message":"Back-off pulling image \"registry.k8s.io/e2e-test-images/agnhost:2.530\": ErrImagePull: rpc error: code = NotFound desc = failed to pull and unpack image \"registry.k8s.io/e2e-test-images/agnhost:2.530\": failed to resolve reference \"registry.k8s.io/e2e-test-images/agnhost:2.530\": registry.k8s.io/e2e-test-images/agnhost:2.530: not found","reason":"ImagePullBackOff"}}
```

Compare avec les deux Pods créés au début. Même état dans `kubectl get pods`, deux autres
causes dans le message.

```bash
kubectl -n demo-dbg events --for pod/prive --types=Warning
kubectl -n demo-dbg events --for pod/faute --types=Warning
```

- `--for pod/prive` : ne garde que les événements de cet objet.
- `--types=Warning` : ne garde que les événements de type `Warning`.

```console
LAST SEEN            TYPE      REASON   OBJECT      MESSAGE
15s (x4 over 103s)   Warning   Failed   Pod/prive   Failed to pull image "ghcr.io/kubebank-inexistant/app:1.0": failed to pull and unpack image "ghcr.io/kubebank-inexistant/app:1.0": failed to resolve reference "ghcr.io/kubebank-inexistant/app:1.0": failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://ghcr.io/token?scope=repository%3Akubebank-inexistant%2Fapp%3Apull&service=ghcr.io: 403 Forbidden
LAST SEEN           TYPE      REASON   OBJECT      MESSAGE
14s (x4 over 99s)   Warning   Failed   Pod/faute   Failed to pull image "registre.invalid/app:1.0": failed to pull and unpack image "registre.invalid/app:1.0": failed to resolve reference "registre.invalid/app:1.0": failed to do request: Head "https://registre.invalid/v2/app/manifests/1.0": dial tcp: lookup registre.invalid on 172.20.0.1:53: no such host
```

Le premier échoue à l'autorisation, le second à la résolution du nom, auprès du DNS
`172.20.0.1` qui est celui du nœud. Le déploiement, lui, est bloqué et le dit.

```bash
kubectl -n demo-dbg rollout status deployment/vitrine --timeout=5s
```

- `--timeout=5s` : abandonne l'attente après cinq secondes, avec un code de retour non nul.

```console
Waiting for deployment "vitrine" rollout to finish: 1 out of 2 new replicas have been updated...
error: timed out waiting for the condition
```

Corrige le tag, vérifie que le déploiement se termine, puis nettoie.

```bash
kubectl -n demo-dbg set image deployment/vitrine agnhost=registry.k8s.io/e2e-test-images/agnhost:2.53
kubectl -n demo-dbg rollout status deployment/vitrine
kubectl -n demo-dbg delete deployment vitrine
kubectl -n demo-dbg delete pod prive faute
```

```console
deployment.apps/vitrine image updated
deployment "vitrine" successfully rolled out
```

## Idée reçue

« `ImagePullBackOff` veut dire que l'image n'existe pas. » L'état dit seulement que le
téléchargement a échoué et que le kubelet patiente. Dans l'expérience, trois causes sans
rapport donnent exactement le même état : un tag inexistant, un refus d'autorisation et un
registre introuvable. Seul le message de l'événement les distingue, et la correction n'est
pas la même.

## Relances probables

- **L'image existe et tu la tires depuis ton poste. Pourquoi le nœud échoue-t-il ?** Parce
  que ce n'est pas la même machine ni la même identité. Le nœud utilise son propre DNS, son
  propre accès réseau et les identifiants de `imagePullSecrets`, pas ceux de ton `docker login`.
- **Le Pod démarre sur un nœud et échoue sur un autre avec la même image.** L'image était
  déjà présente sur le premier nœud, et la politique `IfNotPresent` a évité le
  téléchargement. Le second nœud doit la tirer et révèle le problème d'accès. Les règles
  de téléchargement sont détaillées dans [[pod-image-pull]].
- **Le rollout est bloqué par cette image fausse, que fais-tu en production ?** Les anciens
  Pods servent encore, donc rien ne presse : je corrige l'image ou je reviens en arrière
  avec `kubectl rollout undo`. La démarche est dans [[wl-rollout-bloque]].
- **Par quelle commande commences-tu face à un Pod en panne ?** Par `kubectl get pods`,
  dont la colonne STATUS désigne la commande suivante, comme le détaille [[dbg-methode]].

## Sources

- #link https://kubernetes.io/docs/concepts/containers/images/#imagepullbackoff — Images, section « ImagePullBackOff » : le sens de l'état, le délai croissant entre les essais et son plafond de 300 secondes.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-state-waiting — Pod Lifecycle, section « Waiting » : un conteneur en attente porte une raison, par exemple le téléchargement de l'image.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/#my-pod-stays-waiting — Debug Pods, section « My pod stays waiting » : l'échec du téléchargement de l'image est la cause la plus courante, avec les trois contrôles à faire.
- #link https://kubernetes.io/docs/concepts/containers/images/#using-a-private-registry — Images, section « Using a private registry » : les façons de fournir des identifiants, dont `imagePullSecrets`.
- #link https://kubernetes.io/docs/concepts/containers/images/#image-pull-policy — Images, section « Image pull policy » : avec `IfNotPresent`, l'image n'est tirée que si elle manque sur le nœud.
