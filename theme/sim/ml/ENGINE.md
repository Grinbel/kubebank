# MLSim — le moteur du simulateur ML

`theme/sim/ml/engine.js` est le moteur du domaine MLOps : un seul fichier JavaScript, sans
DOM, déterministe. Il calcule tout ce que montrent les scènes du parcours et tout ce qui
juge les exercices du Labo ML. Les scènes (`scene.js`) ne font que dessiner ce qu'il rend.

Il reproduit les calculs de **scikit-learn 1.9.1**, de **NumPy 2.5.5** (générateur
historique `RandomState`) et de **SciPy 1.18.1** sur le jeu Bot Hunter
(`content/mlops/donnees/`). L'oracle `tools/oracle_ml.py` rejoue ses calculs avec ces
bibliothèques dans le conteneur du labo et compare (section « Oracle »). Chaque écart connu
avec scikit-learn est listé, avec sa raison, dans la section « Écarts ».

- Navigateur : `<script src="engine.js">` expose `window.MLSim`, et rien d'autre.
- Node : `const MLSim = require('./engine.js')`.
- Les données s'enregistrent une fois : `MLSim.donnees.enregistrer('semaine1', json)`. Sous
  node, un jeu non enregistré se lit dans `content/mlops/donnees/<nom>.json`.

Les noms d'API sont en français, comme le reste du site ; les hyperparamètres gardent le nom
de scikit-learn (`max_depth`, `min_samples_leaf`, `C`, `n_estimators`, `eps`…) pour que le
lecteur les retrouve tels quels dans le labo.

## Sommaire

1. Données
2. API, une ligne par fonction
3. Scènes
4. Exercices, diagnostics, lint
5. Sources : chaque comportement et sa documentation
6. Écarts avec scikit-learn
7. Oracle et tolérances
8. Performances
9. Ce qui manque

## 1. Données

Un jeu est une table : `{ colonnes: [...], index: {nom: j}, lignes: [[...], ...] }`.
`MLSim.donnees.table` l'accepte sous trois formes : le format des fichiers du dépôt
(`{colonnes, lignes}`), le format en colonnes que les pages embarquent
(`{format: "colonnes", source, n, colonnes: {nom: [valeurs]}}`, réduit aux colonnes que
lisent les scènes de la page : `.cache/sysbank/mlops-format-donnees.md`) et une liste
d'objets.

