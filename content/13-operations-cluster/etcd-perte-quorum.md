---
id: ops-etcd-perte-quorum
titre: "Deux membres etcd sur trois sont perdus pour de bon : comment remets-tu le cluster en marche ?"
niveau: 4
tags: [etcd, quorum, reprise, raft]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais sortir d'une perte de quorum sans aggraver la situation.
La réponse qui l'inquiète est « on retire les membres morts avec `etcdctl member remove` » :
sans majorité, etcd refuse justement tout changement de composition. Il veut entendre
qu'on repart d'un seul membre, puis qu'on reconstruit la majorité un membre à la fois.

## Réponse en 30 secondes

Sans majorité, etcd refuse les écritures et les changements de membres, donc on ne peut
pas réparer de l'intérieur. On arrête tous les API servers. On prend les données du
membre survivant, par un snapshot ou depuis son dossier, ou à défaut la dernière
sauvegarde. On fabrique avec `etcdutl snapshot restore` un nouveau cluster etcd d'un seul
membre, dont la liste des membres ne connaît plus les morts, avec `--bump-revision` et
`--mark-compacted` pour que les caches de Kubernetes se reconstruisent. On démarre ce
membre, qui forme seul sa majorité, puis on rajoute les autres un par un avec `member
add`, chacun sur un dossier vide. On relance enfin les API servers.

## Comprendre

Sur trois conteneurs etcd 3.7.0 lancés par Docker, hors de Kubernetes, la clé
`/demo/cle` vaut `avant-la-panne`. Deux conteneurs sont arrêtés. Le survivant refuse alors l'écriture, refuse même la lecture par défaut, et
se déclare `unhealthy`. Il accepte pourtant une lecture explicitement non cohérente, et il
accepte de produire un snapshot. Ce snapshot, restauré comme un cluster d'un seul membre,
redonne la clé et accepte de nouveau les écritures. Un deuxième membre rejoint ensuite.

```diagram
type: sequence
caption: On ne répare pas un cluster sans majorité, on en refonde un à partir des données du survivant.
actors: [toi, e1 survivant, e1 refondé, e2 neuf]
steps:
  - toi -> e1 survivant: put refusé, pas de majorité
  - toi => e1 survivant: snapshot save, lecture locale
  - toi -> toi: etcdutl snapshot restore, membre unique
  - toi -> e1 refondé: démarre, seul membre
  - e1 refondé --> toi: lectures et écritures acceptées
  - toi -> e1 refondé: member add e2
  - toi -> e2 neuf: démarre, état existing
  - e1 refondé -> e2 neuf: réplique les données
```

Le mécanisme de départ est celui de Raft, l'algorithme de consensus d'etcd. Une écriture
n'est validée qu'une fois enregistrée par une majorité de membres, deux sur trois. Le
détail de cette règle est dans [[arch-etcd-quorum]]. Avec un seul membre vivant sur
trois, aucune écriture ne peut aboutir. Une lecture ordinaire non plus, parce qu'etcd
garantit par défaut des lectures linéarisables, qui doivent elles aussi passer par une
majorité. Seule une lecture sérialisable, l'option `--consistency=s`, lit la copie locale
au risque d'être en retard.

La composition du cluster est elle-même une donnée répliquée par Raft. Retirer un membre
mort est une écriture, qui demande la majorité qu'on n'a plus. C'est pourquoi la
documentation d'etcd décrit la sortie de crise comme une refondation : créer un nouveau
cluster avec les anciennes données, forcer un seul membre à jouer le leader, puis
ajouter les autres un par un.

