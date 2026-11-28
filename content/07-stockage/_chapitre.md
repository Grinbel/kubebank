---
titre: Stockage
resume: >-
  Où vivent les données d'un Pod, qui crée le volume, qui l'attache au nœud, et ce qu'il en
  reste quand le Pod, le claim ou le nœud disparaît.
objectifs:
  - dire à quoi est liée la durée de vie d'une donnée, et distinguer PersistentVolume, PersistentVolumeClaim et StorageClass ;
  - dérouler la vie d'un volume, du provisionnement au montage, et nommer le composant qui agit à chaque étape ;
  - prévoir ce que deviennent les données à la suppression d'un claim, d'un StatefulSet ou d'un nœud ;
  - diagnostiquer un claim bloqué, une erreur Multi-Attach ou un montage lent à partir des objets et des événements ;
  - argumenter pour ou contre une base de données dans le cluster.
---

Le stockage est le sujet où un jury distingue le plus vite la personne qui a déployé des
applications sans état de celle qui a porté des données en production. Un Pod se remplace
sans y penser. Un volume ne se remplace pas : il a un emplacement, un propriétaire et une
durée de vie, et une erreur sur l'un des trois se paie en données perdues ou en Pods qui
ne démarrent plus.

Trois idées structurent le chapitre. La première est la séparation des rôles : le Pod cite
un claim, le claim est lié à un volume, et le volume décrit le stockage réel. Chaque objet
a son auteur et sa durée de vie, et presque toutes les questions reviennent à demander
lequel survit à quoi. La deuxième est qu'un volume a un lieu. Un disque existe dans une
zone ou sur un nœud, et cette contrainte remonte jusqu'au scheduler : elle explique le
mode `WaitForFirstConsumer`, les Pods qui restent en attente et l'erreur Multi-Attach
après la panne d'un nœud. La troisième est que Kubernetes ne stocke rien lui-même. Il
orchestre un pilote CSI qui crée, attache, monte, agrandit et photographie les volumes, et
savoir quel composant fait quelle étape est ce qui permet de lire une panne.

Le laboratoire fournit une seule classe de stockage, `standard`, qui range les volumes
dans un répertoire du nœud. Elle suffit pour la moitié des questions. Les autres
expériences utilisent le pilote de démonstration du projet Kubernetes,
`csi-driver-host-path`, que la question sur l'architecture de CSI installe : il sait
agrandir un volume, le photographier et le cloner, ce que la classe `standard` ne sait pas
faire. La question sur la panne d'un nœud, elle, se joue sur un cluster jetable, parce
qu'elle arrête une machine.