Dans une page, `scene.js` lit chaque `<script type="application/json" class="ml-data"
data-nom="…">` et passe le dictionnaire `{nom: JSON.parse(texte)}` comme `jeux` à
`scene.calculer(spec, jeux, etat)` (ou l'enregistre une fois avec `donnees.enregistrer`). Un
jeu de `jeux` passe avant un jeu enregistré du même nom ; une colonne absente du jeu réduit
lève une erreur qui la nomme.

| Nom | Contenu |
| --- | --- |
| `semaine1`, `semaine2` | les deux semaines de 3000 sessions |
| `botgen` (alias `semaines`) | la semaine 1 puis la semaine 2 : rangs 0 à 2999, puis 3000 à 5999 |

Deux colonnes sont construites à la demande, comme dans le labo :

- `regularite` = `round(intervalle_ecart_type_ms / intervalle_moyen_ms, 3)`
  (`commun.ajoute_regularite`), arrondi « au pair le plus proche » comme `Series.round` ;
- `jour` = jour du mois de `debut` (`debut.str[8:10]` du scénario 06) : 2 à 8 pour la
  semaine 1, 9 à 15 pour la semaine 2.

Constantes : `MESURES` (les cinq mesures numériques, `NUMERIQUES` du labo), `COMPORTEMENT`
(les quatre premières), `CONSTRUITES` (`regularite`, `jour`).

Un filtre est un dictionnaire : `semaines: [1]`, `jours: [a, b]` (intervalle fermé),
`profils: [...]`, ou toute colonne avec une valeur ou une liste de valeurs. Un booléen
(`est_bot: true`) se compare par sa valeur de vérité, la colonne valant 0 ou 1.

## 2. API, une ligne par fonction

### `MLSim.alea`, `MLSim.util`

| Fonction | Rôle |
| --- | --- |
| `alea.RandomState(graine)` | `numpy.random.RandomState` : `random_sample`, `randint(low, high[, size])`, `permutation`, `shuffle`, `choice(n, size, p)`, `u32` |
| `alea.randR(graine)` | le `rand_r` des arbres de scikit-learn (`_utils.pyx`, xorshift 32 bits) |
| `util.mean`, `util.std` | moyenne, écart-type de population (ddof 0) |
| `util.median`, `util.quantile(a, q)` | quantile linéaire (`numpy.quantile`, `method="linear"`) |
| `util.arrondi(x, n)` | arrondi au pair le plus proche à `n` décimales |
| `util.argsortStable(v)`, `util.range(n)` | tri d'indices stable, `[0 … n-1]` |

### `MLSim.donnees`

| Fonction | Rôle |
| --- | --- |
| `table(json)` | normalise un jeu (trois formats, section 1) |
| `enregistrer(nom, json)` | enregistre un jeu sous un nom |
| `jeu(nom, jeux?)` | rend la table d'un jeu ; `jeux` (dictionnaire) passe avant les jeux enregistrés |
| `colonne(t, nom)` | valeurs d'une colonne, y compris `regularite` et `jour` |
| `filtrer(t, filtre)` | rangs des lignes qui passent le filtre |
| `sousTable(t, rangs)`, `concat([t1, t2])` | extraits et concaténation |
| `echantillon(t, rangs, {taille, graine, stratifie})` | sous-échantillon fixé (stratifié comme `train_test_split`), rangs triés |
| `regularite(t)`, `jour(t)` | raccourcis des colonnes construites |

### `MLSim.prep`

| Fonction | Rôle |
| --- | --- |
| `construire(t, rangs, colonnes, transformations?, encodeurs?)` | matrice `X`, noms et encodeurs appris ; transformations `ratio`, `cyclique`, `one-hot` (`inconnues: "ignorer" \| "erreur"`), `entier` |
| `standard.fit(X)`, `standard.transform(p, X)` | `StandardScaler` |
| `minmax.fit(X)`, `minmax.transform(p, X)` | `MinMaxScaler` |
| `ajuster(etapes, X)` | ajuste une suite d'étapes (`"standard"`, `"minmax"`, `"aucune"`) : `{X, params}` |
| `appliquer(params, X)` | applique des étapes déjà ajustées |

L'ordre des colonnes de `construire` suit `colonnes` ; une colonne transformée qui y figure
reçoit son bloc à sa place (comme un `ColumnTransformer` dont on liste les blocs dans cet
ordre) ; les autres transformations s'ajoutent à la fin. L'ordre compte : il fixe le tirage
des variables candidates d'un arbre. Une catégorie absente de l'entraînement lève, avec
`inconnues: "erreur"`, une erreur `code = "categorie-inconnue"` dont le message reprend celui
de scikit-learn (`Found unknown categories [...]`).

### `MLSim.modeles`, `MLSim.clustering`

| Fonction | Rôle |
| --- | --- |
| `entrainer(spec, X, y, poids?)` | entraîne `spec.type` : `arbre`, `foret`, `logistique`, `knn` |
| `predire(m, X, seuil?)` | classes prédites : bot si `proba > seuil` (strict ; 0,5 par défaut, `decision > 0` pour la logistique) |
| `classer(q, seuil)` | la règle du seuil seule : `q > seuil ? 1 : 0` |
| `arbre(X, y, p)`, `foret(X, y, p)`, `logistique(X, y, p)`, `knn(X, y, p)` | entraîneurs directs |
| `regles(t, rangs, regles, connecteur?)` | applique des règles `{colonne, sens, seuil}` (`>`, `>=`, `<`, `<=`), reliées par `et` (défaut) ou `ou` |
| `apprendSeuil(x, y)` | meilleure règle à une colonne (scénario 01, `apprend_seuil`) |
| `poidsClasses(y, class_weight)` | poids `balanced` ou dictionnaire, comme `compute_class_weight` |
| `sigmoide(z)` | fonction logistique |
| `clustering.kmeans(X, {k, init?, graine?, max_iter?, tol?})` | Lloyd ; rend `labels`, `centres`, `inertie`, `iterations`, `etapes` (centres et groupes de chaque itération) |
| `clustering.kmeansPP(X, k, graine)` | centres de départ k-means++ (graines propres au moteur : section 6) |
| `clustering.dbscan(X, {eps, min_samples})` | `labels`, bruit à -1 |

Un modèle rendu expose `predireProba(X)` (probabilité de la classe 1) et ses attributs :
arbre `profondeur`, `feuilles`, `noeuds`, `importances` ; forêt `arbres`, `importances` ;
logistique `coefficients`, `intercept`, `decision(x)`, `iterations`.

Hyperparamètres reconnus : arbre `max_depth`, `min_samples_leaf`, `min_samples_split`,
`max_features`, `class_weight`, `random_state` ; forêt les mêmes plus `n_estimators` (défaut
100), `max_features` (défaut `"sqrt"`), `class_weight` (`balanced`, `balanced_subsample`,
dictionnaire) ; logistique `C`, `class_weight` ; kNN `k` (ou `n_neighbors`).

### `MLSim.decoupe`, `MLSim.metriques`, `MLSim.evaluation`

| Fonction | Rôle |
| --- | --- |
| `decoupe.trainTest(n, y\|null, {part_test \| taille_entrainement, graine})` | `train_test_split` (stratifié si `y`) : `{entrainement, test}` |
| `decoupe.plisStratifies(y, k, {melange, graine})` | numéro de pli de chaque ligne (`StratifiedKFold`) |
| `decoupe.plisKFold(n, k, {melange, graine})` | idem, `KFold` |
| `decoupe.couples(plis, k)` | couples `{entrainement, validation}` |
| `decoupe.temporel(dates, part_test)` | les plus récentes en test |
| `decoupe.groupes(groupes, part_test, graine)` | aucun groupe des deux côtés |
| `decoupe.approximateMode(classes, n, rs)` | `_approximate_mode` de scikit-learn |
| `metriques.confusion(y, p)` | `{vp, fp, fn, vn}` |
| `metriques.scores(y, p)` | exactitude, précision, rappel, F1, matrice `[[vn, fp], [fn, vp]]`, parts attrapées et bloquées, erreurs |
| `metriques.metrique(nom, y, p)` | une seule métrique |
| `metriques.roc(y, s)`, `aucRoc(y, s)` | courbe ROC et aire |
| `metriques.courbePR(y, s)`, `precisionMoyenne(y, s)` | courbe précision-rappel et `average_precision_score` |
| `metriques.balayageSeuil(y, proba, seuils)` | scores à chaque seuil |
| `metriques.naif(y)` | le modèle « toujours humain » |
| `evaluation.validationCroisee(spec, X, y, couples, opt)` | scores par pli et moyennes (`cross_validate`) ; `opt.preparation`, `opt.fit` (`pli` ou `tout`) |
| `evaluation.courbeValidation(...)`, `courbeApprentissage(...)` | `validation_curve`, `learning_curve` |
| `evaluation.importancePermutation(m, X, y, opt)` | importance par permutation (tirages propres au moteur : section 6) |

### `MLSim.derive`, `MLSim.vue3d`, `MLSim.pipeline`

| Fonction | Rôle |
| --- | --- |
| `derive.psi(ref, act, n=10)` | PSI à la convention du scénario 06 (section 5) |
| `derive.psiDetail(ref, act, n)` | bornes, parts par tranche et contributions |
| `derive.psiParts(r, a)` | PSI à partir de parts déjà calculées |
| `derive.ks(a, b)` | `ks_2samp` bilatéral : `{statistique, p, methode}` |
| `vue3d.projeter(points, vue)` | rotation et perspective pour la vue 3D |
| `pipeline.executer(config, jeux?)` | tout un protocole : données, colonnes, préparation, modèle, test, validation croisée, autres jeux |
| `pipeline.selection(t, donnees)`, `pipeline.decouper(t, rangs, test)` | ses deux premières étapes |

`config` de `pipeline.executer` : `donnees {jeu, semaines, jours, filtre, echantillon}`,
`colonnes`, `transformations`, `preparation`, `fit_preparation` (`pli`, `entrainement`,
`tout`), `modele` (y compris `{type: "regles", regles, connecteur}`), `seuil`, `test`
(`{part, graine, stratifie}`, `{semaine}` ou `{jours}`), `validation {k, stratifie,
decoupage, melange, graine}`, `metriques`, `evaluer_sur [{nom, ...sélection}]`. La validation
croisée porte sur la partie d'entraînement quand un test est demandé.

### `MLSim.scene`, `MLSim.exercise`, `MLSim.lint`, `MLSim.diag`, `MLSim.calc`

| Fonction | Rôle |
| --- | --- |
| `scene.calculer(spec, jeux?, etat?)` | ce qu'une scène doit dessiner (section 3) ; garde les 24 derniers résultats |
| `scene.etatInitial(spec)` | l'état de départ des commandes de la scène |
| `scene.histogramme`, `nuage2d`, `frontiere2d`, `clusters2d`, `matriceSeuil`, `courbe`, `derive`, `vue3d`, `barres`, `chronique` | une fonction par type |
| `scene.types`, `scene.alias` | types du contrat, anciens noms acceptés |
| `exercise.evaluate(ex, reponse, {moduleId, core, jeux})` | verdict d'un exercice (section 4) |
| `exercise.verifierModule(module)` | fautes d'auteur, pour `tools/check_labo.mjs` |
| `exercise.configuration(ex, reponse)` | configuration fusionnée et chemins interdits |
| `exercise.fusion(base, patch)` | fusion profonde ; un patch à clés numériques modifie une liste par index |
| `exercise.types`, `objectifs`, `questions`, `compatibilite` | listes de référence |
| `exercise.internes.probasSeuil(ex, cfg, nomJeu, jeux?)` | mode probabilité d'un exercice `seuil` : le modèle appris sur le jeu `jeu_entrainement` (défaut « entrainement ») avec `cfg.colonnes` (défaut les cinq mesures) et `cfg.modele` (défaut forêt, 100 arbres, `min_samples_leaf` 3, `random_state` 0) ; rend `{rangs, probas, etiquettes}` du jeu nommé ; mémorisé (le seuil n'y entre pas). C'est le calcul du verdict |
| `exercise.internes.jeuxSeuil`, `configExecution`, `donneesClustering`, `analyseFuites`, `colonnesRetenues`, `seuilsDe` | briques internes, exposées pour l'oracle et l'interface |
| `lint(config, {exercice, jeux})` | incohérences repérées sans calcul |
| `diag.make(type, ou, constat, opt)`, `diag.liste()`, `diag.code(type)` | catalogue des diagnostics |
| `calc.attendu(champ)`, `calc.verifier(champ, valeur, ctx)`, `calc.lireNombre(s)` | calculs à la main des exercices `calcul` |

## 3. Scènes

