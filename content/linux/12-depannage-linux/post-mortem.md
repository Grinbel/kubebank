---
id: diag-post-mortem
titre: "Peux-tu me raconter un incident Linux que tu as vécu, et la post-mortem qui a suivi ?"
niveau: 5
tags: [incident, post-mortem, sre, methode]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury évalue moins l'incident que ta façon de le raconter : une chronologie claire, la
détection, la mitigation avant la cause, la distinction entre déclencheur et cause racine, et
des actions qui changent le système. Il écoute aussi le ton : sans reproche nominatif, mais
sans flou. Un récit héroïque où tu as tout trouvé seul en pleine nuit, sans aucune action de
suivi, inquiète plus qu'un incident banal bien analysé.

## Réponse en 30 secondes

Je raconte en cinq temps. L'impact d'abord : qui a été touché, combien de temps. Puis la
détection : par une alerte ou par un client, ce qui dit déjà quelque chose de la supervision.
Ensuite la mitigation, ce qui a rendu le service avant qu'on comprenne, par exemple
libérer de la place ou basculer le trafic. Puis l'analyse, où je sépare le déclencheur, la
chose qui a mis le feu ce jour-là, de la cause racine, la faiblesse qui l'a permis. Enfin les
actions, chacune avec un propriétaire et un type : atténuer, prévenir, améliorer le processus.
La post-mortem s'écrit sans blâme : on corrige des systèmes, pas des personnes.

## Comprendre

Prends un incident type, construit pour l'exemple mais fidèle à ce qu'on voit souvent. Une
API répond en erreur 500 sur une seule VM. La cause immédiate est un système de fichiers
plein : le journal applicatif a grossi pendant trois semaines, parce que sa règle logrotate
renommait le fichier sans que l'application soit prévenue de le rouvrir. Le fichier renommé,
puis supprimé par la rotation suivante, restait ouvert, donc invisible pour `du` et toujours
compté par `df`.

```diagram
type: sequence
caption: La mitigation rend le service avant l'analyse ; la cause racine se cherche ensuite, à froid.
actors: [supervision, astreinte, VM api-3, post-mortem]
steps:
  - "supervision -> astreinte: 09:12 taux de 500 > 5 %"
  - "astreinte -> VM api-3: df -h : /var à 100 %"
  - "astreinte -> VM api-3: lsof +L1 : app.log.1 supprimé"
  - "astreinte => VM api-3: 09:31 truncate /proc/PID/fd/N"
  - "VM api-3 --> supervision: 09:33 taux de 500 à 0"
  - "== analyse à froid =="
  - "astreinte -> post-mortem: déclencheur : pic de trafic"
  - "note post-mortem: cause racine : rotation sans réouverture"
```

La structure du livre SRE de Google sert de modèle commun. Une post-mortem est un document
écrit qui consigne l'incident, son impact, les actions menées pour l'atténuer ou le résoudre,
les causes racines et les actions de suivi. Leur exemple publié contient les rubriques
Summary, Impact, Root Causes, Trigger, Resolution, Detection, Action Items, Lessons Learned
et Timeline. La séparation entre Root Causes et Trigger est la plus instructive : dans leur
exemple, le déclencheur est une hausse brutale du trafic, et la cause racine une fuite de
ressources latente que ce trafic a rendue visible.

Dans notre incident, le déclencheur est un pic de trafic qui a doublé le volume de logs
ce matin-là. La cause racine est double : une règle de rotation incompatible avec
l'application, et une supervision qui alertait sur les erreurs HTTP mais pas sur le
remplissage du disque. Corriger seulement le déclencheur, en espérant moins de trafic,
garantit le prochain incident.

La mitigation vient avant la compréhension complète, parce que chaque minute compte pour les
utilisateurs. Elle doit pourtant préserver les preuves : noter les commandes et leurs
sorties, copier les journaux avant de les purger. La chronologie se reconstruit ensuite à
partir de ces notes, des alertes et des journaux.

Le livre insiste sur l'absence de blâme. Une post-mortem suppose que chacun a agi au mieux
avec l'information qu'il avait ; sinon, les gens cachent les problèmes par peur d'être
punis. Les actions décrivent donc des changements de système : alerte sur le remplissage à
80 %, règle logrotate adaptée ou signal de réouverture, test de rotation en préproduction.

## Relances probables

- **Pourquoi « sans blâme » ? On ne cherche jamais de responsable ?** Le livre SRE l'explique
  par l'effet sur l'information : une culture du reproche pousse à cacher les incidents. La
  responsabilité porte sur les actions de suivi, chacune avec un propriétaire nommé.
- **Quand écrire une post-mortem ?** Selon des critères fixés à l'avance : interruption visible
  au-delà d'un seuil, perte de données, intervention manuelle de l'astreinte, résolution trop
  longue, ou défaut de supervision.
- **Comment éviter que les actions restent lettre morte ?** En les rattachant à des tickets
  priorisés, en relisant chaque post-mortem en groupe, et en vérifiant à la revue suivante
  qu'elles sont closes. Une post-mortem non relue n'a, selon le livre, pas plus de valeur que
  si elle n'existait pas.

## Ce qui distingue une réponse senior

Un senior choisit un incident où il a fait une erreur ou une mauvaise hypothèse, et dit ce
qui l'a fait changer de piste. Il donne des chiffres : durée de détection, durée de
mitigation, part des requêtes touchées. Il sait dire quelles actions n'ont jamais été faites
et pourquoi, et il relie l'incident à un indicateur, par exemple le budget d'erreur consommé.
Il parle aussi de la détection : un incident découvert par un client est en soi une action de
suivi pour la supervision. Enfin, il distingue la cause racine unique, qui n'existe presque
jamais, d'un ensemble de causes contributives.

## Sources

- #link https://sre.google/sre-book/postmortem-culture/ — Site Reliability Engineering, chapitre 15 « Postmortem Culture: Learning from Failure » : définition d'une post-mortem, critères de déclenchement, principe sans blâme, relecture obligatoire.
- #link https://sre.google/sre-book/example-postmortem/ — Site Reliability Engineering, annexe « Example Postmortem » : rubriques Root Causes, Trigger, Resolution, Detection, Action Items typées (mitigate, prevent, process) et Timeline.
- #link https://man7.org/linux/man-pages/man8/logrotate.8.html#CONFIGURATION_FILE_DIRECTIVES — logrotate(8), `create` et `copytruncate` : la rotation par renommage exige que le programme rouvre son fichier.
