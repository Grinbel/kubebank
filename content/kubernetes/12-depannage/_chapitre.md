---
titre: Dépannage
resume: >-
  Partir d'un symptôme, choisir la commande qui élimine une hypothèse, et remonter jusqu'à
  la cause : la démarche de diagnostic qu'un jury veut voir se dérouler.
objectifs:
  - dérouler un diagnostic dans l'ordre, de `kubectl get` aux fichiers du nœud, en disant ce que chaque commande confirme ou élimine ;
  - lire un état de Pod, un code de sortie et un événement, et nommer le composant qui les a écrits ;
  - trouver pourquoi un Service ne répond pas, pourquoi un nom ne se résout pas, pourquoi un objet reste en Terminating ;
  - prouver par une mesure un throttling CPU, un OOM kill ou des erreurs pendant un rollout, au lieu de les supposer ;
  - décrire ce que devient un nœud qui ne répond plus, et à quel moment ses Pods sont remplacés.
---

« Voici un symptôme, que fais-tu ? » est la question que les jurys préfèrent, parce
qu'elle ne se récite pas. Elle montre en deux minutes si tu as déjà été d'astreinte :
celui qui a dépanné un cluster annonce une hypothèse, tape la commande qui la tranche, lit
la sortie et passe à la suivante. Celui qui ne l'a pas fait énumère des commandes sans
dire ce qu'il y cherche, ou supprime le Pod pour voir.

Ce chapitre repose sur une idée : chaque symptôme est écrit quelque part par un composant
précis, et le diagnostic consiste à savoir lequel interroger. Le scheduler et le kubelet
parlent par des événements, l'application parle par ses logs, le noyau parle par un code
de sortie ou par un compteur de cgroup, et le control plane parle par ses métriques.
Chaque question part donc d'une panne réellement provoquée sur le laboratoire, montre les
commandes dans l'ordre où un ingénieur les tape, avec leurs sorties, et se termine par la
cause et la correction.

La deuxième idée est qu'un diagnostic se prouve. « C'est sûrement la mémoire » ne vaut
rien en entretien ; `Reason: OOMKilled`, `Exit Code: 137` et le compteur `oom_kill` du
cgroup valent une réponse. Les dernières questions du chapitre appliquent cette exigence
aux pannes sans message d'erreur : une latence qui vient d'un plafond CPU, un API server
qui ralentit, quelques pour cent d'erreurs à chaque mise en production.
