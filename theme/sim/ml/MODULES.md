# Labo ML — format des modules

Ce document dit comment écrire un module du Labo ML, `content/mlops/labo/NN-<id>.yml`, tel que
le moteur (`theme/sim/ml/engine.js`, contrat dans `ENGINE.md` §4) l'évalue et que l'interface
(`theme/sim/ml/ui.js`) l'affiche. Le module modèle est
`content/mlops/labo/01-regles-et-seuils.yml` (L01, type `seuil` et `calcul`). Les exemples des
autres types ci-dessous sont repris de `.cache/work/mui/exemples/99-exemples.yml`, contrôlé sans
défaut par `check_labo`.

## Sommaire

1. Le fichier et la page
2. Champs du module et de l'exercice
3. La réponse et `modifiable`
4. Objectifs
5. Diagnostic, indices, cran au-dessus
6. Erreurs typiques
7. Les neuf types, un exemple chacun
8. Champs d'affichage (palette, visuel, conclusion)
9. Contrôles de l'interface
10. Vérifier un module

## 1. Le fichier et la page

- Un module par fichier, nommé `NN-<id>.yml` : `NN` est `numero` sur deux chiffres, `<id>` est
  l'`id` du module. `check_labo` refuse un autre nom.
- `build.py` publie les modules dans `#labo-ml-data` de `docs/mlops/labo.html`, sans
  `solution`, `erreurs_typiques` ni `preuve_moteur`, et ajoute les `empreintes` (FNV-1a) qui
  permettent au moteur de juger sans connaître la réponse. Rien de ce qui est sous ces trois
  clés n'arrive dans la page.
- La page embarque toujours les jeux `semaine1` et `semaine2` en entier
  (`build.py`, `LABO_ML_DONNEES`). Le jeu par défaut `botgen` est leur concaténation : lignes
  0 à 2999 pour la semaine 1, 3000 à 5999 pour la semaine 2. Un module n'a pas d'autre jeu à
  déclarer.
- Progression : `localStorage`, clé `sysbank:labo-ml:v1`, une entrée par
  `<module>/<exercice>` (fait, essais, indices ouverts, état saisi). Routes : `#/ml/` (carte),
  `#/ml/<module>/<exercice>`.

## 2. Champs du module et de l'exercice

Module :

| Clé | Obligatoire | Rôle |
| --- | --- | --- |
| `id` | oui | identifiant, en kebab-case, repris dans le nom du fichier |
| `numero` | oui | rang sur la carte (L01, L02…) |
| `titre`, `resume` | oui | carte des modules |
| `episode` | oui | épisode du parcours (`m1-eveil`, `m2a-supervise`…) |
| `exercices` | oui | liste ordonnée |

Exercice :

| Clé | Rôle |
| --- | --- |
| `id`, `titre`, `type` | `type` parmi les neuf du §7 |
| `oracle: true` | le comportement est rejoué par scikit-learn dans le conteneur du labo ; affiché « rejoué par scikit-learn » |
| `types_erreur` | types d'erreur du programme visés (documentation, non évalué) |
| `concept` | paragraphe(s) Markdown léger (`` `code` ``, `**gras**`), repliable |
| `consigne` | une ou deux phrases : ce qu'il faut obtenir, avec les chiffres de l'objectif |
| `donnees` | `{jeu: botgen, semaines: [1], colonnes_visibles: [...]}` ; `reference` pour la surveillance |
| `depart` | configuration de départ (types à configuration) ; doit échouer |
| `modifiable` | chemins que l'apprenant peut changer (§3) |
| `objectifs` | liste, tous doivent être tenus (§4) |
| `champs` | `calcul` seulement |
| `elements` | `ordre` seulement |
| `indices` | indices propres à l'exercice (§5) |
| `solution` | jamais publiée ; doit réussir sans erreur de lint |
| `erreurs_typiques` | jamais publiées ; rejouées par `check_labo` (§6) |
| `conclusion` | texte affiché sous le verdict quand l'exercice est réussi |

