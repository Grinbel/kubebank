---
id: m1-eveil
module: 1
titre: "L'éveil : ta règle attrapait 106 bots sur 121, puis 14 sur 181"
resume: "Une règle écrite à la main marche sur les données d'hier et s'effondre quand les bots ralentissent ; une boucle peut tirer la règle des exemples, mais elle n'apprend que ce que les exemples montrent."
objectifs:
  - "Lire le jeu Bot Hunter : dire ce qu'est un exemple, une variable et une étiquette."
  - "Écrire une règle if/else et compter ses erreurs dans les deux sens, bots ratés et humains bloqués."
  - "Expliquer, chiffres à l'appui, pourquoi une règle écrite à la main casse quand la distribution d'une colonne change."
  - "Écrire une boucle qui apprend un seuil à partir d'exemples étiquetés, dire en quoi c'est déjà du machine learning et ce que cela ne résout pas."
prerequis: []
livrable: "m1_regle.py, un premier script de prédiction : il apprend sur la semaine 1 la meilleure règle à une colonne, puis compte ses bots ratés et ses humains bloqués sur chaque semaine."
questions_critiques: [6]
---

## L'expérience

Tu travailles pour une plateforme en ligne qui se fait envahir par des scripts : des bots
créent des comptes, raflent des offres et faussent les statistiques. L'équipe de modération a
passé la semaine du 2 au 8 novembre 2026 à examiner 3 000 sessions, et elle a marqué chacune
« bot » ou « humain ». On te demande un détecteur qui fasse ce travail tout seul dès lundi.

Ce jeu de données s'appelle Bot Hunter, et il servira du premier au dernier épisode du
parcours. Il est synthétique : un générateur à graine fixe le produit, donc tu obtiendras
exactement les mêmes chiffres que ceux de cette page. Tout se lance dans le conteneur du
laboratoire, une image Docker figée qui contient Python 3.12 et les bibliothèques aux versions
utilisées ici. Depuis la racine du dépôt, une seule commande construit l'image la première
fois.

```bash
lab/mlops/up.sh
```

Range ensuite chaque script de l'épisode dans `lab/mlops/scenarios/`, à côté du fichier
`commun.py` qui sait charger les données. Le script se lance avec `py.sh`, qui ouvre un
conteneur jetable, exécute le script dans le dépôt monté sous `/labo`, puis supprime le
conteneur. Le premier script de l'épisode s'appelle `m1_regarder.py`, et voici comment on le
lance.

```bash
lab/mlops/py.sh lab/mlops/scenarios/m1_regarder.py
```

Tous les scripts du parcours commencent par la même fonction de `commun.py`, que voici. Elle
ouvre le fichier `semaine1.json` ou `semaine2.json` du dossier `content/mlops/donnees/` et
renvoie un tableau pandas, une bibliothèque Python de tableaux à colonnes nommées.

```python
def charge(semaine):
    """Charge semaine1 ou semaine2 en DataFrame pandas (une ligne par session)."""
    with open(os.path.join(DONNEES, f"semaine{semaine}.json"), encoding="utf-8") as f:
        brut = json.load(f)
    return pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
```

Tu n'as pas besoin de pandas dans cet épisode : `to_dict("records")` transforme le tableau en
une liste ordinaire de dictionnaires, un par session. Tout le reste s'écrit avec des boucles et
des `if`, comme n'importe quel programme.

```python
# Regarder le jeu Bot Hunter : deux sessions côte à côte, puis le compte de chaque semaine.
from commun import charge

semaine1 = charge(1).to_dict("records")  # une liste de dictionnaires, un par session
semaine2 = charge(2).to_dict("records")

humain = semaine1[0]                                      # la première session de la semaine
bot = next(s for s in semaine1 if s["est_bot"] == 1)      # la première étiquetée bot
print(f"{'colonne':26s} {'session 1':>22s} {'premier bot':>22s}")
for colonne in humain:
    print(f"{colonne:26s} {str(humain[colonne]):>22s} {str(bot[colonne]):>22s}")
print()
for nom, sessions in (("semaine 1", semaine1), ("semaine 2", semaine2)):
    bots = sum(1 for s in sessions if s["est_bot"] == 1)
    print(f"{nom} : {len(sessions)} sessions, dont {bots} étiquetées bot")
```

```console
colonne                                 session 1            premier bot
session_id                                4810002                4870035
semaine                                         1                      1
debut                        2026-11-02T00:07:25Z   2026-11-02T02:29:27Z
heure                                           0                      2
pays                                           FR                     IE
clics_par_min                                 5.9                   61.1
intervalle_moyen_ms                          6394                   1403
intervalle_ecart_type_ms                     6617                    400
linearite_souris                            0.141                  0.864
nb_requetes                                     9                    376
profil                                     bureau             bot_rapide
est_bot                                         0                      1

semaine 1 : 3000 sessions, dont 121 étiquetées bot
semaine 2 : 3000 sessions, dont 181 étiquetées bot
```

Chaque session est une ligne du fichier, et le machine learning appelle une telle ligne un
**exemple** : un cas concret, décrit par des mesures, dont on veut apprendre quelque chose.
Le jeu de la semaine 1 compte 3 000 exemples, dont 121 étiquetés bot. La semaine 2, du 9 au 15 novembre,
est celle que ton détecteur devra juger ; elle sert ici à la fin de l'histoire, pas au début.

Les colonnes qui décrivent la session s'appellent des variables, ou *features* en anglais, le
mot que tu croiseras dans toutes les documentations. `clics_par_min` est la vitesse de clic,
`intervalle_moyen_ms` le temps moyen entre deux requêtes, `linearite_souris` vaut 1 quand le
pointeur se déplace en lignes parfaitement droites. Une variable sert d'entrée au détecteur :
c'est ce qu'il a le droit de regarder pour décider.

La colonne `est_bot` est l'étiquette : la réponse posée par la modération, 1 pour un bot et 0
pour un humain. C'est elle que ton détecteur doit retrouver sans la voir. Elle n'est pas
parfaite, comme toute étiquette posée par des humains : la modération a signalé quelques
humains à tort et laissé passer quelques bots. Ton détecteur sera jugé contre elle, erreurs
comprises.

