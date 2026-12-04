---
id: dbg-metriques-qui-mesure
titre: "metrics-server, kube-state-metrics, cAdvisor, Prometheus : qui mesure quoi ?"
niveau: 3
tags: [depannage, metriques, metrics-server, prometheus]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais d'où vient un chiffre avant de t'y fier. Il attend trois
familles distinctes : la consommation des conteneurs, mesurée par le kubelet ; l'état
des objets, lu dans l'API ; et le stockage dans le temps, assuré par Prometheus. La
réponse qui inquiète est « metrics-server, c'est notre monitoring », alors qu'il ne garde
aucun historique.

## Réponse en 30 secondes

cAdvisor est intégré au kubelet et lit dans les cgroups la consommation de chaque
conteneur : CPU, mémoire, disque, réseau. Le kubelet publie ces chiffres sur plusieurs
points d'accès. metrics-server relève toutes les quinze secondes un résumé CPU et
mémoire auprès de chaque kubelet et le sert par l'API `metrics.k8s.io`, pour `kubectl top`
et l'autoscaling ; il ne garde que la dernière valeur. kube-state-metrics ne mesure rien
sur les nœuds : il lit l'API et transforme l'état des objets en métriques, comme un Pod
non prêt ou un Deployment incomplet. Prometheus, enfin, va chercher ces métriques à
intervalle régulier et les stocke dans le temps, ce qui permet les graphes et les
alertes.

## Comprendre

Dans le laboratoire, `kubectl top pod` affiche 1m de CPU et 6 Mio de mémoire pour le Pod
`sain`. Cette valeur traverse trois composants avant d'arriver dans ton terminal, et la
connaître évite deux erreurs : croire qu'elle est instantanée, et croire qu'on peut y
lire le passé.

```diagram
type: blocks
caption: Deux chaînes séparées. metrics-server sert le présent à kubectl top et à l'autoscaler ; Prometheus garde l'historique de tout ce qu'il relève.
nodes:
  - {id: cg, label: cgroups, sub: "noyau du nœud", at: [1, 1]}
  - {id: kubelet, label: kubelet + cAdvisor, sub: "points d'accès /metrics/*", at: [2, 1], style: accent}
  - {id: ms, label: metrics-server, sub: "dernière valeur", at: [3, 1]}
  - {id: api, label: kube-apiserver, sub: "metrics.k8s.io et objets", at: [4, 1]}
  - {id: ksm, label: kube-state-metrics, sub: "état des objets", at: [4, 2]}
  - {id: prom, label: Prometheus, sub: "séries dans le temps", at: [2, 2], style: store}
edges:
  - cg -> kubelet: lit
  - kubelet -> ms: toutes les 15 s
  - ms -> api: sert
  - api -> ksm: watch des objets
  - kubelet -> prom: scrape
  - ksm -> prom: scrape
```

cAdvisor, pour Container Advisor, est une bibliothèque intégrée au kubelet. Elle lit les
fichiers des cgroups, les groupes de contrôle par lesquels le noyau compte et borne les
ressources de chaque conteneur. Le kubelet expose ces mesures sur deux points d'accès.
`/metrics/cadvisor` donne le détail complet, plus d'un millier de séries par nœud : le
laboratoire neuf en a compté 1 079 sur le worker qui portait le Pod. `/metrics/resource` n'en
donne qu'un résumé : CPU, mémoire et heure de démarrage par conteneur et par Pod. Les deux se lisent par
l'API server, qui relaie la requête vers le kubelet du nœud.

metrics-server relève `/metrics/resource` sur chaque kubelet, toutes les quinze secondes
dans le laboratoire, et garde la dernière valeur en mémoire. Il s'enregistre comme une
API agrégée : l'API server lui transmet les requêtes du groupe `metrics.k8s.io`. Le CPU
qu'il sert est un débit, calculé sur une fenêtre de quelques secondes à partir d'un
compteur cumulé, d'où le champ `window` de sa réponse. La mémoire est le working set,
en principe la mémoire utilisée que le noyau ne peut pas libérer sous pression. Le projet le dit lui-même : metrics-server sert à l'autoscaling, pas au
monitoring.

