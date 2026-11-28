---
titre: La méthode
resume: >-
  Comment ce livre est construit pour que tu retiennes, comment chaque réponse a été
  vérifiée, et comment monter le laboratoire pour tout rejouer toi-même.
---

## Pourquoi les réponses sont repliées

Relire une réponse donne l'impression de la savoir. Cette impression est trompeuse : elle
mesure la familiarité avec le texte, pas la capacité à le redire devant un jury. Ce livre
est donc organisé autour d'un geste, toujours le même. Tu lis la question, tu réponds à
voix haute pendant deux minutes, et seulement ensuite tu ouvres la réponse pour comparer.

Ce geste s'appelle la pratique de récupération. Dans l'expérience de Roediger et Karpicke,
des étudiants qui s'étaient testés sur un texte au lieu de le relire s'en souvenaient moins
bien cinq minutes plus tard, mais nettement mieux une semaine après. Chercher une réponse
en mémoire, même laborieusement, la consolide davantage qu'une relecture. La synthèse de
Dunlosky et de ses collègues, qui passe en revue dix techniques d'étude, classe le test
de soi et la pratique espacée parmi les plus utiles, et classe la relecture et le
surlignage parmi les moins utiles.

## Pourquoi une question revient

Après chaque réponse, tu te notes : « À revoir », « Presque » ou « Je savais ». La note
décide du moment où la question te sera représentée. Une question ratée revient le
lendemain. Une question réussie revient après trois jours, puis sept, puis seize, puis
trente-cinq. Les questions du jour apparaissent sur la page d'accueil.

Ce calendrier applique l'effet d'espacement. La méta-analyse de Cepeda et de ses collègues,
qui réunit plusieurs centaines d'expériences, montre qu'un même temps d'étude réparti sur
plusieurs séances produit un meilleur souvenir à long terme que ce temps concentré en une
séance. Les intervalles choisis ici sont un calendrier simple et croissant, pas un optimum
démontré : l'important est de revoir une question au moment où tu commences à l'oublier.
Tes notes sont enregistrées dans ton navigateur et ne quittent pas ta machine.

## Pourquoi le simulateur mélange les chapitres

Travailler un chapitre d'un bloc est confortable, parce que chaque question annonce le
sujet de la suivante. Un entretien ne fonctionne pas ainsi : le jury passe du réseau au
stockage sans prévenir, et la première difficulté est de reconnaître de quoi il parle. Le
simulateur tire donc ses questions dans tout le livre et les range du plus simple au plus
dur. Rohrer et Taylor ont mesuré ce bénéfice sur des exercices de mathématiques : une
semaine après l'entraînement, des étudiants qui avaient travaillé des exercices mélangés
ont obtenu des résultats nettement supérieurs à ceux qui avaient travaillé les mêmes
exercices regroupés par type.

## Comment une réponse est construite

Chaque réponse suit le même plan, et chaque partie a une raison.

| Partie | Ce qu'elle contient | Pourquoi |
|---|---|---|
| Ce que l'intervieweur cherche | L'intention derrière la question. | Savoir ce qui est évalué change ce que tu choisis de dire. |
| Réponse en 30 secondes | Ce qu'on dit à l'oral, sans détour. | C'est la version que tu dois pouvoir réciter sans notes. |
| Comprendre | Un cas concret, puis le mécanisme et ses causes. | Une cause comprise se retrouve ; une liste apprise s'oublie. |
| Schéma | Les composants et les flux, ou l'échange dans le temps. | Un texte et une image qui se complètent donnent deux chemins vers le même souvenir. |
| Vérifie-le toi-même | Les commandes et les sorties relevées. | Tu prédis, tu lances, tu compares : l'écart est ce que tu apprends. |
| Idée reçue | Une croyance fausse, nommée puis réfutée. | Une erreur qu'on a vue démontée revient moins qu'une erreur ignorée. |
| Relances probables | Les questions qui suivent en entretien. | Elles relient la question aux autres et t'entraînent à tenir. |

Trois de ces choix s'appuient sur des travaux précis. Le schéma s'inspire de la théorie du
double codage, que Clark et Paivio appliquent à l'éducation : elle décrit deux formes de
représentation, l'une verbale et l'autre en images, et le schéma donne au lecteur la
seconde à côté du texte. La consigne de prédire puis d'expliquer la sortie
d'une commande reprend l'auto-explication étudiée par Chi et ses collègues : des élèves
invités à s'expliquer chaque étape d'un texte l'ont mieux compris que ceux qui le lisaient
deux fois. La section « Idée reçue » est un texte de réfutation, format dont la revue de
Tippett montre qu'il corrige mieux une conception fausse qu'un exposé qui se contente
d'énoncer la bonne.

## Un glossaire pour les réponses courtes

La réponse en 30 secondes est limitée à 130 mots, ce qui ne laisse pas la place de définir
chaque terme. Quand un terme technique y apparaît pour la première fois, il est souligné
en pointillé : sa définition s'affiche au survol, et un clic mène au glossaire, qui renvoie
vers la question du livre qui traite ce terme à fond. Chaque définition du glossaire est
tirée d'une question vérifiée.

## Comment chaque réponse a été vérifiée

Rien n'est écrit de mémoire. Chaque question porte une étiquette qui dit comment elle a
été prouvée.

