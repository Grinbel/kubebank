---
id: dbg-logs-conteneur
titre: "Où vont les logs d'un conteneur, et que deviennent-ils quand le Pod meurt ?"
niveau: 2
tags: [depannage, logs, kubelet, noeud]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que `kubectl logs` lit réellement, et donc ce qu'il ne
peut plus lire après un incident. La réponse qui inquiète est « les logs sont dans
Kubernetes » : elle laisse croire qu'ils sont conservés quelque part dans le cluster,
alors qu'ils disparaissent avec le Pod.

## Réponse en 30 secondes

Un conteneur écrit sur sa sortie standard et sa sortie d'erreur. Le container runtime
capture ces deux flux et les écrit dans un fichier sur le nœud, sous `/var/log/pods`, un
fichier par démarrage du conteneur. `kubectl logs` demande au kubelet de lire ce fichier :
rien n'est stocké dans l'API ni dans etcd. Le kubelet fait tourner le fichier à 10 Mi et
garde cinq fichiers par défaut, et il ne conserve que le conteneur précédent après un
redémarrage, ce que lit `--previous`. Quand le Pod est supprimé ou évincé, son dossier de
logs est effacé du nœud. Pour garder les logs après la mort d'un Pod, il faut donc un
agent sur chaque nœud qui lit ces fichiers et les envoie vers un stockage externe.

## Comprendre

Dans le laboratoire, le Pod `bavard` tourne sur le nœud `kubebank-worker2` et écrit une
ligne toutes les deux secondes. Sur ce nœud, le fichier
`/var/log/pods/demo-dbg_bavard_26a94353-…/app/0.log` grossit au même rythme. Le nom du
dossier assemble le namespace, le nom du Pod et son identifiant unique. Le sous-dossier
porte le nom du conteneur, et le fichier porte le numéro du démarrage : `0.log` pour le
premier, `1.log` après un redémarrage.

```diagram
type: blocks
caption: Les logs sont un fichier du nœud. kubectl logs le lit à travers le kubelet, un agent de collecte le lit directement.
nodes:
  - {id: kubectl, label: kubectl logs, at: [3, 1], style: ext}
  - {id: api, label: kube-apiserver, at: [4, 1]}
  - {id: app, label: conteneur app, sub: "stdout, stderr", at: [1, 2]}
  - {id: rt, label: containerd, at: [2, 2]}
  - {id: file, label: /var/log/pods, sub: "…/app/0.log", at: [3, 2], style: accent}
  - {id: kubelet, label: kubelet, sub: "lit, fait tourner", at: [4, 2]}
  - {id: agent, label: agent de logs, sub: "DaemonSet", at: [3, 3]}
  - {id: back, label: stockage des logs, sub: "hors du nœud", at: [3, 4], style: store}
groups:
  - {label: "nœud kubebank-worker2", from: [1, 2], to: [4, 3]}
edges:
  - app -> rt: deux flux
  - rt -> file: écrit
  - kubelet -> file: lit
  - kubectl -> api
  - api -> kubelet: relaie
  - agent -> file: lit
  - agent -> back: envoie
```

Le container runtime, ici containerd, reçoit les deux flux du conteneur et écrit chaque
ligne dans le fichier, précédée de l'heure, du nom du flux et d'une marque : `F` pour une
ligne complète, `P` pour un morceau d'une ligne trop longue. C'est le format de logs de la
CRI, l'interface entre le kubelet et le runtime. `kubectl logs` passe par l'API server,
qui relaie la demande au kubelet du nœud, et le kubelet lit le fichier. Si le nœud ne
répond plus, `kubectl logs` échoue alors que le fichier existe toujours sur son disque.

Ce chemin fixe trois limites, que l'expérience ci-dessous montre une par une. La première
concerne les redémarrages : le kubelet garde un seul conteneur terminé avec ses logs. Tu
peux lire le démarrage précédent avec `--previous`, pas celui d'avant. La deuxième est la
rotation : le kubelet renomme le fichier quand il dépasse `containerLogMaxSize`, 10 Mi par
défaut, et garde au plus `containerLogMaxFiles` fichiers, cinq par défaut. Or `kubectl
logs` ne renvoie que le fichier courant. Une application très bavarde perd donc ses
anciennes lignes pour `kubectl` en quelques minutes, même si elles sont encore sur le nœud.

La troisième limite est la plus importante : le dossier appartient au Pod. Quand le Pod
est supprimé, par toi, par un rollout ou par une éviction, le kubelet efface le dossier.
Les logs du Pod qui a planté cette nuit, puis que le Deployment a remplacé, n'existent
plus nulle part.

