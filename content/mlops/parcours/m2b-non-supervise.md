---
id: m2b-non-supervise
module: 2B
titre: "Les 45 sessions identiques que personne n'avait vues"
resume: "Sans aucune étiquette, un algorithme qui cherche les zones denses trouve dans la semaine 2 un petit groupe de sessions presque identiques que la forêt classait humaines : un nouveau type de bot, que l'on transforme ensuite en exemples pour réentraîner le modèle."
objectifs:
  - "Dire ce qu'apprend un modèle non supervisé, et ce qu'il ne peut pas savoir sans un humain."
  - "Lancer k-means et DBSCAN avec scikit-learn, régler k et eps, et lire leur résultat."
  - "Expliquer pourquoi une distance exige des colonnes centrées-réduites, et pourquoi k-means noie un petit groupe dense."
  - "Transformer un groupe suspect en étiquettes après vérification, et mesurer le gain sur des sessions jamais vues."
  - "Construire un banc d'essai supervisé contre non supervisé sur les bots nouveaux de la semaine 2."
prerequis: [m2a-supervise]
livrable: "Un banc d'essai, m2b_benchmark.py, qui compare la forêt de la semaine 1, le groupe dense de DBSCAN et la forêt réentraînée sur la détection des bots nouveaux de la semaine 2."
questions_critiques: [5]
---

## L'expérience

Lundi 9 novembre 2026, la forêt aléatoire de [[m2a-supervise]] part en production. Elle a appris sur les 3000 sessions de la semaine 1, avec leurs étiquettes, et elle juge désormais chaque session de la semaine 2 au fil de l'eau. Tu ne connais pas encore les étiquettes de cette semaine : la modération ne les posera que plus tard. Tout ce que tu as, ce sont les décisions de ta forêt.

Enregistre chaque script de l'épisode à la racine du dépôt sysbank, là où se trouve le dossier `content`, puis lance-le depuis cette racine dans le conteneur du labo, qui contient les versions exactes de Python et de scikit-learn utilisées ici.

```bash
lab/mlops/py.sh m2b_foret_s2.py
```

Le premier script réentraîne la forêt telle que tu l'as construite, avec les mêmes réglages et la même graine, puis compte les sessions qu'elle classe bot chaque jour de la semaine 2.

```python
# La forêt de l'épisode précédent, entraînée sur la semaine 1, juge le trafic du lundi suivant.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
MESURES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
           "linearite_souris"]

foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
foret.fit(s1[MESURES], s1["est_bot"])          # apprend sur la semaine 1, étiquettes comprises
predit = foret.predict(s2[MESURES])            # juge la semaine 2, sans regarder ses étiquettes

print(f"semaine 1 : {len(s1)} sessions, {s1['est_bot'].sum()} étiquetées bot "
      f"({100 * s1['est_bot'].mean():.1f} %)")
print(f"semaine 2 : {len(s2)} sessions, {predit.sum()} classées bot "
      f"({100 * predit.mean():.1f} %)")
s2["jour"] = s2["debut"].str[:10]
print(pd.Series(predit, name="classées bot").groupby(s2["jour"]).sum().to_string())
```

```console
semaine 1 : 3000 sessions, 121 étiquetées bot (4.0 %)
semaine 2 : 3000 sessions, 28 classées bot (0.9 %)
jour
2026-11-09    4
2026-11-10    5
2026-11-11    2
2026-11-12    6
2026-11-13    6
2026-11-14    3
2026-11-15    2
```

La semaine 1 comptait 4,0 % de bots étiquetés ; ta forêt n'en voit plus que 0,9 % en semaine 2, quelques-uns par jour, sans pic ni trou. Le tableau de bord est calme. Tu pourrais en conclure que les bots ont reculé devant ton détecteur, et passer à autre chose.

Avant de te féliciter, tu veux regarder ce trafic autrement que par les yeux de ta forêt. Elle ne sait répondre qu'à une question, « bot ou humain ? », et elle y répond avec ce qu'elle a appris la semaine précédente. Tu vas laisser une autre machine décrire la semaine 2 sans lui dire ce qu'elle doit chercher.

Cette autre famille s'appelle l'apprentissage non supervisé : un algorithme qui reçoit les colonnes, mais pas la colonne `est_bot`, et qui range les sessions par ressemblance. Le plus connu s'appelle k-means. Tu lui donnes un nombre k, il te rend k groupes de sessions qui se ressemblent entre elles plus qu'aux autres. Le détail de son fonctionnement viendra quand tu en auras besoin.

Le script suivant lui confie les cinq mesures numériques de la semaine 2 : vitesse de clic, intervalle moyen entre requêtes, écart-type de ces intervalles, linéarité de la souris et nombre de requêtes. Comme pour la régression logistique de l'épisode précédent, chaque colonne passe d'abord par un `StandardScaler`, qui la centre et la réduit : chaque valeur devient « combien d'écarts-types au-dessus ou au-dessous de la moyenne de sa colonne ». La théorie dira pourquoi c'est indispensable ici.

```python
# k-means : ranger les 3000 sessions de la semaine 2 en k groupes, sans aucune étiquette.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
MESURES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
           "linearite_souris", "nb_requetes"]

Z = StandardScaler().fit_transform(s2[MESURES])   # chaque colonne centrée-réduite
km = KMeans(n_clusters=5, n_init=10, random_state=0).fit(Z)

s2["groupe"] = km.labels_                          # le numéro de groupe de chaque session
portrait = s2.groupby("groupe")[MESURES].median()  # la session « typique » de chaque groupe
portrait.insert(0, "sessions", s2["groupe"].value_counts().sort_index())
pd.set_option("display.width", 120)
print(portrait.round(2).to_string())
```

```console
        sessions  clics_par_min  intervalle_moyen_ms  intervalle_ecart_type_ms  linearite_souris  nb_requetes
groupe                                                                                                       
0            962           7.40               5462.5                    5451.0              0.99         22.0
1           1273           6.10               4767.0                    4767.0              0.44         24.0
2            393           6.30              11645.0                   13588.0              0.64         23.0
3            254          30.15                985.0                     747.5              0.66         40.0
4            118          20.10               1032.0                     751.0              0.63        130.5
```

Chaque ligne est un groupe, décrit par sa session typique : la médiane de chaque colonne, c'est-à-dire la valeur qui coupe le groupe en deux moitiés égales. Tu n'as donné aucun nom à la machine, et pourtant les groupes se lisent comme une description de ta plateforme.

Le groupe de 962 sessions a une linéarité médiane de 0,99 : des trajectoires presque parfaitement droites, celles d'un doigt qui touche l'écran sans survoler, donc des utilisateurs sur téléphone. Celui de 254 sessions clique à 30 clics par minute avec moins d'une seconde entre deux requêtes : on dirait les gros cliqueurs. Celui de 118 sessions enchaîne 130 requêtes par session, celui de 393 laisse plus de onze secondes entre deux requêtes, comme quelqu'un qui lit. Le plus gros, 1273 sessions, est la masse ordinaire des sessions à la souris. Les numéros de groupe eux-mêmes ne veulent rien dire : ils dépendent du tirage des centres de départ, et la scène de la théorie, qui refait le calcul dans ton navigateur, ne numérote pas les groupes dans le même ordre.

