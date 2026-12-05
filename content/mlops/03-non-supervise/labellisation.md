---
id: nsup-labellisation
titre: "Comment transformer un cluster suspect en étiquettes sans se tromper ?"
niveau: 3
tags: [labellisation, boucle]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend une boucle complète : le groupe proposé, l'examen humain d'un échantillon,
l'estimation de sa pureté, l'étiquetage, le réentraînement et une mesure sur des exemples qui
n'ont servi à rien d'autre. Il vérifie que tu connais les deux pièges : étiqueter tout le groupe
en bloc, et mesurer le gain sur les exemples qu'on vient d'étiqueter.

## Réponse en 30 secondes

Un groupe trouvé par clustering est une hypothèse, pas une étiquette. Un humain en examine un
échantillon, de préférence avec des colonnes que l'algorithme n'a pas utilisées, et estime sa
pureté, la part de sessions qui sont vraiment des bots. Si le groupe est petit, on l'examine en
entier : sur Bot Hunter, un groupe de 51 sessions contient 6 humains, et un échantillon de 10 n'en
montre aucun deux fois sur cinq. On étiquette ce qui est confirmé, on réentraîne, et on
mesure le gain sur des sessions mises de côté avant l'étiquetage.

## Comprendre

Sur la semaine 2 du jeu Bot Hunter, DBSCAN regroupe les sessions situées dans des zones denses.
Réglé avec `eps=0.15`, il isole exactement les 45 bots furtifs, ces sessions presque identiques qui
rejouent une session humaine. Réglé un peu plus large, `eps=0.30`, il rend un groupe de 51 sessions
autour d'eux : les 45 furtifs et 6 humains du profil bureau, des utilisateurs ordinaires à la
souris. Dans la vraie vie, tu ne connais pas ce compte ; tu as seulement un groupe de 51 sessions
qui se ressemblent.

Le premier geste est l'examen d'un échantillon. Le labo simule cinq analystes qui tirent chacun dix
sessions au hasard dans le groupe. Ils trouvent 2, 2, 1, 0 et 0 intruses. Deux analystes sur cinq
concluraient à un groupe pur, alors que 6 sessions sur 51, soit 12 %, sont des humains. Dix
sessions ne suffisent pas à estimer une pureté de près : un échantillon dit « il y a des intrus »
quand il en trouve, mais son silence ne prouve rien.

Le second geste est de regarder ce que le clustering n'a pas regardé. DBSCAN a travaillé sur cinq
mesures de comportement ; l'heure et le pays de la session ne lui ont pas été donnés. Ils sont donc
un témoin indépendant. Les 45 furtifs commencent tous entre 2 h et 5 h du matin, temps universel,
et viennent tous de France. Les 6 intruses commencent à 6 h, 9 h, 14 h, 18 h ou 23 h, et viennent
de France, de Belgique ou de Tunisie. Un analyste qui ouvre les 51 sessions les sépare en quelques
minutes.

```diagram
type: sequence
caption: Le groupe n'est qu'une proposition ; seules les sessions confirmées deviennent des étiquettes, et le gain se mesure sur des sessions gardées de côté.
actors: [DBSCAN, analyste, jeu d'apprentissage, forêt]
steps:
  - DBSCAN -> analyste: groupe de 51 sessions suspectes
  - analyste -> analyste: examine, avec heure et pays
  - note analyste: 45 confirmées, 6 humains écartés
  - analyste => jeu d'apprentissage: une partie étiquetée bot
  - jeu d'apprentissage -> forêt: réentraînement
  - == mesure ==
  - forêt -> analyste: score sur les juges gardés de côté
```

La règle qui en sort dépend de la taille du groupe. Un groupe de quelques dizaines de sessions
s'examine en entier : c'est moins cher que les erreurs qu'il évite. Un groupe de plusieurs
milliers s'examine par échantillon, assez grand pour que l'estimation soit utile, et on resserre
le réglage de l'algorithme, ici `eps`, jusqu'à ce que les échantillons ne montrent plus d'intrus.
Dans les deux cas, on préfère des colonnes de vérification que le clustering n'a pas vues.