La colonne `profil` n'existe pas dans la vraie vie. C'est la vérité du générateur : `bureau`,
`gros_cliqueur` et `tactile` sont trois sortes d'humains, `bot_rapide` un script naïf. Elle
sert à comprendre après coup qui ton détecteur a laissé passer, jamais à décider, parce
qu'aucune plateforme ne connaît cette vérité au moment où la session arrive. Ranger chaque
colonne dans son rôle, entrée, réponse ou vérité cachée, est l'objet de la question
[[ind-vocabulaire]].

Les deux sessions côte à côte suggèrent déjà une règle. L'humain clique 5,9 fois par minute, le
bot 61,1 fois. Pour savoir si l'écart vaut pour toute la semaine, il faut regarder toutes les
vitesses à la fois, et c'est le rôle d'un histogramme.

Un histogramme range les valeurs d'une colonne par tranches, par exemple de 0 à 1 clic par
minute, de 1 à 2, et ainsi de suite. Il dessine ensuite pour chaque tranche une barre aussi
haute que le nombre de sessions qui y tombent. La forme des barres montre d'un coup d'œil où les valeurs
s'entassent et jusqu'où elles s'étalent. La scène ci-dessous dessine celui de `clics_par_min`
pour la semaine 1, avec une couleur pour les humains et une pour les bots.

```scene
type: histogramme
id: m1-vitesse-s1
donnees: semaine1
x: clics_par_min
couleur: est_bot
cote: droite
curseurs:
  - {param: seuil, libelle: "seuil de vitesse, en clics par minute", min: 0, max: 140, pas: 1, valeur: 40}
caption: "Deux bosses bien séparées : à gauche les humains, dont la moitié clique moins de 7 fois par minute, à droite les bots, dont la moitié dépasse 60. À 40, la ligne laisse 106 des 121 bots à sa droite et seulement 48 des 2 879 humains ; déplace-la et regarde les deux comptes bouger en sens inverse."
description: "Histogramme du nombre de sessions de la semaine 1 par vitesse de clic, humains et bots en deux couleurs, avec une ligne verticale pour le seuil réglable par un curseur ; le moteur compte les bots et les humains situés à droite de la ligne."
```

La ligne verticale est un seuil : une valeur frontière au-delà de laquelle la règle crie au
bot. Le trou entre les deux bosses invite à le poser vers 40 clics par minute. Une règle à
seuil se traduit directement en Python, avec le `if` que tu écris depuis toujours ; enregistre
ce script sous le nom `m1_seuil.py`.

```python
# Une règle écrite à la main : au-delà de 40 clics par minute, c'est un bot.
from commun import charge

SEUIL = 40  # clics par minute, choisi en regardant l'histogramme


def est_bot(session):
    if session["clics_par_min"] > SEUIL:
        return 1
    return 0


def bilan(nom, sessions):
    bots = [s for s in sessions if s["est_bot"] == 1]
    humains = [s for s in sessions if s["est_bot"] == 0]
    attrapes = sum(est_bot(s) for s in bots)    # bots que la règle signale
    bloques = sum(est_bot(s) for s in humains)  # humains que la règle signale à tort
    print(f"{nom} : {attrapes} bots attrapés sur {len(bots)}, "
          f"{bloques} humains bloqués sur {len(humains)}")


bilan("semaine 1", charge(1).to_dict("records"))
```

```console
semaine 1 : 106 bots attrapés sur 121, 48 humains bloqués sur 2879
```

La fonction `bilan` compte deux choses, et ce n'est pas un détail. Une règle de détection peut
se tromper dans deux sens : laisser passer un bot, ou bloquer un humain. Une règle qui crie au
bot pour chaque session attraperait les 121 bots, et bloquerait aussi les 2 879 humains ; une
règle muette ne bloquerait personne et n'attraperait rien. Seuls les deux comptes ensemble
disent si une règle vaut quelque chose.

Ici, les deux comptes sont bons. Ton `if` de quatre lignes attrape 106 bots sur 121 et ne gêne
que 48 humains sur 2 879. Tu n'as lu aucun livre de statistiques, tu as regardé une image,
choisi un nombre, et le programme fait déjà presque tout le travail de la modération. Tu le
mets en production le dimanche 8 novembre au soir.

## Le choc

Lundi 9 novembre, la plateforme tourne avec ta règle, et la modération continue d'étiqueter
les sessions pour vérifier. Le dimanche 15 au soir, tu as 3 000 sessions de plus et leur étiquette.
Avant de lancer quoi que ce soit, fais ton pronostic et écris-le : sur les 181 bots de la
semaine 2, combien la même règle à 40 clics par minute en attrape-t-elle ?

La scène suivante montre l'histogramme des deux semaines, sans couleur pour l'instant : en
semaine 2, tu vois la forme de toutes les sessions mais pas qui est bot. Garde ton pronostic en
tête, bascule d'une semaine à l'autre, puis appuie sur le bouton pour voir la réponse.

```scene
type: histogramme
id: m1-choc-semaines
donnees: [semaine1, semaine2]
x: clics_par_min
semaine: [1, 2]
couleur: aucune
cote: droite
curseurs:
  - {param: seuil, libelle: "seuil de vitesse, en clics par minute", min: 0, max: 160, pas: 1, valeur: 40}
revele:
  bouton: "Voir qui est bot"
  couleur: profil
  texte: "Semaine 2, seuil 40 : 14 bots attrapés sur les 181 sessions étiquetées bot. Côté vérité du générateur, les 120 bots lents et les 45 bots furtifs passent tous ; seuls 14 des 15 bots rapides restent signalés, et ce sont les 14 bots attrapés."
caption: "En semaine 2, la bosse des bots autour de 60 clics par minute a presque disparu. Colore par profil : les nouveaux bots cliquent à la vitesse des humains, et aucune position de la ligne ne les isole sans couper dans la masse des humains."
description: "Histogramme du nombre de sessions par vitesse de clic, d'abord sans couleur, avec une ligne verticale pour le seuil ; un bouton alterne semaine 1 et semaine 2, un autre colore les sessions par profil et affiche le nombre de bots attrapés."
```

Le script est `m1_seuil.py`, celui de l'expérience, avec une ligne de plus à la fin pour la
semaine 2.

