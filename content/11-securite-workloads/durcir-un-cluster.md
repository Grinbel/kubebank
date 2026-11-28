---
id: sec-durcir-cluster
titre: "On te confie un cluster qui n'a jamais été durci : par où commences-tu ?"
niveau: 4
tags: [durcissement, apiserver, kubelet, priorites]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question de priorités, pas de connaissances. Le jury veut voir si tu commences
par mesurer, si tu ordonnes les chantiers par risque et par coût, et si tu sais ce qu'un
cluster installé par défaut fait déjà bien. La réponse qui l'inquiète déroule vingt
contrôles sans ordre, ou propose d'installer trois outils avant d'avoir lu une seule
option de l'API server.

## Réponse en 30 secondes

Je commence par lire, pas par changer. Je relève les options de l'API server et des
kubelets, les liaisons vers `cluster-admin`, les namespaces sans profil Pod Security, et
je passe un outil comme kube-bench, qui confronte le cluster au référentiel CIS. Ensuite
je traite dans l'ordre ce qui donne le plus pour le moins d'effort. D'abord les accès :
une API qui n'est pas exposée à Internet et des droits d'administrateur réduits. Puis les
workloads : le profil `baseline` sur tous les namespaces, des NetworkPolicies qui refusent
par défaut. Puis les données et la visibilité : chiffrement des Secrets au repos et
journal d'audit. Enfin l'entretien : versions maintenues, nœuds à jour. Chaque
changement passe par un mode d'observation avant de bloquer.

## Comprendre

Lis le laboratoire de ce livre comme tu lirais un cluster dont tu hérites. C'est un
cluster kubeadm sans aucun réglage de sécurité ajouté. Le manifeste de l'API server
contient `--authorization-mode=Node,RBAC` et `--enable-admission-plugins=NodeRestriction`,
mais aucune option d'audit ni de chiffrement. La configuration du kubelet refuse l'accès
anonyme et délègue l'autorisation à l'API server, mais `seccompDefault` vaut `false`. Et
aucun des cinq namespaces d'un laboratoire neuf ne porte de label Pod Security.

| Contrôle | Relevé sur le laboratoire | Verdict |
|---|---|---|
| autorisation de l'API | `Node,RBAC` | bon : pas de mode `AlwaysAllow` |
| admission | défauts, plus `NodeRestriction` | bon : un kubelet ne modifie que son nœud |
| etcd | `https://127.0.0.1:2379`, certificat client | bon : TLS, et l'API server s'authentifie |
| kubelet | anonyme refusé, autorisation `Webhook`, port en lecture seule fermé | bon |
| journal d'audit | aucune option `--audit-*` | absent |
| chiffrement au repos | aucune option `--encryption-provider-config` | absent |
| seccomp par défaut | `seccompDefault: false` | absent |
| Pod Security | 5 namespaces sans profil sur 5 | absent |

Ce relevé donne deux enseignements. Le premier est qu'une installation récente n'est pas
une passoire : RBAC, l'isolation des kubelets et le TLS entre composants sont en place
sans que tu demandes rien. Le second est que tout ce qui demande une décision est
laissé vide : ce qu'on journalise, ce qu'un Pod a le droit de demander, qui parle à qui.
Durcir consiste surtout à prendre ces décisions.

L'ordre que je propose suit un raisonnement d'attaquant. La première chose qu'il lui
faut est un accès, donc je ferme d'abord les portes. La documentation demande que l'API
server, l'API des kubelets et etcd ne soient pas exposés à Internet, et que le groupe
`system:masters` ne serve qu'en dernier recours, parce qu'il contourne RBAC et ne se
révoque pas. Je liste les liaisons vers `cluster-admin` et je réduis celles qui ne se
justifient pas.

La deuxième étape borne ce qu'un accès permet. Sans contrôle d'admission, le droit de
créer un Pod donne un accès direct aux nœuds : la documentation le dit dans ces termes.
Le profil `baseline` sur tous les namespaces ferme ce passage pour un coût faible, parce
que peu d'applications en ont besoin. Des NetworkPolicies qui refusent tout par défaut
limitent ensuite les déplacements d'un Pod compromis.

