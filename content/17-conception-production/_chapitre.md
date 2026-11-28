---
titre: Concevoir pour la production
resume: >-
  Les questions sans bonne réponse unique : un arbitrage à poser, à chiffrer et à défendre,
  du Deployment prêt pour la production jusqu'au cluster de plusieurs milliers de nœuds.
objectifs:
  - rendre un Deployment prêt pour la production et justifier chaque ajout par la panne qu'il évite ;
  - comparer deux ou trois options sur les mêmes critères, en choisir une et dire ce qui te ferait changer d'avis ;
  - concevoir la disponibilité d'une application à l'échelle d'un nœud, d'une zone, d'une région ;
  - citer les limites officielles de Kubernetes, sa cadence de versions et sa durée de support ;
  - nommer les incidents classiques d'un cluster et le garde-fou qui évite chacun.
---

Les questions de ce chapitre arrivent en fin d'entretien, quand le jury a vérifié que tu
connais les objets et veut savoir ce que tu en fais. Elles commencent par « comment
concevrais-tu » ou « que choisirais-tu », et elles n'ont pas de bonne réponse unique. Le
jury ne note pas ta conclusion. Il note le chemin : les contraintes que tu demandes avant
de répondre, les options que tu compares, le critère qui te fait trancher.

Une réponse de conception tient en quatre temps, et toutes les questions du chapitre les
suivent. Tu poses les contraintes, par exemple la taille de l'équipe, la perte de données
tolérée ou le budget. Tu compares deux ou trois options sur les mêmes critères. Tu en
choisis une en disant pourquoi. Tu dis enfin à quelle condition tu changerais d'avis. Un
candidat qui annonce une solution sans avoir posé une seule question inquiète plus qu'un
candidat qui hésite entre deux options pour de bonnes raisons.

Le chapitre sépare deux sortes de phrases. Un fait se vérifie : une limite officielle, la
durée de support d'une version, le comportement d'un mécanisme, et chacun est rejoué sur le
laboratoire ou sourcé. Un jugement se présente comme un jugement, avec son critère. Aucun
chiffre de coût ni de performance n'apparaît sans sa source, et c'est aussi la règle à
suivre devant un jury : un chiffre que tu ne sais pas sourcer se retourne contre toi à la
première relance.