C'est le résultat gratifiant de cet épisode : en quatre lignes de scikit-learn, sans une seule étiquette, la machine a retrouvé la forme de ton trafic, y compris les utilisateurs mobiles dont personne ne lui avait parlé. La vue ci-dessous montre le même nuage en trois dimensions, sur trois des cinq colonnes centrées-réduites.

```scene
type: vue-3d
id: m2b-vue-3d
donnees: semaine2
x: intervalle_moyen_ms
y: linearite_souris
z: nb_requetes
normalisation: standard
couleur: aucune
surligne: {filtre: {profil: tactile}, libelle: "humains au doigt (profil tactile)", bouton: true}
caption: "Appuie sur le bouton : les sessions au doigt forment la nappe collée à une linéarité de 1, celle que décrit le groupe de 962 sessions de k-means, à une linéarité médiane de 0,99 dans le labo."
description: "Nuage de points en trois dimensions de la semaine 2, intervalle moyen entre requêtes, linéarité de la souris et nombre de requêtes, centrés-réduits, que l'on fait tourner à la souris ou aux flèches du clavier ; un bouton entoure les sessions des humains sur écran tactile."
```

## Le choc

Quelques semaines plus tard, la modération a fini son travail sur la semaine 2, et le générateur du jeu Bot Hunter te donne en plus une vérité que la vraie vie ne donne jamais : la colonne `profil`, qui dit ce qu'est réellement chaque session. Tu vas t'en servir pour juger tes deux outils, jamais pour les entraîner.

Avant de lancer le script, fais deux paris et écris-les. La semaine 2 contient 120 sessions d'un script ralenti, le profil `bot_lent`, et 45 sessions d'un bot qui rejoue une session humaine enregistrée, le profil `bot_furtif`. Premier pari : combien de ces 165 bots ta forêt a-t-elle classés bot ? Second pari : à k = 5, les 45 furtifs ont-ils leur propre groupe dans le rangement de k-means ?

```python
# La vérité du générateur (colonne « profil ») face à la forêt et à k-means.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
          "linearite_souris"]
CINQ = QUATRE + ["nb_requetes"]

foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
foret.fit(s1[QUATRE], s1["est_bot"])
s2["foret"] = foret.predict(s2[QUATRE])
print("Ce que la forêt a classé bot, profil par profil :")
print(s2.groupby("profil")["foret"].agg(sessions="size", classees_bot="sum").to_string())
print(f"étiquetées bot par la modération : {s2['est_bot'].sum()}")

Z = StandardScaler().fit_transform(s2[CINQ])
for k in (3, 5, 8):
    groupe = KMeans(n_clusters=k, n_init=10, random_state=0).fit_predict(Z)
    g = pd.Series(groupe)[s2["profil"] == "bot_furtif"].mode()[0]
    dedans = s2[groupe == g]
    print(f"k = {k} : les furtifs sont dans un groupe de {len(dedans)} sessions, "
          f"dont {(dedans['profil'] == 'bot_furtif').sum()} furtifs "
          f"et {(dedans['profil'] == 'bureau').sum()} humains « bureau »")
    if k == 5:
        print(pd.crosstab(pd.Series(groupe, name="groupe"), s2["profil"]).to_string())
```

```console
Ce que la forêt a classé bot, profil par profil :
               sessions  classees_bot
profil                               
bot_furtif           45             0
bot_lent            120             0
bot_rapide           15            15
bureau             1530             0
gros_cliqueur       240             1
tactile            1050            12
étiquetées bot par la modération : 181
k = 3 : les furtifs sont dans un groupe de 1981 sessions, dont 45 furtifs et 1205 humains « bureau »
k = 5 : les furtifs sont dans un groupe de 1273 sessions, dont 45 furtifs et 1212 humains « bureau »
profil  bot_furtif  bot_lent  bot_rapide  bureau  gros_cliqueur  tactile
groupe                                                                  
0                0       115           0      60              0      787
1               45         0           0    1212             16        0
2                0         0           0     223              0      170
3                0         0           2      11            162       79
4                0         5          13      24             62       14
k = 8 : les furtifs sont dans un groupe de 981 sessions, dont 45 furtifs et 912 humains « bureau »
```

La modération a étiqueté 181 bots dans la semaine 2, et ta forêt n'en a classé que 28. Les profils, eux, comptent 15 + 120 + 45 = 180 bots : comme dans l'épisode précédent, la modération se trompe sur quelques sessions. Ta forêt attrape les 15 bots rapides, ceux qui ressemblent à la semaine 1, et zéro des 165 autres : aucun bot lent, aucun furtif. Les 13 sessions restantes qu'elle classe bot sont des humains, un gros cliqueur et douze utilisateurs au doigt. Le calme du tableau de bord n'était pas une victoire : c'était de l'aveuglement.

Ton second pari ne vaut pas mieux pour k-means. À k = 5, les 45 furtifs tombent dans le groupe des 1273 sessions à la souris, au milieu de 1212 humains du profil `bureau`. À k = 3 ils sont noyés parmi 1981 sessions, à k = 8 parmi 981. Le tableau de k = 5 montre pire encore : le groupe de 962 sessions, que tu avais lu comme celui des utilisateurs mobiles, abrite 115 des 120 bots lents, mêlés à 787 humains au doigt. Le bel inventaire de l'expérience avait tout vu sauf ce qui comptait.

La scène suivante montre pourquoi la forêt ne pouvait rien faire. Elle redessine une forêt apprise sur la semaine 1 avec deux colonnes seulement, la vitesse et la linéarité, et place par-dessus les sessions de la semaine 2. Avant d'appuyer sur le bouton, devine où tombent les furtifs.

```scene
type: frontiere-2d
id: m2b-foret-furtifs
donnees: [semaine1, semaine2]
semaine: 2
x: clics_par_min
y: linearite_souris
log: [x]
couleur: aucune
modele: {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, libelle: "forêt apprise sur la semaine 1", colonnes: [clics_par_min, linearite_souris]}
revele:
  bouton: "Où sont les furtifs ?"
  surligne: {profil: bot_furtif}
  texte: "Les 45 furtifs sont tous du côté humain de la frontière, au milieu des sessions à la souris : sur ces deux mesures, rien ne les distingue d'un humain."
caption: "La frontière apprise sur la semaine 1 entoure les bots rapides et quelques humains rapides ou au doigt, rien de plus ; dans le labo, elle classe bot 13 des 15 bots rapides, 20 humains et aucun bot lent ni furtif. La vitesse est en échelle logarithmique, pour que les sessions lentes ne s'écrasent pas contre l'axe."
description: "Plan vitesse de clic, en échelle logarithmique, contre linéarité de la souris ; le fond est coloré selon la classe prédite par une forêt entraînée sur la semaine 1, les points sont les sessions de la semaine 2 ; un bouton entoure les bots furtifs."
```