La troisième étape protège ce qui a de la valeur et rend le cluster observable. Le
chiffrement des Secrets au repos protège les sauvegardes d'etcd. Le journal d'audit ne
bloque rien, mais sans lui tu ne sauras ni détecter ni reconstituer un incident. La
dernière étape est permanente : le projet ne maintient que les trois dernières versions
mineures, donc un cluster qui prend du retard cesse de recevoir les correctifs.

Reste l'outil de mesure. Le CIS Kubernetes Benchmark est un référentiel de contrôles
publié par le Center for Internet Security, et kube-bench l'exécute sur un cluster. Il
sert à trouver ce que tu as oublié et à suivre une progression. Il ne dit pas quoi
traiter d'abord. Sur un cluster managé, il ne peut pas inspecter les nœuds du control
plane, auxquels tu n'as pas accès : seuls les contrôles des workers s'y jouent.

## Vérifie-le toi-même

Toutes ces commandes lisent et ne modifient rien. Commence par les options de l'API
server, dans le manifeste de son Pod statique.

```bash
docker exec kubebank-control-plane grep -E 'authorization-mode|admission-plugins|anonymous-auth|audit|encryption-provider|etcd-servers|etcd-certfile' /etc/kubernetes/manifests/kube-apiserver.yaml
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control
  plane, qui est un conteneur Docker avec kind.
- `grep -E '...'` : active les expressions étendues, pour chercher plusieurs motifs
  séparés par une barre verticale.

```console
    - --authorization-mode=Node,RBAC
    - --enable-admission-plugins=NodeRestriction
    - --etcd-certfile=/etc/kubernetes/pki/apiserver-etcd-client.crt
    - --etcd-servers=https://127.0.0.1:2379
```

Sept motifs cherchés, quatre lignes trouvées : rien sur l'audit, rien sur le chiffrement,
et l'accès anonyme garde sa valeur par défaut. Interroge maintenant la configuration
réelle d'un kubelet, par l'API server.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | jq -c '.kubeletconfig | {anonymous: .authentication.anonymous.enabled, autorisation: .authorization.mode, readOnlyPort, seccompDefault, rotateCertificates}'
```

- `get --raw .../proxy/configz` : demande à l'API server de relayer la requête vers le
  kubelet du nœud, qui renvoie sa configuration en JSON.
- `jq -c '...'` : extrait cinq champs et les affiche sur une seule ligne.

```console
{"anonymous":false,"autorisation":"Webhook","readOnlyPort":null,"seccompDefault":false,"rotateCertificates":true}
```

Le champ `readOnlyPort` est absent, ce qui correspond à sa valeur par défaut, zéro : le
port sans authentification est fermé. Passe aux droits et aux namespaces.

```bash
kubectl get clusterrolebindings -o custom-columns='NAME:.metadata.name,ROLE:.roleRef.name,SUBJECTS:.subjects[*].name' | grep -w cluster-admin
kubectl get namespaces --no-headers | wc -l
kubectl get namespaces --selector='!pod-security.kubernetes.io/enforce' --no-headers | wc -l
```

- `-o custom-columns='...'` : affiche le nom de la liaison, le rôle visé et ses sujets.
- `grep -w cluster-admin` : ne garde que les lignes qui contiennent ce mot entier.
- `--no-headers` : retire la ligne d'en-tête, pour que `wc -l` compte les objets.
- `--selector='!...'` : ne garde que les namespaces qui n'ont pas ce label.

```console
cluster-admin                                                           cluster-admin                                                           system:masters
kubeadm:cluster-admins                                                  cluster-admin                                                           kubeadm:cluster-admins
5
5
```

Deux groupes seulement sont administrateurs du cluster, ce qui est sain. En revanche les
5 namespaces du laboratoire neuf acceptent n'importe quel Pod, privilégié compris. Chaque
namespace que tu crées ensuite s'ajoute aux deux nombres tant que tu ne lui poses pas de label.

## Idée reçue

