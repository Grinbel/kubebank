---
titre: Sécurité des workloads
resume: >-
  Ce qu'un conteneur a le droit de faire sur son nœud, qui le lui accorde et qui le lui
  refuse : securityContext, Pod Security, admission, noyau, Secrets et images.
objectifs:
  - lire et écrire un `securityContext`, et dire quel acteur applique chacun de ses champs ;
  - expliquer les trois profils Pod Security, les imposer par namespace et y amener un namespace existant sans panne ;
  - écrire une règle d'admission en CEL et la situer face à un webhook, à Kyverno et à Gatekeeper ;
  - décrire ce qu'un Pod privilégié permet sur son nœud, et les barrières successives qui l'empêchent ;
  - dire ce que protègent le chiffrement des Secrets au repos, un digest d'image, une signature et une attestation de provenance.
---

Le chapitre précédent demandait qui a le droit de parler à l'API server. Celui-ci demande
ce qu'un Pod, une fois accepté, a le droit de faire sur la machine qui l'exécute. Un jury
pose ces questions parce qu'un conteneur n'est pas une frontière de sécurité par nature :
c'est un processus Linux ordinaire, que le noyau isole plus ou moins selon ce que le
manifeste demande. Le candidat mid-level doit savoir durcir un Pod et lire un refus de
l'admission. Le candidat senior doit savoir dire ce qu'un attaquant obtient avec un Pod
`privileged`, par quelles couches on l'en empêche, et dans quel ordre durcir un cluster
qui ne l'est pas.

Trois idées structurent le chapitre. La première est que les privilèges d'un conteneur se
décident dans le manifeste du Pod, mais s'appliquent ailleurs : le kubelet, le container
runtime et le noyau exécutent chacun une partie du `securityContext`, et les preuves se
lisent dans `/proc`, depuis l'intérieur du conteneur. La deuxième est que ce qu'on laisse
au bon vouloir de chaque équipe finit par manquer, donc que la règle doit être posée à
l'admission, là où l'API server voit l'objet complet avant de l'enregistrer. La troisième
est la défense en profondeur : aucune barrière ne suffit seule, et la question utile est
toujours « que reste-t-il à l'attaquant une fois celle-ci franchie ».

Les expériences se rejouent sur le laboratoire. Celles qui lancent un Pod privilégié ou
qui modifient l'API server, comme le chiffrement des Secrets, se font sur un cluster kind
jetable d'un seul nœud, créé pour l'occasion et supprimé ensuite, jamais sur un cluster
partagé.
