---
titre: Workloads et contrôleurs
resume: >-
  Deployment, StatefulSet, DaemonSet, Job et CronJob : ce que chaque contrôleur garantit,
  comment il remplace ses Pods et ce qu'il fait quand cela se passe mal.
objectifs:
  - choisir le contrôleur d'une application sur un critère que tu sais défendre ;
  - dérouler un rolling update, le régler, diagnostiquer un rollout bloqué et revenir en arrière ;
  - dire ce qu'un StatefulSet garantit sur le nom, l'ordre et le volume de chaque Pod, et ce qu'il ne garantit pas ;
  - régler les reprises d'un Job et les cas limites d'un CronJob ;
  - expliquer qui possède quoi, et ce que devient un objet quand son propriétaire est supprimé.
---

Personne ne crée de Pods à la main en production. On écrit un objet de plus haut niveau,
et un contrôleur crée, remplace et supprime les Pods à ta place. Un jury pose les
questions de ce chapitre parce qu'elles touchent au quotidien d'une équipe : livrer une
version sans coupure, revenir en arrière en pleine nuit, comprendre pourquoi un
déploiement n'avance plus. Un candidat qui a seulement écrit des manifestes décrit des
champs. Celui qui a exploité un cluster décrit ce que le contrôleur fait, dans quel ordre,
et ce qu'il refuse de faire.

Trois idées structurent le chapitre. La première est que chaque contrôleur porte une
promesse différente : des réplicas interchangeables pour le Deployment, une identité
stable pour le StatefulSet, un Pod par nœud pour le DaemonSet, une tâche menée à son terme
pour le Job. Choisir un contrôleur revient à choisir une promesse. La deuxième est qu'une
mise à jour est un remplacement de Pods sous contraintes, et que ces contraintes se
lisent : combien de Pods en trop, combien d'indisponibles, combien de temps avant de
déclarer l'échec. La troisième est que les objets se possèdent les uns les autres. Ce
lien de propriété explique le retour arrière, le nettoyage en cascade et l'adoption d'un
Pod par un contrôleur qui ne l'a pas créé.

Chaque mécanisme est montré sur le cluster de laboratoire. Tu y regardes un rollout
avancer ReplicaSet par ReplicaSet, un Job échouer jusqu'à sa limite de reprises, un
StatefulSet mis à jour un seul Pod à la fois, puis tu compares ce que tu avais prédit à
ce que le cluster affiche.
