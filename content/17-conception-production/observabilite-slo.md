---
id: prod-observabilite-slo
titre: "Comment sais-tu que ta plateforme va bien, et sur quoi fais-tu sonner une alerte ?"
niveau: 4
tags: [observabilite, slo, metriques, alerting]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu pars de l'utilisateur ou de la liste des métriques disponibles.
Il attend le vocabulaire exact, indicateur, objectif, budget d'erreur, et une règle pour
décider ce qui réveille quelqu'un. La réponse qui l'inquiète énumère des outils,
Prometheus, Grafana, et alerte sur le CPU d'un nœud.

## Réponse en 30 secondes

Je pars de ce que voit l'utilisateur. Pour chaque service, je choisis un ou deux
indicateurs, le taux de requêtes réussies et la latence, et je fixe un objectif chiffré,
par exemple 99,9 % sur trente jours. L'écart à 100 % est un budget d'erreur : 43 minutes
par mois à ce niveau. Une alerte ne réveille quelqu'un que si ce budget se consume trop
vite. Tout le reste, CPU, redémarrages, état des objets, sert au diagnostic, pas à
l'alerte. Pour la plateforme, l'utilisateur est le développeur : mes indicateurs sont la
disponibilité et la latence de l'API server, et le délai de démarrage d'un Pod. Le projet
Kubernetes publie des objectifs pour la latence et le démarrage.

## Comprendre

Interroge l'API server du laboratoire sur ses propres compteurs. Lors du relevé, il avait
traité 186 141 requêtes depuis son démarrage, dont 114 terminées par un code 5xx, une
erreur côté serveur. Le rapport donne 99,94 % de requêtes sans erreur serveur. Ce nombre est un
indicateur de niveau de service, un SLI : une mesure quantitative, définie avec soin,
d'un aspect du service rendu.

Un SLO, objectif de niveau de service, est la valeur cible de cet indicateur. Si tu
t'engages sur 99,9 %, le laboratoire tient l'objectif, avec peu de marge. La différence entre
l'objectif et 100 % s'appelle le budget d'erreur. À 99,9 % sur trente jours, il vaut 0,1 %
du temps, soit 43 minutes. Le livre SRE de Google explique pourquoi on ne vise pas 100 % :
cet objectif freine les déploiements et impose des solutions trop coûteuses.

Le budget change la façon d'alerter. Une alerte sur chaque erreur réveille pour rien, une
alerte sur un seuil fixe arrive trop tard. On alerte sur la vitesse de consommation du
budget, le burn rate. Le guide SRE recommande de réveiller quelqu'un quand 2 % du budget
mensuel part en une heure, ce qui correspond à un rythme 14,4 fois trop rapide, ou 5 % en
six heures. Une consommation lente, 10 % en trois jours, ouvre un ticket.

```diagram
type: blocks
caption: Seule l'alerte du haut réveille quelqu'un. Les quatre sources que Prometheus interroge servent à trouver la cause, une fois l'alerte reçue.
nodes:
  - {id: alert, label: alerte, sub: "budget d'erreur du SLO", at: [2, 1], style: accent}
  - {id: prom, label: Prometheus, sub: "collecte, règles", at: [2, 2]}
  - {id: kubelet, label: kubelet, sub: "conteneurs, sondes", at: [3, 2]}
  - {id: app, label: applications, sub: "erreurs, latence", at: [1, 3]}
  - {id: ksm, label: kube-state-metrics, sub: "état des objets", at: [2, 3]}
  - {id: cp, label: control plane, sub: "API server, etcd", at: [3, 3]}
edges:
  - prom => alert: symptôme
  - prom -> app: /metrics
  - prom -> ksm: /metrics
  - prom -> cp: /metrics
  - prom -> kubelet: /metrics
```

Cette séparation suit une règle du même livre : le symptôme dit ce qui est cassé, la
cause dit pourquoi. On alerte sur le symptôme et on garde les causes pour le diagnostic.
Les quatre signaux à mesurer sur un service exposé sont la latence, le trafic, les
erreurs et la saturation.

Dans un cluster, les causes viennent de quatre sources. Chaque composant du control
plane expose ses métriques au format Prometheus sur `/metrics`. Le kubelet y ajoute
celles des conteneurs sur `/metrics/cadvisor` et celles des sondes sur `/metrics/probes`.
Le module kube-state-metrics traduit l'état des objets de l'API en métriques, par exemple
le nombre de Pods non prêts. Les applications exposent les leurs. Qui mesure quoi est
détaillé dans [[dbg-metriques-qui-mesure]].

