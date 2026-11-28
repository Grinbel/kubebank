---
id: sec-psa-migration
titre: "Comment amener un namespace déjà en production au profil `restricted` sans provoquer de panne ?"
niveau: 3
tags: [pod-security, admission, migration]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste ta façon de déployer un contrôle de sécurité sur un système qui tourne. Il
veut entendre une progression mesurée, avec les outils que Pod Security Admission fournit
pour cela. La réponse qui l'inquiète est « je pose le label `enforce` et je corrige ce qui
casse », parce que rien ne casse le jour même.

## Réponse en 30 secondes

Je ne commence jamais par `enforce`. Je mesure d'abord, avec un `kubectl label` en
`--dry-run=server` : l'API server évalue les Pods existants contre le nouveau profil et
me renvoie la liste des fautifs, sans rien changer. Je pose ensuite `warn` et `audit` au
niveau visé, pour que chaque déploiement non conforme produise un avertissement et une
annotation dans le journal d'audit. Les équipes corrigent leurs manifestes. Quand les
avertissements ont cessé, je pose `enforce`, avec une version épinglée pour qu'une montée
de version du cluster ne durcisse pas la règle par surprise. Le piège est que `enforce`
ne supprime aucun Pod existant : un Pod non conforme continue de tourner, puis ne peut
plus être recréé le jour où un drain, une éviction ou un rollout le remplace.

## Comprendre

Sur le laboratoire, le namespace `demo-sec-migr` contient un Deployment `ancien`, écrit
sans aucun `securityContext`, et un Pod `hote` qui utilise le réseau du nœud. Tu poses
directement le label `enforce=restricted`. Les deux Pods restent `Running`, et la
commande n'affiche que des avertissements. Tu supprimes ensuite le Pod du Deployment,
comme le ferait le drain d'un nœud. Le Deployment tombe à zéro réplica et y reste, parce
que le Pod de remplacement est refusé. La panne arrive donc plus tard, à un moment que tu
n'as pas choisi, et sans lien apparent avec ton changement.

Ce comportement vient de la nature de l'admission. Pod Security Admission, PSA, est un
contrôle placé sur les créations et les modifications de Pods. Il ne parcourt pas les
Pods en place et n'en évince aucun. Au moment où tu changes le label `enforce`, il
évalue les Pods du namespace, mais seulement pour t'avertir. Un namespace peut donc
afficher `enforce=restricted` et héberger des Pods qui violent ce profil.

```diagram
type: blocks
caption: Chaque étape répond à une question avant de passer à la suivante. Seule la dernière peut refuser un Pod.
nodes:
  - {id: mesure, label: "1. mesurer", sub: "label --dry-run=server", at: [1, 1]}
  - {id: observe, label: "2. observer", sub: "warn et audit au niveau visé", at: [2, 1]}
  - {id: corrige, label: "3. corriger", sub: "securityContext des manifestes", at: [3, 1]}
  - {id: impose, label: "4. imposer", sub: "enforce, version épinglée", at: [4, 1], style: accent}
edges:
  - mesure -> observe: qui viole ?
  - observe -> corrige: qui déploie ?
  - corrige -> impose: plus d'alerte
```

La première étape utilise une propriété peu connue. Un `kubectl label` lancé avec
`--dry-run=server` est envoyé à l'API server, qui exécute toute l'admission puis
n'enregistre rien. PSA joue donc son évaluation des Pods existants et renvoie ses
avertissements, un par Pod fautif, avec les contrôles manqués. Tu obtiens l'inventaire
du travail à faire, pour un namespace ou pour tous.

La deuxième étape rend le problème visible à ceux qui peuvent le corriger. Le mode `warn`
s'adresse à l'auteur du déploiement, dans son terminal ou dans les journaux de son
pipeline. Le mode `audit` s'adresse à toi : il ajoute l'annotation
`pod-security.kubernetes.io/audit-violations` à l'entrée du journal d'audit de l'API
server. Ces deux modes s'appliquent aussi aux Deployments et aux autres objets qui
portent un modèle de Pod, donc l'alerte arrive dès le `kubectl apply`.