Tu essaies alors un autre algorithme non supervisé, DBSCAN. Il ne demande pas de nombre de groupes : il cherche les endroits où les sessions s'entassent, et déclare « bruit » tout ce qui n'est pas entassé. Tu lui donnes un rayon de voisinage très petit, `eps=0.15` en unités centrées-réduites, et tu exiges dix sessions dans ce rayon, `min_samples=10`, pour parler de zone dense.

Avant de lire la sortie, un dernier pari. Si DBSCAN trouve un groupe dense dans la semaine 2, sera-t-il fait d'humains ou de bots ? La dernière ligne du script donne la réponse : cache-la de la main jusqu'à ce que tu aies tranché.

```python
# DBSCAN : chercher des zones denses dans la semaine 2, sans étiquette et sans nombre de groupes.
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]

Z = StandardScaler().fit_transform(s2[CINQ])
s2["groupe"] = DBSCAN(eps=0.15, min_samples=10).fit_predict(Z)
print(s2["groupe"].value_counts().rename("sessions").to_string())   # -1 = bruit

dense, reste = s2[s2["groupe"] == 0], s2[s2["groupe"] == -1]
portrait = pd.DataFrame({"groupe_moy": dense[CINQ].mean(), "groupe_ecart": dense[CINQ].std(),
                         "reste_moy": reste[CINQ].mean(), "reste_ecart": reste[CINQ].std()})
print(portrait.round(2).to_string())
print("heures :", sorted(dense["heure"].unique().tolist()), " pays :", dense["pays"].value_counts().to_dict())
print("jours  :", dense["debut"].str[:10].value_counts().sort_index().to_dict())
print("vérité :", dense["profil"].value_counts().to_dict())   # à lire après avoir parié
```

```console
groupe
-1    2955
 0      45
                          groupe_moy  groupe_ecart  reste_moy  reste_ecart
clics_par_min                   9.40          0.12      10.48        10.54
intervalle_moyen_ms          6094.56         58.24    5864.56      3713.66
intervalle_ecart_type_ms     5733.13         80.46    6184.59      4902.93
linearite_souris                0.47          0.00       0.68         0.27
nb_requetes                    40.93          0.54      33.06        31.04
heures : [2, 3, 4]  pays : {'FR': 45}
jours  : {'2026-11-09': 5, '2026-11-10': 7, '2026-11-11': 10, '2026-11-12': 3, '2026-11-13': 4, '2026-11-14': 4, '2026-11-15': 12}
vérité : {'bot_furtif': 45}
```

DBSCAN range 2955 sessions dans le bruit, c'est-à-dire presque tout, et trouve un seul groupe : 45 sessions. Leur portrait est saisissant. Prises une par une, leurs valeurs sont banales : 9,4 clics par minute, six secondes entre deux requêtes, une linéarité de 0,47, des chiffres que des dizaines d'humains à la souris partagent, colonne par colonne.

Ce qui les trahit, c'est la colonne des écarts-types. Dans le reste du trafic, l'écart-type de la vitesse de clic vaut 10,54 clics par minute ; dans le groupe, 0,12. Celui de la linéarité est si petit que l'affichage à deux décimales donne 0,00. Toutes viennent de France, toutes commencent entre 2 h et 5 h du matin, en temps universel, chaque nuit de la semaine. Quarante-cinq humains ne se ressemblent pas à ce point. La dernière ligne le confirme : ce sont les 45 bots furtifs, et rien d'autre.

Tu tiens ici la raison profonde de l'échec de ta forêt. Elle a appris à reconnaître des valeurs de bot, et chaque valeur d'un furtif est une valeur d'humain. Ce qui distingue les furtifs n'est pas une valeur : c'est qu'ils sont tous pareils. Un modèle supervisé ne reconnaît que ce qu'on lui a montré, et personne ne lui avait montré un bot qui copie un humain ; [[nsup-categorie-nouvelle]] explique pourquoi il classe alors la nouveauté dans une classe connue au lieu de lever une alerte.

La scène refait le calcul de DBSCAN sur les cinq mesures centrées-réduites et le dessine sur deux d'entre elles. Bouge le rayon avant d'appuyer sur le bouton.

```scene
type: clusters-2d
id: m2b-dbscan
donnees: semaine2
x: intervalle_moyen_ms
y: linearite_souris
normalisation: standard
modele: {type: dbscan, eps: 0.15, min_samples: 10, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
curseurs:
  - {param: eps, libelle: "rayon du voisinage eps, en unités centrées-réduites", min: 0.05, max: 0.6, pas: 0.05, valeur: 0.15}
  - {param: min_samples, libelle: "sessions exigées dans le rayon, min_samples, la session comprise", min: 3, max: 20, pas: 1, valeur: 10}
revele:
  bouton: "Qui est dans le groupe ?"
  couleur: profil
  texte: "Les 45 sessions du groupe dense sont les 45 bots furtifs, sans un seul humain ; dans le labo, ce résultat tient de eps = 0,10 à eps = 0,20."
caption: "À eps = 0,15, tout est bruit (en gris) sauf un groupe de 45 sessions presque superposées ; monte eps à 0,40 et, dans le labo, ce groupe avale 867 sessions."
description: "Nuage de la semaine 2, intervalle moyen entre requêtes contre linéarité de la souris, centrés-réduits ; les groupes trouvés par DBSCAN sur les cinq mesures sont colorés, le bruit est gris ; deux curseurs règlent eps et min_samples, un bouton colore les points par profil."
```

Le choc pose quatre questions auxquelles la théorie doit répondre. Comment une machine trouve-t-elle des groupes sans étiquette, et que sait-elle de ce qu'elle a trouvé ? Pourquoi k-means a-t-il noyé les furtifs alors que DBSCAN les a isolés ? Quelle part du résultat tient au réglage ? Et comment transformer ce groupe en un détecteur qui servira la semaine suivante ?

## La théorie

### Apprendre sans étiquette

Ta forêt est un modèle supervisé : elle apprend une correspondance entre des colonnes et une étiquette, `est_bot`, fournie par la modération. Un modèle non supervisé ne reçoit que les colonnes. Il n'apprend donc pas à répondre « bot » ou « humain » ; il apprend la forme des données, c'est-à-dire où les sessions se regroupent et où elles sont rares.

Ce qu'il rend est un numéro de groupe, jamais un nom. Le groupe de 962 sessions de k-means n'est pas « les utilisateurs mobiles » : c'est toi qui l'as lu ainsi en regardant sa médiane de linéarité. De même, DBSCAN ne t'a pas dit « bots » ; il t'a dit « ces 45 sessions sont entassées ». Le non supervisé propose, l'humain interprète. C'est sa force, parce qu'il voit ce que personne ne lui a montré, et sa limite, parce qu'il ne sait pas ce qu'il voit. [[nsup-principe]] reprend cette frontière entre ce que l'algorithme rend et ce que l'humain conclut.

