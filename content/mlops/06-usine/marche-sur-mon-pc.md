---
id: usine-marche-sur-mon-pc
titre: "Pourquoi un modèle qui marche sur ton PC casse-t-il sur le serveur ?"
niveau: 2
tags: [reproductibilite, versions, serialisation]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sais qu'un artefact scikit-learn dépend des versions exactes de la
bibliothèque, de numpy et de Python qui l'ont écrit, et que scikit-learn ne garantit aucun
chargement entre versions. La réponse qui inquiète conclut « ça charge, donc ça marche » devant
un simple avertissement.

## Réponse en 30 secondes

Le fichier d'un modèle ne contient pas le code des classes, seulement leur nom et leur état
interne. C'est la bibliothèque installée sur le serveur qui reconstruit l'objet, et si sa version
diffère, l'issue dépend de l'écart. Avec un petit écart, le modèle se charge avec un avertissement et
peut donner les mêmes réponses, par chance. Avec un grand écart, le chargement échoue, souvent sur
numpy, une dépendance que tu n'as jamais choisie. Sur Bot Hunter, un serveur de 2023 tombe sur
`numpy._core`, puis, numpy réparé, sur le format des arbres. Le remède est une seule image,
épinglée, de l'entraînement au service.

## Comprendre

Le modèle de l'épisode [[m5-usine]] est une forêt de 200 arbres écrite par scikit-learn 1.9.1,
numpy 2.5.5 et Python 3.12. Le labo simule trois serveurs avec trois images Docker. L'image
`proche` a seulement scikit-learn 1.6.1. L'image `ancien` est restée en 2023 : Python 3.11,
numpy 1.24.4, scikit-learn 1.2.2. L'image `ancien-np126` est la même avec numpy monté en 1.26.4.

Sur `proche`, le modèle se charge avec 202 avertissements `InconsistentVersionWarning`, à peu près
un par arbre, et aucune des 3000 décisions de la semaine 2 ne change. C'est le cas le plus
dangereux, parce qu'il ne fait rien de visible : l'avertissement finit dans un journal que
personne ne lit. La documentation de scikit-learn est nette : il n'existe aucune façon supportée
de charger un modèle entraîné avec une autre version, et si cela marche, c'est « entirely
unsupported and inadvisable ». Le même modèle et deux autres versions pourraient donner des
réponses fausses ou planter le processus.

Sur `ancien`, le chargement échoue : `No module named 'numpy._core'`. La cause est dans le format
du fichier. `joblib` s'appuie sur pickle, le format de sérialisation de Python, qui enregistre les
classes par leur nom complet. Le fichier dit « importe `numpy._core.multiarray` », un nom apparu
avec numpy 2.0 ; numpy 1.24 ne le connaît pas. Sur `ancien-np126`, numpy 1.26 connaît ce nom, le
chargement avance jusqu'aux arbres, et échoue sur `node array from the pickle has an incompatible
dtype`. scikit-learn 1.9.1 écrit des nœuds d'arbre à huit champs, dont `missing_go_to_left`, ajouté
en version 1.3 avec la gestion des valeurs manquantes ; la 1.2.2 en attend sept. Une panne en
cachait une autre.

```diagram
type: blocks
caption: Plus l'écart de versions grandit, plus la panne devient visible ; la moins visible est la plus dangereuse.
nodes:
  - {id: pc, label: le PC, sub: "sklearn 1.9.1, numpy 2.5.5", at: [1, 2], style: accent}
  - {id: proche, label: proche, sub: "sklearn 1.6.1", at: [2, 1]}
  - {id: ancien, label: ancien, sub: "sklearn 1.2.2, numpy 1.24", at: [2, 2]}
  - {id: np126, label: ancien-np126, sub: "numpy 1.26.4", at: [2, 3]}
  - {id: r1, label: 202 avertissements, sub: "0 décision changée", at: [3, 1], style: muted}
  - {id: r2, label: ModuleNotFoundError, sub: "numpy._core", at: [3, 2], style: muted}
  - {id: r3, label: ValueError, sub: "format des nœuds", at: [3, 3], style: muted}
edges:
  - pc -> proche: artefact
  - pc -> ancien: artefact
  - pc -> np126: artefact
  - proche -> r1
  - ancien -> r2
  - np126 -> r3
```

La leçon tient en une règle. Un artefact ne se recharge de façon garantie que dans l'environnement
qui l'a écrit, dépendances indirectes comprises. On l'obtient avec une seule image Docker, épinglée
par son empreinte, qui sert à l'entraînement et au service. On la renforce avec une fiche écrite à
côté du modèle, qui note ses versions : l'API du labo la compare à celles du serveur et refuse de
démarrer au moindre écart. Breck et ses coauteurs décrivent la même panne côté infrastructure :
un serveur plus ancien refuse de charger un modèle récent, d'où leur conseil de tester le
chargement dans le binaire de production avant de servir.

Il existe une troisième façon de casser en production, sans aucun écart de versions : le service
prépare les données autrement que l'entraînement. C'est le sujet de
[[usine-decalage-entrainement-service]].

## Vérifie-le toi-même

Le script ouvre l'artefact écrit par `lab/mlops/scenarios/07-serialise.py`, puis compare ses
décisions sur la semaine 2 à celles notées dans la fiche au moment de l'entraînement. Enregistre-le
à la racine du dépôt sous `usine-versions.py`. Pour chaque serveur, prédis : chargement réussi,
avertissement ou échec ?

```python
# Le même fichier de modèle, ouvert par trois « serveurs » aux versions différentes.
import json, platform, warnings
import joblib, numpy as np, pandas as pd, sklearn

