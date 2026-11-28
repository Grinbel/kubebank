---
id: gitops-auto-sync
titre: "Que règlent auto-sync, self-heal et prune dans la politique de synchronisation d'Argo CD ?"
niveau: 2
tags: [argocd, sync, self-heal, prune]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les trois réglages et surtout leurs valeurs par défaut, qui
sont prudentes. La réponse qui inquiète est « avec auto-sync, Argo CD remet toujours le
cluster comme Git ». La bonne réponse dit que l'auto-sync seul ne corrige ni une
modification manuelle ni un objet devenu orphelin, et pourquoi.

## Réponse en 30 secondes

Sans politique automatique, Argo CD détecte les écarts et attend qu'on lui demande de
synchroniser. Avec `automated`, il synchronise seul quand un nouveau commit rend
l'Application `OutOfSync`. Deux options s'y ajoutent, désactivées par défaut. `selfHeal`
déclenche aussi une synchronisation quand l'écart vient du cluster, par exemple un
`kubectl scale` fait à la main. `prune` autorise la suppression des objets que Git ne
décrit plus : sans lui, l'objet reste et l'Application demeure `OutOfSync`. Chaque réglage
couvre donc une origine d'écart différente. Le délai compte aussi : Argo CD interroge Git
toutes les trois minutes environ, et un webhook sert à ne pas attendre.

## Comprendre

Dans le laboratoire, l'Application `web` passe en mode automatique, puis un commit porte
les réplicas de deux à trois. Personne ne lance de synchronisation, et le Deployment
passe à trois Pods plus de quatre minutes plus tard : 4 min 27 s lors d'un essai,
5 min 15 s lors d'un autre. Ensuite, un `kubectl scale` à cinq réplicas n'est pas corrigé du tout, tant que `selfHeal` n'est pas activé.

```diagram
type: sequence
caption: L'auto-sync part d'une comparaison périodique. Entre le push et le déploiement s'écoulent le délai d'interrogation et la durée du cache de révision.
actors: [développeur, Git, repo-server, app-controller, cluster]
steps:
  - "développeur -> Git: push du commit 511a868"
  - "== attente : interrogation toutes les 2 à 3 min =="
  - "app-controller -> repo-server: manifestes de main ?"
  - "note repo-server: commit de main en cache 3 min au plus"
  - "repo-server -> Git: cache expiré : quel commit pour main ?"
  - "repo-server --> app-controller: manifestes de 511a868"
  - "app-controller -> cluster: compare : OutOfSync"
  - "app-controller => cluster: apply, lancé par automated"
```

Les trois réglages répondent chacun à une origine d'écart.

| Origine de l'écart | Exemple du laboratoire | Réglage qui le corrige | Par défaut |
|---|---|---|---|
| Git a changé | commit qui passe à trois réplicas | `automated` | désactivé |
| le cluster a changé | `kubectl scale --replicas=5` | `automated.selfHeal` | désactivé |
| Git ne décrit plus un objet | fichier de la ConfigMap supprimé | `automated.prune` | désactivé |

L'auto-sync sans `selfHeal` ne corrige pas une dérive parce qu'il ne tente qu'une
synchronisation par commit. Quand tu modifies le cluster à la main, l'Application devient
`OutOfSync`, mais le commit suivi a déjà été synchronisé avec succès : le contrôleur ne
recommence pas. Ce choix laisse la possibilité d'une intervention manuelle d'urgence.
Avec `selfHeal`, cette retenue disparaît et tout écart est corrigé, en une seconde
environ dans le laboratoire.

Le `prune` est désactivé par défaut par sécurité, parce qu'une suppression ne se rattrape
pas comme une mise à jour. Un dossier renommé par erreur dans Git ferait disparaître
toutes ses ressources. Une seconde protection existe même avec `prune` : si Git ne décrit
plus aucune ressource, la synchronisation automatique refuse de tout supprimer, sauf si
`allowEmpty` est activé.

Le délai de plus de quatre minutes relevé au début s'explique par deux mécanismes empilés,
dont la documentation donne les valeurs par défaut. Le contrôleur ne refait sa comparaison qu'à l'expiration d'un délai
de 120 secondes, allongé d'un décalage aléatoire de 60 secondes au plus. Le repo server
garde de son côté en cache, trois minutes par défaut, le commit vers lequel pointe la
branche. Une comparaison faite peu après le push peut donc encore voir l'ancien commit,
et le changement n'est vu qu'à la comparaison suivante. En additionnant ces deux délais
de trois minutes au plus, on obtient un ordre de grandeur de six minutes : c'est un
calcul tiré des valeurs par défaut, pas un pire cas mesuré, et les durées relevées dans
le laboratoire en sont des exemples, pas des constantes. En production, un webhook, une
requête HTTP que le serveur Git envoie à `argocd-server` à chaque push, déclenche la
comparaison sans attendre.

## Vérifie-le toi-même

Cette section réutilise l'Application `web` et le dépôt créés dans
[[gitops-application-etats]]. Active la synchronisation automatique, pousse un commit et
attends sans rien faire d'autre. Prédis le délai.