### La distance euclidienne

Pour ranger des sessions par ressemblance, k-means et DBSCAN ont besoin de mesurer à quel point deux sessions se ressemblent. Ils utilisent la distance euclidienne, la longueur de la ligne droite entre deux points. Sur un plan, c'est le théorème de Pythagore : la racine carrée de l'écart horizontal au carré plus l'écart vertical au carré.

Avec cinq colonnes, la règle est la même, avec cinq termes au lieu de deux. En mots : pour chaque colonne, tu prends l'écart entre les deux sessions et tu l'élèves au carré ; tu additionnes ces cinq carrés ; tu prends la racine carrée du total. Plus la distance est petite, plus les deux sessions se ressemblent. Le script suivant la calcule pour deux furtifs, A et B, et un humain à la souris, C.

```python
# Distance euclidienne entre trois sessions de la semaine 2, en unités brutes puis centrées-réduites.
import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
furtifs = s2.index[s2["profil"] == "bot_furtif"]
bureau = s2.index[s2["profil"] == "bureau"]
a, b, c = furtifs[0], furtifs[1], bureau[0]       # deux furtifs, un humain à la souris
print(s2.loc[[a, b, c], ["session_id", "profil"] + CINQ].to_string(index=False))

def distance(u, v):
    return np.sqrt(((u - v) ** 2).sum())           # racine de la somme des écarts au carré

brut = s2[CINQ].to_numpy(dtype=float)
Z = StandardScaler().fit_transform(s2[CINQ])
for nom, X in (("brute", brut), ("centrée-réduite", Z)):
    print(f"{nom:16s} A-B {distance(X[a], X[b]):9.3f}   A-C {distance(X[a], X[c]):9.3f}")
part = (brut[a] - brut[c]) ** 2 / ((brut[a] - brut[c]) ** 2).sum()
print("part de chaque colonne dans le carré de A-C brute :")
for col, x in zip(CINQ, part):
    print(f"  {col:26s} {100 * x:6.2f} %")
```

```console
 session_id     profil  clics_par_min  intervalle_moyen_ms  intervalle_ecart_type_ms  linearite_souris  nb_requetes
    4830019 bot_furtif            9.3                 6066                      5678             0.469           42
    4830022 bot_furtif            9.4                 6164                      5810             0.479           41
    4830044     bureau            6.5                 3344                      2770             0.393           20
brute            A-B   164.405   A-C  3983.245
centrée-réduite  A-B     0.063   A-C     1.250
part de chaque colonne dans le carré de A-C brute :
  clics_par_min                0.00 %
  intervalle_moyen_ms         46.70 %
  intervalle_ecart_type_ms    53.30 %
  linearite_souris             0.00 %
  nb_requetes                  0.00 %
```

En unités brutes, les deux furtifs sont à 164 l'un de l'autre et l'humain à 3983 du premier. Le rapport semble correct, mais regarde d'où vient ce 3983 : les deux colonnes en millisecondes en font 100 %. La vitesse de clic, la linéarité et le nombre de requêtes ne pèsent rien, parce qu'un écart de 0,076 en linéarité, une fois mis au carré, ne compte pas face à un écart de 2722 millisecondes au carré.

Autrement dit, sans précaution, une distance ne regarde que les colonnes qui ont les plus grands nombres, quel que soit leur sens. C'est pour cela que chaque script de regroupement de l'épisode centre et réduit les colonnes avant tout calcul. Centrer-réduire, c'est remplacer chaque valeur par l'écart à la moyenne de sa colonne, divisé par l'écart-type de cette colonne. Chaque colonne devient sans unité et varie dans les mêmes proportions, donc chacune pèse dans la distance selon ce qu'elle dit, pas selon son unité. Après ce traitement, A et B sont à 0,063 et C à 1,250 : vingt fois plus loin. [[nsup-echelle-distance]] pousse l'expérience plus loin : le même intervalle exprimé en millisecondes ou en minutes y donne deux rangements complètement différents.

L'effet se voit sur le rangement lui-même. Le script suivant lance k-means à k = 3 sur deux colonnes seulement, l'intervalle moyen et la linéarité, une fois en unités brutes et une fois centrées-réduites.

```python
# k-means sur deux colonnes, avec et sans mise à l'échelle : qu'est-ce qui découpe les groupes ?
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
DEUX = ["intervalle_moyen_ms", "linearite_souris"]

for nom, X in (("brut", s2[DEUX]), ("centré-réduit", StandardScaler().fit_transform(s2[DEUX]))):
    s2["groupe"] = KMeans(n_clusters=3, n_init=10, random_state=0).fit_predict(X)
    print(f"--- {nom}")
    print(s2.groupby("groupe").agg(sessions=("groupe", "size"),
                                   intervalle_min=(DEUX[0], "min"), intervalle_max=(DEUX[0], "max"),
                                   linearite_min=(DEUX[1], "min"), linearite_max=(DEUX[1], "max"))
          .to_string())
```

```console
--- brut
        sessions  intervalle_min  intervalle_max  linearite_min  linearite_max
groupe                                                                        
0           1212            5291           10688          0.097            1.0
1           1514             170            5284          0.094            1.0
2            274           10729           31057          0.092            1.0
--- centré-réduit
        sessions  intervalle_min  intervalle_max  linearite_min  linearite_max
groupe                                                                        
0            425            8091           31057          0.092          1.000
1           1104             170           10299          0.688          1.000
2           1471             246            9978          0.094          0.743
```

En unités brutes, les trois groupes sont trois tranches d'intervalle, de 170 à 5284 millisecondes, de 5291 à 10688, de 10729 à 31057, et chacun garde toutes les linéarités de 0,09 à 1. La linéarité n'a joué aucun rôle. Centrées-réduites, les deux colonnes comptent : le groupe de 1104 sessions rassemble les trajectoires droites, linéarité de 0,688 à 1, là où vivent la plupart des sessions au doigt. [[m4-donnees]] reviendra sur l'échelle avec d'autres modèles ; ici, la règle suffit : pas de distance sans colonnes centrées-réduites.

```scene
type: clusters-2d
id: m2b-kmeans-echelle
donnees: semaine2
x: intervalle_moyen_ms
y: linearite_souris
normalisation: [aucune, standard]
modele: {type: kmeans, k: 3, init: k-means++, colonnes: [intervalle_moyen_ms, linearite_souris]}
caption: "Sans mise à l'échelle, k-means coupe le nuage en tranches verticales d'intervalle et ignore la linéarité ; centrées-réduites, un groupe rassemble les trajectoires droites (dans le labo, linéarité de 0,688 à 1)."
description: "Nuage de la semaine 2, intervalle moyen entre requêtes contre linéarité de la souris, coloré par groupe k-means à k = 3 ; un bouton bascule entre les colonnes brutes et les colonnes centrées-réduites."
```

### Comment k-means range, et pourquoi il a noyé les furtifs