Le contrat des scènes est celui de `CONTRIBUTING.md` et de `SCENE_TYPES` dans `build.py`.
`scene.calculer(spec, jeux, etat)` rend un objet propre au type ; `etat` porte ce que le
lecteur a bougé : `semaine`, `couleur`, `normalisation`, `filtre` (rang dans `filtres`),
`curseurs {param: valeur}`, `revele`, `surligne`, `extreme`, `etape`, `azimut`,
`elevation`. Un même `(spec, etat)` donne toujours le même résultat.

| Type | Ce que rend le moteur |
| --- | --- |
| `histogramme` | bords, comptes par groupe, seuil et côté, bilan de la règle (vp, fp, fn, vn, parts) |
| `nuage-2d` | points (x, y, groupe), groupes, axes (échelle log si demandée) |
| `frontiere-2d` | le nuage, plus un panneau par modèle : grille de probabilités, paramètres lisibles (coefficients, seuils de l'arbre), scores d'apprentissage et de test |
| `clusters-2d` | groupes, centres, inertie, itérations, étapes (`pas_a_pas`), composition par profil |
| `matrice-seuil` | matrice au seuil, scores, modèle naïf, courbe précision-rappel et point courant |
| `courbe` | `mesure` : `validation`, `apprentissage`, `pr`, `roc`, `chronique` (jour par jour : sessions, bots, PSI, part classée bot, rappel) |
| `derive` | histogrammes de la référence et du courant, PSI, KS, médianes |
| `vue-3d` | points normalisés, groupes, projection selon azimut et élévation |
| `barres` | importances par modèle (`coefficients`, `impurete`, `permutation`) |

### Conventions des scènes

Les légendes des épisodes citent des chiffres relevés dans le labo avec ces conventions ;
le moteur les respecte, et l'oracle les vérifie (section 7).

1. **Seuil de décision : bot si la probabilité dépasse strictement le seuil.** C'est la
   règle de `predict` de scikit-learn (argmax des probabilités : à 0,5 pile, un arbre répond
   la classe 0). Elle vaut partout : `matrice-seuil`, point courant des courbes `pr` et
   `roc`, grille de `frontiere-2d` avec un curseur `seuil`, `predire`, `balayageSeuil`,
   exercices `seuil_probabilite`. L'arbre de profondeur 4 de la scène `m3-matrice` en
   semaine 1 a une session du test dans une feuille à 0,5 pile : elle compte comme humaine.
   Pour l'histogramme, `cote: droite` bloque si `x > seuil`, `cote: gauche` si `x <= seuil`
   (les règles du scénario 01).
2. **Lignes d'apprentissage et de jugement d'un modèle** (`matrice-seuil`, `frontiere-2d`,
   `courbe` `pr` et `roc`, `barres`). Si la semaine affichée (`semaine`, ou l'état du bouton)
   diffère de `entraine_sur`, le modèle apprend sur **toute** la semaine `entraine_sur`
   (après `filtre`) et il est jugé sur les lignes de la semaine affichée. Si elles sont
   égales, ou si la scène n'affiche pas de semaine, le moteur découpe la semaine
   d'entraînement en 70/30 stratifié, graine 42 (`train_test_split(test_size=0.3,
   stratify=y, random_state=42)`), apprend sur les 70 % et juge sur les 30 %. Les colonnes
   d'entrée sont `modele.colonnes`, ou `[x, y]`.
3. **Courbes précision-rappel et ROC.** Elles portent sur les lignes de jugement du point 2.
   Leurs points sont ceux de `precision_recall_curve` et `roc_curve` (avec
   `drop_intermediate`), et l'aire et la précision moyenne celles de `roc_auc_score` et
   `average_precision_score`. scikit-learn étiquette chaque point par un seuil `t` au sens
   « proba ≥ t » ; dans la convention stricte du point 1, ce même point s'obtient avec
   n'importe quel seuil compris entre la probabilité distincte immédiatement inférieure et
   `t` (exclu). Le point courant d'un curseur `seuil` se calcule en strict.
4. **Courbes de validation et d'apprentissage.** Validation croisée
   `StratifiedKFold(5, shuffle=True, random_state=0)`, score F1, sur les lignes de
   `donnees` (après `filtre`, et restreintes à la semaine `entraine_sur` si elle est donnée).
   `validation` reprend `validation_curve` (moyenne des cinq plis, apprentissage et
   validation) ; `apprentissage` reprend `learning_curve(shuffle=False)` : `tailles` sont des
   parts du jeu d'apprentissage du premier pli, tronquées à l'entier, bornées à [1, n], sans
   doublon, et chaque pli apprend sur ses n premières sessions dans l'ordre d'origine.
   Défaut : `tailles` = `[0,1, 0,325, 0,55, 0,775, 1]` (celui de scikit-learn). Un curseur
   `position` désigne une valeur de `balayage` ou une part de `tailles`.
5. **`revele`.** Avec un `texte` (une réponse chiffrée relevée dans le labo), le moteur ne
   rend pas les chiffres qui donnent la réponse tant que `etat.revele` est faux : ces clés
   valent `null` et le résultat porte `voile: [clés]`, que `scene.js` couvre. Clés voilées :
   `matrice-seuil` → matrice, scores, modèle naïf, courbe PR, précision moyenne, point
   courant ; `histogramme` → bilan ; `frontiere-2d` → scores des panneaux ; `clusters-2d` →
   composition ; `courbe` → points, courbe, aire, et pour une chronique, dans chaque jour, les seules clés
   tirées des étiquettes : `bots` et `rappel` (`psi`, `part_bot`, `sessions` et `alertes`
   restent lisibles avant le clic) ; `derive` → PSI, KS, tranches,
   médianes ; `barres` → barres. Avec seulement `couleur` ou `surligne`, rien n'est voilé :
   la couleur et l'entourage suivent déjà `etat.revele`.
6. **Chronique.** Les jours suivis sont ceux des semaines autres que `reference`
   (semaine 1 par défaut) ; le PSI de chaque jour se calcule contre toute la semaine de
   référence, à la convention du scénario 06 ; le modèle apprend sur toute la semaine
   `entraine_sur`. Ces deux semaines se prennent dans les jeux de la page quand ils y sont :
   **une chronique doit donc citer `donnees: [semaine1, semaine2]`** pour fonctionner dans le
   navigateur (avec `donnees: semaine2` seul, la page n'embarque pas la semaine 1).
7. **Colonnes construites.** `regularite` et `jour` se calculent au chargement, à partir des
   colonnes embarquées (`intervalle_ecart_type_ms` et `intervalle_moyen_ms`, ou `debut`) :
   une scène qui les lit doit citer ces colonnes sources dans `modele.colonnes` ou un
   filtre ; sinon le moteur lève une erreur qui le dit. La formule et l'arrondi sont ceux
   de `commun.ajoute_regularite`, que l'oracle importe tel quel.
8. **Normalisation.** Le scaler s'ajuste sur les lignes d'apprentissage du modèle (point 2)
   et s'applique aux lignes jugées ; dans une validation croisée, il s'ajuste dans chaque pli.

## 4. Exercices, diagnostics, lint

### Contrat

`exercise.evaluate(ex, reponse, {moduleId, core, jeux})` reçoit l'exercice publié (sans
solution, avec `empreintes`) et la réponse : `null` pour l'état de départ, sinon
`{modifications: {...}}` (types à configuration), un dictionnaire de champs (`calcul`) ou une
liste d'identifiants (`ordre`). Il rend :

```js
{ ok, objectifs: [{ id, type, ok, constat, diagnostic }], lint: [{ code, gravite, constat, ou }],
  diagnostic, mesures /* chiffres affichables, jamais ceux d'un test caché non rendu */ }
```

`diagnostic` est `{ code, type, ou, constat, indices: [trois phrases] }`. Le moteur ne rend
jamais la valeur attendue : les indices sont généraux, gradués (l'endroit, la notion, une
question), et ne contiennent aucun nombre de deux chiffres. Un exercice peut remplacer les
indices d'un code par les siens (`indices: {ML_SEUIL_SENS: [...]}`).

**Règle du cran au-dessus.** Quand la réponse est elle-même un emplacement (choisir une
colonne, une étape, une ligne de versions), `ou` s'arrête un cran au-dessus : le groupe de
colonnes (`{genre: "colonne", groupe: "ajoutees"}`), pas la colonne ; le bloc
`{champ: "versions"}`, pas la ligne du paquet ; les positions fausses d'un ordre, pas
l'élément attendu.

Avant tout calcul : un chemin modifié hors de `modifiable` (jokers `*` admis) donne
`ML_MODIF_INTERDITE` ; une erreur de lint bloque l'évaluation.

### Types d'exercice et objectifs

| Type | Configuration | Objectifs |
| --- | --- | --- |
| `seuil` | `regles`, `connecteur`, ou `seuil_probabilite` ; `reglage_sur` ; jeux nommés `ex.jeux` (`semaines`, `jours`, `moitie {numero, graine}`) | `attrape-min`, `bloque-max`, `erreurs-max`, `precision-min`, `rappel-min`, `f1-min`, `choisi-sur` |
| `selection-features` | `colonnes`, `transformations`, `preparation`, `modele` | `score-min`, `sans-fuite`, `colonnes-max`, `tient-sur` |
| `reglage` | `modele` et ses hyperparamètres, `preparation`, `scoring`, `rendu`, `consultations_test` | `vc-min`, `ecart-max`, `test-min`, `explicable`, `frontiere-forme` |
| `protocole` | `protocole {decoupage, k, graine, fit_preparation, reglage_sur, evaluation_sur, consultations_test, reequilibrage}` | `sans-contamination`, `fidele-au-deploiement`, `estimation-honnete`, `plis-avec-bots` |
| `clustering` | `clustering {algo, k, eps, min_samples, mise_echelle, colonnes}`, `etiquetage {cluster, examinees}`, `mesure_sur` | `isole-profil`, `bruit-max`, `verifie-avant-etiquette`, `detecte-nouveaux`, `etiquette-pure {part_max}` |
| `surveillance` | `regles_alerte [{signal, statistique, seuil, fenetre}]`, `reentrainement {fenetre}`, `promotion`, `conserve_precedent` | `alerte-en`, `silence-en`, `rappel-retrouve`, `compare-avant-promotion`, `retour-possible` |
| `deploiement` | `entrainement` et `service` (versions, `image`, `schema`, `graine`), `artefact` (`pipeline` ou `modele`), `encodeur`, `artefact_precedent` | `charge-sans-avertissement`, `memes-predictions`, `refuse-mal-forme`, `reconstructible`, `retour-possible` |
| `calcul` | un champ par question | chaque champ juste |
| `ordre` | liste d'identifiants | ordre juste (empreinte par position, `groupes_libres` pour des éléments interchangeables) |

Questions d'un champ `calcul` : `metrique` (accuracy, precision, rappel, f1 et leurs versions
`-naif`), `case-matrice`, `sigmoide`, `somme-ponderee`, `distance` (brute ou standardisée),
`standardiser`, `minmax`, `psi`, `ks`, `prediction` (une valeur rendue par
`pipeline.executer`, ou une fourchette de `choix`), `libre` (comparé à l'empreinte de la
solution). Tolérances : 0,005 (métriques, sigmoïde, PSI), 0,01 (sommes, distances,
normalisations), exact pour une case de la matrice et pour KS. La saisie accepte la virgule,
les pourcentages et « indéfinie ». Une valeur fausse est reconnue quand elle correspond à une
faute connue : précision et rappel échangés, moyenne simple au lieu du F1, case transposée,
terme oublié (le diagnostic désigne alors sa colonne), distance sans normalisation.
Sinon, le diagnostic prend `type_erreur` (défaut `calcul-metrique`) ; son `ou.genre` est
celui du type au catalogue (`colonne` pour `colonne-fragile`), `ou.id` garde le champ, et un
`ou` facultatif dans le champ ajoute les clés propres au genre (p. ex. `{groupe: retenues}`).

Exercice `seuil`, diagnostics dans l'ordre :

1. **Sens** (`seuil-sens`, `ou {curseur, champ: sens}`) : la règle, seule, attrape une plus
   petite part de bots que d'humains, **et** le meilleur seuil dans son sens sépare moins bien
   que le meilleur seuil dans le sens opposé (séparation = part de bots attrapés − part
   d'humains bloqués, sur tous les seuils). `linearite_souris > 0.95` (14 % des bots, 14,6 %
   des humains) n'est donc pas un sens faux : vers le haut, la colonne sépare bien ; c'est
   un seuil trop haut.
2. **Connecteur** (`connecteur-inadapte`, `ou {genre: seuil, champ: connecteur}`) : deux
   règles, connecteur modifiable, aucune position des deux curseurs (grille de 61 quantiles
   de chaque colonne, sens gardés) ne tient tous les objectifs avec le connecteur choisi,
   et l'autre connecteur le permet. Recherche mémorisée par exercice, colonnes, sens et
   connecteur.
3. **Colonne fragile**, puis **compromis** (`seuil-compromis`, `ou {curseur, cote}`). Un
   objectif d'erreurs prend la nature de l'erreur dominante (bots ratés → « attrape »,
   humains bloqués → « bloque ») avant le choix de la règle. Règle à bouger :

| Connecteur | Trop peu de bots attrapés (desserrer) | Trop d'humains bloqués (resserrer) |
| --- | --- | --- |
| `et` (bloquée si toutes les règles la bloquent) | la règle qui attrape la plus petite part des bots : c'est le goulot, aucune session ne passe plus qu'elle | la règle qui bloque la plus grande part des humains : c'est celle qui filtre le moins ; une règle laissée inutile (elle bloque tout le monde) est désignée |
| `ou` (bloquée si une règle la bloque) | la règle qui attrape la plus petite part des bots : c'est celle qui n'apporte presque rien à l'union | la règle qui bloque la plus grande part des humains : elle bloque au moins ceux-là à elle seule |

Le côté (`cote`) suit le sens de la règle désignée : desserrer une règle `>` veut dire
baisser son seuil (`trop-haut`), la resserrer veut dire le monter (`trop-bas`).

Avant ces trois diagnostics, un objectif `choisi-sur` manqué rend `seuil-choisi-sur-test`,
`ou {etape: reglage, jeu}` où `jeu` est le jeu **effectivement regardé** (`reglage_sur`,
p. ex. `entrainement` ou `jugement`), pas celui attendu. Le constat de l'objectif et du
diagnostic affiche le libellé du jeu (`ex.jeux[nom].libelle`, sinon son identifiant) :
« seuil réglé en regardant « moitié de réglage (jours 6 à 8) » ».

Exercice `reglage`, diagnostics de capacité, dans l'ordre :

- **Réglage désigné.** Un diagnostic d'hyperparamètre (`surapprentissage`,
  `sousapprentissage`) ne désigne qu'un réglage de capacité que l'exercice laisse modifier
  (`modele.<nom>` couvert par `modifiable`) : `max_depth` puis `min_samples_leaf` (arbre,
  forêt), `C` (logistique), `k` (knn). Arbre ou forêt sur-appris avec `max_depth` fixé, ou
  sous-appris sans `max_depth` : `min_samples_leaf` s'il est modifiable. Si l'exercice a une
  palette (`palette.hyper.<nom>`), elle doit offrir une valeur dans le sens voulu : plus
  contrainte pour un sur-apprentissage (`max_depth`, `C` plus petits ; `min_samples_leaf`,
  `k` plus grands), moins contrainte pour un sous-apprentissage ; jamais « trop-libre » vers
  une valeur que la palette ne permet pas. Aucun réglage qui convient : pas de diagnostic de
  capacité, on passe aux suivants.
- **Sous-apprentissage constaté** : un `vc-min` manqué alors que le score d'apprentissage
  reste lui aussi sous l'objectif (plus `seuils_diagnostic.sous_marge`, 0,02). Il prime sur
  le sur-apprentissage : un arbre à `min_samples_leaf: 10` (F1 d'apprentissage 0,899,
  validation 0,844, écart 0,055 > 0,05, objectif 0,91) est sous-appris.
- **Sur-apprentissage** : écart apprentissage − validation au-delà d'`ecart-max`, sans
  sous-apprentissage constaté.
- **`sens-de-c`** (logistique) : seulement si C a bougé dans le mauvais sens par rapport au
  problème **du départ** : C monté depuis un sur-apprentissage, ou baissé depuis un
  sous-apprentissage (le départ est réévalué). Baisser C trop loin depuis un
  sur-apprentissage donne donc `sousapprentissage`, pas `sens-de-c`. Ordre effectif :
  `sens-de-c`, `surapprentissage`, seuil, `sousapprentissage`.
- **Seuil de décision.** Si le seuil est modifiable (`seuil` dans `modifiable`), qu'un
  objectif `vc-min` est manqué et que **tous** les `vc-min` portent sur une métrique qui
  dépend du seuil (F1, précision, rappel, exactitude), le moteur cherche un seuil sur les
  **probabilités hors pli de la validation croisée de l'exercice** : mêmes plis, même
  graine, préparation ajustée par pli, donc les probabilités qui jugent l'objectif. Un
  candidat (milieu de deux probabilités consécutives) tient un objectif quand la moyenne de
  la métrique sur les plis atteint la valeur, comme `vc-min`. S'il existe un seuil qui tient
  **tous** les `vc-min`, c'est `seuil-compromis`, `ou {curseur: seuil, cote}`, avec le côté
  du seuil trouvé le plus proche du seuil actuel : `trop-haut` s'il est plus bas,
  `trop-bas` sinon. S'il n'en existe aucun (p. ex. forêt pondérée `class_weight:
  balanced` de L05, qui ne tient rappel 0,93 et précision 0,90 à aucun seuil), ce n'est pas
  le seuil : diagnostic de capacité ou `objectif-non-atteint`. Exemple L05 (forêt de 50
  arbres) : les seuils de 0,21 à 0,36 réussissent ; 0,38 à 0,5 donnent `trop-haut`, 0,1 à
  0,2 `trop-bas`.
- Sinon `objectif-non-atteint`, `ou.nom` = la métrique de l'objectif qui échoue.

Un test caché consulté plus d'une fois (`consultations_test > 1`) fait échouer `test-min`
(ou un objectif ajouté) avec `test-reutilise`. Une catégorie absente de l'entraînement dans
une session jugée rend `categorie-inconnue` (`ou {genre: pipeline, rang, colonne}`) au lieu
d'une exception ; `inconnues: ignorer` sur la transformation one-hot applique
`handle_unknown="ignore"` de scikit-learn.

Mesures affichables : `protocole` rend `mesures.bots_par_pli` et `sessions_par_pli` sur les
plis du découpage choisi : stratifiés ou au hasard (mélangés, `graine`), et pour `temporel`
k blocs contigus dans l'ordre de `debut` (KFold sans mélange sur les sessions triées), comme
le calcul du score, qui apprend sur les 70 % les plus anciennes et juge sur les plus
récentes. `surveillance` rend `mesures.jours`, un objet par jour de production avec
`signaux` (la statistique de chaque règle d'alerte), `sonnent` (un booléen par règle :
statistique > seuil) et `alerte` (au moins une règle sonne).

Exercice `clustering`, réglages des groupes (objectifs `isole-profil` et `bruit-max`). Un
diagnostic ne désigne qu'un réglage modifiable, et seulement si une valeur de ce réglage tient
ces objectifs, les autres restant tels quels (valeurs essayées : `palette.hyper`, sinon une
grille fixe, `eps` de 0,02 à 1,5 et `min_samples` de 2 à 45) :

1. k-means, `k` modifiable : un `k` de 2 à `k_max` qui isole le profil → `k-inadapte` ;
   sinon, `algo` modifiable → `algo-inadapte`.
2. DBSCAN : un `eps` qui réussit au `min_samples` actuel → `eps-densite`, `nom: eps` ;
   sinon, `min_samples` modifiable et une valeur de `min_samples` qui réussit (avec un `eps`
   de la grille si `eps` est modifiable, l'`eps` actuel sinon) → `eps-densite`,
   `nom: min_samples`, `sens: trop-contraint` si l'actuel est plus grand que toutes les
   valeurs qui réussissent, et ses propres indices. À `min_samples: 46`, `eps: 0,25` isole
   encore les furtifs : c'est bien `eps` qui est désigné ; à `min_samples: 200`, aucun `eps`.
3. Le levier remonte : `mise_echelle` modifiable et une autre mise à l'échelle qui réussit →
   `sans-mise-echelle` (depuis `aucune`), `scaler-fragile` (depuis `minmax`) ou `echelle`,
   `ou {genre: pipeline, phase: preparation}` ; puis `algo` modifiable et DBSCAN qui
   réussit depuis k-means → `algo-inadapte`. Sinon `objectif-non-atteint`.

`etiquetage.examinees` est plafonné à la taille du ou des groupes étiquetés, et examiner tout
un groupe plus petit que `n` tient `verifie-avant-etiquette`.

Exercice `clustering` : `etiquette-pure {part_max}` mesure la part d'humains (sessions ni
`est_bot`, ni de profil `bot_*`) dans chaque groupe étiqueté bot (`etiquetage.cluster`, un
numéro ou une liste) ; le groupe le moins pur décide, et un échec rend `cluster-impur`,
`ou {genre: cluster, id}` sur ce groupe. Sans groupe étiqueté, l'objectif échoue.

Exercice `surveillance`, règles d'alerte. Un diagnostic ne désigne qu'une règle existante et
un champ modifiable (`regles_alerte.<rang>.<champ>`) ; seul l'ajout d'une règle désigne le
rang suivant, et seulement si la liste est modifiable.

- `silence-en` manqué : une règle qui sonne un jour de la semaine 1 (rien n'a changé) sonne
  sur du bruit → `seuil-alerte`, `champ: seuil`, `trop-bas` ; une règle qui sonne seulement
  sur des jours de semaine 2 où le modèle va bien réagit à une dérive inoffensive →
  `alerte-faux-positif`, `champ: colonne`.
- `alerte-en` manqué, dans l'ordre : un seuil (milieu de deux valeurs du signal sur les jours
  témoins et cibles) qui tient alerte et silence → `seuil-alerte` `trop-haut` ; il faut que
  le signal soit mesuré chaque jour témoin (le rappel retardé, sans étiquettes ces jours-là,
  n'a pas de seuil réglable). Sinon une fenêtre (1, 2, 3, 5 ou 7 jours) qui tient →
  `alerte-muette`, `champ: fenetre`, avec ses propres indices : part classée bot sur 3 jours
  au 9 novembre 0,216, sur un jour 0,878, jours témoins au plus 0,293. Sinon une règle à
  ajouter (`alerte-muette`, rang suivant, `champ: colonne`), sinon le signal d'une règle
  existante (`champ: colonne`).

Une promotion comparée sur l'entraînement rend `promotion-sans-comparaison` avec le constat
« La comparaison porte sur des données que le nouveau modèle a apprises. »

Exercice `deploiement` : le journal de la table relevée (dont « sessions classées bot : 129
(référence : 129) ») vient de la forêt du labo ; la ligne des sessions classées bot n'est
recopiée que si le modèle de l'exercice est cet artefact (forêt ou modèle par défaut, graine
fixée, sans préparation).

Exercice `surveillance`, promotion : `compare-avant-promotion` exige une comparaison sur des
jours neufs (`promotion {comparaison: true, sur: neuves}`) pour toute promotion. Avec
`regle` (`{type: stricte}` ou `{type: budget, part_max}`) et `jours` (défaut 12 à 15), la
décision est aussi jugée contre la règle : le modèle en place (appris sur la semaine 1) et le
candidat (`reentrainement.fenetre`) sont jugés sur ces jours ; la règle stricte promeut si le
F1 du candidat est meilleur **et** qu'il ne bloque pas plus de sessions humaines, la règle
budget si le F1 est meilleur et la part d'humains bloqués ≤ `part_max`. Une décision
(`promouvoir` ou `garder`) qui ne suit pas la règle rend `promotion-contre-regle`,
`ou {etape: evaluation-finale, champ: decision}`, avec les chiffres des deux modèles ;
`promotion.derogation: true` (dérogation signée) autorise la promotion contre la règle. Avec
une règle, toute décision, `garder` compris, exige la comparaison faite par le script
(`comparaison: true`, `sur: neuves`) ; sinon `promotion-sans-comparaison` : le moteur ne
compare pas à la place de l'apprenant. Sur
les 12 à 15 novembre avec la semaine 1 et les 9 à 11 : candidat F1 0,950 et 3 humains
bloqués, modèle en place 0,814 et 2 (chiffres de L09) ; la règle stricte dit « garder », le
budget de 1 % « promouvoir ». Sans candidat, l'objectif échoue sur `fenetre-reentrainement`.

Exercice `deploiement` : sans schéma, le constat recopie le relevé du labo (service
`predire(s: dict)`, requête sans `nb_requetes`, relevé par vlab-89) : « Sans schéma, la
requête incomplète fait planter le service (500 Internal Server Error, KeyError:
'nb_requetes' dans le journal) au lieu d'être refusée. » Le champ nommé est celui de
`requete` (« sans le champ … ») de l'objectif `refuse-mal-forme`.

Exercice `protocole` : régler sur l'entraînement (`reglage_sur: entrainement`) donne
`evalue-sur-entrainement` (`ou {etape: reglage, jeu: entrainement}`) ; annoncer le score
final sur la validation qui a servi au réglage (`evaluation_sur: validation` avec
`reglage_sur: validation`) donne `test-reutilise` (`ou {etape: evaluation-finale, jeu:
validation}`). Les deux comptent comme contamination ; sans objectif `sans-contamination`,
un objectif en échec est ajouté.

Les seuils de détection (fuite à F1 ≥ 0,98, rapport d'échelle > 50, MinMax écrasé…) sont
réglables par exercice (`seuils_diagnostic`). Le déploiement s'appuie sur la table
`exercise.compatibilite`, recopiée des scénarios 07 et 08 du labo ; une combinaison de
versions non relevée est refusée par `verifierModule`.

Constats : un nombre décimal s'écrit avec une virgule (« F1 de 0,950 », « 12,5 % ») ; seuls
les numéros de version (1.9.1) gardent leurs points. `tests/mlsim/retours-labo.test.js` le
vérifie.

### Catalogue des diagnostics

Chaque code a un genre de `ou` et trois indices (`MLSim.diag.liste()`). Les 44 types du
programme du Labo ML (§2), `connecteur-inadapte` (ajouté au programme : le connecteur ET/OU
d'un exercice `seuil`), `promotion-contre-regle` (ajouté : décision de promotion qui ne suit
pas la règle écrite) et 6 codes de structure, soit 52 :

| Code | `ou.genre` | Code | `ou.genre` |
| --- | --- | --- | --- |
| `ML_SEUIL_SENS` | seuil | `ML_FUITE_PRETRAITEMENT` | protocole |
| `ML_SEUIL_COMPROMIS` | seuil (`cote`) | `ML_ECHELLE` | pipeline |
| `ML_COLONNE_FRAGILE` | colonne (groupe) | `ML_SCALER_FRAGILE` | pipeline |
| `ML_SEUIL_CHOISI_SUR_TEST` | protocole | `ML_ENCODAGE_ORDINAL` | colonne (groupe) |
| `ML_EVALUE_SUR_ENTRAINEMENT` | protocole | `ML_CATEGORIE_INCONNUE` | pipeline |
| `ML_TEST_REUTILISE` | protocole | `ML_SANS_MISE_ECHELLE` | pipeline |
| `ML_SANS_STRATIFICATION` | protocole | `ML_EPS_DENSITE` | hyperparametre (`sens`) |
| `ML_DECOUPAGE_HASARD_TEMPS` | protocole | `ML_K_INADAPTE` | hyperparametre (`sens`) |
| `ML_GROUPE_DES_DEUX_COTES` | protocole | `ML_ALGO_INADAPTE` | hyperparametre |
| `ML_TEST_REEQUILIBRE` | protocole | `ML_CLUSTER_IMPUR` | cluster |
| `ML_ACCURACY_DESEQUILIBRE` | metrique | `ML_MESURE_SUR_ETIQUETES` | protocole |
| `ML_CONFUSION_INVERSEE` | cellule | `ML_VERSIONS_DIFFERENTES` | artefact (bloc `versions`) |
| `ML_PRECISION_RAPPEL_ECHANGE` | champ | `ML_BASE_NON_EPINGLEE` | artefact |
| `ML_MOYENNE_SIMPLE` | champ | `ML_GRAINE_ABSENTE` | artefact |
| `ML_METRIQUE_INADAPTEE` | metrique | `ML_PIPELINE_INCOMPLET` | artefact |
| `ML_CALCUL_METRIQUE` | champ ou colonne | `ML_SCHEMA_ABSENT` | artefact |
| `ML_SURAPPRENTISSAGE` | hyperparametre (`sens`) | `ML_ALERTE_FAUX_POSITIF` | regle-alerte |
| `ML_SOUSAPPRENTISSAGE` | hyperparametre (`sens`) | `ML_ALERTE_MUETTE` | regle-alerte |
| `ML_SENS_DE_C` | hyperparametre | `ML_SEUIL_ALERTE` | regle-alerte (`sens`) |
| `ML_FORME_DE_FRONTIERE` | hyperparametre | `ML_FENETRE_REENTRAINEMENT` | protocole |
| `ML_FUITE_CIBLE` | colonne (groupe) | `ML_PROMOTION_SANS_COMPARAISON` | protocole |
| `ML_FUITE_IDENTIFIANT` | colonne (groupe) | `ML_SANS_RETOUR_ARRIERE` | artefact |
| `ML_CHAMP_VIDE` | champ | `ML_ORDRE_FAUX` | position (`rangs`) |
| `ML_MODIF_INTERDITE` | champ | `ML_OBJECTIF_NON_ATTEINT` | selon l'objectif |
| `ML_TROP_DE_COLONNES` | colonne (groupe) | `ML_NON_EXPLICABLE` | hyperparametre |
| `ML_CONNECTEUR_INADAPTE` | seuil (`champ: connecteur`) | `ML_PROMOTION_CONTRE_REGLE` | protocole (`champ: decision`) |

Genres de `ou` et clés qui précisent l'endroit : `seuil` (`curseur`, `cote`, `champ: sens` ou
`champ: connecteur`), `colonne` (`groupe`, `nom`), `protocole` (`etape`, `jeu`),
`hyperparametre` (`modele`, `nom`, `sens`), `champ` (`id`), `position` (`rangs`), `artefact`
(`champ`), `regle-alerte` (`rang`, `champ`, `sens`), `cluster` (`id`), `cellule`, `metrique`
(`nom`), `pipeline` (`rang`, `phase`, `colonne`).

Une colonne est un identifiant quand toutes ses valeurs sont des entiers distincts (seule
`session_id` dans le jeu), ou quand l'exercice la déclare dans `indisponibles` (fuite de
cible). Les deux semaines ont les mêmes pays : une catégorie inconnue vient de la requête de
l'exercice (`requetes: [{rang, pays: "ZZ"}]`).

### Lint

`MLSim.lint(config)` rend `{code, gravite, constat, ou}`. Erreurs : `ML_LINT_FORME`,
`ML_LINT_VERITE` (`profil` ou `est_bot` pris comme variable), `ML_LINT_COLONNE`,
`ML_LINT_TRANSFORMATION`, `ML_LINT_PREPARATION`, `ML_LINT_MODELE`, `ML_LINT_HYPER`,
`ML_LINT_REGLE`, `ML_LINT_SEUIL`, `ML_LINT_ALERTE`. Avertissement : `ML_LINT_TAILLE` (plus de
500 arbres).

## 5. Sources : chaque comportement et sa documentation

Documentation de scikit-learn 1.9 (`https://scikit-learn.org/1.9/`), de NumPy 2.5
(`https://numpy.org/doc/2.5/`) et de SciPy 1.18.1
(`https://docs.scipy.org/doc/scipy-1.18.1/`). Là où la documentation ne fixe pas un détail
(ordre des tirages, départage des égalités), le moteur suit le code source de la version
installée dans l'image du labo, et l'oracle le confirme.

| Comportement | Source |
| --- | --- |
| Générateur `RandomState` (MT19937, `randint` par rejet masqué, `shuffle` de Fisher-Yates à rebours, `random_sample` sur 53 bits, `choice` avec `p`) | NumPy, *Legacy random generation* : `reference/random/legacy.html` |
| `train_test_split` stratifié (`StratifiedShuffleSplit`, `_approximate_mode`) | `modules/generated/sklearn.model_selection.train_test_split.html`, `…StratifiedShuffleSplit.html` |
| `StratifiedKFold(shuffle=True)`, `KFold` | `…model_selection.StratifiedKFold.html`, `…KFold.html` |
| `cross_val_score`, `cross_validate`, `validation_curve`, `learning_curve` | `modules/cross_validation.html`, `…model_selection.validation_curve.html` |
| `StandardScaler` (ddof 0, échelle nulle remplacée par 1), `MinMaxScaler` | `…preprocessing.StandardScaler.html`, `…MinMaxScaler.html` |
| `OneHotEncoder` (catégories triées, `handle_unknown`), `OrdinalEncoder` | `…preprocessing.OneHotEncoder.html` |
| `DecisionTreeClassifier` (critère de Gini, X en float32, seuil au milieu, `max_features`, graine des arbres, importances MDI) | `modules/tree.html`, `…tree.DecisionTreeClassifier.html` |
| `RandomForestClassifier` (bootstrap par `randint`, poids de classe par `choice`, moyenne des probabilités) | `modules/ensemble.html#forest`, `…ensemble.RandomForestClassifier.html` |
| `LogisticRegression` (pénalité L2, objectif `C·Σ perte + ½‖w‖²`, intercept non pénalisé) | `modules/linear_model.html#logistic-regression`, `…linear_model.LogisticRegression.html` |
| `KNeighborsClassifier` (distance euclidienne, vote uniforme) | `modules/neighbors.html`, `…neighbors.KNeighborsClassifier.html` |
| `KMeans` (Lloyd, `tol` relatif à la variance moyenne, arrêt quand les groupes ne bougent plus) | `modules/clustering.html#k-means`, `…cluster.KMeans.html` |
| `DBSCAN` (points cœurs, bruit à -1) | `modules/clustering.html#dbscan`, `…cluster.DBSCAN.html` |
| `confusion_matrix` (lignes = vérité, colonnes = prédiction), `precision_score`, `recall_score`, `f1_score` (`zero_division=0`), `roc_auc_score`, `average_precision_score` | `modules/model_evaluation.html` |
| `compute_class_weight("balanced")` | `…utils.class_weight.compute_class_weight.html` |
| `permutation_importance` | `modules/permutation_importance.html` |
| `ks_2samp` bilatéral, `method="auto"` (exact si max(n1, n2) ≤ 10 000) | SciPy, `reference/generated/scipy.stats.ks_2samp.html` |
| PSI | aucune bibliothèque de référence : convention du scénario 06 du labo (`lab/mlops/scenarios/06-derive.py`), tranches aux quantiles linéaires de la référence, bornes extrêmes infinies, intervalles `[a, b[` comme `numpy.histogram`, parts nulles remplacées par 0,0001 |
| Table de déploiement | relevée par les scénarios 07 et 08 du labo (`mlops-donnees.md`, §4.9) |

## 6. Écarts avec scikit-learn

Chaque écart est soit sans effet mesuré sur le jeu, soit signalé aux auteurs des pages.

1. **k-means++ : graines propres au moteur.** Sans centres fournis, le moteur tire ses
   centres de départ avec son propre générateur, pas avec l'algorithme exact de
   `_kmeans_plusplus` (essais locaux, ordre des tirages). Raison : le reproduire n'apporte
   rien à l'exercice, qui juge la forme des groupes. Conséquence mesurée : sur la semaine 2
   normalisée, le groupe des furtifs compte 1981, 1274 et 980 sessions pour k = 3, 5, 8 au
   lieu de 1981, 1273 et 981 dans le labo. Avec des centres fournis, le moteur donne
   exactement les groupes, les centres, l'inertie et le nombre d'itérations de `KMeans`
   (l'oracle fournit au conteneur les centres de départ du moteur).
2. **Régression logistique : l'optimum exact.** Le moteur résout le même problème par
   Newton jusqu'à l'optimum ; `lbfgs` s'arrête à `tol=1e-4` (100 itérations au plus). À
   réglages par défaut, les coefficients diffèrent de quelques 1e-3 ; contre `lbfgs` serré
   (`tol=1e-10`), de moins de 5e-6. Les prédictions ont été identiques dans tous les cas
   mesurés. Le moteur ne simule pas `ConvergenceWarning` : sur les cinq mesures brutes, le
   labo affiche F1 0,876 parce que `lbfgs` s'arrête avant l'optimum sur un pli ; le moteur
   (comme scikit-learn convergé) donne 0,884.
3. **`permutation_importance` : tirages propres au moteur.** Les permutations viennent du
   générateur du moteur ; les valeurs diffèrent de celles de scikit-learn d'un tirage à
   l'autre, pas en ordre de grandeur. L'oracle ne les compare pas.
4. **KS asymptotique.** Au-delà de 10 000 sessions par échantillon, le moteur passe à la
   série de Kolmogorov au lieu de `kstwo.sf`. Le jeu n'atteint jamais ce cas (3000 sessions
   par semaine) ; dans tous les cas utilisés, la p-valeur est celle du calcul exact de SciPy,
   et la statistique est ramenée sur la grille `h / ppcm(n1, n2)` comme SciPy.
5. **kNN : égalités de distance.** Le moteur départage deux voisins à égale distance par
   leur rang dans l'entraînement ; la recherche brute de scikit-learn ne garantit pas cet
   ordre. Aucune différence sur 6000 prédictions vérifiées.
6. **Sommes en virgule flottante.** NumPy somme par paires, le moteur dans l'ordre : les
   moyennes et écarts-types peuvent différer au dernier bit (2e-16 observé au plus). C'est la
   tolérance 1e-12 du scaler dans l'oracle.
7. **Hyperparamètres non pris en charge** : `criterion` autre que Gini, `max_samples`,
   `max_leaf_nodes`, `min_impurity_decrease`, `ccp_alpha`, pénalités autres que L2, `weights`
   du kNN, autres métriques de distance. `lint` les ignore ; les exercices n'en ont pas
   besoin.
8. **Déploiement simulé.** Les issues (avertissements, erreurs, prédictions identiques) ne
   sont pas calculées : elles sont recopiées de la table relevée par le labo.

## 7. Oracle et tolérances

`python3 tools/oracle_ml.py [--travail DOSSIER]` (cible `make oracle-ml`). Chaque lancement a
son dossier de travail (par défaut un dossier neuf `.cache/oracle-ml/run-*`, effacé à la fin)
et le résultat est remplacé d'un coup (`os.replace`) : deux lancements simultanés ne se
gênent pas. Étapes :

1. `node tests/mlsim/oracle-harness.js` décrit chaque calcul de façon neutre et note la
   réponse du moteur ;
2. `lab/mlops/x.sh` (conteneur jetable `--rm`, réseau coupé, image du labo :
   scikit-learn 1.9.1, NumPy 2.5.5, SciPy 1.18.1, Python 3.12.16) rejoue chaque calcul avec
   les bibliothèques ;
3. l'hôte compare sonde par sonde et recalcule l'issue de chaque objectif d'exercice avec
   les chiffres de scikit-learn.

Le résultat est `verification/oracle-mlops.json` ; `tests/mlsim/oracle.test.js` le relit sans
conteneur. Cas couverts : briques (scalers, découpages, plis, métriques, arbres, forêts,
logistique, kNN, validation croisée, k-means, DBSCAN, KS, PSI, colonnes construites),
chiffres du registre affichés par les scènes (R-M2A, R-M2B, R-M3, R-M4, R-M5), exercices
d'exemple (`exemples.js`, et `exemples-oracle.js` pour le seuil sur la probabilité, un
`reglage` à seuil rendu et un `clustering` à `etiquette-pure`) et modules `content/mlops/labo/*.yml`. Un exercice `seuil` à
`seuil_probabilite` rejoue la matrice au seuil (strict) du modèle appris sur son jeu
d'entraînement ; un `reglage` rejoue la validation croisée au seuil de l'exercice et, une
fois rendu (consulté une seule fois), le test caché (`test-min`). Sont aussi rejoués : les
questions `prediction` (la configuration du champ : matrice des règles, ou modèle appris et
jugé sur les sessions du chemin, avec la fourchette de `choix`), les objectifs `tient-sur`
(modèle jugé sur l'autre semaine), `etiquette-pure` (part d'humains des groupes
étiquetés, sur les groupes de scikit-learn), `colonnes-max` (décompte des colonnes retenues) et
`sans-fuite` (identifiant entier distinct, colonne indisponible, ou coupure unique au F1 ≥
`fuite_f1`, avec la même règle de coupure que `apprendSeuil`), et les plis temporels d'un
protocole. Les exercices `ordre` n'ont rien à rejouer. Le `deploiement` s'appuie sur
`exercise.compatibilite` : l'oracle relance chaque ligne avec `scenarios/08-charge.py` dans
l'image du labo qui a ses versions (travail, proche, ancien, ancien-np126) et compare
l'issue, le nombre d'avertissements, le message d'échec et les sessions classées bot.

