---
titre: Opérations du cluster
resume: >-
  Installer, sauvegarder, mettre à jour et réparer le control plane : ce que fait la
  personne qui tient le cluster, et pas seulement celle qui déploie dessus.
objectifs:
  - dérouler ce que font `kubeadm init` et `kubeadm join`, et dire où chaque étape laisse sa trace ;
  - sauvegarder etcd, le restaurer, et expliquer ce qu'une restauration fait perdre ;
  - donner l'ordre d'une mise à jour et la politique d'écart de versions qui l'impose ;
  - contrôler et renouveler les certificats du control plane avant qu'ils n'expirent ;
  - raisonner sur une perte de quorum, un arrêt de nœud et un plan de reprise après sinistre.
---

Les questions de ce chapitre séparent deux profils. Le premier utilise Kubernetes comme un
service : il déploie, il observe, et quelqu'un d'autre tient le control plane. Le second
sait ce que ce quelqu'un d'autre fait, parce qu'il l'a déjà fait ou parce qu'il devra en
répondre lors d'un incident. Un jury pose ces questions pour savoir de quel côté tu te
places, y compris quand le poste repose sur un cluster managé : un control plane loué
tombe en panne, se met à jour et expire comme les autres.

Trois idées structurent le chapitre. La première est que le control plane se réduit à des
fichiers : des certificats, quatre manifestes de static Pods et la configuration du
kubelet, tous lisibles sur le disque du nœud. Savoir où ils sont permet de diagnostiquer
ce que `kubectl` ne peut plus montrer. La deuxième est que tout l'état du cluster tient
dans etcd, donc que sauvegarder, restaurer, dimensionner et réparer etcd sont les seuls
gestes qui engagent l'existence du cluster. La troisième est que chaque opération a un
ordre imposé par une règle de compatibilité : l'API server avant les kubelets, une version
mineure à la fois, les API dépréciées migrées avant la version qui les retire.

La plupart des expériences modifient le control plane. Elles se jouent sur un laboratoire
que tu peux casser et recréer avec `sh lab/down.sh && sh lab/up.sh`, jamais sur un cluster
partagé. Les questions de conception, comme la haute disponibilité ou la reprise après
sinistre, s'appuient sur la documentation et le disent.