La dernière étape pose `enforce`, et la documentation prévoit d'en épingler la version
avec le label `pod-security.kubernetes.io/enforce-version`. Les profils évoluent d'une
version de Kubernetes à l'autre. Avec la valeur par défaut `latest`, une mise à jour du
cluster peut rendre non conforme un Pod qui l'était la veille. Avec `v1.37`, la règle
appliquée reste celle de la version 1.37, et tu gardes `warn` et `audit` sur `latest`
pour voir venir les exigences suivantes.

Restent les exceptions. Un agent de supervision qui a besoin de `hostPath` ne sera jamais
`restricted`. La réponse propre est de le placer dans un namespace à part, avec un profil
plus large et des droits RBAC serrés. PSA connaît aussi des exemptions par nom
d'utilisateur, par RuntimeClass ou par namespace, mais elles se déclarent dans la
configuration de l'API server, que tu ne contrôles pas toujours sur un cluster managé.

## Vérifie-le toi-même

Crée un namespace sans label, avec un Deployment ordinaire et un Pod sur le réseau du
nœud.

```bash
kubectl create namespace demo-sec-migr
kubectl -n demo-sec-migr create deployment ancien --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-sec-migr run hote --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --overrides='{"spec":{"hostNetwork":true}}' -- pause
kubectl -n demo-sec-migr wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-sec-migr` : le namespace de travail.
- `--image=...` : l'image de test ; `--` introduit la commande du conteneur.
- `--overrides='...'` : fusionne ce fragment JSON dans le Pod, ici pour demander le
  réseau du nœud.
- `--for=condition=Ready` : attend que les Pods soient prêts ; `--all` les vise tous ;
  `--timeout=60s` abandonne au bout d'une minute.

Prédis le nombre de Pods fautifs pour chaque profil, puis demande à l'API server.

```bash
kubectl label --dry-run=server --overwrite namespace demo-sec-migr pod-security.kubernetes.io/enforce=baseline
kubectl label --dry-run=server --overwrite namespace demo-sec-migr pod-security.kubernetes.io/enforce=restricted
kubectl get namespace demo-sec-migr --show-labels
```

- `--dry-run=server` : l'API server traite la requête en entier, admission comprise, mais
  n'enregistre rien.
- `--overwrite` : autorise le remplacement d'un label existant.
- `--show-labels` : ajoute une colonne avec les labels de l'objet.

```console
Warning: existing pods in namespace "demo-sec-migr" violate the new PodSecurity enforce level "baseline:latest"
Warning: hote: host namespaces
namespace/demo-sec-migr labeled (server dry run)
Warning: existing pods in namespace "demo-sec-migr" violate the new PodSecurity enforce level "restricted:latest"
Warning: ancien-6c866cf84f-qrp7j: allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile
Warning: hote: host namespaces, allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile
namespace/demo-sec-migr labeled (server dry run)
NAME            STATUS   AGE   LABELS
demo-sec-migr   Active   1s    kubernetes.io/metadata.name=demo-sec-migr
```

Un Pod viole `baseline`, deux violent `restricted`, et le namespace n'a reçu aucun label.
Fais maintenant ce qu'il ne faut pas faire : pose `enforce` pour de bon, sans avoir rien
corrigé.

```bash
kubectl label namespace demo-sec-migr pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=v1.37
kubectl -n demo-sec-migr get pods
```

- `pod-security.kubernetes.io/enforce-version=v1.37` : épingle le profil à sa définition
  de la version 1.37.

```console
Warning: existing pods in namespace "demo-sec-migr" violate the new PodSecurity enforce level "restricted:v1.37"
Warning: ancien-6c866cf84f-qrp7j: allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile
Warning: hote: host namespaces, allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile
namespace/demo-sec-migr labeled
NAME                      READY   STATUS    RESTARTS   AGE
ancien-6c866cf84f-qrp7j   1/1     Running   0          1s
hote                      1/1     Running   0          1s
```

Rien n'est tombé. Supprime le Pod du Deployment, comme le ferait un drain, et regarde si
son remplaçant arrive.

```bash
kubectl -n demo-sec-migr delete pod -l app=ancien
kubectl -n demo-sec-migr get pods
kubectl -n demo-sec-migr get deployment ancien
```