```bash
argocd app set web --sync-policy automated
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/replicas: 2/replicas: 3/" work/web/web.yaml && /srv/publier "web : 3 replicas"'
kubectl -n demo-gitops-web wait --for=jsonpath='{.spec.replicas}'=3 deployment/web --timeout=600s
```

- `--sync-policy automated` : écrit `syncPolicy.automated` dans l'Application.
- `-n` : le namespace visé, celui du dépôt, de l'application ou d'Argo CD selon la commande.
- `exec ... -- sh -c '...'` : modifie le fichier dans le clone du Pod `depot`, puis publie.
- `sed -i "s/.../.../"` : remplace le nombre de réplicas dans le fichier.
- `--for=jsonpath='{.spec.replicas}'=3` : attend que le Deployment du cluster demande
  trois réplicas.
- `--timeout=600s` : abandonne après dix minutes.

```console
511a868 web : 3 replicas
deployment.apps/web condition met
```

Compare l'heure du push et l'heure du déploiement enregistrée par Argo CD.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- git -C work log -1 --format='%h poussé à %cI'
kubectl -n argocd get application web -o jsonpath='{range .status.history[-1:]}{.revision}{" déployé à "}{.deployStartedAt}{" "}{.initiatedBy}{"\n"}{end}'
```

- `-C work` : exécute `git` dans le clone de travail.
- `log -1 --format='%h poussé à %cI'` : affiche le dernier commit, avec son identifiant
  court et sa date.
- `-o jsonpath='{range .status.history[-1:]}...'` : affiche la dernière entrée de
  l'historique de l'Application, avec le commit, l'heure et l'auteur de la synchronisation.

```console
511a868 poussé à 2026-11-27T22:32:02Z
511a868009491c04e71179512d7fafb7fde38695 déployé à 2026-11-27T22:36:29Z {"automated":true}
```

Quatre minutes et vingt-sept secondes, et une synchronisation marquée `automated`. Un
autre essai a donné cinq minutes et quinze secondes : le décalage aléatoire et l'instant
du push par rapport au cycle font varier la durée. Provoque maintenant une dérive et laisse vingt secondes au contrôleur.

```bash
kubectl -n demo-gitops-web scale deployment web --replicas=5
sleep 20
kubectl -n argocd get application web
kubectl -n demo-gitops-web get deployment web
```

- `--replicas=5` : cinq Pods, alors que Git en demande trois.
- `sleep 20` : laisse le temps d'une correction, si elle devait venir.

```console
deployment.apps/web scaled
NAME   SYNC STATUS   HEALTH STATUS
web    OutOfSync     Healthy
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    5/5     5            5           16m
```

L'écart est vu et n'est pas corrigé. Active `selfHeal`, attends dix secondes, puis
recommence la même dérive.

```bash
argocd app set web --self-heal
sleep 10
kubectl -n demo-gitops-web get deployment web
kubectl -n demo-gitops-web scale deployment web --replicas=5
sleep 10
kubectl -n demo-gitops-web get deployment web
kubectl -n demo-gitops-web get events --field-selector reason=ScalingReplicaSet --sort-by=.lastTimestamp -o custom-columns=HEURE:.lastTimestamp,MESSAGE:.message | tail -4
```

- `--self-heal` : écrit `syncPolicy.automated.selfHeal: true`.
- `--field-selector reason=ScalingReplicaSet` : ne garde que les événements de mise à
  l'échelle.
- `--sort-by=.lastTimestamp` : trie par heure de dernière apparition.
- `-o custom-columns=...` : affiche l'heure et le message de chaque événement.
- `tail -4` : ne garde que les quatre dernières lignes.

```console
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    3/3     3            3           16m
deployment.apps/web scaled
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    3/3     3            3           16m
[...]
2026-11-27T22:37:09Z   Scaled up replica set web-ff6645ff4 from 3 to 5
2026-11-27T22:37:10Z   Scaled down replica set web-ff6645ff4 from 5 to 3
```

Le retour à trois suit le passage à cinq d'une seconde. Passe au prune : ajoute une
ConfigMap dans Git, force une comparaison pour ne pas attendre, et vérifie qu'elle
est créée.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'cat > work/web/config.yaml && /srv/publier "web : ajoute une ConfigMap"' <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: web-config
data:
  mode: demo
EOF
argocd app get web --refresh > /dev/null
argocd app wait web --sync --health --timeout 60 > /dev/null
kubectl -n demo-gitops-web get configmap web-config
```

- `exec -i` : transmet l'entrée standard, ici le manifeste, à la commande du Pod.
- `app get web --refresh` : demande une comparaison immédiate avec le dernier commit.
- `> /dev/null` : masque la sortie, qui n'apporte rien ici.
- `app wait web --sync --health` : attend que l'Application soit `Synced` et `Healthy`.
- `--timeout 60` : abandonne après soixante secondes.

```console
6c7bd41 web : ajoute une ConfigMap
NAME         DATA   AGE
web-config   1      1s
```