Deux conséquences en découlent. Une application doit écrire sur ses sorties standard, pas
dans un fichier à elle : un fichier interne est invisible pour `kubectl logs` et disparaît
au redémarrage du conteneur. Et Kubernetes ne fournit pas de stockage des logs à l'échelle
du cluster. L'architecture la plus courante, décrite par la documentation, place un agent
de collecte sur chaque nœud au moyen d'un DaemonSet. Cet agent lit les fichiers de
`/var/log/pods` et les envoie vers un système externe, où ils survivent au Pod et au nœud.

## Vérifie-le toi-même

Crée un Pod qui écrit sur ses deux sorties et aussi dans un fichier interne. Il s'arrête
avec le code 1 dès qu'un fichier `/tmp/stop` existe, ce qui te permettra de provoquer un
redémarrage.

```bash
kubectl apply -n demo-dbg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: bavard
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command:
    - sh
    - -c
    - |
      i=0
      while [ ! -f /tmp/stop ]; do
        i=$((i+1))
        echo "requête $i traitée"
        echo "requête $i : avertissement" >&2
        echo "requête $i dans le fichier" >> /tmp/app.log
        sleep 2
      done
      echo "arrêt demandé" >&2
      exit 1
EOF
kubectl -n demo-dbg get pod bavard -o jsonpath='{.spec.nodeName}{" "}{.metadata.uid}{"\n"}'
```

- `-n demo-dbg` : le namespace de travail, à créer avec `kubectl create namespace demo-dbg`.
- `-f -` : lit le manifeste sur l'entrée standard.
- `sh -c` : fait exécuter le script par le shell ; `-f /tmp/stop` teste l'existence du fichier.
- `-o jsonpath='{...}'` : affiche le nœud du Pod, puis son identifiant unique.

```console
pod/bavard created
kubebank-worker2 26a94353-c2a6-44f7-bfb6-15934611aaa0
```

Lis le fichier directement sur le nœud, en adaptant le nom du nœud et l'identifiant.

```bash
docker exec kubebank-worker2 tail -n 4 /var/log/pods/demo-dbg_bavard_26a94353-c2a6-44f7-bfb6-15934611aaa0/app/0.log
```

- `docker exec kubebank-worker2` : exécute la commande dans le conteneur Docker qui tient
  lieu de nœud. Sur un vrai nœud, tu te connecterais en SSH.
- `tail -n 4` : affiche les quatre dernières lignes du fichier.

```console
2026-11-27T22:08:11.331735132Z stdout F requête 6 traitée
2026-11-27T22:08:11.331744219Z stderr F requête 6 : avertissement
2026-11-27T22:08:13.332485718Z stderr F requête 7 : avertissement
2026-11-27T22:08:13.332485708Z stdout F requête 7 traitée
```

Chaque ligne porte l'heure, le flux et la marque `F`. Provoque maintenant un redémarrage
du conteneur. Prédis combien de fichiers le dossier contiendra.

```bash
kubectl -n demo-dbg exec bavard -- touch /tmp/stop
kubectl -n demo-dbg get pod bavard
docker exec kubebank-worker2 ls -l /var/log/pods/demo-dbg_bavard_26a94353-c2a6-44f7-bfb6-15934611aaa0/app
kubectl -n demo-dbg logs bavard --previous --tail=2
```

- `exec bavard --` : exécute dans le conteneur la commande placée après `--`.
- `ls -l` : liste les fichiers avec leur taille.
- `--previous` : lit les logs du conteneur précédent, celui d'avant le redémarrage.
- `--tail=2` : ne renvoie que les deux dernières lignes.

```console
NAME     READY   STATUS    RESTARTS     AGE
bavard   1/1     Running   1 (5s ago)   20s
total 8
-rw-r----- 1 root root 943 Nov 27 22:08 0.log
-rw-r----- 1 root root 381 Nov 27 22:08 1.log
requête 7 traitée
arrêt demandé
```

`--previous` a lu `0.log`. Le fichier interne, lui, n'a pas survécu : il recommence à 1.

```bash
kubectl -n demo-dbg exec bavard -- cat /tmp/app.log | head -n 3
```

- `head -n 3` : ne garde que les trois premières lignes.

```console
requête 1 dans le fichier
requête 2 dans le fichier
requête 3 dans le fichier
```