Les données viennent du survivant ou d'une sauvegarde. `etcdctl snapshot save` fonctionne
sans majorité, parce qu'il lit la base locale du membre interrogé. `etcdutl snapshot
restore` écrit un nouveau dossier, avec une nouvelle identité de cluster et une liste de
membres fournie par `--initial-cluster`. Cette nouvelle identité empêche un ancien membre
qui reviendrait de se mêler au nouveau cluster. L'option `--force-new-cluster` au
démarrage d'etcd donne un résultat proche en gardant le dossier en place, mais la
documentation la déconseille fortement.

Pour Kubernetes, deux options de restauration comptent. `--bump-revision` fait sauter le
compteur de révisions en avant, pour qu'il ne recule jamais. `--mark-compacted` déclare
toutes ces révisions compactées, ce qui coupe les watches et oblige les informers à tout
relire au lieu de garder un cache faux.

La remontée se fait un membre à la fois. Chaque nouveau membre est d'abord déclaré par
`member add`, puis démarré sur un dossier vide avec `--initial-cluster-state existing`, et
il reçoit les données du leader. Pendant la phase à deux membres, la majorité vaut deux :
le cluster ne tolère aucune panne tant que le troisième n'a pas rejoint.

## Vérifie-le toi-même

Cette expérience se joue sur un etcd autonome, trois conteneurs lancés directement par
Docker, et non sur le laboratoire kind : couper deux membres sur trois n'y est possible
qu'ainsi, puisque le laboratoire n'a qu'un membre etcd. Ces conteneurs ne touchent pas à
ton cluster. Leurs données vont dans des volumes Docker que la dernière commande
supprime. Crée un réseau et trois membres.

```bash
docker network create demo-ops-etcd
for n in 1 2 3; do docker run -d --name demo-ops-etcd$n --network demo-ops-etcd -v demo-ops-etcd$n:/var/lib/etcd registry.k8s.io/etcd:3.7.0-0 etcd --name e$n --data-dir /var/lib/etcd/data --listen-client-urls http://0.0.0.0:2379 --advertise-client-urls http://demo-ops-etcd$n:2379 --listen-peer-urls http://0.0.0.0:2380 --initial-advertise-peer-urls http://demo-ops-etcd$n:2380 --initial-cluster e1=http://demo-ops-etcd1:2380,e2=http://demo-ops-etcd2:2380,e3=http://demo-ops-etcd3:2380 --initial-cluster-state new; done
```

- `-d` : lance le conteneur en arrière-plan.
- `--name`, `--network` : le nom du conteneur et le réseau Docker où les membres se voient.
- `-v demo-ops-etcd$n:/var/lib/etcd` : un volume Docker par membre, pour ses données.
- `--name e$n` : le nom du membre etcd.
- `--data-dir` : le dossier de données du membre.
- `--listen-client-urls`, `--advertise-client-urls` : l'adresse d'écoute des clients et
  celle annoncée aux autres.
- `--listen-peer-urls`, `--initial-advertise-peer-urls` : la même chose pour le trafic
  entre membres.
- `--initial-cluster` : la liste complète des membres au démarrage.
- `--initial-cluster-state new` : ces membres fondent un nouveau cluster.

Vérifie la composition et écris une clé.

```bash
docker exec demo-ops-etcd1 etcdctl member list -w table
docker exec demo-ops-etcd1 etcdctl put /demo/cle avant-la-panne
```

- `member list` : la liste des membres, telle que le cluster la connaît.
- `-w table` : présente le résultat en tableau.
- `put` : écrit une clé et sa valeur.

```console
┌──────────────────┬─────────┬──────┬────────────────────────────┬────────────────────────────┬────────────┐
│        ID        │ STATUS  │ NAME │         PEER ADDRS         │        CLIENT ADDRS        │ IS LEARNER │
├──────────────────┼─────────┼──────┼────────────────────────────┼────────────────────────────┼────────────┤
│ 2134ad84022f2295 │ started │   e2 │ http://demo-ops-etcd2:2380 │ http://demo-ops-etcd2:2379 │      false │
│ 4f9cd76b06b32d03 │ started │   e1 │ http://demo-ops-etcd1:2380 │ http://demo-ops-etcd1:2379 │      false │
│ e71c8172863acb79 │ started │   e3 │ http://demo-ops-etcd3:2380 │ http://demo-ops-etcd3:2379 │      false │
└──────────────────┴─────────┴──────┴────────────────────────────┴────────────────────────────┴────────────┘
OK
```

Arrête deux membres, puis prédis le sort d'une écriture, d'une lecture normale et d'une
lecture sérialisable sur le survivant.

```bash
docker stop demo-ops-etcd2 demo-ops-etcd3
docker exec demo-ops-etcd1 etcdctl --command-timeout=5s put /demo/cle pendant-la-panne
docker exec demo-ops-etcd1 etcdctl --command-timeout=5s get /demo/cle
docker exec demo-ops-etcd1 etcdctl --command-timeout=5s get /demo/cle --consistency=s
docker exec demo-ops-etcd1 etcdctl endpoint health
```

- `--command-timeout=5s` : abandonne la commande après cinq secondes.
- `--consistency=s` : lecture sérialisable, servie par la copie locale du membre.
- `endpoint health` : vérifie que le membre peut valider une écriture.

```console
demo-ops-etcd2
demo-ops-etcd3
Error: context deadline exceeded
Error: context deadline exceeded
/demo/cle
avant-la-panne
127.0.0.1:2379 is unhealthy: failed to commit proposal: context deadline exceeded
Error: unhealthy cluster
```

La sortie est raccourcie des lignes de journal du client. Prends un snapshot sur le
survivant et vérifie-le.

```bash
docker exec demo-ops-etcd1 etcdctl snapshot save /var/lib/etcd/snapshot.db
docker exec demo-ops-etcd1 etcdutl snapshot status /var/lib/etcd/snapshot.db -w table
```

- `snapshot save` : copie la base locale du membre dans un fichier.
- `snapshot status` : résume le fichier, sans serveur.

```console
┌──────────┬──────────┬────────────┬────────────┬─────────┐
│   HASH   │ REVISION │ TOTAL KEYS │ TOTAL SIZE │ VERSION │
├──────────┼──────────┼────────────┼────────────┼─────────┤
│ 289af09e │        2 │          1 │      20 kB │   3.7.0 │
└──────────┴──────────┴────────────┴────────────┴─────────┘
```

La sortie de `snapshot save` est omise. Arrête le survivant et refonde un cluster d'un
seul membre à partir du snapshot.

```bash
docker stop demo-ops-etcd1
docker rm demo-ops-etcd1
docker run --rm -v demo-ops-etcd1:/var/lib/etcd registry.k8s.io/etcd:3.7.0-0 etcdutl snapshot restore /var/lib/etcd/snapshot.db --data-dir /var/lib/etcd/restauration --name e1 --initial-cluster e1=http://demo-ops-etcd1:2380 --initial-advertise-peer-urls http://demo-ops-etcd1:2380 --bump-revision 1000000000 --mark-compacted
```

- `docker rm` : supprime le conteneur arrêté ; le volume reste.
- `--rm` : supprime ce conteneur d'outillage dès qu'il a fini.
- `--data-dir /var/lib/etcd/restauration` : le dossier neuf à créer.
- `--initial-cluster e1=…` : la nouvelle composition, réduite au seul `e1`.
- `--bump-revision 1000000000` : avance le compteur de révisions d'un milliard.
- `--mark-compacted` : marque ces révisions comme compactées, ce qui coupe les watches.

```console
2026-11-27T22:53:48Z	info	snapshot/v3_snapshot.go:334	restored snapshot	{"path": "/var/lib/etcd/snapshot.db", "wal-dir": "/var/lib/etcd/restauration/member/wal", "data-dir": "/var/lib/etcd/restauration", "snap-dir": "/var/lib/etcd/restauration/member/snap", "initial-memory-map-size": 10737418240}
```

La sortie est raccourcie à la dernière ligne de la restauration. Démarre le membre
refondé et interroge-le.

```bash
docker run -d --name demo-ops-etcd1 --network demo-ops-etcd -v demo-ops-etcd1:/var/lib/etcd registry.k8s.io/etcd:3.7.0-0 etcd --name e1 --data-dir /var/lib/etcd/restauration --listen-client-urls http://0.0.0.0:2379 --advertise-client-urls http://demo-ops-etcd1:2379 --listen-peer-urls http://0.0.0.0:2380 --initial-advertise-peer-urls http://demo-ops-etcd1:2380
docker exec demo-ops-etcd1 etcdctl member list -w table
docker exec demo-ops-etcd1 etcdctl get /demo/cle -w json | jq '{rev: .header.revision}'
docker exec demo-ops-etcd1 etcdctl get /demo/cle --print-value-only
docker exec demo-ops-etcd1 etcdctl put /demo/cle apres-la-reprise
```

- `-w json | jq '{rev: .header.revision}'` : n'affiche que la révision courante.
- `--print-value-only` : n'affiche que la valeur de la clé.

```console
┌──────────────────┬─────────┬──────┬────────────────────────────┬────────────────────────────┬────────────┐
│        ID        │ STATUS  │ NAME │         PEER ADDRS         │        CLIENT ADDRS        │ IS LEARNER │
├──────────────────┼─────────┼──────┼────────────────────────────┼────────────────────────────┼────────────┤
│ 4f9cd76b06b32d03 │ started │   e1 │ http://demo-ops-etcd1:2380 │ http://demo-ops-etcd1:2379 │      false │
└──────────────────┴─────────┴──────┴────────────────────────────┴────────────────────────────┴────────────┘
{
  "rev": 1000000002
}
avant-la-panne
OK
```

La sortie de `docker run` est omise. Le cluster n'a plus qu'un membre, garde la valeur du
snapshot, a sauté d'un milliard de révisions et accepte les écritures. Déclare le
deuxième membre, puis démarre-le sur un volume vide.

```bash
docker rm -f demo-ops-etcd2
docker volume rm demo-ops-etcd2
docker exec demo-ops-etcd1 etcdctl member add e2 --peer-urls=http://demo-ops-etcd2:2380
```

- `rm -f` : supprime le conteneur, même s'il tourne.
- `volume rm` : efface les anciennes données du membre ; il doit repartir de zéro.
- `member add e2 --peer-urls=…` : inscrit le futur membre et son adresse entre membres.

```console
Member da3076234b0c1cec added to cluster  eb676c20b32a790

