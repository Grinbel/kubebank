---
id: cfg-secrets-production
titre: "Comment gères-tu les secrets en production : Sealed Secrets, External Secrets Operator ou Secrets Store CSI Driver ?"
niveau: 4
tags: [secret, gitops, securite, production]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut une comparaison raisonnée, pas un nom d'outil. Il écoute si tu poses les
deux questions qui départagent les solutions : où vit la valeur de référence du secret,
et le secret finit-il ou non dans un objet Secret du cluster. Citer un outil sans dire ce
qu'il laisse dans etcd est la réponse qui l'inquiète.

## Réponse en 30 secondes

Les trois outils ne résolvent pas le même problème. Sealed Secrets chiffre un Secret avec
la clé publique d'un contrôleur du cluster : le résultat se commite dans Git, et seul ce
contrôleur sait le déchiffrer pour recréer le Secret. External Secrets Operator laisse la
valeur dans un coffre externe, comme Vault ou le gestionnaire de secrets d'un cloud, et la
recopie périodiquement dans un Secret Kubernetes ; Git ne contient qu'une
référence. Le Secrets Store CSI Driver va chercher la valeur dans le coffre au démarrage
du Pod et la monte comme fichier dans un volume en mémoire, sans créer de Secret. Je
choisis selon la source de vérité voulue, Git ou un coffre, et selon que j'accepte ou non
la présence du secret dans etcd.

## Comprendre

Pars d'une équipe qui déploie tout depuis Git. Ses Deployments, ses Services et ses
ConfigMaps sont dans le dépôt, et un outil les applique au cluster. Reste le Secret `db`,
dont le manifeste contient `password: czNjcjN0`. Cette valeur est du base64, donc le mot
de passe en clair pour quiconque lit le dépôt. L'équipe ne peut pas le commiter, et si
elle le crée à la main, le cluster ne se reconstruit plus à partir de Git. Les trois
outils sont trois façons de sortir de cette impasse.

```diagram
type: blocks
caption: Sealed Secrets et External Secrets Operator aboutissent à un Secret Kubernetes ordinaire. Le Secrets Store CSI Driver monte la valeur dans le Pod sans passer par un Secret.
nodes:
  - {id: git, label: Git, sub: "SealedSecret chiffré", at: [1, 1], style: ext}
  - {id: coffre, label: coffre externe, sub: "Vault, cloud", at: [1, 3], style: ext}
  - {id: ss, label: Sealed Secrets, sub: "contrôleur, clé privée", at: [2, 1]}
  - {id: eso, label: External Secrets, sub: "opérateur", at: [2, 2]}
  - {id: csi, label: Secrets Store CSI, sub: "DaemonSet sur chaque nœud", at: [2, 3]}
  - {id: secret, label: Secret Kubernetes, sub: "enregistré dans etcd", at: [3, 1], style: store}
  - {id: tmpfs, label: volume tmpfs, sub: "fichiers en mémoire", at: [3, 3]}
  - {id: pod, label: Pod, sub: "application", at: [4, 2], style: accent}
edges:
  - git -> ss: lit
  - ss -> secret: déchiffre, crée
  - coffre -> eso: lit
  - eso -> secret: crée, rafraîchit
  - coffre -> csi: lit
  - csi -> tmpfs: écrit
  - secret -> pod: variable ou volume
  - tmpfs -> pod: volume
```

Sealed Secrets garde Git comme source de vérité. Un contrôleur, un programme installé
dans le cluster qui surveille ses objets et agit sur eux, y détient une paire de clés. L'utilitaire `kubeseal` chiffre un Secret avec la clé
publique et produit un objet `SealedSecret`, que le projet déclare sûr à stocker même dans
un dépôt public. Seul le contrôleur, qui a la clé privée, peut le déchiffrer, et il crée
alors un Secret ordinaire que les Pods consomment comme d'habitude. Par défaut le
chiffrement inclut le nom et le namespace du Secret : un `SealedSecret` copié dans un
autre namespace ne se déchiffre pas. Les clés de scellement sont renouvelées tous les
trente jours, les anciennes étant conservées pour relire les anciens objets.

