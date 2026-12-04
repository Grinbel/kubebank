---
titre: "Dépannage Linux en production"
resume: >-
  Une méthode reproductible pour les pannes qu'on rencontre vraiment sur une machine Linux, du
  disque plein à la machine figée, et la façon de raconter l'incident ensuite.
objectifs:
  - "poser une méthode reproductible : préciser le symptôme, chercher ce qui a changé, lire le journal avant de mesurer ;"
  - traiter les pannes classiques, disque plein, SSH refusé, tâche planifiée muette, port occupé, segfault ;
  - reconnaître une charge sans CPU, une horloge fausse et des pics de latence périodiques, et les rattacher à leur cause ;
  - garder un accès et des preuves quand la machine ne répond plus en SSH ;
  - raconter un incident et sa post-mortem, en séparant déclencheur et cause racine.
---

Le dépannage est le moment de l'entretien où le jury voit si tu as déjà été d'astreinte.
Les questions partent d'un symptôme, souvent flou, et testent moins tes connaissances que ta
démarche : par quoi tu commences, ce que tu lis avant de toucher, comment tu choisis entre
deux pistes, et ce que tu notes en chemin. Les réponses qui inquiètent ont toutes le même
défaut : agir avant de savoir, redémarrer avant de collecter.

Trois idées traversent le chapitre. La première est de lire ce que la machine a déjà écrit
avant de mesurer : le journal du noyau, celui de systemd et l'historique des paquets sont un
film, alors qu'une commande comme `free` ou `top` n'est qu'une photo. La deuxième est que les
compteurs mentent par omission : `du` ne voit pas un fichier supprimé encore ouvert,
`systemctl --failed` ne voit pas un service qui redémarre en boucle, `vmstat` ne voit pas une
tâche bloquée sur un système de fichiers gelé. La troisième est la discipline : une hypothèse
à la fois, la mitigation avant la cause, et des notes horodatées qui deviendront la
chronologie de la post-mortem.

Chaque panne est posée et diagnostiquée dans la VM de labo Debian 13, ou dans un clone
jetable quand elle touche la machine entière : OOM du système, horloge déplacée, système de
fichiers gelé, redémarrage par SysRq. Les deux dernières questions, la post-mortem et le
scénario d'entretien, s'appuient sur la documentation et relient les autres chapitres.
