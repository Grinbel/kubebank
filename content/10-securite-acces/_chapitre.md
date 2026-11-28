---
titre: Sécurité des accès
resume: >-
  Qui parle à l'API server, ce qu'il a le droit d'y faire et quelle trace il y laisse :
  identités, RBAC, jetons, certificats et journal d'audit.
objectifs:
  - dérouler le trajet d'une requête dans l'API server, de l'authentification à l'admission, et rattacher un refus à son étape ;
  - écrire et déboguer une règle RBAC, et dire pourquoi c'est la liaison qui fixe l'étendue d'un droit ;
  - expliquer d'où vient l'identité d'un humain, d'un Pod et d'un nœud, et ce que vaut chacune si elle est volée ;
  - reconnaître les permissions qui permettent de s'en donner d'autres, et les barrières que l'API leur oppose ;
  - lire une ligne du journal d'audit et écrire la politique qui la produit.
---

Un jury pose ces questions pour une raison simple : sur un cluster, presque tout incident
de sécurité est un problème d'accès à l'API. Un jeton trop puissant monté dans un Pod, un
rôle `cluster-admin` distribué pour gagner du temps, un certificat d'administrateur qui
traîne sur un poste. Le candidat mid-level doit savoir écrire un rôle et déboguer un
`Forbidden`. Le candidat senior doit savoir dire ce qu'un attaquant obtient avec telle
identité volée, et où le cluster l'arrête.

Trois idées structurent le chapitre. La première est que l'API server pose toujours les
mêmes questions dans le même ordre : qui es-tu, as-tu le droit, ta requête est-elle
acceptable. Chaque refus se rattache à l'une des trois, et se corrige à cet endroit. La
deuxième est que Kubernetes ne connaît pas ses utilisateurs : une identité est une chaîne
de caractères produite par une preuve, un certificat ou un jeton, et tout ce qui signe ces
preuves vaut les clés du cluster. La troisième est que les droits s'additionnent et ne se
retirent jamais par une règle, ce qui fait de chaque liaison RBAC une décision à peser.

Toutes les expériences du chapitre se rejouent. Celles qui modifient l'API server ou qui
empruntent l'identité d'un nœud se font sur un cluster jetable de deux nœuds, créé pour
l'occasion et supprimé ensuite, jamais sur un cluster partagé.
