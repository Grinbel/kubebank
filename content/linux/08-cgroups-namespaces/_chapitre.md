---
titre: "cgroups v2 et namespaces : ce qu'est un conteneur"
resume: >-
  Un conteneur n'est pas une petite machine virtuelle : c'est un processus ordinaire de
  l'hôte, qui voit le système à travers des namespaces et consomme sous le contrôle d'un
  cgroup.
objectifs:
  - décrire un conteneur comme un processus de l'hôte, ses namespaces, son cgroup et sa racine propre ;
  - "lire l'arbre cgroup v2 et poser les limites cpu.max, pids.max et io.max, directement ou par systemd ;"
  - expliquer le rôle du PID 1 d'un namespace, du user namespace, de pivot_root et d'overlayfs ;
  - entrer dans un conteneur sans shell avec nsenter et /proc/PID/root ;
  - dire ce qu'un conteneur n'isole pas et prouver qu'un voisin bruyant gêne les autres.
---

Les jurys posent ces questions parce que Docker et Kubernetes ont rendu le conteneur banal,
au point que beaucoup de candidats le décrivent comme une machine légère. Cette image tient
jusqu'à la première vraie panne : un processus qui ne meurt pas au `docker stop`, un service
bridé à 50 % alors que la machine est vide, un conteneur sans shell à déboguer, une
« isolation » qui laisse passer un réglage du noyau. Le jury veut entendre le mécanisme du
noyau, parce que c'est lui qui explique ces symptômes.

Deux idées portent tout le chapitre. La première est qu'un namespace change ce qu'un
processus voit, son arbre de PID, son nom d'hôte, ses interfaces, ses montages, ses
identités, alors qu'un cgroup borne ce qu'il consomme, CPU, mémoire, nombre de tâches,
débit disque. La seconde en découle : le noyau reste unique et partagé, donc tout ce qui
n'est ni namespacé ni compté par un cgroup fuit d'un conteneur à l'autre.

Chaque question part d'une expérience faite dans la VM de labo Debian 13, avec les outils
de base de util-linux (`unshare`, `nsenter`, `lsns`) et les unités transitoires de systemd,
sans Docker. Les questions sur ce que Kubernetes fait de ces mécanismes, requests, limits,
OOMKilled et contexte de sécurité, renvoient au domaine Kubernetes.