```python
bilan("semaine 2", charge(2).to_dict("records"))
```

```console
semaine 1 : 106 bots attrapés sur 121, 48 humains bloqués sur 2879
semaine 2 : 14 bots attrapés sur 181, 48 humains bloqués sur 2819
```

Quatorze bots sur 181. La règle qui en attrapait presque neuf sur dix n'en attrape plus qu'un
sur treize, et elle continue de bloquer 48 humains, exactement comme avant. Le programme n'a
pas planté, aucune exception n'est apparue dans les journaux : il a répondu toute la semaine,
avec assurance, des réponses fausses.

Le réflexe de tout développeur est de corriger la constante. Les bots ralentissent, donc il
suffit de baisser le seuil jusqu'à les rattraper. Avant de lire la sortie suivante, fais un
second pronostic : à quel seuil penses-tu retrouver au moins 100 des 181 bots, et combien
d'humains bloqueras-tu pour y arriver ? Le script qui répond s'appelle `m1_baisser.py`.

```python
# Le réflexe du développeur : baisser le seuil jusqu'à rattraper les bots de la semaine 2.
from collections import Counter

from commun import charge

semaines = {1: charge(1).to_dict("records"), 2: charge(2).to_dict("records")}


def compte(sessions, seuil):
    attrapes = sum(1 for s in sessions if s["est_bot"] == 1 and s["clics_par_min"] > seuil)
    bloques = sum(1 for s in sessions if s["est_bot"] == 0 and s["clics_par_min"] > seuil)
    return attrapes, bloques


print("         ---- semaine 1 ----    ---- semaine 2 ----")
print("seuil    bots      humains      bots      humains")
print("         attrapés  bloqués      attrapés  bloqués")
for seuil in (50, 40, 30, 20, 15, 10, 5):
    a1, b1 = compte(semaines[1], seuil)
    a2, b2 = compte(semaines[2], seuil)
    print(f"{seuil:5d}    {a1:3d}/121  {b1:7d}      {a2:3d}/181  {b2:7d}")

# Semaine 2, seuil 40 : qui passe ? La colonne profil est la vérité du générateur de données,
# que la modération ne connaît pas ; elle ne sert qu'à comprendre, jamais à décider.
print()
print("profil         sessions  étiquetées bot  signalées  signalées et étiquetées bot")
total, etiquetes, signales, signales_bot = Counter(), Counter(), Counter(), Counter()
for s in semaines[2]:
    total[s["profil"]] += 1
    etiquetes[s["profil"]] += s["est_bot"]
    if s["clics_par_min"] > 40:
        signales[s["profil"]] += 1
        signales_bot[s["profil"]] += s["est_bot"]
for p in sorted(total):
    print(f"{p:14s} {total[p]:8d}  {etiquetes[p]:14d}  {signales[p]:9d}  {signales_bot[p]:27d}")
```

```console
         ---- semaine 1 ----    ---- semaine 2 ----
seuil    bots      humains      bots      humains
         attrapés  bloqués      attrapés  bloqués
   50     90/121       15       12/181       19
   40    106/121       48       14/181       48
   30    115/121      122       16/181      150
   20    115/121      312       17/181      329
   15    118/121      481       20/181      528
   10    118/121      843       47/181      894
    5    121/121     1959      160/181     1956

profil         sessions  étiquetées bot  signalées  signalées et étiquetées bot
bot_furtif           45              45          0                            0
bot_lent            120             115          0                            0
bot_rapide           15              15         14                           14
bureau             1530               2          0                            0
gros_cliqueur       240               1         21                            0
tactile            1050               3         27                            0
```

Lis la colonne de la semaine 2 de haut en bas. Descendre de 40 à 20 clics par minute ne
rattrape que trois bots, pour 281 humains bloqués de plus. À 10, tu attrapes 47 bots et tu
bloques 894 humains. Parmi les seuils du tableau, seul celui de 5 clics par minute dépasse 100 bots, et à ce
seuil tu bloques 1 956 humains sur 2 819, soit plus de deux visiteurs honnêtes sur trois.

Aucune ligne du tableau n'est acceptable, et ce n'est pas une affaire de réglage. En semaine 1,
il existait un creux entre les deux bosses où poser la ligne ; en semaine 2, ce creux n'existe
plus. Quel que soit le nombre que tu écris dans `SEUIL`, chaque bot rattrapé se paie de
plusieurs humains bloqués.

La seconde partie de la sortie dit pourquoi, grâce à la vérité du générateur. Les bots rapides
de la semaine 1 sont devenus rares, 15 sessions, et la règle en signale encore 14. Deux
nouvelles sortes de bots sont apparues, et la règle n'en voit aucune. Les 120 bots lents sont un script ralenti qui clique à la vitesse d'un humain ; les 45 bots furtifs rejouent une
session humaine enregistrée.

La dernière colonne relie les deux comptes : les 14 bots attrapés du tableau sont ces 14 bots
rapides, et les 48 humains bloqués sont des gros cliqueurs et des sessions tactiles. Ne confonds
pas pour autant l'étiquette et le profil. La troisième colonne montre que la modération a raté
5 des 120 bots lents et marqué bot 6 humains : les 181 bots étiquetés ne sont pas les 180 bots
du générateur.

Note aussi ce que la règle ne t'a pas dit. Son compte d'humains bloqués, 48, est le même d'une semaine
à l'autre, et tu ne connais même ce compte qu'après le travail de la modération. En production,
le lundi, tu ne vois qu'une chose : combien de sessions la règle signale. Aucune erreur ni
aucune alerte ne disait que la semaine tournait mal ; il aurait fallu savoir quoi regarder.

## La théorie

Le choc pose trois questions. Pourquoi une règle juste la semaine dernière est-elle fausse cette semaine, sans
qu'une ligne du code ait changé ? Comment voir, avec des chiffres plutôt qu'à l'œil, ce qui a
bougé dans les données ? Et puisqu'aucun seuil ne marche plus, qui doit décider de la règle ?
Les réponses tiennent en quatre idées, et aucune n'exige de formule compliquée.

### Une règle déduite contre une règle induite