External Secrets Operator, ESO, est un opérateur, c'est-à-dire un contrôleur ajouté au
cluster pour automatiser une tâche. Il place la source de vérité dans un gestionnaire de
secrets externe. Deux types d'objets décrivent le travail. Un `SecretStore`, ou sa
variante `ClusterSecretStore` visible de tous les namespaces, dit comment accéder au
coffre. Un `ExternalSecret` dit quelles valeurs y prendre et dans quel Secret les écrire.
L'opérateur lit le coffre, crée le Secret Kubernetes, et le remet à jour selon le champ
`refreshInterval`. Git ne contient que ces deux objets, donc des références et aucune
valeur.

Le Secrets Store CSI Driver supprime l'intermédiaire. C'est un pilote CSI (Container
Storage Interface), l'interface par laquelle Kubernetes délègue le montage d'un volume à
un programme tiers. Il tourne en DaemonSet, l'objet qui place un exemplaire d'un Pod sur chaque nœud. Le Pod déclare un volume de
ce pilote et désigne un objet `SecretProviderClass`, qui nomme le coffre et les valeurs
voulues. Au démarrage du Pod, le pilote interroge le coffre et écrit les valeurs dans un
`tmpfs`, un volume en mémoire, monté dans le conteneur. Aucun Secret Kubernetes n'est
créé, donc rien n'est écrit dans etcd, la base de données du cluster.

| | Sealed Secrets | External Secrets Operator | Secrets Store CSI Driver |
|---|---|---|---|
| Source de vérité | Git, chiffré | coffre externe | coffre externe |
| Dans Git | la valeur chiffrée | une référence | une référence |
| Secret Kubernetes créé | oui | oui | non, sauf synchronisation optionnelle |
| Forme pour l'application | variable ou fichier | variable ou fichier | fichier |
| Mise à jour d'une valeur | resceller et commiter | automatique, par intervalle | rotation à activer, en alpha |

La dernière colonne a deux nuances. Le pilote CSI sait recopier ce qu'il monte dans un
Secret Kubernetes, pour alimenter une variable d'environnement, mais cette synchronisation
et la rotation automatique sont classées alpha par le projet. De plus, le Secret
synchronisé n'existe que tant qu'un Pod monte le volume.

## Idée reçue

« Avec Sealed Secrets ou External Secrets, mes secrets ne sont plus dans etcd. » Ils y
sont. Les deux outils se terminent par un Secret Kubernetes ordinaire, enregistré dans
etcd comme n'importe quel autre, encodé en base64 et lisible par qui a le droit de lire
les Secrets du namespace. Ils protègent le trajet jusqu'au cluster, c'est-à-dire Git et
la chaîne de déploiement, pas le stockage dans le cluster. Le chiffrement au repos et un
RBAC strict, c'est-à-dire des droits d'accès par rôle réduits au minimum, restent
indispensables. Seul le pilote CSI, sans sa synchronisation, évite
l'objet Secret.

## Relances probables

- **Que se passe-t-il si tu perds le cluster avec Sealed Secrets ?** La clé privée ne vit
  que dans le cluster. Sans sauvegarde de cette clé, les `SealedSecret` de Git sont
  indéchiffrables et il faut régénérer tous les mots de passe. La sauvegarde des clés de
  scellement fait donc partie du plan de reprise, et elle se refait après chaque
  renouvellement.
- **Comment l'application reçoit-elle une valeur renouvelée ?** L'outil met à jour le
  Secret ou le fichier, pas le processus. Un fichier monté change sous l'application, qui
  doit le relire, et une variable d'environnement exige un redémarrage. Ce sont les règles
  de [[cfg-env-ou-volume]], et le rollout se déclenche comme dans
  [[cfg-rollout-configmap]].
- **Quels droits a l'opérateur External Secrets ?** Des droits élevés : sa documentation
  indique qu'il crée, lit et modifie des Secrets dans tous les namespaces, et qu'il détient
  un accès au coffre. Il faut limiter cet accès au strict nécessaire et restreindre ce que
  chaque équipe peut référencer dans un `SecretStore`.
- **Le chiffrement au repos ne suffit-il pas ?** Il protège contre la lecture directe
  d'etcd. Il ne règle ni le stockage dans Git, ni la rotation, ni qui lit le Secret par
  l'API, sujets de [[cfg-secret-base64]]. Sa configuration est détaillée dans
  [[sec-chiffrement-secrets]].

## Ce qui distingue une réponse senior