Pour la plateforme elle-même, le SIG Scalability du projet publie trois objectifs
officiels. Le 99e centile de latence des appels d'écriture sur un objet reste sous une
seconde. Celui des lectures d'un objet aussi, et sous trente secondes pour une liste. Le
démarrage d'un Pod sans état, hors téléchargement d'image, prend moins de cinq secondes.
Je prends ces seuils comme point de départ de mes propres SLO de plateforme, parce qu'ils sont
définis avec précision, fenêtre de mesure et conditions comprises.

## Vérifie-le toi-même

Calcule le premier indicateur à la main : la répartition des requêtes de l'API server
par classe de code HTTP. Prédis l'ordre de grandeur de la part des 5xx.

```bash
kubectl get --raw /metrics | grep '^apiserver_request_total' | awk '{split($0,a,"code=\""); c=substr(a[2],1,1); s[c]+=$NF; t+=$NF} END {for (k in s) print k "xx", s[k]; print "total", t}' | sort
```

- `--raw /metrics` : envoie une requête GET à ce chemin de l'API server et affiche la
  réponse brute, ses métriques au format Prometheus.
- `grep '^apiserver_request_total'` : ne garde que le compteur des requêtes, une ligne par
  combinaison de verbe, de ressource et de code.
- `awk '...'` : isole le premier chiffre du label `code`, additionne la valeur de chaque
  ligne par classe, puis affiche les sommes et le total.

```console
0xx 1239
2xx 175167
3xx 1110
4xx 8511
5xx 114
total 186141
```

Tes compteurs seront différents, puisqu'ils cumulent tout depuis le démarrage. La ligne
`0xx` regroupe des requêtes `CONNECT`, celles de `kubectl exec` par exemple, comptées
sans code HTTP. Les 4xx sont des erreurs du client, un objet introuvable ou un droit
refusé : elles ne comptent pas contre le service. Les 114 réponses 5xx sur 186 141 donnent
0,061 % d'erreurs, donc 99,94 % de réussite. Passe à la latence : parmi les créations de Pods, combien ont
pris moins d'une seconde ?

```bash
kubectl get --raw /metrics | grep '^apiserver_request_duration_seconds_bucket' | grep 'resource="pods"' | grep 'verb="POST"' | grep 'subresource=""' | grep -E 'le="(1|\+Inf)"'
```

- `-E` : active les expressions régulières étendues, pour garder les deux lignes dont le
  label `le` vaut `1` ou `+Inf`, c'est-à-dire « au plus une seconde » et « toutes ».

```console
apiserver_request_duration_seconds_bucket{component="apiserver",dry_run="",group="",resource="pods",scope="resource",subresource="",verb="POST",version="v1",le="1"} 2561
apiserver_request_duration_seconds_bucket{component="apiserver",dry_run="",group="",resource="pods",scope="resource",subresource="",verb="POST",version="v1",le="+Inf"} 2561
apiserver_request_duration_seconds_bucket{component="apiserver",dry_run="All",group="",resource="pods",scope="resource",subresource="",verb="POST",version="v1",le="1"} 18
apiserver_request_duration_seconds_bucket{component="apiserver",dry_run="All",group="",resource="pods",scope="resource",subresource="",verb="POST",version="v1",le="+Inf"} 18
```

Les 2561 créations ont toutes pris moins d'une seconde : c'est compatible avec l'objectif
officiel d'une seconde au 99e centile, qui se mesure toutefois par fenêtres de cinq
minutes sur une journée, pas sur un cumul. Regarde enfin ce que l'API server sait de la santé de
ses dépendances.

```bash
kubectl get --raw '/readyz?verbose' | grep -E 'etcd|readyz check'
kubectl get --raw /metrics/slis | grep 'kubernetes_healthchecks_total{name="etcd"'
```

- `'/readyz?verbose'` : le contrôle de disponibilité de l'API server, détaillé par
  vérification grâce au paramètre `verbose`.
- `/metrics/slis` : le point d'accès où chaque composant publie le résultat cumulé de ses
  contrôles de santé.

```console
[+]etcd ok
[+]etcd-readiness ok
readyz check passed
kubernetes_healthchecks_total{name="etcd",status="success",type="healthz"} 1
kubernetes_healthchecks_total{name="etcd",status="success",type="livez"} 608
kubernetes_healthchecks_total{name="etcd",status="success",type="readyz"} 6165
```

Aucune ligne `status="error"` : vu de l'API server, etcd n'a manqué aucun contrôle depuis
le démarrage.

## Idée reçue