Ta règle est le produit d'une démarche déductive. Tu as regardé une image, tu en as tiré une
connaissance, « les bots cliquent vite », et tu l'as figée dans le code sous la forme d'une
constante. C'est la programmation classique : le développeur sait, le programme exécute ce que
le développeur sait.

La faiblesse de cette démarche n'est pas le `if`. C'est que la connaissance encodée était un
fait sur la semaine 1, pas un fait sur les bots. L'auteur d'un bot n'a aucune raison de cliquer
vite : il cliquait vite parce que personne ne l'en empêchait. Dès qu'il ralentit son script, ta
connaissance devient fausse, et le programme ne peut pas le savoir, puisqu'il n'a jamais su
pourquoi 40.

La démarche inverse est dite inductive : au lieu d'écrire la règle, on écrit un programme qui
la tire des exemples étiquetés. Le développeur ne fournit plus la connaissance, il fournit la
forme de la règle et une façon de mesurer ses erreurs ; la valeur du seuil vient des données.
Le jour où les exemples changent, on relance le programme et la règle change avec eux. C'est
exactement ce qu'on appelle le machine learning, ou apprentissage automatique. La question
[[ind-regles-ou-modele]] reprend cette différence telle qu'on la pose en entretien.

Le guide « Rules of Machine Learning » de Google conseille de commencer comme tu l'as fait :
une heuristique simple, c'est-à-dire une règle écrite à la main, suffit pour lancer un produit.
Il conseille aussi de passer au machine learning dès qu'on a des données, parce qu'une heuristique
compliquée devient impossible à maintenir et qu'un modèle appris se met à jour plus facilement. Tu viens de vivre
le moment où la règle simple ne suffit plus. Les critères qui font préférer la règle au modèle
sont rassemblés dans la question [[ind-quand-pas-ml]].

### Décrire une colonne par sa forme

Pour comprendre ce qui a bougé, il faut résumer une colonne de 3 000 nombres en quelques
nombres qu'on peut comparer d'une semaine à l'autre. On parle de la distribution d'une
colonne : la façon dont ses valeurs se répartissent, celle que l'histogramme dessine. Trois
résumés suffisent pour l'instant, et le script suivant, `m1_decrire.py`, les calcule avec le
module `statistics` de Python.

```python
# Décrire une colonne par quelques nombres : moyenne, médiane, écart-type.
from statistics import mean, median, pstdev

from commun import charge

# Deux petites listes pour voir ce que mesure chaque nombre.
vitesses = [6, 7, 7, 8, 60]            # cinq sessions, dont une très rapide
print(f"vitesses {vitesses} : moyenne {mean(vitesses):.1f}, médiane {median(vitesses)}")
metronome = [1000, 1000, 1000, 1000]   # temps entre deux requêtes, en ms
humain = [300, 2500, 800, 400]
print(f"métronome {metronome} : moyenne {mean(metronome):.0f}, écart-type {pstdev(metronome):.0f}")
print(f"humain    {humain} : moyenne {mean(humain):.0f}, écart-type {pstdev(humain):.0f}")

for semaine in (1, 2):
    sessions = charge(semaine).to_dict("records")
    print()
    for etiquette, nom in ((0, "humains"), (1, "bots"), (None, "toutes")):
        v = [s["clics_par_min"] for s in sessions if etiquette is None or s["est_bot"] == etiquette]
        print(f"semaine {semaine}, {nom:8s} : moyenne {mean(v):5.1f}   médiane {median(v):5.1f}"
              f"   écart-type {pstdev(v):5.1f}   ({len(v)} sessions)")
    signalees = sum(1 for s in sessions if s["clics_par_min"] > 40)
    print(f"semaine {semaine}, sessions signalées par la règle à 40, sans regarder l'étiquette : {signalees}")
```

```console
vitesses [6, 7, 7, 8, 60] : moyenne 17.6, médiane 7
métronome [1000, 1000, 1000, 1000] : moyenne 1000, écart-type 0
humain    [300, 2500, 800, 400] : moyenne 1000, écart-type 886

semaine 1, humains  : moyenne   9.8   médiane   6.8   écart-type   8.8   (2879 sessions)
semaine 1, bots     : moyenne  63.1   médiane  61.1   écart-type  21.6   (121 sessions)
semaine 1, toutes   : moyenne  11.9   médiane   7.1   écart-type  14.3   (3000 sessions)
semaine 1, sessions signalées par la règle à 40, sans regarder l'étiquette : 154

semaine 2, humains  : moyenne  10.3   médiane   7.0   écart-type   9.7   (2819 sessions)
semaine 2, bots     : moyenne  13.7   médiane   9.3   écart-type  17.9   (181 sessions)
semaine 2, toutes   : moyenne  10.5   médiane   7.2   écart-type  10.5   (3000 sessions)
semaine 2, sessions signalées par la règle à 40, sans regarder l'étiquette : 62
```

La moyenne est la somme des valeurs divisée par leur nombre, ce que Python écrit
`sum(v) / len(v)`. Elle dit autour de quelle valeur la colonne se situe. Elle a un défaut que
la première ligne montre : quatre sessions vers 7 clics par minute et une à 60 donnent une
moyenne de 17,6, une valeur que personne n'a. Une seule valeur extrême suffit à la tirer vers
elle.

La médiane corrige ce défaut. On trie les valeurs et on prend celle du milieu : autant de
sessions au-dessous qu'au-dessus. Pour les cinq vitesses, elle vaut 7, la vitesse typique,
quelle que soit la valeur de la session rapide. La documentation de Python la décrit comme une
mesure robuste, moins sensible aux valeurs aberrantes ; c'est pour cela que le labo résume
souvent une colonne par sa médiane.

L'écart-type mesure l'étalement : à quelle distance de la moyenne les valeurs se tiennent
d'habitude. On calcule l'écart de chaque valeur à la moyenne, et on l'élève au carré pour que les écarts
négatifs ne compensent pas les positifs. On fait la moyenne de ces carrés, puis on prend la
racine carrée pour revenir à l'unité de départ. En Python, avec `m` la moyenne de la liste
`v` :

```text
ecart_type = (sum((x - m) ** 2 for x in v) / len(v)) ** 0.5
```

