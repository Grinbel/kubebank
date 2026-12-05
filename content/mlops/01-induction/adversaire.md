---
id: ind-adversaire
titre: "Pourquoi la détection de bots est-elle plus dure qu'un problème où personne ne triche ?"
niveau: 2
tags: [adversaire, derive, features]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu vois qu'un modèle de détection change le comportement de ce qu'il
détecte. Il attend une distinction entre les features faciles à truquer et celles qui
coûtent cher à imiter, puis la conséquence : la surveillance en production. La réponse qui
inquiète traite la fraude comme une prévision météo, où le phénomène ignore le modèle.

## Réponse en 30 secondes

Dans un problème ordinaire, le monde ne réagit pas au modèle. En détection de bots, l'auteur
du bot s'adapte : dès qu'une règle le bloque, il change la mesure qu'elle regarde. Une
feature qui ne lui coûte qu'un réglage, comme la vitesse de clic, tombe en une semaine. Sur
Bot Hunter, la règle apprise sur la vitesse passe de 101 bots attrapés sur 121 à 12 sur 181
quand les bots ralentissent. Une feature qui l'obligerait à changer sa nature tient mieux :
la régularité du rythme, apprise sur la même semaine, attrape encore 127 bots sur 181. Et
comme aucune feature ne tient pour toujours, il faut surveiller le modèle en production.

## Comprendre

Prends la règle qu'une boucle apprend sur la semaine 1 de Bot Hunter : « bot si la vitesse
de clic dépasse 46,9 par minute ». Elle se trompe 39 fois sur 3 000 sessions. La semaine
suivante, elle n'attrape plus que 12 bots sur 181. Le tableau du script dit pourquoi : la
vitesse médiane des bots lents de la semaine 2 est de 7,5 clics par minute, celle des humains
au bureau de 6,1. L'auteur du bot a ralenti son script, et la frontière de la règle n'a plus
rien à séparer.

Ce changement n'est pas un hasard. Dans un problème où personne ne triche, comme prévoir la
consommation électrique, le phénomène ignore le modèle : la météo ne lit pas ta prévision.
En détection de bots, de fraude ou de spam, l'adversaire observe ce qui le fait bloquer et
s'adapte, donc la distribution des données change en réaction au modèle lui-même. Le
modèle crée la pression qui le rend obsolète.

```diagram
type: sequence
caption: "Chaque blocage enseigne à l'adversaire quoi changer ; une feature bon marché tombe au premier tour."
actors: [détecteur, bot, modération]
steps:
  - détecteur -> bot: bloque au-delà de 46,9 clics/min
  - bot -> bot: ralentit son script, un réglage
  - bot -> détecteur: passe à 7,5 clics/min
  - modération -> détecteur: étiquette la semaine 2, en retard
  - == il faut une feature plus chère à imiter ==
  - détecteur => bot: bloque un rythme trop régulier
```

La question à poser à chaque feature devient donc : combien coûte-t-elle à imiter ? La
vitesse de clic est un paramètre du script du bot ; la changer prend une ligne. La
régularité du rythme est plus coûteuse. On la calcule en divisant l'écart-type des temps
entre requêtes par leur moyenne : un nombre sans unité, proche de 1 pour un humain qui lit
puis enchaîne, proche de 0,2 pour un script réglé comme une horloge. L'écart-type mesure
l'étalement des valeurs autour de leur moyenne ; un métronome a un écart-type nul.

Le script de la section suivante apprend la meilleure règle sur cette régularité, avec la
même boucle et la même semaine 1. Elle fait 15 erreurs, et elle tient lundi : elle attrape
127 des 181 sessions étiquetées bot, et la vérité du générateur montre qu'elle signale 117
des 120 bots lents. Le bot ralenti a changé sa vitesse, pas son
rythme : sa régularité médiane reste à 0,168, celle d'un bot rapide.

Cette feature n'est pas invulnérable pour autant. Les 45 bots furtifs de la semaine 2, qui
rejouent une session humaine enregistrée, passent tous : leur rythme est humain par
construction. Imiter coûte plus cher, mais un adversaire motivé paie. C'est pour cela qu'un
détecteur adversarial ne se livre pas une fois pour toutes. Il se surveille : la part de
sessions signalées, la distribution de chaque feature et, quand les étiquettes arrivent, le
nombre de bots attrapés. L'épisode [[m5-usine]] en fait un système d'alertes, et l'épisode
[[m4-donnees]] construit cette feature de régularité.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_adversaire.py`. Avant de le lancer,
prédis combien de bots la règle sur la régularité attrapera en semaine 2, sur 181.

```python
# Une colonne facile à changer pour le bot, une colonne coûteuse : laquelle tient la semaine suivante ?
from statistics import median

from commun import ajoute_regularite, charge

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))