k-means suit une boucle très simple, connue sous le nom d'algorithme de Lloyd. Il place d'abord k centres dans le nuage. Puis il répète deux gestes : chaque session rejoint le centre le plus proche, au sens de la distance euclidienne ; chaque centre se déplace au milieu des sessions qui l'ont rejoint, à la moyenne de chaque colonne. Il s'arrête quand les centres ne bougent presque plus, ou au bout de 300 tours, la valeur par défaut de `max_iter`.

Ce que cette boucle fait baisser à chaque tour s'appelle l'inertie : la somme, sur toutes les sessions, de la distance au carré entre la session et son centre. Une inertie faible veut dire des groupes serrés autour de leur centre. Le point de départ compte, parce que la boucle s'arrête dans le premier creux qu'elle trouve. scikit-learn place les centres de départ avec la méthode k-means++, qui les choisit loin les uns des autres. Dans la version 1.9.1 du labo, `KMeans()` ne fait par défaut qu'un seul départ avec cette méthode (`n_init='auto'`) ; les scripts de l'épisode en font dix, `n_init=10`, et gardent celui qui donne l'inertie la plus basse, avec `random_state=0` pour que le tirage soit le même à chaque lancement. [[nsup-kmeans]] mesure ce que coûte un seul départ sur ces données.

Le script suivant fait varier k de 2 à 100 et suit à chaque fois le groupe qui contient les furtifs.

```python
# k-means : l'inertie selon k, et le sort des 45 furtifs quand on monte k très haut.
import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])
furtif = (s2["profil"] == "bot_furtif").to_numpy()

for k in (2, 3, 4, 5, 6, 8, 10, 20, 50, 100):
    km = KMeans(n_clusters=k, n_init=10, random_state=0).fit(Z)
    g = pd.Series(km.labels_[furtif]).mode()[0]    # le groupe qui contient les furtifs
    taille = (km.labels_ == g).sum()
    print(f"k = {k:3d}   inertie {km.inertia_:8.1f}   groupe des furtifs : "
          f"{taille:4d} sessions, dont {taille - 45} qui ne sont pas des furtifs")
    if k == 5:
        centre = km.cluster_centers_[g]
        d = np.linalg.norm(Z[km.labels_ == g] - centre, axis=1)
        print(f"          à k = 5 : distance du centre aux furtifs "
              f"{np.linalg.norm(Z[furtif].mean(axis=0) - centre):.2f}, "
              f"distance médiane du centre aux membres du groupe {np.median(d):.2f}")
```

```console
k =   2   inertie  11627.1   groupe des furtifs : 2110 sessions, dont 2065 qui ne sont pas des furtifs
k =   3   inertie   9211.9   groupe des furtifs : 1981 sessions, dont 1936 qui ne sont pas des furtifs
k =   4   inertie   7269.1   groupe des furtifs : 1302 sessions, dont 1257 qui ne sont pas des furtifs
k =   5   inertie   6479.8   groupe des furtifs : 1273 sessions, dont 1228 qui ne sont pas des furtifs
          à k = 5 : distance du centre aux furtifs 0.59, distance médiane du centre aux membres du groupe 1.01
k =   6   inertie   5859.0   groupe des furtifs :  965 sessions, dont 920 qui ne sont pas des furtifs
k =   8   inertie   4795.6   groupe des furtifs :  981 sessions, dont 936 qui ne sont pas des furtifs
k =  10   inertie   4152.5   groupe des furtifs :  581 sessions, dont 536 qui ne sont pas des furtifs
k =  20   inertie   2846.2   groupe des furtifs :  259 sessions, dont 214 qui ne sont pas des furtifs
k =  50   inertie   1666.0   groupe des furtifs :  170 sessions, dont 125 qui ne sont pas des furtifs
k = 100   inertie   1086.3   groupe des furtifs :   82 sessions, dont 37 qui ne sont pas des furtifs
```

Deux leçons sortent de ce tableau. La première : l'inertie baisse toujours quand k monte, de 11627 à 2 groupes jusqu'à 1086 à 100 groupes, parce que plus de centres veut dire des sessions plus proches de leur centre. Elle ne peut donc pas choisir k toute seule ; il existe des indicateurs pour cela, comme le coefficient de silhouette, que l'épisode ne détaille pas : [[nsup-choisir-k]] le calcule sur la même semaine et montre que le k qu'il préfère noie toujours les furtifs.

La seconde leçon répond au choc. Même avec 100 groupes, les furtifs partagent le leur avec 37 autres sessions. À k = 5, leur point moyen est à 0,59 du centre de leur groupe, quand la moitié des membres du groupe en sont à plus de 1,01 : ils sont au cœur du groupe, pas à sa périphérie. Or k-means ne cherche pas des zones denses, il cherche à faire baisser l'inertie. Quarante-cinq sessions serrées près d'un centre ajoutent très peu à l'inertie ; leur offrir un centre à elles en ferait gagner moins que de couper en deux une grande région dispersée. La documentation de scikit-learn le dit à sa façon : k-means cherche à séparer les sessions en groupes d'étalement comparable, et un amas minuscule au cœur d'un grand nuage est tout le contraire. [[nsup-kmeans-ou-dbscan]] tire de cette différence une règle de choix entre les deux algorithmes.

La scène fait tourner la boucle une itération à la fois. Elle calcule sur les cinq mesures centrées-réduites et dessine sur deux d'entre elles.

```scene
type: clusters-2d
id: m2b-kmeans-pas
donnees: semaine2
x: intervalle_moyen_ms
y: linearite_souris
normalisation: standard
modele: {type: kmeans, k: 5, init: k-means++, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
pas_a_pas: true
curseurs:
  - {param: k, libelle: "nombre de groupes k", min: 2, max: 8, pas: 1, valeur: 5}
surligne: {filtre: {profil: bot_furtif}, libelle: "bots furtifs", bouton: true}
caption: "À chaque itération, les sessions rejoignent le centre le plus proche puis les centres se déplacent, et l'inertie baisse ; entoure les furtifs : de k = 2 à k = 8, ils partagent toujours leur groupe avec plus de 900 autres sessions. La scène tire ses centres de départ autrement que scikit-learn : ses groupes ne portent pas les mêmes numéros que dans les sorties du labo, et leurs tailles diffèrent parfois de quelques sessions, 1229 autres sessions à k = 5 dans la scène contre 1228 dans le labo."
description: "Nuage de la semaine 2, intervalle moyen contre linéarité, centrés-réduits, coloré par groupe k-means calculé sur les cinq mesures ; les centres sont marqués d'une croix et l'inertie est affichée ; un curseur règle k, un bouton avance d'une itération, un autre entoure les bots furtifs."
```

### Comment DBSCAN trouve les zones denses

DBSCAN, publié par Ester, Kriegel, Sander et Xu en 1996, part d'une autre idée : un groupe est une zone où les points sont serrés, séparée des autres par des zones vides. Il a deux réglages. `eps` est le rayon du voisinage d'une session ; `min_samples` est le nombre de sessions qu'il faut trouver dans ce rayon, la session elle-même comprise, pour que la zone soit dense.

