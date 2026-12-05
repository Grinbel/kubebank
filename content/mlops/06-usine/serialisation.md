---
id: usine-serialisation
titre: "Que contient un modèle sérialisé avec joblib, et quels risques cela pose-t-il ?"
niveau: 2
tags: [serialisation, securite, joblib]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut entendre que le fichier n'est pas une boîte de nombres neutres, mais une suite
d'instructions que Python rejoue au chargement : importer des classes, les reconstruire, et
parfois appeler des fonctions. Il attend les deux conséquences, la dépendance aux versions et le
risque d'exécution de code, puis les formats qui les réduisent.

## Réponse en 30 secondes

`joblib` s'appuie sur pickle, le format de sérialisation de Python. Le fichier ne contient pas le
code des classes, seulement leur nom complet et leur état : sur Bot Hunter, un arbre de décision
demande d'importer `sklearn.tree._classes.DecisionTreeClassifier`, `sklearn.tree._tree.Tree` et
des modules de numpy. Le chargement dépend donc des versions installées. Surtout, un fichier pickle
peut demander d'appeler n'importe quelle fonction : charger un artefact revient à exécuter un
programme. On ne charge que ses propres fichiers, vérifiés par empreinte ; skops ou ONNX réduisent
ce risque.

## Comprendre

Entraîne un petit arbre de décision sur deux colonnes de la semaine 1 de Bot Hunter, puis
sérialise-le, c'est-à-dire transforme l'objet Python en mémoire en une suite d'octets qu'un autre
programme pourra relire. Le module `pickletools` de la bibliothèque standard désassemble ces
octets en instructions lisibles. Parmi elles, les instructions `GLOBAL` disent quoi importer au
chargement : `sklearn.tree._classes DecisionTreeClassifier`, `sklearn.tree._tree Tree`,
`numpy._core.multiarray _reconstruct` et quelques autres. L'état de l'arbre, ses seuils et ses
colonnes, suit sous forme de tableaux numpy, avec la version de scikit-learn qui l'a écrit,
1.9.1.

Le mécanisme se lit dans la documentation de Python : les fonctions et les classes sont
enregistrées par leur nom, pas par leur code. Le fichier dit « importe telle classe de tel module
et rends-lui cet état », et c'est le Python qui charge qui va chercher ce module chez lui. Si ce
module a changé de nom ou de format, le chargement échoue ou, pire, réussit sur un objet que
personne n'a testé. C'est la panne de [[usine-marche-sur-mon-pc]].

```diagram
type: sequence
caption: Au chargement, c'est le fichier qui dicte à Python quoi importer et quoi appeler.
actors: [fichier, pickle.load, Python local]
steps:
  - fichier -> pickle.load: GLOBAL sklearn.tree._classes
  - pickle.load -> Python local: importe le module
  - Python local --> pickle.load: la classe, en version locale
  - fichier -> pickle.load: état (seuils, colonnes)
  - note pickle.load: objet reconstruit
  - fichier => pickle.load: REDUCE, appelle print(...)
  - pickle.load => Python local: exécute l'appel
```

La seconde conséquence est plus grave. Une classe peut définir `__reduce__`, la méthode qui dit à
pickle comment reconstruire l'objet : « appelle telle fonction avec tels arguments ». Le script du
labo fabrique un objet dont la recette est « appelle `print` avec ce texte ». Le simple
`pickle.loads` affiche le texte, et l'objet obtenu vaut `None`, le résultat de `print`. À la place
de `print`, un fichier piégé peut appeler n'importe quelle commande du système. La page de pickle
l'écrit en tête : « The pickle module is not secure. » Celle de joblib répète l'avertissement pour
`joblib.load`, et scikit-learn compare le chargement d'un fichier de source inconnue à
l'exécution d'un programme de source inconnue.

Un artefact de modèle se traite donc comme un exécutable. On ne charge que ceux qu'on a produits,
on note leur empreinte sha256 à l'écriture, et on la vérifie avant le chargement, comme le fait
l'API du livrable de l'épisode [[m5-usine]]. On garde aussi la version de scikit-learn à côté,
dans une fiche, puisque le fichier ne se recharge de façon garantie qu'avec elle.

La documentation de scikit-learn compare d'autres formats. skops.io est plus sûr que pickle,
parce qu'il ne charge pas de code arbitraire sans demande explicite, mais il exige toujours le même
environnement qu'à l'entraînement. ONNX, pour Open Neural Network Exchange, décrit le calcul du
modèle dans un format neutre, servi sans Python ; c'est l'option la plus sûre selon cette page,
mais tous les modèles scikit-learn ne sont pas pris en charge, et l'objet Python d'origine ne peut
plus être reconstruit. La même page conseille de servir ONNX dans un environnement isolé, parce
qu'un fichier ONNX peut décrire des calculs arbitraires et épuiser le processeur ou la mémoire.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-pickle.py`. Prédis ce que vaudra
`objet` après le chargement du piège.