kube-state-metrics joue un autre rôle. Il ne parle à aucun kubelet : il suit les objets
dans l'API et publie leur état sous forme de métriques. `kube_pod_status_ready` dit si
un Pod est prêt, et une alerte sur `kube_pod_deletion_timestamp` détecte les Pods bloqués
en Terminating. C'est lui qui répond à « combien de Pods sont en CrashLoopBackOff », une
question que la consommation de CPU ne pose pas.

Prometheus est la base de séries temporelles. Il va chercher, à intervalle régulier, les
métriques de chaque cible qui les publie au format texte : kubelet, kube-state-metrics,
API server, applications. Il les stocke avec leur date et leurs étiquettes, ce qui permet
de répondre à « depuis quand » et « à quelle fréquence ». Le laboratoire n'installe ni
kube-state-metrics ni Prometheus, mais les points d'accès qu'ils liraient sont là.

## Vérifie-le toi-même

Crée un Pod qui attend, puis regarde ce que sert metrics-server.

```bash
kubectl create namespace demo-dbg-dns
kubectl -n demo-dbg-dns run sain --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl get apiservices v1beta1.metrics.k8s.io
```

- `--image=...` : l'image du Pod ; `-- pause` lance la commande qui ne fait qu'attendre.
- `-n demo-dbg-dns` : le namespace de travail.

```console
NAME                     SERVICE                      AVAILABLE   AGE
v1beta1.metrics.k8s.io   kube-system/metrics-server   True        126m
```

L'APIService dit que le groupe `metrics.k8s.io` est servi par metrics-server, et qu'il
répond. Attends une demi-minute, le temps d'un ou deux relevés, puis demande la
consommation du Pod. Lancée tout de suite, la commande répond `error: metrics not
available yet`.

```bash
kubectl top pod -n demo-dbg-dns
```

```console
NAME   CPU(cores)   MEMORY(bytes)
sain   1m           6Mi
```

Lis maintenant la réponse brute de l'API.

```bash
kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/demo-dbg-dns/pods/sain
```

- `--raw` : envoie une requête GET sur ce chemin de l'API et affiche la réponse telle quelle.

```console
{"kind":"PodMetrics","apiVersion":"metrics.k8s.io/v1beta1","metadata":{"name":"sain","namespace":"demo-dbg-dns","creationTimestamp":"2026-11-27T23:04:57Z","labels":{"run":"sain","topology.kubernetes.io/zone":"zone-c"}},"timestamp":"2026-11-27T23:04:38Z","window":"10.455s","containers":[{"name":"sain","usage":{"cpu":"28407n","memory":"6316Ki"}}]}
```

Le CPU est exprimé en nanocœurs, une moyenne sur 10,5 secondes. Il n'y a qu'une valeur,
sans historique. Remonte à la source, le kubelet du nœud qui porte le Pod.

```bash
kubectl -n demo-dbg-dns get pod sain -o jsonpath='{.spec.nodeName}{"\n"}'
kubectl get --raw /api/v1/nodes/kubebank-worker3/proxy/metrics/resource | grep 'pod="sain"'
```

- `-o jsonpath='{.spec.nodeName}'` : n'affiche que le nœud du Pod.
- `/api/v1/nodes/<nœud>/proxy/...` : fait relayer la requête par l'API server vers le
  kubelet de ce nœud ; remplace `kubebank-worker3` par le nœud que la première commande
  affiche chez toi, ici et dans les deux commandes suivantes.