Une session qui a au moins `min_samples` sessions à moins de `eps` est un point cœur. Deux points cœurs à moins de `eps` l'un de l'autre appartiennent au même groupe, de proche en proche, ce qui permet à un groupe de prendre n'importe quelle forme. Une session qui n'est pas un point cœur mais qui est à moins de `eps` d'un point cœur rejoint son groupe. Tout le reste est du bruit, que scikit-learn marque du numéro −1. DBSCAN ne te demande pas combien de groupes il y a ; il te demande quelle densité compte. [[nsup-dbscan]] détaille les points cœurs, les points de bordure et les réglages extrêmes.

Pour régler `eps`, une mesure simple aide : pour chaque session, la distance à laquelle on trouve sa dixième voisine, elle-même comprise, puisque c'est exactement ce que `min_samples=10` exige. Le script la calcule, puis fait varier `eps`.

```python
# Pourquoi DBSCAN les isole : la distance au 10e voisin, puis l'effet du rayon eps.
import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.neighbors import NearestNeighbors
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])

dist, _ = NearestNeighbors(n_neighbors=10).fit(Z).kneighbors(Z)   # 10 voisins, soi compris
s2["d10"] = dist[:, 9]
print(s2.groupby("profil")["d10"].median().round(3).to_string())
print("1re, 45e, 46e et 47e plus petites, sans regarder le profil :", np.sort(s2["d10"])[[0, 44, 45, 46]].round(3))

for eps in (0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5):
    lab = DBSCAN(eps=eps, min_samples=10).fit_predict(Z)
    g = pd.Series(lab[s2["profil"] == "bot_furtif"]).mode()[0]
    print(f"eps = {eps:4.2f} : {lab.max() + 1:2d} groupes, {np.sum(lab == -1):4d} en bruit, "
          f"groupe des furtifs : {np.sum(lab == g):4d} sessions, "
          f"dont {np.sum(lab[s2['profil'] == 'bot_furtif'] == g)} furtifs")
```

```console
profil
bot_furtif       0.033
bot_lent         0.472
bot_rapide       3.830
bureau           0.462
gros_cliqueur    0.647
tactile          0.428
1re, 45e, 46e et 47e plus petites, sans regarder le profil : [0.02  0.065 0.201 0.202]
eps = 0.10 :  1 groupes, 2955 en bruit, groupe des furtifs :   45 sessions, dont 45 furtifs
eps = 0.15 :  1 groupes, 2955 en bruit, groupe des furtifs :   45 sessions, dont 45 furtifs
eps = 0.20 :  1 groupes, 2955 en bruit, groupe des furtifs :   45 sessions, dont 45 furtifs
eps = 0.25 :  4 groupes, 2834 en bruit, groupe des furtifs :   46 sessions, dont 45 furtifs
eps = 0.30 : 10 groupes, 2438 en bruit, groupe des furtifs :   51 sessions, dont 45 furtifs
eps = 0.40 :  8 groupes, 1390 en bruit, groupe des furtifs :  867 sessions, dont 45 furtifs
eps = 0.50 :  3 groupes,  857 en bruit, groupe des furtifs : 1183 sessions, dont 45 furtifs
```

La médiane de cette distance vaut 0,033 chez les furtifs, entre 0,43 et 0,65 chez les humains et les bots lents, et 3,83 chez les bots rapides, rares et éparpillés. La ligne qui suit est la plus importante, parce qu'elle ne regarde pas le profil : triées de la plus petite à la plus grande, les 45 premières distances valent au plus 0,065, et la 46e saute à 0,201. Même sans aucune vérité du générateur, tu aurais vu un paquet de 45 sessions bien plus serrées que tout le reste.

Ce saut explique le résultat de DBSCAN et ses limites. Tant que `eps` reste entre ces deux valeurs, seuls les furtifs ont dix voisines dans leur rayon : de 0,10 à 0,20, le résultat ne bouge pas, un groupe de 45 et rien d'autre. À 0,25, d'autres sessions commencent à former leurs propres petits groupes et celui des furtifs gagne une intruse ; à 0,40, il compte 867 sessions. À la valeur par défaut de scikit-learn, `eps=0.5`, toujours avec dix voisines exigées, il en avale 1183. Le résultat propre du choc tient donc à un réglage, mais à un réglage qu'une mesure sans étiquette permet de trouver.

### Une anomalie peut être un groupe

Une anomalie est une observation qui ne ressemble pas au reste. On imagine d'abord un point isolé, loin de tout, comme une session qui enchaînerait des centaines de requêtes quand les autres en font une vingtaine. Les détecteurs d'anomalies les plus répandus cherchent exactement cela. scikit-learn propose par exemple `IsolationForest`, qui coupe le nuage au hasard, colonne par colonne, et considère comme anormale une session qu'il suffit de peu de coupes pour isoler. Ce parcours ne le détaille pas ; il suffit de voir ce qu'il pense des furtifs.

```python
# Un détecteur de points isolés (IsolationForest) voit-il les 45 sessions du groupe dense ?
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])

iso = IsolationForest(random_state=0).fit(Z)
s2["isolee"] = iso.predict(Z) == -1                       # -1 = jugée anormale
s2["rang"] = pd.Series(iso.score_samples(Z)).rank()        # 1 = la plus isolée des 3000
print(f"sessions jugées anormales : {s2['isolee'].sum()} sur {len(s2)}")
print(s2.groupby("profil").agg(anormales=("isolee", "sum"), rang_median=("rang", "median")).to_string())
```

```console
sessions jugées anormales : 425 sur 3000
               anormales  rang_median
profil                               
bot_furtif             0       2851.0
bot_lent               6       1087.5
bot_rapide            15         18.0
bureau               133       1632.5
gros_cliqueur        132        402.0
tactile              139       1704.5
```

`IsolationForest` juge 425 sessions anormales, dont les 15 bots rapides, dont le rang médian est 18 parmi les sessions les plus isolées. Il ne retient aucun furtif. Leur rang médian est 2851 sur 3000 : pour ce détecteur, ce sont parmi les sessions les plus normales de la semaine, parce qu'une session entourée de 44 jumelles est la plus difficile à isoler.

L'anomalie des furtifs est l'inverse d'un point isolé : c'est un groupe trop dense, des sessions trop semblables pour être humaines. Avant de choisir un détecteur, il faut donc se demander quelle forme d'anomalie on cherche. Réglé avec un rayon minuscule, DBSCAN voit l'excès de ressemblance, mais son bruit, 2955 sessions sur 3000, est bien trop large pour désigner les sessions isolées ; `IsolationForest` voit l'excès de différence et passe à côté des furtifs.

### Du groupe aux étiquettes

Le groupe de DBSCAN n'est pas encore un détecteur : c'est une hypothèse. La labellisation assistée transforme cette hypothèse en exemples. Le clustering propose un groupe, un humain examine un échantillon de ses sessions, et si l'examen confirme, on étiquette ces sessions bot et on les ajoute au jeu d'apprentissage du modèle supervisé. Le modèle réentraîné doit alors reconnaître des furtifs qu'il n'a jamais vus, et c'est sur eux qu'on le juge.