| Calcul | Tolérance | Raison |
| --- | --- | --- |
| découpages, plis, règles, matrices de confusion, prédictions d'arbre, de forêt et de kNN, groupes de k-means et de DBSCAN, itérations, profondeur, feuilles, nœuds | identique | algorithmes entiers |
| scaler | 1e-12 | ordre de sommation (écart 6) |
| métriques (précision, rappel, F1, exactitude) | 1e-15 | mêmes opérations |
| AUC ROC, précision moyenne, PSI, KS (statistique) | 1e-12 | ordre de sommation |
| KS (p-valeur) | 1e-9 en relatif | même récurrence, ordre des opérations |
| probabilités d'arbre et de forêt, importances | 1e-12 | moyenne de probabilités en virgule flottante |
| k-means : centres et inertie | 1e-9 | sommes sur 3000 points |
| logistique : coefficients et intercept | 1e-4 | optimum exact contre `lbfgs` (écart 2) |
| logistique : probabilités | 1e-6 | suivent les coefficients |
| logistique : prédictions | identiques hors de \|décision\| < 1e-3 | une session sur la frontière peut basculer |
| validation croisée (scores par pli) | 1e-12 | mêmes prédictions |

Les conventions des scènes sont vérifiées par des cas dédiés : seuil strict (dont la
session à 0,5 pile de `m3-matrice`, et l'égalité `predict` = `proba > 0,5` dans le
conteneur), `precision_recall_curve` et `roc_curve`, `validation_curve` et `learning_curve`
appelés comme les scènes `courbe`.