C'est ce que calcule `pstdev`. Un métronome qui envoie une requête toutes les 1 000
millisecondes a un écart-type nul : il ne s'écarte jamais de sa moyenne. L'humain de l'exemple a
la même moyenne, 1 000 millisecondes, mais un écart-type de 886, parce qu'il hésite, lit, puis
enchaîne. La colonne `intervalle_ecart_type_ms` est un écart-type de ce genre, calculé sur les temps entre
requêtes de chaque session : petit pour un rythme d'horloge, grand pour un rythme humain. La
question [[ind-distribution]] reprend ces trois résumés et montre ce qu'un seul nombre cache.

Reviens maintenant aux lignes des humains et des bots, qui expliquent le choc. La médiane des humains
n'a presque pas bougé, de 6,8 à 7,0 clics par minute. Celle des bots est tombée de 61,1 à 9,3,
soit à deux clics des humains. Ta règle reposait sur l'écart entre ces deux médianes, et cet
écart a fondu d'un lundi à l'autre.

La moyenne des bots de la semaine 2, 13,7, est plus haute que leur médiane, 9,3. C'est l'effet
des 15 bots rapides restants, qui tirent la moyenne comme la session à 60 clics de l'exemple.
Leur écart-type de 17,9 dit la même chose autrement : les bots de la semaine 2 ne forment plus
une bosse serrée, mais un mélange de quelques scripts rapides et de nombreux scripts lents.

Ces nombres ont un défaut pratique : séparer humains et bots exige l'étiquette, qui arrive en
retard. Les lignes « toutes » montrent ce que tu aurais vu le lundi sans elle. La médiane de
toutes les sessions passe de 7,1 à 7,2 clics par minute : elle ne voit rien, parce que les bots
étiquetés ne sont que 181 sessions sur 3 000. Le nombre de sessions signalées, lui, tombe de 154 à 62. C'est un
signal disponible sans étiquette, mais ambigu : il peut vouloir dire moins de bots, ou des bots
qui ont appris à passer.

### Les données sont la source de vérité

Ta règle à 40 venait déjà des données : tu as regardé l'histogramme avant de choisir. Mais tu
les as regardées une fois, à l'œil, puis tu as mis la règle à leur place. À partir de ce
moment, c'est la constante qui faisait foi, et les nouvelles sessions n'avaient plus voix au
chapitre.

Renverser ce rapport change la question à poser. Elle n'est plus « quel seuil choisir ? »
mais « quels exemples ai-je, et quelle colonne sépare vraiment les deux classes dans ces
exemples ? ». La réponse à la première question vieillit avec ta mémoire ; la réponse à la
seconde se recalcule chaque fois que la modération étiquette une nouvelle semaine.

Cette idée a une conséquence pratique : la qualité d'un détecteur appris ne peut pas dépasser
celle de ses exemples. Si la semaine 1 ne contient aucun bot lent, aucun programme, si
intelligent soit-il, n'apprendra à les reconnaître en regardant la semaine 1. La correction va
le vérifier. La question [[ind-donnees-verite]] recense les autres façons dont les données
trompent, à commencer par les étiquettes fausses.

### Généraliser

Tu as jugé ta règle sur la semaine 1, celle-là même qui t'avait servi à choisir le seuil. Ce
n'était pas une mesure de sa valeur, c'était une mesure de ton talent à lire un histogramme
déjà sous tes yeux. Ce qui compte pour la plateforme, c'est le comportement de la règle sur les
sessions de lundi, que personne n'avait encore vues.

Le machine learning appelle cela **généraliser** : réussir sur des exemples nouveaux, que la
règle n'a pas vus quand on l'a construite. Le glossaire de Google le définit comme la capacité
d'un modèle à faire des prédictions correctes sur des données nouvelles, jamais vues
auparavant. La semaine 2 a été le premier vrai test de généralisation de ta règle, et elle l'a
raté. La question [[ind-generaliser]] montre pourquoi un score mesuré sur les exemples
d'apprentissage peut atteindre 100 % sans rien prouver.

Retiens donc une règle de méthode pour toute la suite : le chiffre qui compte se mesure
toujours sur des sessions que la règle n'a pas servi à fabriquer. Les épisodes suivants
donneront des noms et des outils à cette précaution ; ici, la semaine 2 joue ce rôle, avec une
frontière naturelle, le temps.

## La correction

La théorie dit de laisser les exemples choisir la règle. Concrètement, tu gardes la forme de
la règle, une colonne, un sens et un seuil, et tu écris une boucle qui essaie toutes les
valeurs possibles. Pour chaque essai, elle compte les erreurs dans les deux sens sur la
semaine 1, et elle garde le seuil qui en fait le moins.

### Une boucle qui choisit le seuil

Une erreur, ici, est une session où la règle et l'étiquette ne sont pas d'accord : un bot raté
ou un humain bloqué, comptés à égalité. C'est un choix, pas une loi : bloquer un client coûte
peut-être plus cher que laisser passer un bot, et l'épisode [[m3-performance]] reviendra sur
ce dosage. Le bloc final, sous `if __name__ == "__main__":`, ne s'exécute que
quand tu lances le fichier, pas quand un autre script l'importe. Enregistre ce script sous le
nom `m1_apprendre.py`, car le suivant s'en sert.

```python
# La correction : une boucle tire la règle des exemples étiquetés de la semaine 1.
from commun import charge


def erreurs(sessions, colonne, sens, seuil):
    """Nombre de sessions où la règle et l'étiquette ne sont pas d'accord."""
    n = 0
    for s in sessions:
        dit_bot = s[colonne] > seuil if sens == ">" else s[colonne] <= seuil
        if dit_bot != (s["est_bot"] == 1):
            n += 1
    return n


def apprendre_seuil(sessions, colonne):
    """Essaie chaque valeur vue comme seuil, dans les deux sens ; garde la moins fautive."""
    meilleure = None
    for seuil in sorted({s[colonne] for s in sessions}):
        for sens in (">", "<="):
            e = erreurs(sessions, colonne, sens, seuil)
            if meilleure is None or e < meilleure[0]:
                meilleure = (e, sens, seuil)
    return meilleure


if __name__ == "__main__":  # seulement quand on lance ce fichier, pas quand on l'importe
    semaine1 = charge(1).to_dict("records")
    print(f"règle écrite à la main, clics_par_min > 40 : "
          f"{erreurs(semaine1, 'clics_par_min', '>', 40)} erreurs en semaine 1")
    for colonne in ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
                    "linearite_souris", "nb_requetes"]:
        e, sens, seuil = apprendre_seuil(semaine1, colonne)
        print(f"règle apprise, {colonne} {sens} {seuil} : {e} erreurs en semaine 1")
```