Une question marquée « rejoué sur cluster » a été exécutée sur le laboratoire décrit plus
bas. Les commandes ont été lancées dans l'ordre où tu les lis, et les sorties affichées
sont celles que le cluster a rendues, parfois raccourcies, jamais réécrites. Elle a ensuite
été rejouée par un second relecteur qui n'avait pas vu la première exécution, et les
sorties qui dépendaient de l'état du cluster ont été relevées une dernière fois sur un
laboratoire recréé de zéro. Les noms de
Pods et les adresses que tu obtiendras seront différents ; la forme de la sortie sera la même.

Une question marquée « appuyé sur la documentation » traite d'un sujet qu'un cluster local
ne peut pas reproduire, comme un fournisseur de cloud ou une panne de zone. Elle ne cite
que des sources primaires : la documentation officielle du projet, son dépôt, une
spécification.

Dans les fichiers du dépôt, chaque lien est précédé du marqueur `#link`. Ce marqueur permet
de retrouver tous les liens du livre d'une seule commande, et un script les recontrôle un
par un : la page répond, et la section citée existe. La date du dernier contrôle figure sur
la page des sources. Kubernetes publie trois versions par an : quand le laboratoire
changera de version, les réponses rejouées devront l'être à nouveau.

## Monter le laboratoire

Le laboratoire est un cluster Kubernetes de quatre nœuds qui tourne dans Docker sur ta
machine, grâce à kind. Il te faut Docker, environ 4 Go de mémoire libre, et le dépôt du livre.
Le script installe aussi metrics-server, le composant qui fournit les mesures de
`kubectl top` et de l'autoscaling, parce que plusieurs chapitres s'en servent. Il n'installe
rien d'autre : une question qui a besoin d'un contrôleur d'entrée, d'un pilote de stockage
ou d'Argo CD donne elle-même les commandes pour l'installer et pour le retirer.

```bash
git clone https://github.com/Grinbel/kubebank.git
cd kubebank
sh lab/up.sh
```

- `git clone` : copie le dépôt sur ta machine.
- `sh lab/up.sh` : télécharge kind et kubectl aux versions du livre dans `lab/bin`, puis
  crée le cluster. Le script ne touche pas à ton fichier `~/.kube/config` : il écrit les
  accès dans `lab/kubeconfig`.

Dans chaque terminal où tu veux rejouer une commande du livre, indique où sont les accès
et les binaires.

```bash
export KUBECONFIG="$PWD/lab/kubeconfig"
export PATH="$PWD/lab/bin:$PATH"
kubectl get nodes
```

- `KUBECONFIG` : le fichier d'accès que `kubectl` doit utiliser.
- `PATH` : place les binaires du laboratoire avant ceux de ta machine.

```console
NAME                     STATUS   ROLES           AGE   VERSION
kubebank-control-plane   Ready    control-plane   11m   v1.37.0
kubebank-worker          Ready    <none>          11m   v1.37.0
kubebank-worker2         Ready    <none>          11m   v1.37.0
kubebank-worker3         Ready    <none>          11m   v1.37.0
```

Chaque nœud est un conteneur Docker. Une commande comme `docker exec kubebank-worker crictl ps`
s'exécute donc à l'intérieur du nœud `kubebank-worker`, ce qui remplace une connexion SSH.
Quand tu as fini, `sh lab/down.sh` supprime le cluster.

## Ajouter tes propres questions

Le livre est fait pour grandir. Une question est un fichier Markdown dans le dossier de son
chapitre, et le fichier `CONTRIBUTING.md` du dépôt décrit son format. La commande
`make check` contrôle ta question, `make build` reconstruit le site, et `make links`
recontrôle tous les liens.

## Sources

- #link https://doi.org/10.1111/j.1467-9280.2006.01693.x — Roediger et Karpicke (2006), « Test-Enhanced Learning », Psychological Science : se tester plutôt que relire améliore le rappel à une semaine.
- #link https://doi.org/10.1177/1529100612453266 — Dunlosky, Rawson, Marsh, Nathan et Willingham (2013), « Improving Students' Learning With Effective Learning Techniques », Psychological Science in the Public Interest : le classement de dix techniques d'étude par utilité.
- #link https://doi.org/10.1037/0033-2909.132.3.354 — Cepeda, Pashler, Vul, Wixted et Rohrer (2006), « Distributed practice in verbal recall tasks: A review and quantitative synthesis », Psychological Bulletin : la méta-analyse de l'effet d'espacement.
- #link https://doi.org/10.1007/s11251-007-9015-8 — Rohrer et Taylor (2007), « The shuffling of mathematics problems improves learning », Instructional Science : la pratique entremêlée contre la pratique par blocs.
- #link https://doi.org/10.1007/BF01320076 — Clark et Paivio (1991), « Dual coding theory and education », Educational Psychology Review : le double codage verbal et visuel.
- #link https://doi.org/10.1207/s15516709cog1803_3 — Chi, De Leeuw, Chiu et LaVancher (1994), « Eliciting Self-Explanations Improves Understanding », Cognitive Science : l'auto-explication.
- #link https://doi.org/10.1007/s10763-010-9203-x — Tippett (2010), « Refutation text in science education: a review of two decades of research », International Journal of Science and Mathematics Education : les textes de réfutation.
- #link https://kind.sigs.k8s.io/docs/user/quick-start/ — kind, Quick Start : créer un cluster Kubernetes dont les nœuds sont des conteneurs Docker.
- #link https://kubernetes.io/releases/release/ — Kubernetes Release Cycle : environ trois versions par an.
