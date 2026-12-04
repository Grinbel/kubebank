---
titre: Pods et cycle de vie des conteneurs
resume: >-
  Ce qu'est un Pod sur un nœud Linux, comment ses conteneurs démarrent, sont surveillés,
  redémarrent et s'arrêtent, et ce que cela change pour une application en production.
objectifs:
  - expliquer ce qu'un Pod ajoute à un conteneur, et montrer sur un nœud ce que ses conteneurs partagent ;
  - lire l'état d'un Pod sans confondre la phase, les conditions et la colonne `STATUS` de `kubectl` ;
  - choisir entre startup, liveness et readiness probe, et entre init container et sidecar ;
  - dérouler la suppression d'un Pod, du `kubectl delete` au SIGKILL, et arrêter une application sans perdre de requêtes ;
  - relier chaque champ de la PodSpec à ce que le kubelet, le runtime, le plugin réseau et le noyau en font.
---

Le Pod est l'objet que tu manipules le plus et celui que les jurys creusent le plus
longtemps. Les premières questions paraissent simples, mais chacune ouvre sur une relance
de production : un Pod `Running` qui ne répond pas, un conteneur qui redémarre en boucle,
un rolling update qui fait échouer quelques requêtes. Le jury cherche à savoir si
tu connais le mécanisme derrière le symptôme, parce que c'est lui qui permet de
diagnostiquer vite.

Trois idées structurent le chapitre. La première est qu'un Pod est un contexte partagé,
pas un gros conteneur : un jeu de namespaces Linux et de cgroups que plusieurs processus
rejoignent, tenu par un conteneur caché. La deuxième est que le kubelet du nœud est seul
à faire vivre ce contexte. C'est lui qui lance les conteneurs dans l'ordre, exécute les
sondes, applique la politique de redémarrage et conduit l'arrêt, que l'API server réponde
ou non. La troisième est que chaque transition prend du temps et que rien n'est
synchronisé avec le reste du cluster : entre le moment où un Pod reçoit SIGTERM et celui
où les nœuds cessent de lui envoyer du trafic, il s'écoule un délai que ton application
doit absorber.

Les questions vont du modèle vers la machine. Elles commencent par ce qu'est un Pod et
par la lecture de son état, passent par les sondes, les conteneurs d'initialisation et
les redémarrages, puis par la suppression et ses hooks. Les trois dernières descendent
sur le nœud : les Pods statiques que le kubelet lance sans API server, l'arrêt sans perte
de requêtes mesuré avec un client réel, et le trajet complet d'une PodSpec jusqu'aux
namespaces et aux cgroups du noyau.
