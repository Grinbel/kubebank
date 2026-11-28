---
id: gitops-secrets
titre: "Comment gères-tu les secrets quand tout l'état voulu est dans Git ?"
niveau: 3
tags: [gitops, secrets, securite]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste si tu as rencontré la contradiction de fond du GitOps : tout doit être dans
Git, sauf ce qui ne doit jamais y être en clair. La réponse qui inquiète est « on met le
Secret en base64 dans un dépôt privé ». La bonne réponse cite au moins deux familles de
solutions, dit ce que chacune laisse dans Git, et où se trouve la clé.

## Réponse en 30 secondes

Un Secret Kubernetes n'est pas chiffré, ses valeurs sont seulement encodées en base64,
donc il ne va jamais tel quel dans Git. Deux familles de solutions existent. La première
range dans Git une version chiffrée : Sealed Secrets chiffre avec la clé publique d'un
contrôleur du cluster, qui est seul à pouvoir déchiffrer ; SOPS chiffre les valeurs d'un
fichier avec une clé de KMS, age ou PGP. La seconde ne range dans Git qu'une référence :
External Secrets Operator lit la valeur dans un coffre externe, Vault ou le gestionnaire
de secrets du cloud, et crée le Secret dans le cluster. La documentation d'Argo CD
recommande que le secret soit matérialisé sur le cluster de destination, et déconseille
de l'injecter pendant la génération des manifestes.

## Comprendre

Reprends l'Application `web` du laboratoire et suppose qu'elle ait besoin du mot de passe
d'une base de données. Si tu ajoutes un objet Secret dans le dossier `web` du dépôt,
Argo CD le déploiera sans difficulté. Le mot de passe sera alors lisible par toute
personne qui peut cloner le dépôt, et il restera dans l'historique Git même après un
commit qui le retire. Un secret poussé en clair se considère comme divulgué : on le
change, on ne se contente pas de l'effacer.

Toutes les solutions reposent sur la même idée : ce que Git contient ne suffit pas à
obtenir la valeur. Elles diffèrent par ce qui est versionné et par le détenteur de la clé.

```diagram
type: blocks
caption: Avec un opérateur de secrets, Git ne contient qu'une référence. La valeur passe du coffre au cluster sans traverser ni Git ni Argo CD.
nodes:
  - {id: git, label: Git, sub: "ExternalSecret", at: [1, 1], style: store}
  - {id: argo, label: Argo CD, sub: "applique la référence", at: [2, 1]}
  - {id: op, label: opérateur, sub: "External Secrets", at: [3, 1], style: accent}
  - {id: sec, label: Secret, sub: "créé dans le cluster", at: [4, 1]}
  - {id: coffre, label: coffre externe, sub: "Vault, KMS du cloud", at: [3, 2], style: ext}
edges:
  - git -> argo
  - argo -> op: ExternalSecret
  - coffre -> op: valeur
  - op => sec: crée, rafraîchit
```

| Outil | Ce qui est dans Git | Qui peut obtenir la valeur | Point d'attention |
|---|---|---|---|
| Sealed Secrets | un objet SealedSecret, chiffré avec la clé publique du contrôleur | le contrôleur du cluster cible, qui garde la clé privée | sauvegarder la clé privée, sans quoi rien n'est déchiffrable ailleurs |
| SOPS | un fichier dont les valeurs sont chiffrées | qui détient la clé : celle d'un KMS, le service de clés d'un cloud, ou d'age ou PGP | il faut un outil qui déchiffre au déploiement |
| External Secrets Operator | un objet ExternalSecret, qui nomme une entrée du coffre | l'opérateur, authentifié auprès du coffre | le coffre devient une dépendance du cluster |
| Secrets Store CSI Driver | un objet SecretProviderClass | le pilote, qui monte la valeur en fichier dans le Pod | la lecture a lieu au démarrage du Pod |

Sealed Secrets convient quand tu veux rester autonome. L'utilitaire `kubeseal` chiffre un
Secret avec la clé publique du contrôleur, et le résultat peut être publié sans risque.
Par défaut, le nom et le namespace du Secret font partie des données chiffrées, donc un
SealedSecret copié dans un autre namespace ne se déchiffre pas. Le contrôleur ajoute une
nouvelle clé tous les trente jours et garde les anciennes. Ce renouvellement ne remplace
pas la rotation des secrets eux-mêmes.