```python
# Ce qu'un modèle sérialisé contient vraiment, et ce que son chargement exécute.
import io, pickle, pickletools
import pandas as pd
from sklearn.tree import DecisionTreeClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
arbre = DecisionTreeClassifier(max_depth=2, random_state=0)
arbre.fit(s1[["clics_par_min", "linearite_souris"]], s1.est_bot)

octets = pickle.dumps(arbre, protocol=2)          # le protocole 2 écrit les noms en clair
sortie = io.StringIO()
pickletools.dis(octets, out=sortie)
print(f"{len(octets)} octets ; ce que le chargement devra importer :")
for ligne in sorted({l.split("GLOBAL")[1].strip() for l in sortie.getvalue().splitlines()
                     if "GLOBAL" in l}):
    print("  ", ligne)
print("version notée à l'intérieur :", arbre.__getstate__()["_sklearn_version"])

class Piege:
    def __reduce__(self):                         # « pour me reconstruire, appelle ceci »
        return (print, ("le simple chargement a exécuté ce print",))

objet = pickle.loads(pickle.dumps(Piege()))
print("objet obtenu :", objet)
```

```bash
lab/mlops/py.sh usine-pickle.py
```

```console
2352 octets ; ce que le chargement devra importer :
   '_codecs encode'
   'numpy dtype'
   'numpy ndarray'
   'numpy._core.multiarray _reconstruct'
   'numpy._core.multiarray scalar'
   'sklearn.tree._classes DecisionTreeClassifier'
   'sklearn.tree._tree Tree'
version notée à l'intérieur : 1.9.1
le simple chargement a exécuté ce print
objet obtenu : None
```

Le texte s'affiche pendant `pickle.loads`, avant toute utilisation de l'objet. `joblib.dump`
écrit le même format, avec des optimisations pour les gros tableaux numpy.

## Idée reçue

« Un fichier de modèle ne contient que des poids, il ne peut rien exécuter. » Un fichier pickle
ou joblib est un petit programme pour la machine virtuelle de pickle : il importe des modules et
peut appeler des fonctions. Le labo le montre avec un `print` ; une commande système passerait de
la même façon.

## Relances probables

- **Comment vérifies-tu qu'un artefact n'a pas été remplacé ?** On calcule son empreinte sha256 à
  l'entraînement, on la range dans une fiche ou un registre, et le service la recalcule avant de
  charger le fichier. Une empreinte différente arrête le démarrage.
- **Pourquoi la version du format pickle compte-t-elle ici ?** Le protocole 2 écrit les noms de
  modules en clair, ce qui rend la sortie lisible ; les protocoles récents écrivent les mêmes noms
  autrement, sans changer le principe ni le risque.
- **Que garde un modèle à côté de son fichier ?** Ses versions, ses colonnes, sa fenêtre
  d'entraînement et son empreinte. La question [[ind-modele-objet]] montre ce que l'objet lui-même
  retient des données.

## Sources

- #link https://docs.python.org/3/library/pickle.html#what-can-be-pickled-and-unpickled — Python, module pickle, section « What can be pickled and unpickled? » : fonctions et classes enregistrées par leur nom complet, pas par leur code ; la page avertit en tête que « The pickle module is not secure » et qu'un pickle peut exécuter du code arbitraire au chargement.
- #link https://docs.python.org/3/library/pickletools.html — Python, module pickletools : désassembler un pickle en instructions lisibles avec `dis`.
- #link https://joblib.readthedocs.io/en/stable/generated/joblib.load.html — joblib, `joblib.load` : repose sur pickle, peut donc exécuter du code Python arbitraire ; à ne jamais utiliser sur un fichier de source non sûre.
- #link https://scikit-learn.org/stable/model_persistence.html#security-maintainability-limitations — scikit-learn, « Model persistence », section « Security & Maintainability Limitations » : ne jamais charger un pickle de source non fiable, comme on n'exécute pas un code de source non fiable.
- #link https://scikit-learn.org/stable/model_persistence.html#skops-io — scikit-learn, « Model persistence », section « skops.io » et tableau de synthèse : plus sûr que pickle, contenu partiellement vérifiable sans chargement, même environnement requis ; ONNX servi sans Python, option la plus sûre, mais pas tous les modèles pris en charge et objet d'origine perdu.
