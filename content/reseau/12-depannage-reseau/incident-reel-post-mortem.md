---
id: dep-incident-reel
titre: "Peux-tu raconter un incident réseau et sa post-mortem : chronologie, cause, prévention ?"
niveau: 5
tags: [depannage, incident, post-mortem]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury évalue ta maturité opérationnelle plus que ta technique. Il attend un récit
structuré : impact, détection, chronologie, diagnostic, cause, correction, actions de
prévention, chacune avec un responsable. Il écoute aussi le ton : une post-mortem cherche
des causes dans le système, pas un coupable. La réponse qui inquiète raconte un exploit
héroïque sans chiffres ni suite, ou désigne un collègue.

## Réponse en 30 secondes

Je structure mon récit comme la post-mortem écrite. D'abord l'impact chiffré : qui a été
touché, combien de temps, quel taux d'erreur. Ensuite la chronologie avec ses jalons :
début de l'incident, alerte, prise en charge, début de l'atténuation, résolution, parce que
chaque écart entre deux jalons est une piste d'amélioration. Puis le diagnostic, avec les
hypothèses écartées et la preuve de la cause. Enfin les actions : ce qui empêche la
récidive, ce qui détecte plus tôt, ce qui répare plus vite, chacune avec un responsable et
une échéance. Je le dis sans blâme : la question est « qu'est-ce qui a permis l'erreur »,
pas « qui l'a faite ».

## Comprendre

Prends un exemple-type, construit sur une panne réellement reproduite dans le laboratoire
de ce chapitre, [[dep-asymetrie]]. Une équipe ajoute sur un routeur une route plus précise
vers un réseau d'agences, pour un autre besoin. Le retour des connexions vers une partie
des clients passe alors par une passerelle équipée d'un pare-feu avec état, qui n'a jamais
vu l'aller. Les nouvelles connexions TCP échouent pour ces clients, parce que le pare-feu
juge invalide chaque SYN-ACK qui lui arrive sans le SYN. C'est cette histoire, chiffres compris, que le jury veut
entendre racontée dans un ordre fixe.

```diagram
type: sequence
caption: Les jalons d'une chronologie ; chaque intervalle pose une question de la post-mortem.
actors: [changement, supervision, astreinte, réseau]
steps:
  - changement -> réseau: 14:02 route ajoutée
  - réseau -> supervision: 14:05 erreurs de connexion
  - supervision => astreinte: 14:19 alerte
  - note astreinte: temps de détection 17 min
  - astreinte -> réseau: 14:31 capture, SYN-ACK jeté
  - astreinte -> réseau: 14:38 route retirée
  - note astreinte: temps d'atténuation 7 min
  - réseau --> supervision: 14:40 retour à la normale
```

L'impact se dit en chiffres que le jury peut retenir : la proportion de clients touchés, la
durée, le taux d'erreur, et l'effet sur l'objectif de niveau de service. Sans mesure de
l'impact, la priorité des actions qui suivent n'a pas de base.

La chronologie porte des jalons datés. Le cadre d'excellence opérationnelle d'AWS recommande
de relever l'heure du changement, du début de l'incident, de l'alarme, de la prise en
charge, du début de l'atténuation et de la résolution. Chaque intervalle appelle une
question : pouvait-on détecter plus tôt, diagnostiquer plus vite, atténuer plus tôt,
empêcher la récidive ? Dans l'exemple, dix-sept minutes séparent la panne de l'alerte, car
la supervision mesurait des moyennes sur quinze minutes et non le taux d'échec des
nouvelles connexions.

Le diagnostic se raconte avec les hypothèses éliminées, comme dans [[dep-methode]] : les
serveurs répondaient aux sondes internes, le DNS aussi, la capture côté serveur montrait
des SYN-ACK qui partaient, et le compteur `invalid` du pare-feu montait. La cause se
formule comme une chaîne : le changement a rendu le routage asymétrique, et le pare-feu avec
état a rejeté un retour qu'il n'avait jamais vu. La cause racine n'est pas « l'ingénieur a
ajouté une route », c'est l'absence de contrôle qui aurait révélé l'asymétrie avant la mise
en production.

Les actions se rangent par effet. Prévenir : une vérification `ip route get` des deux sens
dans la revue de changement, et un test de connexion synthétique après chaque modification
de routage. Détecter : une alerte sur le compteur de paquets invalides et sur le taux
d'échec des nouvelles connexions. Réparer : une procédure de retour arrière documentée.
Chaque action a un responsable et une date, et son suivi fait partie du processus. Enfin,
l'analyse est sans blâme : elle ne nomme personne, parce qu'un récit qui cherche un
coupable pousse chacun à cacher ce qui permettrait de comprendre.

## Idée reçue

« La cause racine, c'est l'erreur humaine. » Une erreur humaine est le point de départ de
l'enquête, pas sa conclusion. La post-mortem demande ce qui a rendu l'erreur possible et
invisible : l'absence de revue, de test, d'alerte ou de garde-fou.

## Relances probables

- **Comment mesures-tu l'impact quand tu n'as pas de métrique utilisateur ?** À partir des
  journaux du répartiteur ou des journaux de flux : nombre de connexions échouées par
  minute, comparé à la même période la veille. C'est aussi une action de la post-mortem :
  mesurer ce qui manquait.
- **Quand écris-tu la post-mortem ?** Dans les jours qui suivent, pendant que les
  souvenirs et les journaux sont frais, et la chronologie se reconstruit à partir des
  traces horodatées plutôt que de mémoire.
- **Qu'est-ce qui distingue une action utile d'une action alibi ?** Elle est vérifiable,
  elle a un responsable et une échéance, et elle agit sur la détection, le diagnostic, la
  réparation ou la prévention. « Être plus prudent » n'en est pas une.

## Ce qui distingue une réponse senior

Une réponse senior raconte un incident vécu avec ses vrais chiffres et ses propres
erreurs de diagnostic, puis ce qui a changé durablement dans l'équipe. Elle sépare le
déclencheur, la cause et les facteurs aggravants, comme une supervision trop lente. Elle
parle du coût de la détection autant que de la cause, car la durée d'un incident vient
souvent de l'alerte tardive plus que de la réparation. Elle cite enfin le suivi : combien
d'actions ont été réellement livrées, et comment on s'en est assuré. Le versant Kubernetes
des garde-fous est traité dans [[prod-incidents-garde-fous]].

## Sources

- #link https://docs.aws.amazon.com/wellarchitected/latest/operational-excellence-pillar/ops_evolve_ops_perform_rca_process.html — AWS Well-Architected, OPS11-BP02 « Perform post-incident analysis » : relever l'heure du changement, de l'alarme, de la prise en charge, de l'atténuation et de la résolution, puis se demander comment améliorer chaque délai et suivre les actions.
- #link https://docs.aws.amazon.com/incident-manager/latest/userguide/analysis.html — Performing a post-incident analysis in Incident Manager : une analyse sans blâme, qui ne nomme personne, et qui produit des actions pour améliorer la détection et l'atténuation.