Deux leçons de [[m2a-supervise]] s'appliquent ici. On ne juge jamais un modèle sur les exemples qu'il a appris : il faut garder des furtifs de côté pour mesurer le gain. Et une étiquette peut être fausse, comme celles des bots rapides que la modération avait laissés passer : on n'étiquette donc pas un groupe sans le regarder. À `eps=0.30`, le groupe des furtifs comptait 51 sessions, donc 6 intruses, et un étiquetage en bloc les aurait transformées en faux exemples de bots. [[nsup-labellisation]] chiffre ce risque, avec la taille d'échantillon qu'il faut examiner.

Ce que cette théorie ne dit pas encore viendra plus tard. Compter proprement les erreurs d'un détecteur, avec des mesures qui ne se laissent pas tromper par la rareté des bots, est le sujet de [[m3-performance]]. Réduire cinq colonnes à deux pour mieux les dessiner, avec une analyse en composantes principales, sort de ce parcours : les scènes de l'épisode choisissent des colonnes réelles.

## La correction

Tu appliques maintenant la labellisation assistée au groupe de DBSCAN. Le script affiche d'abord les dix premières sessions du groupe dans l'ordre d'arrivée, celles qu'un analyste ouvrirait une par une. Il coupe ensuite le groupe en deux : les 22 premières sessions sont étiquetées bot et ajoutées à la semaine 1, les 23 suivantes sont gardées comme juges, jamais vues par le modèle.

```python
# Labellisation assistée : examiner le groupe dense, étiqueter une moitié, juger sur l'autre.
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
          "linearite_souris"]
CINQ = QUATRE + ["nb_requetes"]

Z = StandardScaler().fit_transform(s2[CINQ])
groupe = s2[DBSCAN(eps=0.15, min_samples=10).fit_predict(Z) == 0]     # les 45, dans l'ordre d'arrivée
print(groupe[["debut", "pays"] + CINQ].head(10).to_string(index=False))  # ce que l'humain examine

etiquetees, juges = groupe.iloc[:22], groupe.iloc[22:]       # 22 étiquetées, 23 gardées pour juger
apprentissage = pd.concat([s1, etiquetees.assign(est_bot=1)])
humains = ~s2["profil"].str.startswith("bot_")              # vérité du générateur, pour compter

for nom, cols in (("4 mesures", QUATRE), ("5 mesures", CINQ)):
    foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
    foret.fit(apprentissage[cols], apprentissage["est_bot"])
    print(f"{nom} : furtifs neufs attrapés {foret.predict(juges[cols]).sum()} sur {len(juges)}, "
          f"humains de la semaine 2 classés bot {foret.predict(s2[cols])[humains].sum()}")
```

```console
               debut pays  clics_par_min  intervalle_moyen_ms  intervalle_ecart_type_ms  linearite_souris  nb_requetes
2026-11-09T02:10:07Z   FR            9.3                 6066                      5678             0.469           42
2026-11-09T02:51:13Z   FR            9.4                 6164                      5810             0.479           41
2026-11-09T03:53:10Z   FR            9.5                 6049                      5707             0.479           41
2026-11-09T04:12:25Z   FR            9.6                 6083                      5706             0.471           41
2026-11-09T04:24:26Z   FR            9.5                 6116                      5733             0.475           41
2026-11-10T02:14:05Z   FR            9.5                 6024                      5631             0.465           41
2026-11-10T02:14:40Z   FR            9.7                 6101                      5772             0.476           40
2026-11-10T03:07:08Z   FR            9.1                 6033                      5686             0.477           41
2026-11-10T03:50:18Z   FR            9.4                 6071                      5729             0.468           41
2026-11-10T03:56:51Z   FR            9.4                 6125                      5643             0.471           41
4 mesures : furtifs neufs attrapés 21 sur 23, humains de la semaine 2 classés bot 15
5 mesures : furtifs neufs attrapés 22 sur 23, humains de la semaine 2 classés bot 0
```

Les dix sessions racontent la même histoire : toutes françaises, toutes entre 2 h et 5 h du matin, à 9,1 à 9,7 clics par minute, avec 40 à 42 requêtes et une linéarité entre 0,465 et 0,479. Un analyste qui voit ces dix lignes à la suite n'a pas besoin d'un modèle pour trancher. Tu leur donnes l'étiquette bot, comme aux douze suivantes.

La forêt réentraînée avec les quatre mesures de l'épisode précédent attrape 21 des 23 furtifs qu'elle n'a jamais vus, mais elle classe aussi bot 15 humains de la semaine 2. Les quatre mesures ne suffisent pas à séparer les furtifs de tous leurs voisins humains : 15 humains passent du côté bot avec eux. Avec le nombre de requêtes en cinquième colonne, où les furtifs se démarquent un peu, 41 requêtes contre une médiane de 24 dans le groupe des sessions à la souris, elle attrape 22 furtifs sur 23 et ne signale plus aucun humain.

Le gain se mesure honnêtement parce que les 23 juges n'ont servi ni à l'examen ni à l'apprentissage. Si tu avais mesuré sur les 22 sessions étiquetées, tu aurais corrigé ta propre copie, et le score aurait été flatteur sans rien prouver. Garde aussi en tête la limite du jeu synthétique : ici, la colonne `profil` te permet de vérifier que le groupe ne contenait que des furtifs ; dans la vraie vie, cette vérification, c'est l'examen humain de l'échantillon, et rien d'autre. Enfin, les 45 furtifs rejouent tous la même session enregistrée : les juges sont presque des copies des sessions apprises, deux furtifs étant à 0,063 l'un de l'autre. Le 22 sur 23 montre que la forêt reconnaîtra ce bot-là les semaines suivantes, pas un bot qui rejouerait une autre session humaine.

Reste ce que le non supervisé ne répare pas. Les 120 bots lents ne forment aucun groupe dense : leur dixième voisine est à 0,472 en médiane, comme celle des humains, parce qu'ils ont chacun leur vitesse et leurs intervalles. DBSCAN ne les voit pas, et la forêt réentraînée non plus. Une autre famille de détecteurs les repère pourtant en partie : un détecteur de nouveauté, qui apprend la forme de la semaine 1 puis signale les sessions de la semaine 2 qui n'y ressemblent pas, en attrape 91 sur 120 dans [[nsup-anomalie]], au prix de 58 humains signalés. C'est une file de sessions à faire relire, pas encore un détecteur. Ce qui les trahit vraiment est leur rythme d'horloge, une régularité que la semaine 1 n'avait jamais obligé la forêt à apprendre, puisque la vitesse suffisait alors ; [[m4-donnees]] construira la colonne qui la mesure. Le non supervisé ne remplace pas le supervisé : il voit autre chose, et c'est pour cela qu'on garde les deux.