External Secrets Operator convient quand un coffre existe déjà. Git contient un objet qui
dit quelle entrée lire et dans quel Secret l'écrire. L'opérateur relit le coffre à
intervalle régulier, fixé par le champ `refreshInterval`, donc une rotation faite dans le
coffre arrive dans le cluster sans commit.

Reste le choix du moment où le secret est déchiffré. Argo CD distingue deux styles. Dans
le premier, le secret est produit sur le cluster de destination par un opérateur, et
Argo CD ne le voit jamais. Dans le second, un plugin injecte la valeur pendant la
génération des manifestes. La documentation met fortement en garde contre ce second
style, pour trois raisons : Argo CD doit alors avoir accès aux secrets et garde les
manifestes générés en clair dans son cache Redis, la mise à jour d'un secret se retrouve
liée aux synchronisations, et le procédé est incompatible avec la pratique qui consiste à
stocker dans Git les manifestes déjà rendus.

## Idée reçue

« Le dépôt est privé, donc un Secret en base64 y est en sécurité. » Le base64 est un
encodage réversible sans clé. Le dépôt privé déplace seulement la question vers la liste
de ceux qui peuvent le cloner, qui comprend les développeurs, la CI, les miroirs et les
postes de travail. La documentation de Kubernetes rappelle en plus que les Secrets sont,
par défaut, stockés sans chiffrement dans etcd : chiffrer dans Git ne dispense pas
d'activer le chiffrement au repos dans le cluster, décrit dans [[sec-chiffrement-secrets]].

## Relances probables

- **Comment fais-tu tourner un secret avec chaque approche ?** Avec un coffre externe, tu
  changes la valeur dans le coffre et l'opérateur la propage. Avec Sealed Secrets ou SOPS,
  tu chiffres la nouvelle valeur et tu la commites, ce qui laisse une trace dans
  l'historique. Ce que vaut un Secret sans chiffrement est dans [[cfg-secret-base64]].
- **Que se passe-t-il si tu perds le cluster qui porte Sealed Secrets ?** Sans sauvegarde
  de la clé privée du contrôleur, les SealedSecrets de Git sont indéchiffrables et tous les
  secrets doivent être régénérés. Cette clé fait donc partie du plan de reprise.
- **Flux fait-il mieux qu'Argo CD sur ce point ?** Flux sait déchiffrer SOPS lui-même, au
  moment d'appliquer, sans contrôleur supplémentaire. La documentation d'Argo CD ne décrit
  pas de déchiffrement intégré et recommande un opérateur côté cluster. La comparaison complète
  est dans [[gitops-promotion-flux]].
- **Argo CD affiche-t-il les valeurs des Secrets ?** Non. Son API masque les valeurs des
  Secrets : `argocd app diff` signale qu'une valeur a changé, mais l'affiche sous forme de
  signes `+`. Celui qui peut lire les Secrets avec `kubectl` les voit toujours, ce qui renvoie au RBAC de Kubernetes.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/secret-management/ — Secret Management : les deux styles, la recommandation du secret matérialisé sur le cluster de destination et les trois inconvénients de l'injection à la génération des manifestes.
- #link https://github.com/bitnami/sealed-secrets#overview — Sealed Secrets, sections « Overview », « Scopes » et « Sealing key renewal » : chiffrement asymétrique, portée `strict` par défaut, renouvellement de la clé tous les trente jours, et clé privée conservée dans le seul cluster.
- #link https://external-secrets.io/latest/introduction/overview/ — External Secrets Operator, API Overview : le contrôleur lit un coffre externe, crée le Secret et le met à jour quand la valeur change ; rôles de SecretStore et ExternalSecret.
- #link https://github.com/getsops/sops — SOPS : éditeur de fichiers chiffrés, avec AWS KMS, GCP KMS, Azure Key Vault, age et PGP.
- #link https://fluxcd.io/flux/security/secrets-management/ — Flux, Secrets Management : Flux déchiffre lui-même les secrets SOPS juste avant de les appliquer, et le panorama des opérateurs et des pilotes CSI.
- #link https://secrets-store-csi-driver.sigs.k8s.io/concepts — Secrets Store CSI Driver, Concepts : au démarrage du Pod, le pilote lit le coffre externe et monte le contenu dans un volume `tmpfs`.
- #link https://kubernetes.io/docs/concepts/configuration/secret/ — Secrets : les Secrets sont par défaut stockés sans chiffrement dans etcd, et la page liste les mesures à prendre.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#secrets — Security, section « Secrets » : l'API d'Argo CD ne renvoie jamais les valeurs des Secrets et les masque dans ses réponses et ses journaux.