```console
règle écrite à la main, clics_par_min > 40 : 63 erreurs en semaine 1
règle apprise, clics_par_min > 46.9 : 39 erreurs en semaine 1
règle apprise, intervalle_moyen_ms > 37235 : 121 erreurs en semaine 1
règle apprise, intervalle_ecart_type_ms <= 233 : 53 erreurs en semaine 1
règle apprise, linearite_souris > 1.0 : 121 erreurs en semaine 1
règle apprise, nb_requetes > 193 : 60 erreurs en semaine 1
```

Sur la vitesse de clic, la boucle choisit 46,9 clics par minute et fait 39 erreurs, contre 63
pour ton seuil choisi à l'œil. Tu n'as écrit aucune connaissance sur les bots dans ce script :
seulement une façon de compter les erreurs et une façon d'essayer. Le programme fait pourtant
mieux que toi sur la semaine 1, et c'est le cœur de toute la suite du parcours. La question
[[ind-seuil-appris]] montre qu'un arbre de décision cherche son seuil exactement de cette façon.

Deux lignes méritent un arrêt. Sur `intervalle_moyen_ms` et `linearite_souris`, la meilleure
règle fait 121 erreurs, exactement le nombre de bots de la semaine. Son seuil est la plus grande
valeur observée, qu'aucune session ne dépasse, donc elle ne crie jamais au bot : quand une colonne ne sépare rien,
la règle la moins fautive est celle qui se tait. Les deux autres colonnes, l'écart-type des
intervalles et le nombre de requêtes, font mieux que la règle muette, avec 53 et 60 erreurs, mais
moins bien que la vitesse.

### La règle apprise tient-elle lundi ?

La vraie question est celle de la généralisation. Le script suivant, `m1_tenir.py`, importe `apprendre_seuil`
du fichier précédent, `m1_apprendre.py`, et pose deux questions. La règle apprise sur la
semaine 1 tient-elle en semaine 2 ? Et si on la réapprenait sur les trois premiers jours de la
semaine 2, tiendrait-elle sur les quatre suivants ?

```python
# La règle apprise tient-elle en semaine 2 ? Et si on la réapprenait sur la semaine 2 ?
from commun import charge
from m1_apprendre import apprendre_seuil

COLONNES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
            "linearite_souris", "nb_requetes"]


def bilan(sessions, colonne, sens, seuil):
    """Bots attrapés et humains bloqués par la règle « colonne sens seuil »."""
    attrapes = bloques = 0
    for s in sessions:
        dit_bot = s[colonne] > seuil if sens == ">" else s[colonne] <= seuil
        if dit_bot and s["est_bot"] == 1:
            attrapes += 1
        elif dit_bot:
            bloques += 1
    return attrapes, bloques


semaine1, semaine2 = charge(1).to_dict("records"), charge(2).to_dict("records")
_, sens, seuil = apprendre_seuil(semaine1, "clics_par_min")
a, b = bilan(semaine2, "clics_par_min", sens, seuil)
print(f"apprise sur la semaine 1, clics_par_min {sens} {seuil} : semaine 2, {a} bots attrapés sur 181, "
      f"{b} humains bloqués")

debut = [s for s in semaine2 if s["debut"] < "2026-11-12"]   # lundi 9 au mercredi 11
suite = [s for s in semaine2 if s["debut"] >= "2026-11-12"]  # jeudi 12 au dimanche 15
nb_bots = sum(s["est_bot"] for s in suite)
print(f"réapprise sur le 9 au 11 novembre ({len(debut)} sessions), jugée sur le 12 au 15 ({len(suite)} sessions) :")
for colonne in COLONNES:
    _, sens, seuil = apprendre_seuil(debut, colonne)
    a, b = bilan(suite, colonne, sens, seuil)
    print(f"  {colonne:25s} {sens:2s} {seuil:<6} : {a:2d} bots attrapés sur {nb_bots}, {b} humains bloqués")
```

```console
apprise sur la semaine 1, clics_par_min > 46.9 : semaine 2, 12 bots attrapés sur 181, 23 humains bloqués
réapprise sur le 9 au 11 novembre (1296 sessions), jugée sur le 12 au 15 (1704 sessions) :
  clics_par_min             >  81.7   :  2 bots attrapés sur 103, 2 humains bloqués
  intervalle_moyen_ms       >  31057  :  0 bots attrapés sur 103, 0 humains bloqués
  intervalle_ecart_type_ms  <= 138    :  4 bots attrapés sur 103, 0 humains bloqués
  linearite_souris          >  1.0    :  0 bots attrapés sur 103, 0 humains bloqués
  nb_requetes               >  205    :  5 bots attrapés sur 103, 3 humains bloqués
```

La règle apprise échoue en semaine 2 comme la tienne : 12 bots attrapés sur 181. C'est logique,
puisqu'elle a appris sur des exemples où tous les bots étaient rapides. Elle ne pouvait pas
deviner les bots lents, et la théorie l'annonçait : un programme n'apprend que ce que ses
exemples montrent.

La seconde partie est plus surprenante. Même réapprise sur trois jours de semaine 2, avec des
bots lents dans les exemples, la meilleure règle à une colonne n'attrape pas plus de 5 bots sur
103 du jeudi au dimanche. Sur la vitesse, la boucle choisit 81,7 clics par minute, un seuil
presque muet : dans ces exemples, toute position plus basse bloquait plus d'humains qu'elle ne
rattrapait de bots. La méthode marche ; c'est la forme de la règle, une seule colonne brute,
qui ne suffit pas.

### Pourquoi une seule colonne ne peut pas suffire

Pour voir ce qui manque, regarde les deux colonnes de rythme, l'intervalle moyen et son
écart-type, profil par profil. Le script `m1_rythme.py` prend les deux semaines ensemble et résume chaque
profil par ses médianes, la mesure robuste de la théorie.