Une réponse senior nomme le coût de chaque option. Sealed Secrets ne demande aucune
infrastructure externe, mais la rotation reste manuelle et le projet le dit lui-même :
renouveler les clés de scellement ne remplace pas le changement régulier des vrais mots
de passe. Si une clé de scellement fuit, tout ce que Git contient chiffré avec elle est
compromis, pour toujours, puisqu'un historique Git ne s'efface pas.

External Secrets Operator centralise les secrets et automatise la rotation, au prix d'un
composant très privilégié : il lit le coffre et écrit des Secrets partout. Sa compromission
vaut celle de tous les secrets qu'il peut atteindre. Le secret aboutit aussi dans etcd,
donc le travail de durcissement du cluster reste entier.

Le pilote CSI réduit la surface, puisque seul le Pod qui monte le volume reçoit la valeur
et qu'aucun Secret n'apparaît dans l'API. En contrepartie, son DaemonSet tourne en root
dans un Pod privilégié, les valeurs n'arrivent que sous forme de fichiers, et chaque
démarrage de Pod passe par un appel au coffre : sa disponibilité entre dans celle de tes
applications.

Un senior rappelle enfin la limite commune. Aucun de ces outils ne protège le secret une
fois dans le Pod : quiconque peut faire un `exec` dans le conteneur, ou créer un Pod dans
le namespace, peut le lire. Le namespace et ses droits restent la frontière réelle, et la
meilleure réduction de risque est souvent de supprimer le secret statique, en
authentifiant le Pod auprès du service par son identité, avec un jeton de compte de
service de courte durée.

## Sources

- #link https://github.com/bitnami/sealed-secrets — Sealed Secrets, README : le contrôleur et `kubeseal`, le chiffrement asymétrique que seul le contrôleur du cluster cible déchiffre, les portées `strict`, `namespace-wide` et `cluster-wide`, le renouvellement des clés tous les trente jours, la sauvegarde de la clé privée et la rotation des secrets réels.
- #link https://external-secrets.io/latest/introduction/overview/ — External Secrets Operator, API Overview : les ressources `SecretStore`, `ClusterSecretStore` et `ExternalSecret`, le contrôleur qui lit l'API externe et crée les Secrets, et les privilèges élevés de l'opérateur sur les Secrets de tous les namespaces.
- #link https://external-secrets.io/latest/api/externalsecret/ — External Secrets Operator, ExternalSecret : les politiques de rafraîchissement et le champ `refreshInterval`.
- #link https://secrets-store-csi-driver.sigs.k8s.io/concepts — Secrets Store CSI Driver, Concepts : le DaemonSet, la ressource `SecretProviderClass`, la récupération des valeurs au démarrage du Pod, le montage en tmpfs, et l'exécution du pilote en root dans un Pod privilégié.
- #link https://secrets-store-csi-driver.sigs.k8s.io/topics/sync-as-kubernetes-secret — Secrets Store CSI Driver, Sync as Kubernetes Secret : la synchronisation optionnelle vers un Secret, qui n'a lieu que si un Pod monte le volume, le Secret étant supprimé avec le dernier Pod consommateur.
- #link https://secrets-store-csi-driver.sigs.k8s.io/topics/secret-auto-rotation — Secrets Store CSI Driver, Auto rotation : la rotation est une fonctionnalité alpha, désactivée par défaut.
- #link https://secrets-store-csi-driver.sigs.k8s.io/ — Secrets Store CSI Driver, page d'accueil : la liste des fonctionnalités stables et des fonctionnalités alpha, dont la synchronisation vers un Secret et la rotation.
- #link https://secrets-store-csi-driver.sigs.k8s.io/topics/best-practices — Secrets Store CSI Driver, Best Practices : le pilote doit être traité comme un composant privilégié, et un Secret synchronisé appelle le chiffrement au repos.
- #link https://kubernetes.io/docs/concepts/security/secrets-good-practices/#configure-access-to-external-secrets — Good practices for Kubernetes Secrets, section « Configure access to external Secrets » : la documentation de Kubernetes présente le Secrets Store CSI Driver comme moyen de garder les données confidentielles hors du cluster.
- #link https://kubernetes.io/docs/concepts/configuration/secret/#alternatives-to-secrets — Secrets, section « Alternatives to Secrets » : s'authentifier avec un jeton de compte de service plutôt qu'avec un Secret, ou confier les données sensibles à un outil tiers.