Le module L03 du Labo ML, [[clusters-et-bots-furtifs]], te fait refaire ces gestes sans la réponse : mettre à l'échelle, constater que k-means échoue quel que soit k, régler la densité de DBSCAN jusqu'à isoler les furtifs, puis mesurer la découverte sur des sessions que tu n'as pas étiquetées.

## Le livrable

Le livrable de l'épisode est un banc d'essai qui tient en un script : `m2b_benchmark.py`. Il compare quatre méthodes sur les bots nouveaux de la semaine 2. Pour chacune, il compte les bots lents attrapés sur 120, les furtifs neufs attrapés sur les 23 juges, et les humains signalés à tort sur les 2820 humains de la semaine.

```python
# Livrable M2B : détecter les bots de la semaine 2 qu'on n'avait jamais vus en semaine 1.
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
          "linearite_souris"]
CINQ = QUATRE + ["nb_requetes"]

def foret(app, cols):
    f = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
    return f.fit(app[cols], app["est_bot"]).predict(s2[cols]) == 1

# 1. Non supervisé : le groupe dense de DBSCAN, sans étiquette.
Z = StandardScaler().fit_transform(s2[CINQ])
dense = DBSCAN(eps=0.15, min_samples=10).fit_predict(Z) == 0
# 2. Labellisation : les 22 premières sessions du groupe, vérifiées, deviennent des exemples bot.
idx = s2.index[dense]
etiquetees, juges = idx[:22], idx[22:]
app = pd.concat([s1, s2.loc[etiquetees].assign(est_bot=1)])

methodes = {"forêt semaine 1, 4 mesures": foret(s1, QUATRE),
            "forêt semaine 1, 5 mesures": foret(s1, CINQ),
            "groupe dense DBSCAN": dense,
            "forêt + 22 furtifs, 5 mesures": foret(app, CINQ)}
lent = s2["profil"] == "bot_lent"
humain = ~s2["profil"].str.startswith("bot_")
juge = s2.index.isin(juges)
print(f"{'méthode':32s} {'bots lents':>11s} {'furtifs neufs':>14s} {'humains signalés':>17s}")
for nom, p in methodes.items():
    print(f"{nom:32s} {p[lent].sum():5d} / {lent.sum()} {p[juge].sum():8d} / {juge.sum()}"
          f" {p[humain].sum():8d} / {humain.sum()}")
```

```console
méthode                           bots lents  furtifs neufs  humains signalés
forêt semaine 1, 4 mesures           0 / 120        0 / 23       13 / 2820
forêt semaine 1, 5 mesures           0 / 120        0 / 23        6 / 2820
groupe dense DBSCAN                  0 / 120       23 / 23        0 / 2820
forêt + 22 furtifs, 5 mesures        0 / 120       22 / 23        0 / 2820
```

La forêt de la semaine 1 rate tous les bots nouveaux, avec quatre colonnes comme avec cinq : la cinquième colonne seule réduit les humains signalés de 13 à 6, mais ne fait attraper aucun bot nouveau. Ce qui manquait, c'étaient des exemples. Pour le groupe dense de DBSCAN, le 23 sur 23 est acquis d'avance : les juges ont été tirés de ce groupe, il les contient forcément. Le chiffre qui compte pour lui vient de la vérité du générateur : le groupe contient les 45 furtifs de la semaine, tous, et aucun humain. Les juges servent à mesurer l'autre ligne : la forêt réentraînée avec 22 furtifs étiquetés en attrape 22 sur 23 sans signaler d'humain. [[nsup-benchmark]] corrige ce biais avec un protocole plus strict : découvrir et étiqueter sur les premiers jours de la semaine, puis juger toutes les méthodes sur les jours suivants.

La colonne des bots lents reste à zéro sur les quatre lignes. Ce banc d'essai ne dit donc pas « le non supervisé gagne » ; il dit que chaque méthode a un angle mort, que le non supervisé a révélé celui de la forêt, et qu'il en reste un que les deux partagent. Tu peux garder ce script et y ajouter une ligne à chaque épisode qui comble une partie de cet angle mort.

## Ce que tu sais maintenant demander

Face à ton détecteur de bots, tu sais maintenant poser deux questions qu'un tableau de bord calme ne pose jamais. La première : que fait mon modèle d'une catégorie de bots qu'il n'a jamais vue ? La réponse de cet épisode est nette : il la classe humaine, sans plantage ni alerte, parce qu'il ne reconnaît que ce qu'on lui a montré. La part de sessions qu'il classe bot, 0,9 %, tombe même sous la part de bots de sa semaine d'apprentissage, 4,0 %, alors que la modération en compte 181 sur 3000, soit 6 %.

La seconde : quel signal non supervisé me montrerait qu'un nouveau groupe apparaît dans mon trafic ? Tu en as vu deux. Un groupe dense que DBSCAN fait sortir du bruit, et, plus simple encore, un paquet de sessions dont la dixième voisine est anormalement proche. Tu sais aussi quelle question poser avant de choisir l'outil : l'anomalie que je cherche est-elle un point isolé ou une foule de copies ?

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html#k-means — scikit-learn, guide « Clustering », section « K-means » : des groupes de variance égale qui minimisent l'inertie, somme des distances au carré à son centre ; l'algorithme de Lloyd en trois étapes ; l'initialisation k-means++.
- #link https://scikit-learn.org/stable/modules/clustering.html#dbscan — scikit-learn, guide « Clustering », section « DBSCAN » : les groupes comme zones de forte densité, les points cœurs, le rôle de eps et min_samples, des groupes de forme quelconque contrairement à k-means, et la référence d'Ester, Kriegel, Sander et Xu (KDD-96).
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.KMeans.html — scikit-learn, KMeans : n_clusters vaut 8 par défaut, init vaut k-means++, n_init vaut « auto », soit un seul départ avec k-means++, et l'attribut inertia_ est la somme des distances au carré des sessions à leur centre.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.DBSCAN.html — scikit-learn, DBSCAN : eps vaut 0,5 et min_samples 5 par défaut, min_samples compte la session elle-même, et le bruit reçoit l'étiquette −1.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.neighbors.NearestNeighbors.html — scikit-learn, NearestNeighbors, méthode kneighbors : une session n'est exclue de ses propres voisines que si l'on ne passe pas de données à interroger ; le script les passe, donc chaque session compte parmi ses dix voisines, comme dans min_samples.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, guide « Preprocessing data », section « Standardization » : centrer chaque colonne en retirant sa moyenne et la réduire en la divisant par son écart-type.
- #link https://scikit-learn.org/stable/modules/outlier_detection.html#isolation-forest — scikit-learn, guide « Novelty and Outlier Detection », section « Isolation Forest » : la détection d'anomalies non supervisée, et l'isolement par coupes aléatoires où un chemin court signale une anomalie.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.IsolationForest.html — scikit-learn, IsolationForest : predict renvoie −1 pour une observation jugée anormale, et la référence de Liu, Ting et Zhou (ICDM 2008).