Champs moteur optionnels : `jeux` et `jeu_cache` (seuil), `jeu_entrainement`, `colonnes_base`,
`indisponibles` (colonnes qui sont des fuites de cible), `seuils_diagnostic`,
`groupes_libres` (ordre), `requetes` (déploiement), `table` (compatibilité de versions propre à
l'exercice).

## 3. La réponse et `modifiable`

Le moteur reçoit `MLSim.exercise.evaluate(ex, reponse, {moduleId, core, jeux})` :

- `null` : l'état de départ. `check_labo` exige qu'il échoue, avec un diagnostic localisé (un
  code et un `ou` non vide).
- Types à configuration (`seuil`, `selection-features`, `reglage`, `protocole`, `clustering`,
  `surveillance`, `deploiement`) : `{modifications: patch}`. Le patch est fusionné sur
  `depart`. Une clé numérique modifie l'élément de liste de ce rang
  (`{regles: {0: {seuil: 42}}}`) ; une liste remplace la liste entière
  (`{colonnes: [a, b]}`).
- `calcul` : un dictionnaire `{<id du champ>: valeur}`. La saisie accepte la virgule, les
  pourcentages et « indéfinie ».
- `ordre` : la liste des `id` des éléments, dans l'ordre choisi.

`modifiable` liste des chemins pointés, jokers `*` admis : `regles.0.seuil`, `regles.*.sens`,
`modele.max_depth`, `colonnes`, `regles_alerte` (toute la liste, y compris ajout et retrait de
règles). Tout chemin modifié hors de cette liste donne `ML_MODIF_INTERDITE`. L'interface rend
éditable exactement ce qui est dans `modifiable` et affiche le reste en lecture seule : une
valeur que l'apprenant doit voir mais pas toucher se met dans `depart`, sans la déclarer.

## 4. Objectifs

Chaque objectif : `{id, type, ...paramètres, libelle?}`. `libelle` remplace le texte généré
par l'interface ; mets-le dès que le texte généré ne dit pas exactement la consigne. Types par
type d'exercice (détail des paramètres dans `ENGINE.md` §4) :

| Type | Objectifs |
| --- | --- |
| `seuil` | `attrape-min {jeu, part}`, `bloque-max {jeu, part}`, `erreurs-max {jeu, n}`, `precision-min`, `rappel-min`, `f1-min`, `choisi-sur {jeu}` |
| `selection-features` | `score-min {metrique, valeur, jeu}`, `sans-fuite`, `colonnes-max`, `tient-sur` |
| `reglage` | `vc-min`, `ecart-max`, `test-min`, `explicable`, `frontiere-forme` |
| `protocole` | `sans-contamination`, `fidele-au-deploiement`, `estimation-honnete`, `plis-avec-bots` |
| `clustering` | `isole-profil {profil, purete_min, couverture_min}`, `bruit-max`, `verifie-avant-etiquette`, `detecte-nouveaux`, `etiquette-pure {part_max}` |
| `surveillance` | `alerte-en {jours}`, `silence-en {jours}`, `rappel-retrouve`, `compare-avant-promotion`, `retour-possible` |
| `deploiement` | `charge-sans-avertissement`, `memes-predictions`, `refuse-mal-forme`, `reconstructible`, `retour-possible` |

`jeu` d'un objectif de seuil : `semaine:1`, `semaine:2`, `jour:9`, ou le nom d'un jeu de
`ex.jeux`. `jours: [6, 8]` est un intervalle inclusif.

**Chaque seuil d'objectif se calcule avant d'être écrit.** Relève l'optimum avec le moteur
(`node -e` sur `engine.js`), garde une marge qui laisse une plage de réponses trouvable au
curseur, et note le calcul en commentaire d'en-tête du fichier, comme L01.

## 5. Diagnostic, indices, cran au-dessus

Le verdict d'un échec porte un diagnostic `{code, type, ou, constat, indices}` :

- **Où** : `ou.genre` (seuil, colonne, protocole, hyperparametre, champ, position, artefact,
  regle-alerte, cluster, cellule, metrique, pipeline) et les clés qui précisent l'endroit
  (`curseur`, `groupe`, `etape`, `nom`, `rang`, `champ`, `rangs`…). L'interface les affiche en
  pastilles et surligne le contrôle concerné.
- **Quel type** : `type` (p. ex. `seuil-sens`) et le code (`ML_SEUIL_SENS`), du catalogue de
  `ENGINE.md` §4.
- **Trois indices gradués** : l'endroit, la notion, une question. Ils s'ouvrent un par un
  (bouton « Indice n sur 3 »). Jamais la valeur attendue.

Règles des indices, contrôlées par `check_labo` :

- exactement trois phrases par jeu d'indices ;
- aucune valeur feuille de la solution (sauf oui, non, true, false et un chiffre seul) ;
- aucun nombre de deux chiffres ou plus présent dans les `modifications` de la solution.

Ordre de recherche des indices : ceux du champ `calcul` concerné (`champs[].indices`), puis
`ex.indices` indexé par code (`ML_COLONNE_FRAGILE: [...]`), par type (`colonne-fragile`) ou
`'*'`, puis ceux du moteur. Remplace les indices du moteur quand ils ne parlent pas de la
situation de l'exercice (L01, exercice 2).

**Règle du cran au-dessus.** Quand la réponse est elle-même un emplacement, `ou` s'arrête un
cran au-dessus : le groupe de colonnes (`{genre: colonne, groupe: ajoutees}`) et non la
colonne à retirer ; le bloc `{champ: versions}` et non la ligne du paquet ; les positions
fausses d'un ordre et non l'élément attendu. Un module qui veut faire trouver une colonne ne
la nomme ni dans les indices, ni dans la consigne, ni dans un `libelle` d'objectif.

## 6. Erreurs typiques

Chaque exercice liste les erreurs qu'un apprenant fera vraiment, au moins une, idéalement une
par type d'erreur visé :

```yaml
erreurs_typiques:
  - nom: "seuil bougé, sens oublié"          # ce que l'apprenant a fait, en clair
    reponse: {modifications: {regles: {0: {seuil: 60}}}}   # même forme que la solution
    code: ML_SEUIL_SENS                      # code attendu
    ou: {genre: seuil, curseur: "regle:0"}   # facultatif : clés de ou à retrouver
    objectif: attrape                        # facultatif : objectif qui doit échouer
```

`check_labo` rejoue chaque réponse et exige le code et chaque clé de `ou` donnée. N'affirme
dans `ou` que ce qui aide l'apprenant : si le moteur désigne un endroit discutable, laisse
`ou` de côté plutôt que de figer un mauvais endroit. La première
erreur typique est aussi celle que la passe visuelle applique pour la capture « mise en
échec » : mets en premier l'erreur la plus probable.

## 7. Les neuf types, un exemple chacun

### `seuil`

Configuration : `regles [{colonne, sens, seuil}]`, `connecteur` (`et`, `ou`) ou
`seuil_probabilite` ; `reglage_sur` avec `jeux` nommés (`semaines`, `jours`,
`moitie {numero, graine}` = moitié stratifiée), `jeu_cache` pour masquer les mesures d'un jeu.
Sens : `>`, `>=`, `<`, `<=`. Exemple complet : L01, exercices 1, 3, 4 et 5. Extrait de
l'exercice 5 :

```yaml
- id: ou-as-tu-choisi-ton-seuil
  type: seuil
  jeux:
    reglage: {semaines: [1], moitie: {numero: 1, graine: 0}, libelle: "moitié de réglage"}
    jugement: {semaines: [1], moitie: {numero: 2, graine: 0}, libelle: "moitié de jugement"}
  jeu_cache: jugement
  depart:
    reglage_sur: jugement
    regles: [{colonne: clics_par_min, sens: ">", seuil: 30}]
  modifiable: [regles.0.seuil, reglage_sur]
  objectifs:
    - {id: protocole, type: choisi-sur, jeu: reglage}
    - {id: attrape, type: attrape-min, jeu: jugement, part: 0.85}
    - {id: bloque, type: bloque-max, jeu: jugement, part: 0.015}
  solution: {modifications: {reglage_sur: reglage, regles: {0: {seuil: 44}}}}
  erreurs_typiques:
    - {nom: "bon seuil, trouvé en regardant le jeu de jugement", reponse: {modifications: {regles: {0: {seuil: 44}}}}, code: ML_SEUIL_CHOISI_SUR_TEST, ou: {etape: reglage, jeu: jugement}}
```

Priorité des diagnostics : seuil choisi sur le test, puis sens inversé, puis colonne fragile,
puis compromis (`cote: trop-bas` ou `trop-haut`, ou `{genre: colonne, groupe: retenues}`
quand aucun seuil de cette colonne n'atteint l'objectif).

### `calcul`

Un champ par question : `{id, libelle, question, entree, saisie?, type_erreur?, ou?, indices?,
affiche_entree?}`. Questions : `metrique`, `case-matrice`, `sigmoide`, `somme-ponderee`,
`distance`, `standardiser`, `minmax`, `psi`, `ks`, `prediction`, `libre`. `saisie` :
`nombre` (défaut), `entier`, `choix`, `ouinon`, `texte`. `affiche_entree: false` cache la
donnée du champ (quand elle est déjà affichée par un autre).

Le `ou` d'un champ faux prend le genre du type d'erreur dans le catalogue (`colonne-fragile`
donne `genre: colonne`) et l'`id` du champ. La clé facultative `ou` du champ complète ou
remplace ces clés, pour désigner l'endroit que le champ interroge, toujours un cran au-dessus
de la réponse : `ou: {groupe: retenues}` pour un champ dont la réponse est une colonne.

```yaml
- id: calcul-metriques
  type: calcul
  oracle: true
  consigne: "Calcule la précision, le rappel et le F1 de la règle, à trois décimales."
  champs:
    - {id: precision, libelle: "Précision", question: metrique, entree: {matrice: {vp: 106, fp: 48, fn: 15, vn: 2831}, nom: precision}}
    - {id: rappel, libelle: "Rappel", question: metrique, entree: {matrice: {vp: 106, fp: 48, fn: 15, vn: 2831}, nom: rappel}}
    - {id: f1, libelle: "F1", question: metrique, entree: {matrice: {vp: 106, fp: 48, fn: 15, vn: 2831}, nom: f1}, affiche_entree: false}
  solution: {precision: "0,688", rappel: "0,876", f1: "0,771"}
  erreurs_typiques:
    - {nom: "précision et rappel échangés", reponse: {precision: "0,876", rappel: "0,876", f1: "0,771"}, code: ML_PRECISION_RAPPEL_ECHANGE, ou: {id: precision}}
    - {nom: "moyenne simple", reponse: {precision: "0,688", rappel: "0,876", f1: "0,782"}, code: ML_MOYENNE_SIMPLE, ou: {id: f1}}
```

Prédiction à choix (L01, exercice 2) : `entree: {configuration, chemin, choix: [{id, min, max,
libelle}]}`, `saisie: choix`, solution `{s2: q1}`. Le moteur exécute la configuration avec
`pipeline.executer` et juge la fourchette.

### `ordre`

`elements [{id, libelle, detail?}]` dans l'ordre affiché (qui doit être faux), solution = liste
des `id`. `groupes_libres` pour des éléments interchangeables ; `rendu: frise` pour un
affichage en frise. L'apprenant déplace avec les boutons ou Alt+flèches ; le diagnostic
désigne les positions fausses (`rangs`), jamais l'élément attendu.

```yaml
- id: ordre-pipeline
  type: ordre
  consigne: "Range les étapes du pipeline dans l'ordre où elles s'exécutent."
  elements:
    - {id: modele, libelle: "Entraîner le modèle"}
    - {id: echelle, libelle: "Mettre à l'échelle (fit sur l'entraînement)"}
    - {id: selection, libelle: "Choisir les colonnes"}
    - {id: encodage, libelle: "Encoder les catégories"}
  solution: [selection, encodage, echelle, modele]
  erreurs_typiques:
    - {nom: "modèle avant la préparation", reponse: [modele, selection, encodage, echelle], code: ML_ORDRE_FAUX}
```

### `selection-features`

Configuration : `colonnes`, `transformations`, `preparation`, `modele`. Les colonnes de
`colonnes_base` (défaut : les cinq mesures, `regularite`, `heure`, `pays`) forment le groupe
`retenues`, les autres le groupe `ajoutees` : c'est ce groupe que désigne une fuite.

```yaml
- id: selection-trop-beau
  type: selection-features
  oracle: true
  consigne: "Le score est parfait. Garde les colonnes qui décrivent un comportement, pour au moins 0,92 de F1 en validation croisée sans fuite."
  donnees: {jeu: botgen, semaines: [1]}
  depart:
    colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, session_id]
    modele: {type: arbre, max_depth: 4}
  modifiable: [colonnes]
  palette:
    colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, session_id]
  objectifs:
    - {id: fuite, type: sans-fuite}
    - {id: score, type: score-min, metrique: f1, valeur: 0.92, jeu: vc}
  solution:
    modifications: {colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
  erreurs_typiques:
    - {nom: "identifiant gardé", reponse: {modifications: {}}, code: ML_FUITE_IDENTIFIANT, ou: {groupe: ajoutees}}
```

### `reglage`

Configuration : `modele` et ses hyperparamètres, `preparation`, `scoring`, `seuil`, `rendu`,
`consultations_test`. Un objectif `test-min` exige `rendu` dans `modifiable` : l'interface
affiche alors un bouton « Rendre » qui compte les consultations du test.

```yaml
- id: reglage-par-coeur
  type: reglage
  oracle: true
  consigne: "L'arbre sans limite apprend tout par cœur. Règle-le pour un écart apprentissage − validation d'au plus 0,05 et un F1 de validation croisée d'au moins 0,92."
  donnees: {jeu: botgen, semaines: [1]}
  depart:
    colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]
    modele: {type: arbre, max_depth: null, min_samples_leaf: 1}
  modifiable: [modele.max_depth, modele.min_samples_leaf]
  objectifs:
    - {id: ecart, type: ecart-max, metrique: f1, valeur: 0.05}
    - {id: vc, type: vc-min, metrique: f1, valeur: 0.92}
  solution: {modifications: {modele: {max_depth: 4}}}
  erreurs_typiques:
    - {nom: "arbre laissé libre", reponse: {modifications: {}}, code: ML_SURAPPRENTISSAGE, ou: {sens: trop-libre}}
    - {nom: "arbre réduit à une question", reponse: {modifications: {modele: {max_depth: 1}}}, code: ML_SOUSAPPRENTISSAGE, ou: {sens: trop-contraint}}
```

Chiffres relevés par le moteur pour cet exemple (F1 apprentissage / validation) : arbre libre
1,000 / 0,916 ; profondeur 4 : 0,962 / 0,927 ; profondeur 1 : 0,840 / 0,831.

### `protocole`

Configuration : `protocole {decoupage, k, graine, fit_preparation, reglage_sur,
evaluation_sur, consultations_test, reequilibrage}`. L'interface dessine une boîte par étape et
les flèches de contamination rendues par le moteur ; `protocole_affiche` force l'affichage
d'une clé absente de `depart`.

```yaml
- id: protocole-scaler
  type: protocole
  oracle: true
  consigne: "Le StandardScaler apprend sa moyenne sur tout le jeu avant la validation croisée. Corrige la place de son apprentissage."
  donnees: {jeu: botgen, semaines: [1]}
  depart:
    preparation: [standard]
    modele: {type: logistique}
    protocole: {decoupage: stratifie, k: 5, fit_preparation: tout}
  modifiable: [protocole.fit_preparation]
  objectifs:
    - {id: propre, type: sans-contamination}
  solution: {modifications: {protocole: {fit_preparation: pli}}}
  erreurs_typiques:
    - {nom: "préparation apprise sur tout le jeu", reponse: {modifications: {}}, code: ML_FUITE_PRETRAITEMENT, ou: {etape: pretraitement}}
```

### `clustering`

Configuration : `clustering {algo, k, eps, min_samples, mise_echelle, colonnes}`,
`etiquetage {cluster, examinees}`, `mesure_sur`. L'interface dessine le nuage des deux
premières colonnes préparées, colorié par groupe, et propose d'examiner cinq sessions d'un
groupe (ce qui révèle l'étiquette de modération, affichée en première colonne).

Objectif `etiquette-pure {part_max}` : part d'humains (sessions ni `est_bot`, ni de profil
`bot_*`) dans chaque groupe étiqueté bot par `etiquetage.cluster` ; le groupe le moins pur
décide. Un échec rend `ML_CLUSTER_IMPUR`, `ou {genre: cluster, id}` sur ce groupe ; sans groupe
étiqueté, l'objectif échoue. Le moteur accepte pour `etiquetage.cluster` un numéro ou une
liste ; l'interface ne propose qu'un groupe à la fois.

```yaml
- id: clustering-densite
  type: clustering
  oracle: true
  consigne: "DBSCAN fusionne presque tout. Règle `eps` et `min_samples` pour isoler un petit groupe très serré de la semaine 2."
  donnees: {jeu: botgen, semaines: [2]}
  depart:
    clustering: {algo: dbscan, eps: 1, min_samples: 10, mise_echelle: standard}
  modifiable: [clustering.eps, clustering.min_samples]
  objectifs:
    - {id: isole, type: isole-profil, profil: bot_furtif, purete_min: 0.9, couverture_min: 0.9}
  solution: {modifications: {clustering: {eps: 0.15}}}
  erreurs_typiques:
    - {nom: "voisinage encore trop large", reponse: {modifications: {clustering: {eps: 0.5}}}, code: ML_EPS_DENSITE}
```

Groupes rendus par le moteur en semaine 2 (`min_samples` 10) : `eps` 1 → un groupe de 2869 ;
0,5 → trois groupes (871, 1183, 89) ; 0,15 → un groupe de 45, le reste en bruit.

### `surveillance`

Configuration : `regles_alerte [{signal, statistique, seuil, fenetre}]`,
`reentrainement {fenetre}`, `promotion {comparaison, sur}`, `conserve_precedent`. `donnees`
porte `reference: [premier jour, dernier jour]`. Avec `regles_alerte` dans `modifiable`,
l'apprenant peut ajouter et retirer des règles. La chronique jour par jour s'affiche après
Vérifier.

```yaml
- id: surveillance-loup
  type: surveillance
  oracle: true
  consigne: "La règle sonne aussi les jours témoins, où rien n'a changé. Règle-la pour qu'elle se taise du 6 au 8 novembre et sonne en semaine 2."
  donnees: {jeu: botgen, reference: [2, 5]}
  depart:
    regles_alerte:
      - {signal: linearite_souris, statistique: psi, seuil: 0.02, fenetre: 1}
  modifiable: [regles_alerte]
  objectifs:
    - {id: silence, type: silence-en, jours: [6, 8]}
    - {id: alerte, type: alerte-en, jours: [9, 15]}
  solution: {modifications: {regles_alerte: {0: {seuil: 0.15}}}}
  erreurs_typiques:
    - {nom: "seuil trop sensible", reponse: {modifications: {}}, code: ML_SEUIL_ALERTE, ou: {rang: 0, champ: seuil}}
```

### `deploiement`

Configuration : `entrainement` et `service` (`python`, `scikit-learn`, `numpy`, `image`,
`schema`, `graine`), `artefact` (`pipeline` ou `modele`), `encodeur`, `artefact_precedent`.
Une combinaison de versions doit figurer dans `MLSim.exercise.compatibilite` (relevée par les
scénarios 07 et 08 du labo) ou dans `ex.table` ; sinon `verifierModule` refuse le module.

```yaml
- id: deploiement-versions
  type: deploiement
  oracle: true
  consigne: "Le modèle a été entraîné avec scikit-learn 1.9.1, le service tourne en 1.6.1. Corrige le manifeste du service pour que le modèle se charge sans avertissement."
  depart:
    entrainement: {python: "3.12.16", scikit-learn: "1.9.1", numpy: "2.5.5", graine: 0}
    service: {python: "3.12.16", scikit-learn: "1.6.1", numpy: "2.5.5"}
    artefact: pipeline
  modifiable: [service.scikit-learn, service.numpy, service.python]
  objectifs:
    - {id: charge, type: charge-sans-avertissement}
  solution: {modifications: {service: {scikit-learn: "1.9.1"}}}
  erreurs_typiques:
    - {nom: "versions laissées différentes", reponse: {modifications: {}}, code: ML_VERSIONS_DIFFERENTES, ou: {champ: versions}}
```

Les versions s'écrivent entre guillemets : YAML lirait `3.12` comme un nombre.

## 8. Champs d'affichage

Lus par l'interface seulement ; le moteur les ignore.

| Clé | Type d'exercice | Effet |
| --- | --- | --- |
| `donnees.colonnes_visibles` | seuil | colonnes proposées dans le sélecteur et histogrammes affichés ; obligatoire si la colonne d'une règle est modifiable |
| `palette.pas`, `palette.pas_par_colonne` | seuil | pas du curseur (défaut 1) ; p. ex. `{linearite_souris: 0.005}` |
| `palette.colonnes`, `palette.descriptions` | sélection | colonnes à cocher et leur description |
| `palette.transformations` | sélection | transformations proposées (`{type, colonne}`) |
| `palette.modeles`, `palette.hyper`, `palette.preparations` | réglage | listes proposées dans les menus |
| `palette.fenetres` | surveillance | `[{fenetre, libelle}]` du réentraînement |
| `palette.entrainement.<clé>`, `palette.service.<clé>` | déploiement | valeurs proposées dans le manifeste (défaut : la table de compatibilité) |
| `jeux.<nom>.libelle` | seuil | nom du jeu affiché à l'apprenant |
| `visuel {type: histogramme, colonne, semaines, regle, apres_indice, legende}` | tous | histogramme révélé après `apres_indice` indices ou à la réussite |
| `conclusion` | tous | texte affiché à la réussite : la leçon, ce qu'il faut retenir |
| `protocole_affiche` | protocole | clés du protocole affichées même absentes de `depart` |

**Renvois.** Dans tout texte publié (concept, consigne, libellés, indices, conclusion),
`[[id]]` désigne une question ou un épisode du site, comme dans les questions. `build.py`
résout chaque renvoi pour le site et pour la page unique (`#labo-ml-data-renvois`), et
l'interface en fait un lien titré. Un `[[id]]` inconnu est une ERREUR de `build.py --check`.
N'écris jamais l'URL ni le titre à la main.

## 9. Contrôles de l'interface

`SysbankLaboML.core.verifierModule` (appelé par `check_labo`) refuse : un type inconnu ; une
saisie hors `nombre`, `entier`, `choix`, `ouinon`, `texte` ; une saisie `choix` sans `choix`
ni `entree.choix` ; un `ordre` sans `elements` ; un `visuel` autre qu'un `histogramme` avec
`colonne` ; un type à configuration sans `depart` ; un `reglage_sur` sans `jeux` ; un
`test-min` sans `rendu` modifiable ; une colonne modifiable sans `colonnes_visibles`.

## 10. Vérifier un module

```sh
node tools/check_labo.mjs --domaine mlops            # contrat, solutions, erreurs typiques, indices, page
node --test tests/mlsim/ tests/sim/ tests/linsim/    # moteur et noyau commun
python3 build.py --check && python3 build.py         # contenu valide, puis docs/ et dist/
python3 .cache/work/mui/shots.py docs .cache/sysbank/shots/mlops-labo content/mlops/labo/NN-<id>.yml
```

- `--domaine mlops` limite le contrôle au Labo ML ; `--dossier <chemin>` contrôle les modules
  d'un autre dossier ; `--verbeux` affiche le code et le `ou` de chaque erreur typique.
- `--test` lance le lanceur de tests de Node sur les dossiers donnés.
- `--check` valide le contenu sans écrire le site.
- `shots.py` ouvre chaque exercice en clair et sombre, à 1440 et 390 px, applique la première
  erreur typique, ouvre les trois indices, puis la solution ; il signale les débordements et
  les erreurs de console. Regarde les captures.

Puis rejoue les chiffres d'objectif dans le conteneur du labo
(`lab/mlops/py.sh <script>.py`) quand l'exercice porte `oracle: true`.