Pourquoi tant de soin ? Parce qu'une étiquette fausse est apprise comme une vraie. Étiqueter les 51
sessions en bloc donnerait au modèle six humains ordinaires présentés comme des bots : des
exemples faux, qu'il apprendrait comme des vrais. L'épisode [[m2b-non-supervise]] montre aussi la
dernière étape : sur les 45 furtifs confirmés, 22 sont étiquetés et ajoutés à l'apprentissage, 23
sont gardés comme juges. La forêt réentraînée en attrape 22 sur 23 sans signaler aucun humain.

Ce 22 sur 23 n'a de valeur que parce que les juges n'ont servi ni à l'examen ni à l'étiquetage.
Mesuré sur les 22 sessions étiquetées, le score aurait été flatteur sans rien prouver. Et la
limite reste nette : les furtifs rejouent tous la même session, donc les juges ressemblent
beaucoup aux exemples appris. Le chiffre dit que la forêt reconnaîtra ce bot-là, pas qu'elle
reconnaîtra le prochain, voir [[nsup-benchmark]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis combien d'échantillons de dix sur cinq
montreront au moins une intruse.

```python
# Un groupe trop large : ce qu'un échantillon de 10 en dit, et ce que l'examen complet révèle.
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])
lab = pd.Series(DBSCAN(eps=0.30, min_samples=10).fit_predict(Z))
groupe = s2[lab == lab[s2["profil"] == "bot_furtif"].mode()[0]]
print(f"groupe des furtifs à eps=0.30 : {len(groupe)} sessions")

for tirage in range(5):                                     # cinq analystes, dix sessions chacun
    ech = groupe.sample(10, random_state=tirage)
    print(f"échantillon {tirage} : {(ech['profil'] != 'bot_furtif').sum()} intruse(s) sur 10")
print(groupe.groupby(groupe["profil"] == "bot_furtif").agg(
    sessions=("heure", "size"), heures=("heure", lambda h: sorted(set(h))),
    pays=("pays", lambda p: sorted(set(p)))).to_string())
```

```bash
lab/mlops/py.sh nsup-labellisation.py
```

```console
groupe des furtifs à eps=0.30 : 51 sessions
échantillon 0 : 2 intruse(s) sur 10
échantillon 1 : 2 intruse(s) sur 10
échantillon 2 : 1 intruse(s) sur 10
échantillon 3 : 0 intruse(s) sur 10
échantillon 4 : 0 intruse(s) sur 10
        sessions              heures          pays
profil                                            
False          6  [6, 9, 14, 18, 23]  [BE, FR, TN]
True          45           [2, 3, 4]          [FR]
```

La colonne `profil`, la vérité du générateur, joue ici le rôle de l'analyste : elle dit qui est
une intruse. La dernière table oppose les intruses, `False`, aux furtifs, `True`. Deux intruses
ont commencé à la même heure, d'où cinq heures pour six sessions.

## Idée reçue

« L'algorithme a trouvé le groupe, il suffit de l'étiqueter. » À `eps=0.30`, le groupe compte 12 %
d'humains. Étiqueté en bloc, il apprend au modèle que ces humains sont des bots ; la décision
d'étiqueter revient à l'examen humain, pas au clustering.

## Relances probables

- **Combien de sessions faut-il examiner ?** Assez pour que l'absence d'intrus veuille dire
  quelque chose : avec 6 intruses sur 51, un tirage de dix n'en montre aucune une fois sur quatre,
  le calcul exact donnant 0,25. Sur un petit
  groupe, tout examiner coûte moins qu'une erreur d'étiquette.
- **Que faire des humains trouvés dans le groupe ?** Les garder avec l'étiquette humain : ce sont
  des exemples précieux de sessions proches des bots, qui apprennent au modèle où passe la
  frontière.
- **Comment éviter de mesurer sur ce qu'on a étiqueté ?** Couper avant d'étiqueter, ou mieux,
  dans le temps : découvrir sur les premiers jours, juger sur les suivants, voir
  [[nsup-benchmark]].

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html#dbscan — scikit-learn, guide « Clustering », section « DBSCAN » : eps règle la taille du voisinage ; choisi trop grand, il fusionne des groupes proches.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.DBSCAN.html — scikit-learn, DBSCAN : eps est le paramètre le plus important à choisir, et de petites valeurs donnent en général plus de groupes.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls », section « Data leakage » : utiliser pour construire le modèle une information qui ne sera pas disponible au moment de prédire donne des estimations trop optimistes ; les données de test restent à part.