fichier = "lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib"     # écrit par 07-serialise.py
fiche = json.load(open(fichier.replace(".joblib", ".reference.json")))
print(f"Python {platform.python_version()}, numpy {np.__version__}, scikit-learn {sklearn.__version__}")
with warnings.catch_warnings(record=True) as w:
    warnings.simplefilter("always")
    try:
        modele = joblib.load(fichier)
    except Exception as e:
        raise SystemExit(f"  chargement refusé : {type(e).__name__}: {str(e).splitlines()[0]}")
print(f"  chargé, avec {len(w)} avertissements")

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
s2["regularite"] = (s2.intervalle_ecart_type_ms / s2.intervalle_moyen_ms).round(3)
avant = np.array(fiche["proba_semaine2"]) >= 0.5                  # décisions sur le PC
apres = modele.predict_proba(s2[fiche["variables"]].to_numpy())[:, 1] >= 0.5
print(f"  décisions différentes de celles du PC : {(avant != apres).sum()} sur {len(avant)}")
```

```bash
for i in travail proche ancien ancien-np126; do lab/mlops/py.sh --image "$i" usine-versions.py; done
```

- `--image "$i"` : lance le script dans l'image nommée par la boucle, de `travail`, celle de l'entraînement, à `ancien-np126`.

```console
Python 3.12.16, numpy 2.5.5, scikit-learn 1.9.1
  chargé, avec 0 avertissements
  décisions différentes de celles du PC : 0 sur 3000
Python 3.12.16, numpy 2.5.5, scikit-learn 1.6.1
  chargé, avec 202 avertissements
  décisions différentes de celles du PC : 0 sur 3000
Python 3.11.18, numpy 1.24.4, scikit-learn 1.2.2
  chargement refusé : ModuleNotFoundError: No module named 'numpy._core'
Python 3.11.18, numpy 1.26.4, scikit-learn 1.2.2
  chargement refusé : ValueError: node array from the pickle has an incompatible dtype:
```

Le deuxième bloc est le piège : le même résultat que le PC, avec 202 avertissements que rien
n'oblige à lire.

## Idée reçue

« Si le modèle se charge et donne les mêmes réponses, la différence de versions est sans
importance. » Le labo montre 0 décision changée sur `proche`, mais pour ce modèle et ces deux
versions seulement. scikit-learn ne supporte pas ce chargement et prévient qu'il peut donner des
résultats différents ou planter : un test réussi aujourd'hui ne dit rien de la prochaine mise à jour.

## Relances probables

- **Comment rendre l'avertissement impossible à ignorer ?** La documentation de scikit-learn
  propose `warnings.simplefilter("error", InconsistentVersionWarning)` : l'avertissement devient
  une exception. Dans l'image `proche`, le chargement est alors refusé avec la version d'origine,
  1.9.1, lue dans `original_sklearn_version`.
- **Épingler `scikit-learn==1.9.1` suffit-il ?** Non : la panne du serveur de 2023 vient de numpy,
  arrivé avec scikit-learn. Il faut épingler toutes les dépendances indirectes, et Python
  lui-même, ce que fait une image désignée par son empreinte. Voir [[usine-reproductibilite]].
- **Et pour changer de version de scikit-learn ?** On réentraîne le modèle dans la nouvelle image
  à partir du code et des données, puis on le compare à l'ancien. La documentation le dit : un
  modèle ancien ne se charge pas toujours dans un environnement neuf.

## Sources

- #link https://scikit-learn.org/stable/model_persistence.html#security-maintainability-limitations — scikit-learn, « Model persistence », section « Security & Maintainability Limitations » : aucune façon supportée de charger un modèle entraîné avec une autre version ; si cela marche, c'est « entirely unsupported and inadvisable », avec des résultats possiblement différents ou un plantage.
- #link https://scikit-learn.org/stable/model_persistence.html#inconsistentversionwarning — scikit-learn, « Model persistence », section « InconsistentVersionWarning » : l'avertissement levé au chargement entre versions, et l'exemple qui le transforme en erreur pour lire `original_sklearn_version`.
- #link https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#numpy-core-namespace — NumPy, guide de migration vers 2.0, section « numpy.core namespace » : `np.core` devient privé et renommé `np._core` ; la note sur les fichiers pickle précise que 2.0 et 1.26 relisent ceux de l'autre, pas les versions 1.25 et antérieures.
- #link https://scikit-learn.org/stable/whats_new/v1.3.html#version-1-3-0 — scikit-learn, notes de version 1.3.0 : les arbres de décision gèrent les valeurs manquantes, l'origine du champ de nœud que la 1.2.2 ne connaît pas.
- #link https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/ — Breck et al., « The ML Test Score », IEEE Big Data 2017, test Infra 6 : un serveur plus ancien refuse de charger un modèle produit par une bibliothèque plus récente ; tester le chargement dans le binaire de production avant de servir.
