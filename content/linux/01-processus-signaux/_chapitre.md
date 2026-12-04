---
titre: "Processus et signaux : fork, exec, états, zombies"
resume: >-
  Comment le noyau crée, fait vivre, arrête et récolte un processus, et comment on lui parle
  avec des signaux, du shell interactif jusqu'à l'arrêt d'un service par systemd.
objectifs:
  - "dire ce qu'est un processus et lire ce qu'en montre /proc/<pid> : identités, état, descripteurs, mémoire ;"
  - dérouler fork, execve, exit et wait, et en déduire les zombies, les orphelins et le rôle du PID 1 ;
  - lire la colonne STAT de ps et expliquer pourquoi kill -9 n'agit pas toujours ;
  - manier les signaux à travers les dispositions, les groupes de processus, les sessions et le terminal ;
  - arrêter un service proprement et diagnostiquer une machine qui ne peut plus créer de processus.
---

Ce chapitre est celui des réflexes. Un jury y vérifie que tu sais ce qui se passe sous un
`kill`, un Ctrl+C ou un `systemctl stop`, parce que ces gestes reviennent dans chaque
incident : un service qui ne s'arrête pas, un conteneur qui ignore SIGTERM, une session SSH
fermée qui emporte un traitement, une machine qui refuse de lancer la moindre commande. Les
questions partent d'une sortie de `ps` ou de `/proc` relevée dans la VM de labo, et elles
attendent un mécanisme, pas une définition.

Trois idées portent le chapitre. La première est que la création d'un processus se fait en
deux temps : `fork` duplique, `execve` remplace le programme en gardant le même PID, et le
parent récolte la fin de son enfant avec `wait`. Les zombies, les orphelins et le rôle
particulier du PID 1 découlent tous de ce cycle. La deuxième est qu'un signal n'est qu'une
notification dont l'effet dépend de la disposition du destinataire : action par défaut,
ignoré ou gestionnaire, avec deux exceptions, SIGKILL et SIGSTOP. La troisième est que les
processus s'organisent en groupes et en sessions rattachés à un terminal, et que c'est cette
organisation qui décide qui reçoit Ctrl+C ou SIGHUP.

Toutes les sorties viennent de la VM de labo Debian 13 (noyau 6.12, systemd 257, procps
4.0.4). Les deux dernières questions passent à la production : l'arrêt d'un service par
systemd et la machine qui ne peut plus créer de processus.