Retire maintenant le fichier de Git. Prédis ce que devient la ConfigMap dans le cluster.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'rm work/web/config.yaml && /srv/publier "web : retire la ConfigMap"'
argocd app get web --refresh | tail -6
sleep 10
kubectl -n demo-gitops-web get configmap web-config
```

- `rm work/web/config.yaml` : supprime le fichier du clone avant de publier.
- `tail -6` : ne garde que le tableau des ressources.

```console
151af35 web : retire la ConfigMap
Health Status:      Healthy

GROUP  KIND        NAMESPACE        NAME        STATUS     HEALTH   HOOK  MESSAGE
       ConfigMap   demo-gitops-web  web-config  OutOfSync                 configmap/web-config created
       Service     demo-gitops-web  web         Synced     Healthy        service/web unchanged
apps   Deployment  demo-gitops-web  web         Synced     Healthy        deployment.apps/web unchanged
NAME         DATA   AGE
web-config   1      25s
```

La ConfigMap est toujours là, marquée `OutOfSync`, et `selfHeal` n'y change rien. Active
le prune et force une comparaison.

```bash
argocd app set web --auto-prune
argocd app get web --refresh > /dev/null
sleep 5
kubectl -n demo-gitops-web get configmap web-config
kubectl -n argocd get application web -o jsonpath='{range .status.operationState.syncResult.resources[*]}{.kind}{"/"}{.name}{" : "}{.message}{"\n"}{end}'
```

- `--auto-prune` : écrit `syncPolicy.automated.prune: true`.
- `-o jsonpath='{range .status.operationState.syncResult.resources[*]}...'` : affiche,
  pour chaque ressource de la dernière synchronisation, son type, son nom et le résultat.

```console
Error from server (NotFound): configmaps "web-config" not found
ConfigMap/web-config : pruned
Service/web : service/web unchanged
Deployment/web : deployment.apps/web unchanged
```

Sur le laboratoire, dix secondes après `--auto-prune` et sans comparaison forcée, la
ConfigMap existait encore : le réglage ne s'applique qu'à la comparaison suivante.

## Idée reçue

« Avec l'auto-sync, plus personne ne peut modifier le cluster à la main. » C'est vrai
seulement avec `selfHeal`. L'auto-sync seul ne synchronise qu'une fois par commit, donc
une modification manuelle reste en place jusqu'au commit suivant, avec une Application
`OutOfSync` pour seul signal. Beaucoup d'équipes découvrent cette nuance le jour où un
correctif appliqué à la main disparaît, écrasé par un commit sans rapport.

## Relances probables

- **Comment suspendre l'auto-sync pendant un incident ?** En retirant `automated` de
  l'Application, ou en passant `automated.enabled` à `false`. Si l'Application vient d'un
  ApplicationSet, c'est lui qui la réécrit : voir [[gitops-app-of-apps-applicationset]].
- **Que se passe-t-il si la synchronisation automatique échoue ?** Elle retente d'abord
  l'opération cinq fois par défaut, avec un délai qui double de 5 à 80 secondes ;
  `syncPolicy.retry` change ce nombre et ces délais. Une fois les essais épuisés, Argo CD
  ne retente plus le même commit : il faut un nouveau commit ou une synchronisation
  manuelle. Un exemple est relevé dans [[gitops-appproject]].
- **`selfHeal` et un HPA peuvent-ils cohabiter ?** Pas sur un champ que Git définit aussi.
  Les deux se corrigent l'un l'autre sans fin, et le remède est dans
  [[gitops-diff-ignoredifferences]].
- **Peut-on faire un rollback avec l'auto-sync ?** Non, `argocd app rollback` est refusé
  sur une Application en synchronisation automatique. On revient en arrière par un
  `git revert`, ce qui garde Git exact.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/auto_sync/ — Automated Sync Policy : `automated`, `prune`, `allowEmpty`, `selfHeal`, `retry`, et la section « Automated Sync Semantics » sur l'unique tentative par commit et le refus du rollback.
- #link https://argo-cd.readthedocs.io/en/release-3.6/faq/#how-often-does-argo-cd-check-for-changes-to-my-git-or-helm-repository — FAQ : interrogation toutes les 120 secondes plus un décalage de 60 secondes au plus, réglée par `timeout.reconciliation`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/argocd-cm-yaml/ — argocd-cm.yaml : `timeout.reconciliation` fixe aussi l'expiration du cache des révisions Git du repo server.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/server-commands/argocd-repo-server/ — argocd-repo-server : l'option `--revision-cache-expiration`, trois minutes par défaut.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/webhook/ — Webhook Configuration : un webhook Git supprime le délai d'interrogation.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-options/#no-prune-resources — Sync Options, section « No Prune Resources » : l'annotation `Prune=false` protège un objet du prune.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/application.yaml — application.yaml commenté, section `syncPolicy.automated` : la synchronisation automatique retente par défaut une opération échouée cinq fois (5 s, 10 s, 20 s, 40 s, 80 s), réglable par `retry`.