```console
kubebank-worker3
container_cpu_usage_seconds_total{container="sain",namespace="demo-dbg-dns",pod="sain"} 0.060387 1795820695463
container_memory_working_set_bytes{container="sain",namespace="demo-dbg-dns",pod="sain"} 6.467584e+06 1795820695463
container_start_time_seconds{container="sain",namespace="demo-dbg-dns",pod="sain"} 1.7958206579197729e+09
container_swap_limit_bytes{container="sain",namespace="demo-dbg-dns",pod="sain"} 0 1795820695463
container_swap_usage_bytes{container="sain",namespace="demo-dbg-dns",pod="sain"} 0 1795820695463
pod_cpu_usage_seconds_total{namespace="demo-dbg-dns",pod="sain"} 0.1093 1795820683643
pod_memory_working_set_bytes{namespace="demo-dbg-dns",pod="sain"} 6.762496e+06 1795820683643
pod_swap_usage_bytes{namespace="demo-dbg-dns",pod="sain"} 0 1795820683643
```

Le CPU est ici un compteur cumulé en secondes : metrics-server en tire le débit en
comparant deux relevés. Compare avec le point d'accès complet de cAdvisor, dont tu
comptes les séries.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker3/proxy/metrics/cadvisor | grep -c '^container_'
kubectl get --raw /api/v1/nodes/kubebank-worker3/proxy/metrics/cadvisor | grep -E '^container_memory_working_set_bytes\{' | grep 'container="sain"'
```

- `grep -c` : compte les lignes au lieu de les afficher.
- `grep -E` : active les expressions régulières étendues, pour échapper l'accolade.

```console
1079
container_memory_working_set_bytes{container="sain",id="/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-besteffort.slice/kubelet-kubepods-besteffort-pod7e73234c_2659_44d0_a0a4_3ecf69ebf6d2.slic[…]
```

L'étiquette `id` est le chemin du cgroup du conteneur sur le nœud : c'est là que cAdvisor
lit ses chiffres. Le même point d'accès donne aussi les compteurs de throttling CPU, que
metrics-server ne transmet pas. Supprime le namespace.

```bash
kubectl delete namespace demo-dbg-dns
```

## Idée reçue

« `kubectl top` montre un pic de CPU au moment de l'incident. » Il ne montre qu'une
moyenne sur une dizaine de secondes, relevée toutes les quinze secondes, et rien du
passé. Un pic de deux secondes disparaît dans la moyenne, et un incident d'il y a une
heure n'y figure plus. Pour l'historique, il faut Prometheus ou un autre système qui
relève les points d'accès du kubelet et les stocke.

## Relances probables

- **Pourquoi `kubectl top` ne trouve pas un Pod neuf ?** Parce que metrics-server ne l'a
  pas encore relevé : il ne connaît que son dernier cycle. Dans le laboratoire, un Pod
  créé quelques secondes plus tôt fait répondre `kubectl top` par `error: metrics not
  available yet`, et la valeur arrive au cycle suivant.
- **Quelle métrique pour détecter un throttling CPU ?** Les compteurs
  `container_cpu_cfs_throttled_periods_total` de cAdvisor, ou directement `cpu.stat` dans
  le cgroup, comme le montre [[dbg-throttling-cpu]].
- **Les métriques de l'API server, qui les produit ?** L'API server lui-même, sur son
  chemin `/metrics`, que lit [[dbg-apiserver-lent]].

## Sources

- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/ — Resource metrics pipeline : cAdvisor dans le kubelet, metrics-server qui relève `/metrics/resource` et sert l'API Metrics pour l'autoscaling et `kubectl top`, CPU en débit et mémoire en working set.
- #link https://kubernetes.io/docs/concepts/cluster-administration/kube-state-metrics/ — Metrics for Kubernetes Object States : kube-state-metrics lit l'API et publie l'état des objets, avec l'exemple d'alerte sur les Pods bloqués en Terminating.
- #link https://kubernetes.io/docs/concepts/cluster-administration/system-metrics/ — Metrics For Kubernetes System Components : les points d'accès `/metrics/cadvisor`, `/metrics/resource` et `/metrics/probes` du kubelet.
- #link https://github.com/kubernetes-sigs/metrics-server — metrics-server, README : un relevé toutes les 15 secondes, et un usage réservé à l'autoscaling, pas au monitoring.
- #link https://prometheus.io/docs/introduction/overview/ — Prometheus, Overview : des séries temporelles avec étiquettes, relevées par un modèle pull sur HTTP.