Dernier passage (2026-12-05, neuf modules du labo) : 347 cas, 470 calculs, 1366 sondes,
**0 divergence** ; 394 objectifs d'exercice recalculés, 0 divergent ; table de déploiement :
6 lignes relancées, 0 écart. Écarts les plus grands relevés : coefficients
logistiques 4,4e-6, probabilités logistiques 4,3e-7, importances 1e-13, inertie 8e-12 ;
toutes les autres sondes à 2e-16 près ou identiques.

## 8. Performances

Mesurées sous node 22 (moyenne de trois passages, sans cache de scène), sur les 3000
sessions d'une semaine. Elles n'ont pas été mesurées dans un navigateur.

| Calcul | Temps |
| --- | --- |
| arbre sans limite | 9 ms |
| forêt de 50 arbres / de 200 arbres (`min_samples_leaf` 3) | 49 ms / 182 ms |
| logistique normalisée | 26 ms |
| validation croisée 5 plis : arbre / logistique / kNN (3 colonnes) | 53 / 39 / 283 ms |
| validation croisée 5 plis : forêt de 50 / de 100 arbres | 243 / 504 ms |
| scène `frontiere-2d` avec grille : forêt de 50 / de 200 arbres / kNN | 29 / 109 / 168 ms |
| scène `courbe` de validation (arbre, 8 profondeurs) | 171 ms |
| scène `courbe` chronique (forêt, 7 jours) | 133 ms |
| scène `clusters-2d` : DBSCAN / k-means pas à pas | 11 / 4 ms |

Une validation croisée de forêt à 200 arbres (environ 1 s) dépasse la cible : une page qui
en a besoin réduit les arbres ou passe `donnees.echantillon`. Attention : changer le nombre
d'arbres change le chiffre (F1 en validation croisée sur les cinq mesures : 0,950 avec 200
arbres, comme le registre ; 0,954 avec 100).

## 9. Ce qui manque

- Les modules du Labo ML (`content/mlops/labo/*.yml`) ne sont pas encore écrits ; l'oracle
  les rejouera dès qu'ils existeront.
- L'exercice de normalisation de la régression logistique ne peut pas afficher le 0,876 du
  labo (écart 2) : préférer le kNN (0,706 contre 0,934, reproduits exactement) ou citer le
  chiffre du labo dans le texte.
- Le PSI quotidien des jours témoins de la semaine 1 (programme, point 6) se calcule avec
  `derive.psi` ; il reste à le relever dans le labo pour l'écrire dans L09.