```python
# Les deux colonnes de rythme, profil par profil (vérité du générateur), sur les deux semaines.
from statistics import median

from commun import charge

sessions = charge(1).to_dict("records") + charge(2).to_dict("records")
print("profil          sessions   intervalle moyen   écart-type des intervalles")
print("                           (médiane, ms)      (médiane, ms)")
for profil in ["bureau", "gros_cliqueur", "tactile", "bot_rapide", "bot_lent", "bot_furtif"]:
    lot = [s for s in sessions if s["profil"] == profil]
    moy = median(s["intervalle_moyen_ms"] for s in lot)
    ect = median(s["intervalle_ecart_type_ms"] for s in lot)
    print(f"{profil:14s} {len(lot):9d}   {moy:16.0f}   {ect:16.0f}")
```

```console
profil          sessions   intervalle moyen   écart-type des intervalles
                           (médiane, ms)      (médiane, ms)
bureau              3690               5242               5289
gros_cliqueur        540                730                544
tactile             1470               5890               6682
bot_rapide           135                842                166
bot_lent             120               5536                998
bot_furtif            45               6109               5729
```

Sur l'intervalle moyen seul, le bot lent, à 5 536 millisecondes, se cache entre les humains au
bureau et les humains au doigt. Sur l'écart-type seul, ses 998 millisecondes le placent près des
gros cliqueurs, à 544. Chaque colonne prise isolément le confond avec une sorte d'humain, donc
aucune règle à un seuil sur une seule colonne ne peut l'isoler.

Pris ensemble, pourtant, les deux nombres le trahissent. Chez les humains, l'écart-type est à
peu près égal à l'intervalle moyen : 5 289 pour 5 242 au bureau. Chez les deux sortes de bots,
il en est une petite fraction : 166 pour 842, 998 pour 5 536. Les bots gardent un rythme
d'horloge, qu'ils soient rapides ou lents, et la scène suivante le rend visible. Ses deux axes
sont en échelle logarithmique : 100, 1 000 et 10 000 y sont placés à intervalles égaux, au lieu
d'être écrasés contre le bord, ce qui permet de voir côte à côte des sessions de 200 et de
30 000 millisecondes.

```scene
type: nuage-2d
id: m1-rythme
donnees: [semaine1, semaine2]
x: intervalle_moyen_ms
y: intervalle_ecart_type_ms
log: [x, y]
semaine: [1, 2]
couleur: profil
surligne: {filtre: {profil: bot_lent}, libelle: "bots lents", bouton: true}
caption: "Axes en échelle logarithmique. Les bots rapides et les bots lents, dont `m1_rythme.py` relève les médianes sur les deux semaines (842 et 166 ms, 5 536 et 998 ms), sont loin l'un de l'autre sur chaque axe, mais sur la même droite penchée, sous le nuage des humains. Une règle à une colonne ne trace qu'une ligne verticale ou horizontale, et aucune ne suit cette pente."
description: "Nuage de points, intervalle moyen entre requêtes en abscisse et écart-type de ces intervalles en ordonnée, tous deux en échelle logarithmique, une couleur par profil ; un bouton alterne semaine 1 et semaine 2, un autre entoure les bots lents."
```

Dans ce plan, les bots forment une bande penchée, parallèle à celle des humains
et au-dessous d'elle. Les bots furtifs, eux, tombent au milieu des humains : ils rejouent une
vraie session humaine, et l'épisode [[m2b-non-supervise]] leur est consacré, avec des méthodes
qui travaillent sans étiquette. La question [[ind-supervise-non-supervise]] distingue ces deux
familles.

La dernière scène reprend la règle apprise sur la semaine 1, avec son seuil de 46,9 clics par
minute. Elle permet de vérifier de tes yeux ce que la boucle a choisi, puis de constater que
le même seuil ne coupe plus rien d'utile en semaine 2.

```scene
type: histogramme
id: m1-regle-apprise
donnees: [semaine1, semaine2]
x: clics_par_min
semaine: [1, 2]
couleur: est_bot
cote: droite
curseurs:
  - {param: seuil, libelle: "seuil appris, en clics par minute", min: 0, max: 160, pas: 0.1, valeur: 46.9}
caption: "Le seuil choisi par la boucle, 46,9 : en semaine 1, 101 bots attrapés sur 121 pour 19 humains bloqués ; en semaine 2, 12 bots sur 181 pour 23 humains. Apprise ne veut pas dire durable."
description: "Histogramme du nombre de sessions par vitesse de clic, humains et bots en deux couleurs, avec la ligne verticale placée au seuil appris ; un bouton alterne semaine 1 et semaine 2, un curseur permet de déplacer le seuil."
```

### Ce que la correction répare, et ce qu'elle laisse

Fais le bilan honnêtement. Tu as remplacé une connaissance écrite à la main par une méthode qui
la tire des exemples, et cette méthode fait mieux que toi sur la semaine 1 : 39 erreurs au lieu
de 63. Elle se relance en une commande le jour où les exemples changent. C'est la démarche
inductive, et c'est déjà du machine learning, dans sa forme la plus simple.

Ce qu'elle ne répare pas, c'est la semaine 2. Une règle à une seule colonne brute ne peut pas voir les bots lents, ni apprise sur la
semaine 1 ni réapprise sur la semaine 2. Ce qui les trahit est une relation entre deux
colonnes, et une règle à une colonne n'en regarde qu'une. Deux épisodes finiront le travail :
[[m2a-supervise]] apprend à combiner plusieurs colonnes dans un même modèle, et [[m4-donnees]]
apprend à construire la colonne qui manque.

Le module L01 du Labo ML, [[regles-et-seuils]], te fait refaire ce geste avec un curseur. Tu y cherches à la main la
règle qui fait le moins d'erreurs sur la semaine 1, tu compares ton résultat à celui de la
boucle, puis tu constates ce qu'elle devient lundi.

## Le livrable

Le livrable du module rassemble la correction en un seul script, `m1_regle.py`, sans import
d'un autre fichier que `commun.py`. Il essaie chaque colonne, chaque sens et chaque valeur vue
sur la semaine 1, garde la règle la moins fautive, puis compte sur chaque semaine les bots
attrapés, les bots ratés et les humains bloqués.