« Un cluster est sécurisé quand il passe le benchmark CIS. » Le benchmark vérifie des
réglages, pas ton usage. Un cluster peut réussir tous les contrôles du control plane et
laisser chaque équipe lancer des Pods privilégiés, ou donner `cluster-admin` au pipeline
de déploiement. Sur une offre managée, les contrôles du control plane ne peuvent même pas
être joués. Le benchmark est un inventaire, et c'est ton modèle de menace qui dit quoi
corriger en premier.

## Relances probables

- **Quel est le premier changement que tu fais en production ?** Un changement qui
  observe sans bloquer : les labels `warn` et `audit` de Pod Security au niveau
  `baseline` sur tous les namespaces, et le journal d'audit. La marche à suivre est dans
  [[sec-psa-migration]] et [[acc-audit]].
- **Pourquoi `system:masters` est-il un problème particulier ?** Parce que ses membres
  contournent toute vérification RBAC, et qu'on ne peut pas leur retirer ce pouvoir en
  supprimant une liaison. Les escalades voisines sont dans [[acc-escalade-rbac]].
- **Que durcis-tu sur le kubelet ?** L'authentification et l'autorisation de son API :
  accès anonyme refusé, mode `Webhook`. Sans fichier de configuration, ses défauts sont
  l'accès anonyme et le mode `AlwaysAllow`. kubeadm corrige les deux, comme le montre le
  relevé.
- **Comment éviter que le durcissement régresse ?** En le posant à l'admission plutôt
  que dans une revue manuelle : profils Pod Security et politiques comme celles de
  [[sec-validating-admission-policy]], versionnés avec le reste de la configuration.

## Ce qui distingue une réponse senior

Une réponse senior parle d'ordre, de coût et de preuve. Elle refuse de donner une liste
sans avoir demandé ce que le cluster héberge, qui y déploie et s'il est managé, parce
que ces trois réponses changent les priorités. Elle distingue ce qui se pose en une
heure sans risque, l'audit et les modes d'avertissement, de ce qui se négocie avec les
équipes pendant des semaines, le profil `restricted` et les NetworkPolicies. Elle sait
qu'un durcissement brutal se paie par une panne, puis par un retour en arrière qui
discrédite la démarche. Elle mesure donc avant et après, avec le même outil, et montre
une courbe plutôt qu'un état. Elle rappelle enfin que le control plane n'est qu'une
couche : les images, le compte du pipeline de déploiement et les accès au fournisseur
de cloud ouvrent des chemins qu'aucune option de l'API server ne ferme.

## Sources

- #link https://kubernetes.io/docs/concepts/security/security-checklist/ — Security Checklist : la liste de contrôle du projet, par domaine ; `system:masters` réservé au dernier recours, API, kubelet et etcd non exposés, profils Pod Security sur tous les namespaces, chiffrement au repos.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/#pod-security — même page, section « Pod security » : sans admission supplémentaire, le droit de créer un Pod donne un accès direct et sans restriction aux nœuds.
- #link https://kubernetes.io/docs/tasks/administer-cluster/securing-a-cluster/ — Securing a Cluster : TLS partout, authentification et autorisation de l'API et du kubelet, accès à etcd, journal d'audit, chiffrement des Secrets.
- #link https://kubernetes.io/docs/reference/access-authn-authz/kubelet-authn-authz/ — Kubelet authentication/authorization : par défaut l'API du kubelet accepte les requêtes anonymes et autorise tout ; `--anonymous-auth=false` et le mode `Webhook` corrigent ces défauts.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : `readOnlyPort` vaut 0 par défaut, ce qui désactive le port en lecture seule.
- #link https://kubernetes.io/docs/concepts/security/rbac-good-practices/#least-privilege — Role Based Access Control Good Practices, section « Least privilege » : les membres de `system:masters` contournent RBAC et ne peuvent pas être révoqués par la suppression d'une liaison.
- #link https://kubernetes.io/releases/ — Releases : le projet maintient les branches des trois dernières versions mineures.
- #link https://github.com/aquasecurity/kube-bench — kube-bench : l'outil exécute les contrôles documentés dans le CIS Kubernetes Benchmark.
- #link https://github.com/aquasecurity/kube-bench/blob/main/docs/running.md — kube-bench, Running kube-bench : sur un cluster managé, les nœuds du control plane ne peuvent pas être inspectés, seuls les contrôles des workers restent possibles.