Avant de faire tourner le fichier, lis les deux seuils de rotation dans la configuration
que le kubelet du nœud applique réellement.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker2/proxy/configz | grep -oE '"containerLogMax(Size|Files)":[^,]*'
```

- `get --raw /api/v1/nodes/<nœud>/proxy/configz` : demande à l'API server de relayer la
  requête au kubelet du nœud, qui renvoie sa configuration en JSON.
- `grep -oE '...'` : n'affiche que les deux champs cherchés, `-o` pour la seule partie
  trouvée et `-E` pour l'alternative `(Size|Files)`.

```console
"containerLogMaxSize":"10Mi"
"containerLogMaxFiles":5
```

Ce sont les valeurs par défaut. Fais écrire 300 000 lignes sur la sortie standard du
processus principal pour dépasser 10 Mi. Attends ensuite quinze secondes, puis compare le
dossier du nœud et ce que renvoie `kubectl logs`.

```bash
kubectl -n demo-dbg exec bavard -- sh -c 'yes "ligne de remplissage pour faire tourner le fichier de logs du conteneur" | head -n 300000 > /proc/1/fd/1'
```

- `yes "texte"` : répète le texte sans fin ; `head -n 300000` s'arrête après 300 000 lignes.
- `> /proc/1/fd/1` : écrit sur la sortie standard du processus 1 du conteneur, celle que
  le runtime capture.

```bash
docker exec kubebank-worker2 ls -l /var/log/pods/demo-dbg_bavard_26a94353-c2a6-44f7-bfb6-15934611aaa0/app
kubectl -n demo-dbg logs bavard | wc -c
```

- `wc -c` : compte les octets reçus.

```console
total 32792
-rw-r----- 1 root root      943 Nov 27 22:08 0.log
-rw-r----- 1 root root      770 Nov 27 22:08 1.log
-rw-r----- 1 root root 33567692 Nov 27 22:08 1.log.20261127-220828
290
```

Le kubelet a renommé le fichier de 33 Mo, qui avait dépassé le seuil entre deux contrôles,
et a ouvert un `1.log` neuf. `kubectl logs` ne renvoie plus que 290 octets : les
300 000 lignes sont sur le nœud, hors de sa portée. Supprime enfin le Pod, attends une
minute et compte les dossiers à son nom.

```bash
kubectl -n demo-dbg delete pod bavard --grace-period=1
docker exec kubebank-worker2 sh -c 'ls /var/log/pods | grep -c bavard'
```

- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.
- `grep -c bavard` : compte les lignes qui contiennent `bavard`.

```console
pod "bavard" deleted from demo-dbg namespace
0
```

Le dossier a disparu avec le Pod. Sur le laboratoire, il est resté encore une vingtaine de
secondes après la suppression, le temps que le kubelet fasse son ménage.

## Idée reçue

« `kubectl logs --previous` permet de retrouver les logs d'un Pod qui a été remplacé. »
L'option lit le conteneur précédent du même Pod, après un redémarrage sur place. Un Pod
remplacé par son Deployment est un autre Pod, avec un autre nom et un autre dossier : les
logs de l'ancien ont été effacés avec lui. Seule une collecte externe permet de les relire.

## Relances probables

- **Comment lis-tu les logs du kubelet lui-même ?** Le kubelet et le container runtime ne
  tournent pas dans des conteneurs. Sur un nœud Linux avec systemd, ils écrivent dans
  journald et se lisent avec `journalctl -u kubelet`.
- **Un Pod redémarre en boucle : quels logs lis-tu ?** Ceux du conteneur précédent, avec
  `--previous`, parce que le conteneur courant vient de démarrer et n'a encore rien dit
  d'utile. La démarche est dans [[dbg-crashloopbackoff]].
- **L'application écrit ses logs dans un fichier et tu ne peux pas la modifier.** J'ajoute
  un conteneur sidecar qui lit ce fichier depuis un volume partagé et le recopie sur sa
  propre sortie standard. La documentation prévient que cela double le stockage consommé
  sur le nœud.
- **Les logs peuvent-ils remplir le disque du nœud ?** La rotation borne chaque conteneur
  à environ cinq fois 10 Mi avec les valeurs par défaut. Le kubelet ne contrôle la taille
  que périodiquement, donc une rafale peut dépasser le seuil, comme le fichier de 33 Mo
  de l'expérience.

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/logging/#how-nodes-handle-container-logs — Logging Architecture, section « How nodes handle container logs » : le runtime redirige stdout et stderr au format de logs de la CRI, le kubelet garde un conteneur terminé avec ses logs, une éviction emporte les logs.
- #link https://kubernetes.io/docs/concepts/cluster-administration/logging/#log-rotation — Logging Architecture, section « Log rotation » : `containerLogMaxSize` vaut 10Mi et `containerLogMaxFiles` vaut 5 par défaut, et `kubectl logs` ne renvoie que le dernier fichier.
- #link https://kubernetes.io/docs/concepts/cluster-administration/logging/#log-location-node — Logging Architecture, section « Log locations » : le kubelet fait écrire les logs sous `/var/log/pods`, et lui-même écrit dans journald sur un nœud systemd.
- #link https://kubernetes.io/docs/concepts/cluster-administration/logging/#cluster-level-logging-architectures — Logging Architecture, section « Cluster-level logging architectures » : Kubernetes ne fournit pas de solution native, et l'agent par nœud en DaemonSet est la première approche décrite, avant le sidecar.
- #link https://github.com/kubernetes/design-proposals-archive/blob/main/node/kubelet-cri-logging.md — CRI: Log management for container stdout/stderr streams : le format d'une ligne, avec l'horodatage, le flux et la marque `P` (partielle) ou `F` (complète).