def meilleure_regle(df, colonne):
    """Essaie chaque valeur vue comme seuil, dans les deux sens ; garde la moins fautive."""
    v, y = df[colonne].to_numpy(), df["est_bot"].to_numpy() == 1
    meilleure = None
    for s in sorted(set(v)):
        for sens in (">", "<="):
            e = int((((v > s) if sens == ">" else (v <= s)) != y).sum())
            if meilleure is None or e < meilleure[0]:
                meilleure = (e, sens, s)
    return meilleure


for colonne in ("clics_par_min", "regularite"):
    e, sens, s = meilleure_regle(s1, colonne)
    v = s2[colonne]
    dit_bot = (v > s) if sens == ">" else (v <= s)
    attrapes = int((dit_bot & (s2["est_bot"] == 1)).sum())
    bloques = int((dit_bot & (s2["est_bot"] == 0)).sum())
    print(f"{colonne} {sens} {s} : {e} erreurs en semaine 1 ; "
          f"semaine 2, {attrapes} bots attrapés sur 181, {bloques} humains bloqués")

print()
print("profil         semaine   clics_par_min   regularite   (médianes)")
for profil in ["bureau", "tactile", "bot_rapide", "bot_lent"]:
    for numero, df in ((1, s1), (2, s2)):
        lot = df[df["profil"] == profil]
        if len(lot):
            print(f"{profil:14s} {numero:7d}   {median(lot['clics_par_min']):13.1f}"
                  f"   {median(lot['regularite']):10.3f}")

print()
print("semaine 2, règle regularite <= 0.368 : sessions signalées par profil")
signale = s2["regularite"] <= 0.368
for profil, lot in s2.groupby("profil"):
    print(f"{profil:14s} {int(signale[lot.index].sum()):4d} sur {len(lot):4d}")
```

`ajoute_regularite`, défini dans `commun.py`, ajoute la colonne `regularite`, l'écart-type
des intervalles divisé par leur moyenne. La colonne `profil` est la vérité du générateur de
données : elle sert à comprendre qui passe, jamais à décider.

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_adversaire.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
clics_par_min > 46.9 : 39 erreurs en semaine 1 ; semaine 2, 12 bots attrapés sur 181, 23 humains bloqués
regularite <= 0.368 : 15 erreurs en semaine 1 ; semaine 2, 127 bots attrapés sur 181, 5 humains bloqués

profil         semaine   clics_par_min   regularite   (médianes)
bureau               1             6.1        1.014
bureau               2             6.1        0.994
tactile              1             7.8        1.125
tactile              2             8.0        1.107
bot_rapide           1            63.3        0.184
bot_rapide           2            66.6        0.185
bot_lent             2             7.5        0.168

semaine 2, règle regularite <= 0.368 : sessions signalées par profil
bot_furtif        0 sur   45
bot_lent        117 sur  120
bot_rapide       15 sur   15
bureau            0 sur 1530
gros_cliqueur     0 sur  240
tactile           0 sur 1050
```

Aucune session d'un profil humain n'est signalée par la règle sur la régularité. Ses cinq
« humains bloqués » sont des bots lents que la modération avait étiquetés humains :
[[ind-donnees-verite]] revient sur ces erreurs d'étiquette.

## Idée reçue

« Il suffit de réentraîner le modèle chaque semaine pour suivre les bots. » Réentraîner sur
les mêmes colonnes ne suffit pas quand la colonne ne sépare plus rien : l'épisode
[[m1-eveil]] réapprend la règle de vitesse sur trois jours de la semaine 2 et n'attrape
toujours que 2 bots sur 103 les jours suivants. Réentraîner suit l'adversaire ; seule une
meilleure feature le distance.

## Relances probables

- **Comment repérer qu'un adversaire s'est adapté, avant les étiquettes ?** En surveillant
  ce qui ne demande pas d'étiquette : la part de sessions signalées, tombée de 154 à 62 avec
  la règle de vitesse dans l'épisode [[m1-eveil]], et la distribution de chaque feature.
- **Pourquoi ne pas cacher les features à l'adversaire ?** Parce qu'il les devine en
  observant ce qui le fait bloquer. Le secret retarde l'adaptation, il ne l'empêche pas.
- **Les bots furtifs sont-ils perdus pour toujours ?** Non. Ils se ressemblent tous entre
  eux, et un modèle sans étiquette qui cherche des groupes denses les isole, voir
  [[ind-supervise-non-supervise]].

## Sources

- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_8_know_the_freshness_requirements_of_your_system — Google, « Rules of Machine Learning », règle 8 : savoir de combien la performance se dégrade quand le modèle a un jour, une semaine ou un trimestre, pour fixer les priorités de la surveillance.
- #link https://docs.python.org/3/library/statistics.html#statistics.median — Python, module statistics, « median » : la valeur du milieu, mesure robuste utilisée pour résumer chaque profil.
- #link https://developers.google.com/machine-learning/glossary#feature-engineering — Google, glossaire du machine learning, « feature engineering » : choisir et construire les features à partir des données brutes.