« Il faut alerter dès qu'un Pod redémarre ou qu'un nœud dépasse 80 % de CPU. » Ce sont
des causes possibles, pas des symptômes. Un Pod qui redémarre derrière trois réplicas
sains ne coûte rien à l'utilisateur, et Kubernetes le répare seul. Un nœud à 80 % de CPU
peut être un nœud bien rempli. Alerter sur ces signaux produit des réveils sans action
possible, et l'équipe finit par ignorer les alertes, y compris la vraie.

## Relances probables

- **Pourquoi pas un objectif de 100 % ?** Parce que le budget d'erreur finance les
  changements. Le livre SRE compare le taux de violation au budget pour décider du rythme
  des déploiements : plus de budget, on déploie, budget épuisé, on stabilise.
- **Comment mesurer le délai de démarrage d'un Pod ?** Le kubelet l'expose dans la
  métrique `kubelet_pod_start_sli_duration_seconds`, qui exclut comme l'objectif officiel
  le téléchargement de l'image et les conteneurs d'initialisation. Un déploiement mesuré sous trafic est décrit dans
  [[prod-zero-interruption]].
- **Que surveiller sur le control plane en priorité ?** La latence et les erreurs de l'API
  server, la santé d'etcd vue par lui, et la taille de la base d'etcd. Les pannes
  correspondantes sont dans [[prod-incidents-garde-fous]], et le diagnostic d'un API server
  lent dans [[dbg-apiserver-lent]].
- **Les métriques suffisent-elles ?** Non. Les journaux et les traces complètent le
  diagnostic, et le journal d'audit répond à la question « qui a fait quoi », comme le
  montre [[acc-audit]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre l'objectif et en tire les conséquences. À 99,9 % sur trente
jours, le budget est de 43 minutes. Une panne totale le consomme donc en 43 minutes, et
l'alerte recommandée, 2 % du budget en une heure, se déclenche à un taux d'erreur de
1,44 %. Passer à 99,99 % divise le budget par dix : quatre minutes par mois, moins que le
temps de réaction d'un humain, ce qui impose une réparation automatique et une redondance
que l'objectif précédent n'exigeait pas. Elle sait aussi que les trois objectifs officiels
de Kubernetes supposent un cluster dans les limites recommandées, et que le sien ne les
tiendra pas avec des webhooks lents. Elle mesure enfin l'indicateur au plus près de
l'utilisateur, au load balancer plutôt que dans le Pod, parce qu'une requête qui
n'atteint jamais l'application n'apparaît dans aucune métrique de l'application.

## Sources

- #link https://sre.google/sre-book/service-level-objectives/ — Site Reliability Engineering, chapitre « Service Level Objectives » : les définitions d'un SLI et d'un SLO, et le budget d'erreur comme taux auquel l'objectif peut être manqué.
- #link https://sre.google/sre-book/monitoring-distributed-systems/#xref_monitoring_golden-signals — Site Reliability Engineering, chapitre « Monitoring Distributed Systems », section « The Four Golden Signals » : latence, trafic, erreurs, saturation ; et la distinction entre symptômes et causes.
- #link https://sre.google/workbook/alerting-on-slos/ — The Site Reliability Workbook, chapitre « Alerting on SLOs » : le burn rate, les 43 minutes d'une panne totale à 99,9 % sur trente jours, et le tableau 2 % en une heure (14,4), 5 % en six heures (6), 10 % en trois jours (1).
- #link https://github.com/kubernetes/community/blob/main/sig-scalability/slos/slos.md — Kubernetes scalability and performance SLIs/SLOs : les trois objectifs officiels, latence des appels d'écriture et de lecture au 99e centile et démarrage d'un Pod en moins de cinq secondes, sous condition de rester dans les limites recommandées.
- #link https://kubernetes.io/docs/concepts/cluster-administration/system-metrics/ — Metrics For Kubernetes System Components : les composants exposent leurs métriques au format Prometheus sur `/metrics`, et le kubelet sur `/metrics/cadvisor`, `/metrics/resource` et `/metrics/probes`.
- #link https://kubernetes.io/docs/reference/instrumentation/slis/ — Kubernetes Component SLI Metrics : le point d'accès `/metrics/slis` et les métriques `kubernetes_healthcheck` et `kubernetes_healthchecks_total`.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : la métrique `kubelet_pod_start_sli_duration_seconds`, durée de démarrage d'un Pod hors téléchargement d'image et conteneurs d'initialisation.
- #link https://kubernetes.io/docs/reference/using-api/health-checks/ — Kubernetes API health endpoints : les points d'accès `/livez` et `/readyz` de l'API server et leur paramètre `verbose`.
- #link https://kubernetes.io/docs/concepts/cluster-administration/kube-state-metrics/ — Metrics for Kubernetes Object States : kube-state-metrics expose l'état des objets de l'API sous forme de métriques.