```python
# Livrable du module 1 : apprendre sur la semaine 1 la meilleure règle à une colonne,
# puis compter ses erreurs dans les deux sens sur chaque semaine.
from commun import charge

COLONNES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
            "linearite_souris", "nb_requetes"]


def dit_bot(session, regle):
    colonne, sens, seuil = regle
    return session[colonne] > seuil if sens == ">" else session[colonne] <= seuil


def compte(sessions, regle):
    """(bots ratés, humains bloqués) : les deux sortes d'erreurs de la règle."""
    rates = sum(1 for s in sessions if s["est_bot"] == 1 and not dit_bot(s, regle))
    bloques = sum(1 for s in sessions if s["est_bot"] == 0 and dit_bot(s, regle))
    return rates, bloques


def apprendre(sessions):
    """Essaie chaque colonne, chaque sens, chaque valeur vue ; garde la moins fautive."""
    meilleure, moins = None, None
    for colonne in COLONNES:
        for seuil in sorted({s[colonne] for s in sessions}):
            for sens in (">", "<="):
                n = sum(compte(sessions, (colonne, sens, seuil)))
                if moins is None or n < moins:
                    meilleure, moins = (colonne, sens, seuil), n
    return meilleure


semaines = {1: charge(1).to_dict("records"), 2: charge(2).to_dict("records")}
regle = apprendre(semaines[1])
print("règle apprise sur la semaine 1 : bot si", *regle)
for numero, sessions in semaines.items():
    rates, bloques = compte(sessions, regle)
    bots = sum(s["est_bot"] for s in sessions)
    print(f"semaine {numero} : {bots - rates} bots attrapés sur {bots}, {rates} ratés, "
          f"{bloques} humains bloqués")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/m1_regle.py
```

```console
règle apprise sur la semaine 1 : bot si clics_par_min > 46.9
semaine 1 : 101 bots attrapés sur 121, 20 ratés, 19 humains bloqués
semaine 2 : 12 bots attrapés sur 181, 169 ratés, 23 humains bloqués
```

La boucle examine toutes les colonnes et retrouve d'elle-même la vitesse de clic, à 46,9 : 39
erreurs en semaine 1, soit 20 bots ratés et 19 humains bloqués. La ligne de la semaine 2 est la
mesure de généralisation, et c'est elle que tu dois regarder en premier chaque fois que tu
relances le script.

Ce script est ton premier détecteur appris, et tu le garderas comme point de comparaison. Ce
qu'il a appris tient en trois valeurs, une colonne, un sens et un seuil ; ce que contient un
modèle de scikit-learn une fois entraîné est l'objet de la question [[ind-modele-objet]]. Chaque
épisode suivant le battra sur un point précis, et il faudra chaque fois le prouver avec les deux
comptes, bots ratés et humains bloqués, mesurés sur des sessions que le détecteur n'a pas vues.

## Ce que tu sais maintenant demander

Avant cet épisode, une règle qui marchait sur les données d'hier te semblait une règle qui
marche. Tu sais maintenant poser deux questions à n'importe quel détecteur, le tien compris.

« Ma règle s'appuie-t-elle sur une colonne que l'adversaire peut changer facilement ? » La
vitesse de clic est un réglage dans le script du bot : il a suffi d'une ligne de son côté pour
annuler la tienne. Une colonne qui coûte cher à imiter, comme un rythme irrégulier, vaut plus
qu'une colonne qui sépare bien aujourd'hui. La question [[ind-adversaire]] développe ce point.

« Qu'est-ce qui me préviendra le jour où la distribution de cette colonne glisse ? » Ta règle a
bloqué 48 humains chaque semaine, et rien dans ses sorties ne trahissait la catastrophe. La médiane des bots, passée de 61,1 à 9,3, l'aurait dit dès que la modération a étiqueté. Sans
étiquette, le nombre de sessions signalées, tombé de 154 à 62, était déjà un signal, ambigu
mais disponible sans attendre la modération.
C'est le germe de la question de la matrice affichée ci-dessous, que l'épisode [[m5-usine]]
transformera en surveillance automatique.

## Sources

- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_3_choose_machine_learning_over_a_complex_heuristic — Google, « Rules of Machine Learning », règles 1 et 3 : une heuristique simple suffit pour lancer un produit, mais une heuristique complexe devient impossible à maintenir, et un modèle appris se met à jour plus facilement.
- #link https://developers.google.com/machine-learning/glossary#example — Google, glossaire du machine learning, « example » : un exemple est une ligne de features, avec ou sans étiquette.
- #link https://developers.google.com/machine-learning/glossary#label — Google, glossaire du machine learning, « label » : l'étiquette est la partie « réponse » d'un exemple, par exemple spam ou non spam.
- #link https://developers.google.com/machine-learning/glossary#generalization — Google, glossaire du machine learning, « generalization » : la capacité d'un modèle à prédire correctement sur des données nouvelles, jamais vues.
- #link https://scikit-learn.org/stable/glossary.html#term-feature — scikit-learn, glossaire, « feature » : une feature est une colonne de la matrice de données, aussi appelée attribut ou variable.
- #link https://scikit-learn.org/stable/glossary.html#term-inductive — scikit-learn, glossaire, « inductive » : un apprentissage inductif construit à partir des données un modèle applicable à de nouveaux cas.
- #link https://docs.python.org/3/library/statistics.html#statistics.median — Python, module statistics, « median » : la valeur du milieu, mesure robuste moins sensible aux valeurs aberrantes que la moyenne.
- #link https://docs.python.org/3/library/statistics.html#statistics.pstdev — Python, module statistics, « pstdev » : l'écart-type de population, racine carrée de la variance de population, elle-même la moyenne des carrés des écarts à la moyenne (« second moment about the mean »).
- #link https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.to_dict.html — pandas, « DataFrame.to_dict » : l'orientation `records` renvoie une liste de dictionnaires {colonne: valeur}, un par ligne.
- #link https://docs.python.org/3/library/__main__.html#idiomatic-usage — Python, « __main__ », section « Idiomatic Usage » : le bloc `if __name__ == '__main__'` ne s'exécute que lorsque le fichier est lancé, pas importé.