- `-l app=ancien` : vise les Pods qui portent ce label, donc ceux du Deployment.

```console
pod "ancien-6c866cf84f-qrp7j" deleted from demo-sec-migr namespace
NAME   READY   STATUS    RESTARTS   AGE
hote   1/1     Running   0          7s
NAME     READY   UP-TO-DATE   AVAILABLE   AGE
ancien   0/1     0            0           7s
```

Le Deployment n'a plus aucun Pod et ne s'en relèvera pas seul. Le Pod `hote`, plus fautif
encore, tourne toujours : s'il est supprimé ou évincé, personne ne pourra le recréer.
Supprime le namespace.

```bash
kubectl delete namespace demo-sec-migr
```

## Idée reçue

« Si rien ne casse quand je pose `enforce`, c'est que le namespace est conforme. »
L'expérience montre le contraire : deux Pods non conformes ont continué de tourner sous
`enforce=restricted`. Le label ne juge que les prochaines créations. La preuve de
conformité est le `--dry-run=server` qui ne renvoie aucun avertissement, pas l'absence
de panne dans l'heure qui suit.

## Relances probables

- **Comment savoir quels namespaces n'ont encore aucun profil ?** La documentation
  recommande de traiter un namespace sans label comme un namespace pas encore évalué. Tu
  les listes avec un sélecteur de labels :
  `kubectl get namespaces --selector='!pod-security.kubernetes.io/enforce'`.
- **Peut-on exempter le compte du contrôleur de ReplicaSets ?** Il ne faut pas. La
  documentation prévient qu'exempter un compte de contrôleur revient à exempter tout
  utilisateur capable de créer l'objet correspondant, donc à vider le contrôle.
- **Comment suivre la progression à l'échelle du cluster ?** L'API server expose la
  métrique `pod_security_evaluations_total`, détaillée par mode, par niveau et par
  décision. Quand les violations relevées en mode `audit` tombent à zéro, tu peux passer à
  `enforce`.
- **Quels champs faut-il écrire pour satisfaire `restricted` ?** Les quatre que
  l'avertissement énumère, expliqués dans [[sec-pod-security-admission]] et
  [[sec-securitycontext]].

## Ce qui distingue une réponse senior

Une réponse senior parle de la fenêtre de risque et de qui porte le travail. Elle annonce
que le coût n'est pas dans le label mais dans les manifestes des équipes, et qu'il faut
donc leur donner le signal `warn` plusieurs semaines avant l'échéance, avec la liste
tirée du dry-run. Elle sait que les images tierces qui exigent root sont le vrai point
dur, et propose pour elles un namespace séparé en `baseline` plutôt qu'une exception
générale. Elle pose `enforce` juste après un redéploiement complet réussi sous `warn`,
pour que la conformité ait été prouvée par des créations réelles. Elle rappelle enfin que
PSA ne sait pas tout exprimer, et qu'une règle plus fine relève de
[[sec-validating-admission-policy]].

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/#add-labels-to-existing-namespaces-with-kubectl-label — Enforce Pod Security Standards with Namespace Labels : quand un label `enforce` change, chaque Pod du namespace est évalué et les violations reviennent en avertissements ; l'usage de `--dry-run=server` et le sélecteur des namespaces sans label.
- #link https://kubernetes.io/docs/setup/best-practices/enforcing-pod-security-standards/#adopt-a-multi-mode-strategy — Enforcing Pod Security Standards, section « Adopt a multi-mode strategy » : poser `warn` et `audit` au niveau visé avant `enforce`, puis les garder sur `latest` quand `enforce` est épinglé.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#pod-security-admission-labels-for-namespaces — Pod Security Admission : les labels de version, qui épinglent un profil à sa définition d'une version mineure.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#exemptions — même page, section « Exemptions » : exemptions par utilisateur, RuntimeClass ou namespace, configurées dans l'API server, et mise en garde sur les comptes des contrôleurs.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#metrics — même page, section « Metrics » : la métrique `pod_security_evaluations_total`.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/audit-annotations/#pod-security-kubernetes-io-audit-violations — Audit Annotations : l'annotation `pod-security.kubernetes.io/audit-violations` portée par l'entrée du journal d'audit.