ETCD_NAME="e2"
ETCD_INITIAL_CLUSTER="e1=http://demo-ops-etcd1:2380,e2=http://demo-ops-etcd2:2380"
ETCD_INITIAL_ADVERTISE_PEER_URLS="http://demo-ops-etcd2:2380"
ETCD_INITIAL_CLUSTER_STATE="existing"
```

La sortie de `rm` et de `volume rm` est omise. Démarre `e2` avec les valeurs que la
commande vient d'afficher.

```bash
docker run -d --name demo-ops-etcd2 --network demo-ops-etcd -v demo-ops-etcd2:/var/lib/etcd registry.k8s.io/etcd:3.7.0-0 etcd --name e2 --data-dir /var/lib/etcd/data --listen-client-urls http://0.0.0.0:2379 --advertise-client-urls http://demo-ops-etcd2:2379 --listen-peer-urls http://0.0.0.0:2380 --initial-advertise-peer-urls http://demo-ops-etcd2:2380 --initial-cluster e1=http://demo-ops-etcd1:2380,e2=http://demo-ops-etcd2:2380 --initial-cluster-state existing
docker exec demo-ops-etcd1 etcdctl member list -w table
docker exec demo-ops-etcd2 etcdctl get /demo/cle --print-value-only
```

- `--initial-cluster-state existing` : le membre rejoint un cluster qui existe déjà.

```console
┌──────────────────┬─────────┬──────┬────────────────────────────┬────────────────────────────┬────────────┐
│        ID        │ STATUS  │ NAME │         PEER ADDRS         │        CLIENT ADDRS        │ IS LEARNER │
├──────────────────┼─────────┼──────┼────────────────────────────┼────────────────────────────┼────────────┤
│ 4f9cd76b06b32d03 │ started │   e1 │ http://demo-ops-etcd1:2380 │ http://demo-ops-etcd1:2379 │      false │
│ da3076234b0c1cec │ started │   e2 │ http://demo-ops-etcd2:2380 │ http://demo-ops-etcd2:2379 │      false │
└──────────────────┴─────────┴──────┴────────────────────────────┴────────────────────────────┴────────────┘
apres-la-reprise
```

`e2` a reçu la dernière valeur écrite sur `e1`. Le troisième membre se rajoute de la
même façon. Supprime ensuite tout ce que tu as créé.

```bash
docker rm -f demo-ops-etcd1 demo-ops-etcd2 demo-ops-etcd3
docker volume rm demo-ops-etcd1 demo-ops-etcd2 demo-ops-etcd3
docker network rm demo-ops-etcd
```

## Idée reçue

« Il suffit de retirer les deux membres morts avec `member remove`. » Retirer un membre est
une modification de la composition, que Raft doit valider à la majorité. Sans majorité,
la commande échoue comme une écriture ordinaire. La seule issue est de refonder un
cluster d'un membre à partir des données, ce qui demande d'arrêter les API servers
pendant l'opération.

## Relances probables

- **Pourquoi ne pas redémarrer le survivant avec `--force-new-cluster` ?** C'est possible
  et plus rapide, car le dossier reste en place. La documentation d'etcd le déconseille
  fortement : etcd s'arrête en erreur si d'anciens membres sont encore vivants et tentent
  de le rejoindre.
- **Et si aucun membre n'a survécu ?** On part de la dernière sauvegarde, avec la même
  commande de restauration. Tout ce qui a été écrit depuis est perdu, ce que
  [[ops-etcd-sauvegarde-restauration]] montre sur un cluster Kubernetes.
- **Que deviennent les Pods pendant la panne ?** Ils continuent de tourner, parce que les
  kubelets et les conteneurs ne dépendent pas d'etcd pour vivre. Rien ne peut être créé,
  déplacé ni mis à jour, comme le détaille [[arch-panne-control-plane]].
- **Pourquoi ajouter les membres un par un ?** Parce que chaque ajout modifie la majorité.
  Ajouter deux membres d'un coup, dont un qui ne démarre pas, laisserait un cluster de
  trois membres avec un seul vivant, donc de nouveau sans majorité.

## Ce qui distingue une réponse senior

Un senior commence par empêcher l'aggravation : il arrête les API servers et s'assure que
les membres perdus ne reviendront pas avec leur ancienne identité. Il préfère une
restauration avec `--bump-revision` et `--mark-compacted`, parce qu'un retour en arrière
des révisions trompe les contrôleurs. Il sait que la phase à deux membres ne tolère
aucune panne, et il la raccourcit au maximum.

## Sources

- #link https://etcd.io/docs/v3.7/op-guide/runtime-configuration/#restart-cluster-from-majority-failure — etcd v3.7, Runtime reconfiguration, section « Restart cluster from majority failure » : nouveau cluster à partir des anciennes données, un seul membre leader, puis ajout des autres un par un.
- #link https://etcd.io/docs/v3.7/op-guide/runtime-configuration/#add-a-new-member — même page, section « Add a new member » : `member add` puis démarrage avec `--initial-cluster-state existing`.
- #link https://etcd.io/docs/v3.7/op-guide/recovery/#restoring-with-updated-membership — etcd v3.7, Disaster recovery, section « Restoring with updated membership » : la nouvelle composition fournie à la restauration, et `--force-new-cluster` fortement déconseillé.
- #link https://etcd.io/docs/v3.7/op-guide/recovery/#restoring-with-revision-bump — même page, section « Restoring with revision bump » : `--bump-revision` et `--mark-compacted` recommandés pour Kubernetes.
- #link https://etcd.io/docs/v3.7/learning/api_guarantees/#linearizability — etcd v3.7, API guarantees, section « Linearizability » : les lectures sont linéarisables par défaut et passent par le consensus Raft ; le mode sérialisable lit une copie possiblement en retard.
- #link https://etcd.io/docs/v3.7/faq/#what-is-failure-tolerance — etcd v3.7 FAQ : la majorité et le nombre de pannes tolérées selon la taille du cluster.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#restoring-an-etcd-cluster — Operating etcd clusters for Kubernetes, section « Restoring an etcd cluster » : arrêter tous les API servers avant de restaurer, et le cluster etcd considéré en échec quand la majorité des membres est perdue.
