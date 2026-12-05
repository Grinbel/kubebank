#!/usr/bin/env python3
"""Générateur de sysbank.

  python3 build.py            contrôle le contenu puis écrit le site dans docs/
                              et la page unique dans dist/sysbank.html
  python3 build.py --check    contrôle seulement, sans rien écrire
  python3 build.py --links    liste les liens marqués #link (une URL par ligne)

Le contenu vit dans content/ : content/site.yml donne le nom du site et l'ordre des
domaines (onglets) ; chaque domaine a son dossier content/<id>/ avec un domaine.yml, un
dossier par chapitre (un fichier Markdown par question), et éventuellement entretiens/,
pages/, glossaire.yml, chaines/*.yml (schémas en chaîne) et labo/*.yml (modules du
simulateur). Les formats sont décrits dans CONTRIBUTING.md ; ce script refuse de
construire le site tant qu'un fichier ne les respecte pas.
"""
import argparse
import datetime
import html
import json
import pathlib
import re
import shutil
import sys
from urllib.parse import urlparse

import yaml
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markdown_it import MarkdownIt
from markupsafe import Markup
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "tools"))
import diagram  # noqa: E402

CONTENT = ROOT / "content"
THEME = ROOT / "theme"
OUT = ROOT / "docs"
DIST = ROOT / "dist"

SECTIONS = [
    ("cherche", "Ce que l'intervieweur cherche", True),
    ("courte", "Réponse en 30 secondes", True),
    ("comprendre", "Comprendre", True),
    ("verifie", "Vérifie-le toi-même", False),
    ("idee", "Idée reçue", False),
    ("relances", "Relances probables", True),
    ("senior", "Ce qui distingue une réponse senior", False),
    ("sources", "Sources", True),
]
SECTION_KEY = {title: key for key, title, _ in SECTIONS}
LEVELS = {1: "Fondamentaux", 2: "Mid-level", 3: "Mid-level confirmé", 4: "Senior", 5: "Expert"}
ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
LINK_RE = re.compile(r"^- #link (\S+)\s+—\s+(\S.*)$")
URL_RE = re.compile(r"https?://[^\s)>\]`\"']+")
XREF_RE = re.compile(r"\[\[([a-z0-9-]+)\]\]")
FLAG_RE = re.compile(r"(?<![\w$./=:{-])(--?[A-Za-z][\w-]*)")
FENCE_RE = re.compile(r"^(```+|~~~+)(.*)$")
CODE_LABELS = {"bash": "commande", "console": "sortie observée", "yaml": "yaml", "json": "json",
               "text": "", "ini": "ini", "toml": "toml", "go": "go", "dockerfile": "dockerfile",
               "python": "python"}

# Parcours (domaine MLOps, PLAN-mlops §2) : un épisode par fichier parcours/<id>.md (l'ordre vient
# du champ « episodes » de domaine.yml, pas du nom de fichier), sections
# fixes dans cet ordre, toutes obligatoires. Les quatre premières sont les quatre temps du
# cycle Expérience → Choc → Théorie → Correction, que la page rend visibles.
EP_SECTIONS = [
    ("experience", "L'expérience"),
    ("choc", "Le choc"),
    ("theorie", "La théorie"),
    ("correction", "La correction"),
    ("livrable", "Le livrable"),
    ("demander", "Ce que tu sais maintenant demander"),
    ("sources", "Sources"),
]
EP_SECTION_KEY = {title: key for key, title in EP_SECTIONS}
EP_TEMPS = ("experience", "choc", "theorie", "correction")
EP_KEYS = {"id", "module", "titre", "resume", "objectifs", "prerequis", "livrable", "questions_critiques"}
EP_FILE_RE = re.compile(r"^([a-z0-9]+(?:-[a-z0-9]+)*)\.md$")
EP_MODULE_RE = re.compile(r"^[1-9][A-Z]?$")

# Scènes (clôture ```scene, PLAN-mlops §0.4, programme mlops-parcours-programme.md §0.5) : une
# visualisation décrite en YAML, dessinée par theme/sim/ml/scene.js avec le moteur
# theme/sim/ml/engine.js. Le contrat (types, champs obligatoires et facultatifs, valeurs) est
# dans CONTRIBUTING.md, section « Domaine MLOps » ; il est contrôlé ici, champ par champ.
# Règle commune : semaine, couleur et normalisation acceptent une valeur, ou une liste de
# valeurs que le lecteur fait alterner par un bouton (la première est l'état de départ).
SCENE_COMMUNS_REQUIS = ("type", "caption", "description")
SCENE_COMMUNS = {"type", "caption", "description", "id", "hauteur", "lie_a", "semaine", "filtre",
                 "filtres", "revele"}
SCENE_TYPES = {
    "histogramme": {"libelle": "histogramme", "requis": ("donnees", "x"),
                    "facultatifs": {"couleur", "normalisation", "cote", "extreme", "curseurs", "log"},
                    "curseurs": {"seuil"}},
    "nuage-2d": {"libelle": "nuage de points", "requis": ("donnees", "x", "y"),
                 "facultatifs": {"couleur", "log", "surligne", "modele", "normalisation"},
                 "curseurs": set()},
    "frontiere-2d": {"libelle": "frontière de décision", "requis": ("donnees", "x", "y", "modele|modeles"),
                     "facultatifs": {"couleur", "log", "surligne", "normalisation", "curseurs"},
                     "curseurs": {"C", "max_depth", "n_estimators", "k", "seuil"}},
    "clusters-2d": {"libelle": "clusters", "requis": ("donnees", "x", "y", "modele"),
                    "facultatifs": {"couleur", "log", "surligne", "normalisation", "curseurs", "pas_a_pas"},
                    "curseurs": {"k", "eps", "min_samples"}},
    "matrice-seuil": {"libelle": "matrice de confusion et seuil", "requis": ("donnees", "modele"),
                      "facultatifs": {"curseurs"}, "curseurs": {"seuil"}},
    "courbe": {"libelle": "courbe", "requis": ("mesure",),
               "facultatifs": {"donnees", "modele", "balayage", "tailles", "series", "x", "curseurs"},
               "curseurs": {"position", "seuil", "seuil_alerte"}},
    "derive": {"libelle": "dérive entre deux semaines", "requis": ("donnees", "x"),
               "facultatifs": {"tranches", "reference", "curseurs"}, "curseurs": {"tranches"}},
    "vue-3d": {"libelle": "vue en trois dimensions", "requis": ("donnees", "x", "y", "z"),
               "facultatifs": {"couleur", "normalisation", "surligne"}, "curseurs": set()},
    "barres": {"libelle": "barres d'importance", "requis": ("donnees", "modele|modeles", "importance"),
               "facultatifs": {"normalisation"}, "curseurs": set()},
}
# Modèles qu'une scène fait entraîner par le moteur : type → hyperparamètres admis.
SCENE_MODELES = {
    "logistique": {"C", "class_weight"},
    "arbre": {"max_depth", "min_samples_leaf", "class_weight"},
    "foret": {"n_estimators", "max_depth", "min_samples_leaf", "class_weight"},
    "knn": {"k"},
    "kmeans": {"k", "init"},
    "dbscan": {"eps", "min_samples"},
}
SCENE_MODELE_COMMUNS = {"type", "colonnes", "entraine_sur", "libelle"}
SCENE_SUPERVISES = ("logistique", "arbre", "foret", "knn")
SCENE_MESURES = ("validation", "apprentissage", "pr", "roc", "chronique")
SCENE_SERIES = ("psi", "part_bot", "rappel")
SCENE_IMPORTANCES = {"coefficients": ("logistique",), "impurete": ("arbre", "foret"),
                     "permutation": SCENE_SUPERVISES}
SCENE_NORMALISATIONS = ("aucune", "standard", "minmax")
SCENE_CURSEUR_KEYS = {"param", "libelle", "min", "max", "pas", "valeur", "valeurs"}
SCENE_DOSSIER = "sim/ml/"
# Jeux de données cités par une scène : (domaine, nom) → {"nom", "path", "json"}. Rempli au
# rendu, relu à l'écriture pour embarquer chaque jeu une seule fois par page.
DONNEES = {}
# Colonnes construites par le moteur, par domaine : {domaine: {nom: [colonnes sources]}}
# (champ colonnes_construites de domaine.yml, contrôlé contre CONSTRUITES de engine.js).
CONSTRUITES = {}
CONSTRUITES_RE = re.compile(r"\bCONSTRUITES\s*=\s*\[([^\]]*)\]")


class Problems:
    def __init__(self):
        self.errors, self.warnings = [], []

    def error(self, path, msg):
        self.errors.append(f"{rel(path)} : {msg}")

    def warn(self, path, msg):
        self.warnings.append(f"{rel(path)} : {msg}")


def rel(path):
    try:
        return str(pathlib.Path(path).relative_to(ROOT))
    except ValueError:
        return str(path)


def objectif_texte(o, path, problems):
    """Texte d'un objectif de chapitre. Un élément de liste YAML qui contient « : » est lu
    comme un dictionnaire d'une clé ; on le recompose tel qu'il était écrit au lieu d'afficher
    la représentation Python, et on signale la ligne à mettre entre guillemets."""
    if isinstance(o, dict) and len(o) == 1:
        (k, v), = o.items()
        problems.warn(path, f"objectif lu comme un dictionnaire YAML (« {k} : … ») : mets-le entre guillemets")
        return f"{k} : {v}"
    return str(o)


def read_front(path, problems):
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---\n"):
        problems.error(path, "le fichier doit commencer par un en-tête YAML entre deux lignes « --- »")
        return {}, text
    end = text.find("\n---\n", 4)
    if end < 0:
        problems.error(path, "en-tête YAML non fermé")
        return {}, text
    try:
        meta = yaml.safe_load(text[4:end]) or {}
    except yaml.YAMLError as exc:
        problems.error(path, f"en-tête YAML invalide : {exc}")
        meta = {}
    return meta, text[end + 5:]


def split_sections(body):
    """Découpe le corps sur les titres de niveau 2, sans regarder dans les blocs de code."""
    sections, cur, buf, fence = [], None, [], None
    for line in body.split("\n"):
        m = FENCE_RE.match(line)
        if m:
            if fence is None:
                fence = m.group(1)[0] * 3
            elif line.startswith(fence) and not m.group(2).strip():
                fence = None
        if fence is None and line.startswith("## ") and not m:
            if cur is not None or "".join(buf).strip():
                sections.append((cur, "\n".join(buf)))
            cur, buf = line[3:].strip(), []
        else:
            buf.append(line)
    sections.append((cur, "\n".join(buf)))
    return sections


def strip_code(text):
    """Texte sans blocs de code ni code en ligne, pour les contrôles sur la prose."""
    out, fence = [], None
    for line in text.split("\n"):
        m = FENCE_RE.match(line)
        if m:
            if fence is None:
                fence = m.group(1)[0] * 3
            elif line.startswith(fence) and not m.group(2).strip():
                fence = None
            continue
        if fence is None:
            out.append(re.sub(r"`[^`]*`", "", line))
    return "\n".join(out)


def fences(text):
    """Rend la liste (langage, contenu) des blocs de code du texte."""
    blocks, fence, lang, buf = [], None, "", []
    for line in text.split("\n"):
        m = FENCE_RE.match(line)
        if m and fence is None:
            fence, lang, buf = m.group(1)[0] * 3, m.group(2).strip().split(" ")[0], []
        elif m and line.startswith(fence) and not m.group(2).strip():
            blocks.append((lang, "\n".join(buf)))
            fence = None
        elif fence is not None:
            buf.append(line)
    return blocks


def flags_of(code):
    """Options de ligne de commande d'un bloc bash, hors corps de heredoc."""
    found, heredoc = [], None
    for line in code.split("\n"):
        if heredoc:
            if line.strip() == heredoc:
                heredoc = None
            continue
        m = re.search(r"<<-?\s*['\"]?([A-Za-z_]+)['\"]?", line)
        if line.lstrip().startswith("#"):
            continue
        for f in FLAG_RE.findall(line):
            if f not in found:
                found.append(f)
        if m:
            heredoc = m.group(1)
    return found


def plain(title):
    return re.sub(r"[`*_]", "", title)


# ------------------------------------------------------------------------------ rendu

class Renderer:
    def __init__(self, problems):
        self.problems = problems
        self.md = MarkdownIt("commonmark", {"html": False}).enable("table")
        self.md.add_render_rule("fence", lambda *a: self.fence(*a[-4:]))
        self.md.add_render_rule("table_open", lambda *a, **k: '<div class="table-scroll"><table>\n')
        self.md.add_render_rule("table_close", lambda *a, **k: "</table></div>\n")
        self.formatter = HtmlFormatter(nowrap=True)
        self.path = None
        self.titles = {}
        # Scènes : domaine du rendu (dossier des données), identifiants déjà pris dans le
        # domaine (ils deviennent des ancres, uniques même dans la page unique), compteur.
        self.dom = None
        self.scene_ids = {}
        self.scene_liens = []
        self.nscenes = 0

    def fence(self, tokens, idx, options, env):
        tok = tokens[idx]
        lang = tok.info.strip().split(" ")[0] if tok.info.strip() else "text"
        code = tok.content
        if lang == "diagram":
            try:
                return diagram.render(code)
            except diagram.DiagramError as exc:
                self.problems.error(self.path, f"schéma : {exc}")
                return ""
        if lang == "scene":
            return self.scene(code)
        if lang == "text":
            return f'<div class="code code-text"><pre>{html.escape(code)}</pre></div>\n'
        if lang == "console":
            body = html.escape(code)
        else:
            try:
                body = highlight(code, get_lexer_by_name(lang), self.formatter)
            except ClassNotFound:
                self.problems.error(self.path, f"langage de bloc de code inconnu : « {lang} »")
                body = html.escape(code)
        label = CODE_LABELS.get(lang, lang)
        copy = '<button type="button" class="copy" data-copy>copier</button>' if lang != "console" else ""
        return (f'<div class="code code-{lang}"><div class="code-bar"><span>{label}</span>{copy}</div>'
                f'<pre><code>{body}</code></pre></div>\n')

    def scene(self, code):
        """Clôture ```scene : contrôle le YAML (contrat SCENE_TYPES, CONTRIBUTING.md) et rend
        une figure que theme/sim/ml/scene.js dessine. Sans JavaScript, la figure garde sa
        légende, sa description et une phrase qui annonce la scène interactive."""
        path = self.path
        err = lambda m: self.problems.error(path, f"scène : {m}")
        warn = lambda m: self.problems.warn(path, f"scène : {m}")
        try:
            spec = yaml.safe_load(code)
        except yaml.YAMLError as exc:
            err(f"YAML invalide : {exc}")
            return ""
        if not isinstance(spec, dict):
            err("une scène est un dictionnaire YAML (type, caption, description, …)")
            return ""
        typ = spec.get("type")
        if typ not in SCENE_TYPES:
            err(f"type « {typ} » inconnu ; types admis : {', '.join(SCENE_TYPES)}")
            return ""
        regle = SCENE_TYPES[typ]
        where = f"{typ}{' « ' + str(spec['id']) + ' »' if spec.get('id') else ''}"
        err = lambda m: self.problems.error(path, f"scène {where} : {m}")
        warn = lambda m: self.problems.warn(path, f"scène {where} : {m}")
        admis = SCENE_COMMUNS | regle["facultatifs"] | {r for req in regle["requis"] for r in req.split("|")}
        inconnus = sorted(set(map(str, spec)) - admis)
        if inconnus:
            err(f"champ(s) non admis pour ce type : {', '.join(inconnus)} ; champs admis : {', '.join(sorted(admis))}")
        for key in SCENE_COMMUNS_REQUIS + regle["requis"]:
            alts = key.split("|")
            present = [k for k in alts if k in spec]
            if not present:
                err(f"champ « {' » ou « '.join(alts)} » obligatoire pour ce type")
            elif len(present) > 1:
                err(f"« {alts[0]} » et « {alts[1]} » s'excluent : un seul des deux")
        texte = lambda v: isinstance(v, str) and bool(v.strip())
        for key in ("caption", "description"):
            if key in spec and not texte(spec[key]):
                err(f"« {key} » est une phrase non vide")
            elif key in spec and URL_RE.search(spec[key]):
                err(f"URL dans « {key} » : les liens se citent dans Sources, marqués #link")

        # Données, et colonnes connues pour contrôler les noms de colonnes.
        noms, cols = [], None
        if "donnees" in spec:
            noms, cols = self.scene_donnees(spec["donnees"], err)
            if noms:
                spec["donnees"] = noms if isinstance(spec["donnees"], list) else noms[0]

        construites = CONSTRUITES.get(self.dom["id"] if self.dom else "", {})

        def colonne(val, key):
            if not texte(val):
                err(f"« {key} » est un nom de colonne")
            elif cols is None:
                return
            elif val in construites:
                manque = [c for c in construites[val] if c not in cols]
                if manque:
                    warn(f"« {key}: {val} » est construite à partir de {', '.join(construites[val])}, "
                         f"absente(s) de {', '.join(noms)} : {', '.join(manque)}")
            elif val not in cols:
                warn(f"« {key}: {val} » n'est pas une colonne de {', '.join(noms)} (colonnes : {', '.join(cols)} ; "
                     f"construites par le moteur : {', '.join(construites) or 'aucune'})")

        for key in ("x", "y", "z"):
            if key in spec:
                colonne(spec[key], key)

        def alterne(key, valide, quoi):
            """Une valeur, ou une liste de 2 valeurs ou plus, distinctes (bouton qui alterne)."""
            v = spec[key]
            vals = v if isinstance(v, list) else [v]
            if isinstance(v, list) and (len(v) < 2 or len(set(map(str, v))) != len(v)):
                err(f"« {key} » en liste alterne entre au moins deux valeurs distinctes")
            for x in vals:
                if not valide(x):
                    err(f"« {key} » : {x!r} n'est pas {quoi}")

        if "semaine" in spec:
            alterne("semaine", lambda x: isinstance(x, int) and not isinstance(x, bool) and x >= 1,
                    "un numéro de semaine (entier à partir de 1)")
        if "couleur" in spec:
            alterne("couleur", texte, "un nom de colonne ou « aucune »")
            for c in spec["couleur"] if isinstance(spec["couleur"], list) else [spec["couleur"]]:
                if texte(c) and c != "aucune":
                    colonne(c, "couleur")
        if "normalisation" in spec:
            alterne("normalisation", lambda x: x in SCENE_NORMALISATIONS, " ou ".join(SCENE_NORMALISATIONS))
        if "log" in spec:
            axes = [a for a in ("x", "y", "z") if a in spec]
            if not isinstance(spec["log"], list) or not spec["log"] or any(a not in axes for a in spec["log"]):
                err(f"« log » liste les axes en échelle logarithmique, parmi ceux de la scène : {', '.join(axes)}")
        if "filtre" in spec:
            self.scene_filtre(spec["filtre"], "filtre", err, colonne)
        if "filtres" in spec:
            f = spec["filtres"]
            if not isinstance(f, list) or len(f) < 2:
                err("« filtres » est une liste d'au moins deux choix {libelle, filtre}")
            else:
                for i, c in enumerate(f, 1):
                    if not isinstance(c, dict) or set(c) - {"libelle", "filtre"} or not texte(c.get("libelle")) \
                            or not isinstance(c.get("filtre"), dict):
                        err(f"filtres, choix {i} : attendu {{libelle: texte, filtre: {{colonne: valeur}}}} "
                            "(un filtre vide {} montre tout)")
                    else:
                        self.scene_filtre(c["filtre"], f"filtres, choix {i}", err, colonne, vide=True)
        if "surligne" in spec:
            s = spec["surligne"]
            if not isinstance(s, dict) or set(s) - {"filtre", "libelle", "bouton"} or not texte(s.get("libelle")) \
                    or "filtre" not in s or ("bouton" in s and not isinstance(s["bouton"], bool)):
                err("« surligne » vaut {filtre: {colonne: valeur}, libelle: texte, bouton: true|false}")
            else:
                self.scene_filtre(s["filtre"], "surligne", err, colonne)
        if "revele" in spec:
            rv = spec["revele"]
            if not isinstance(rv, dict) or set(rv) - {"bouton", "texte", "couleur", "surligne"} \
                    or not texte(rv.get("bouton")) or not ({"texte", "couleur", "surligne"} & set(rv)):
                err("« revele » vaut {bouton: libellé, puis texte, couleur et/ou surligne} : ce qui apparaît "
                    "quand le lecteur appuie, après avoir prédit")
            else:
                if "texte" in rv and not texte(rv["texte"]):
                    err("revele.texte est une phrase non vide")
                if "couleur" in rv:
                    colonne(rv["couleur"], "revele.couleur")
                if "surligne" in rv:
                    self.scene_filtre(rv["surligne"], "revele.surligne", err, colonne)
        if "cote" in spec and spec["cote"] not in ("droite", "gauche"):
            err("« cote » dit de quel côté du seuil la règle crie au bot : droite ou gauche")
        if "extreme" in spec:
            e = spec["extreme"]
            if not isinstance(e, dict) or set(e) != {"valeur", "bouton"} or not texte(e.get("bouton")) \
                    or not isinstance(e.get("valeur"), (int, float)) or isinstance(e.get("valeur"), bool):
                err("« extreme » vaut {valeur: nombre, bouton: libellé} : la valeur extrême ajoutée par un bouton")
        if "pas_a_pas" in spec and not isinstance(spec["pas_a_pas"], bool):
            err("« pas_a_pas » vaut true ou false")
        if "tranches" in spec and not (isinstance(spec["tranches"], int) and not isinstance(spec["tranches"], bool)
                                       and 2 <= spec["tranches"] <= 50):
            err("« tranches » est le nombre de tranches du PSI, un entier de 2 à 50")
        if "reference" in spec and not (isinstance(spec["reference"], int) and not isinstance(spec["reference"], bool)
                                        and spec["reference"] >= 1):
            err("« reference » est la semaine de référence (ses quantiles fixent les tranches)")
        if "hauteur" in spec and not (isinstance(spec["hauteur"], int) and not isinstance(spec["hauteur"], bool)
                                      and 160 <= spec["hauteur"] <= 720):
            err("« hauteur » est un nombre entier de pixels entre 160 et 720")

        # Modèles.
        types_ok = ("kmeans", "dbscan") if typ == "clusters-2d" else SCENE_SUPERVISES
        modeles = []
        if "modele" in spec:
            modeles = [spec["modele"]]
        elif "modeles" in spec:
            m = spec["modeles"]
            maxi = 2 if typ == "frontiere-2d" else 3
            if not isinstance(m, list) or not 2 <= len(m) <= maxi:
                err(f"« modeles » est une liste de 2 à {maxi} modèles, montrés côte à côte")
                m = m if isinstance(m, list) else []
            modeles = m
            for i, x in enumerate(m, 1):
                if isinstance(x, dict) and not texte(x.get("libelle")):
                    err(f"modeles, modèle {i} : « libelle » obligatoire pour distinguer les panneaux")
        for i, m in enumerate(modeles, 1):
            self.scene_modele(m, types_ok, err, colonne, f"modèle {i}" if len(modeles) > 1 else "modele")
        types_presents = [m.get("type") for m in modeles if isinstance(m, dict)]
        if typ == "clusters-2d":
            if spec.get("pas_a_pas") and "kmeans" not in types_presents:
                err("« pas_a_pas » ne vaut que pour k-means")

        # Courbes.
        if typ == "courbe":
            mesure = spec.get("mesure")
            if mesure not in SCENE_MESURES:
                err(f"« mesure » vaut {', '.join(SCENE_MESURES)}")
            if mesure in ("validation", "apprentissage", "pr", "roc"):
                for key in ("donnees", "modele"):
                    if key not in spec:
                        err(f"une courbe « {mesure} » exige « {key} »")
            if mesure == "validation":
                bal = spec.get("balayage")
                hp = SCENE_MODELES.get(types_presents[0], set()) if types_presents else set()
                if not isinstance(bal, dict) or set(bal) != {"param", "valeurs"} or bal.get("param") not in hp \
                        or not isinstance(bal.get("valeurs"), list) or len(bal["valeurs"]) < 2 \
                        or not all(v is None or (isinstance(v, (int, float)) and not isinstance(v, bool))
                                   for v in bal["valeurs"]):
                    err("une courbe de validation exige « balayage » {param: hyperparamètre du modèle "
                        f"({', '.join(sorted(hp)) or '?'}), valeurs: [au moins deux nombres, null = sans limite]}}")
            elif "balayage" in spec:
                err("« balayage » ne sert qu'à mesure: validation")
            if "tailles" in spec:
                ts = spec["tailles"]
                if mesure != "apprentissage":
                    err("« tailles » ne sert qu'à mesure: apprentissage")
                elif not isinstance(ts, list) or len(ts) < 2 or not all(
                        isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v <= 1 for v in ts):
                    err("« tailles » liste les parts du jeu d'apprentissage, des nombres entre 0 et 1")
            if mesure == "chronique":
                se = spec.get("series")
                if not isinstance(se, list) or not se or any(s not in SCENE_SERIES for s in se):
                    err(f"une chronique exige « series », une liste parmi {', '.join(SCENE_SERIES)}")
                else:
                    if "donnees" not in spec:
                        err("une chronique exige « donnees »")
                    if "psi" in se and "x" not in spec:
                        err("la série psi exige « x », la colonne dont on suit la dérive")
                    if {"part_bot", "rappel"} & set(se) and "modele" not in spec:
                        err("les séries part_bot et rappel exigent « modele », le modèle surveillé")
            elif "series" in spec:
                err("« series » ne sert qu'à mesure: chronique")

        # Importances.
        if typ == "barres" and "importance" in spec:
            imp = spec["importance"]
            vals = imp if isinstance(imp, list) else [imp]
            if not vals or any(v not in SCENE_IMPORTANCES for v in vals):
                err(f"« importance » vaut {', '.join(SCENE_IMPORTANCES)}, ou une liste de ces valeurs")
            else:
                for v in vals:
                    if types_presents and not any(t in SCENE_IMPORTANCES[v] for t in types_presents):
                        err(f"l'importance « {v} » demande un modèle {' ou '.join(SCENE_IMPORTANCES[v])}")

        self.scene_curseurs(spec.get("curseurs"), regle["curseurs"], err, typ)
        self.scene_semaines(spec, typ, noms, modeles, err)
        self.scene_filtres_vides(spec, noms, warn)

        sid = spec.get("id")
        id_attr = ""
        taken = self.scene_ids.setdefault(self.dom["id"] if self.dom else "", {})
        if sid is not None:
            sid = str(sid)
            if not ID_RE.match(sid):
                err(f"id invalide « {sid} » (minuscules, chiffres et tirets)")
            elif sid in taken:
                err(f"id « {sid} » déjà pris par une scène de {rel(taken[sid])} (unique dans le domaine)")
            else:
                taken[sid] = path
                id_attr = f' id="scene-{sid}"'
        if "lie_a" in spec:
            if not (texte(spec["lie_a"]) and ID_RE.match(spec["lie_a"])) or spec["lie_a"] == sid:
                err("« lie_a » est l'id d'une autre scène de la même page, dont le curseur est partagé")
            else:
                self.scene_liens.append((path, spec["lie_a"], where))
        data_attr = f' data-donnees="{html.escape(" ".join(noms))}"' if noms else ""
        self.nscenes += 1
        attrs = html.escape(json.dumps(spec, ensure_ascii=False, default=str), quote=True)
        desc = spec.get("description") if texte(spec.get("description")) else ""
        cap = spec.get("caption") if texte(spec.get("caption")) else ""
        return (f"<figure class=\"scene scene-{typ}\"{id_attr} data-scene='{attrs}' data-scene-type=\"{typ}\"{data_attr}>"
                f'<div class="scene-stage" data-scene-stage><div class="scene-repli"><span class="scene-kind">'
                f'Scène interactive · {regle["libelle"]}</span><p class="scene-desc">{html.escape(desc)}</p>'
                f'<p class="scene-js">Elle se manipule avec JavaScript.</p></div></div>'
                f'<figcaption>{self.md.renderInline(cap)}</figcaption></figure>\n')

    def scene_tables(self, noms):
        """Tables (colonnes, lignes) des jeux cités, pour ceux qui sont en lignes."""
        did = self.dom["id"] if self.dom else ""
        out = []
        for nom in noms:
            entree = DONNEES.get((did, nom))
            if entree is not None:
                cols, lignes = table_de(entree["data"])
                if cols is not None:
                    out.append((cols, lignes))
        return out

    def scene_semaines(self, spec, typ, noms, modeles, err):
        """Toute semaine dont la scène a besoin doit être dans ses données : semaines affichées,
        semaine d'apprentissage des modèles, référence d'une dérive, semaine 1 d'une chronique
        (référence du PSI) ; une dérive et une chronique comparent au moins deux semaines."""
        tables = self.scene_tables(noms)
        if not tables or len(tables) != len(noms) or not all("semaine" in c for c, _ in tables):
            return
        dispo = {r[c.index("semaine")] for c, lignes in tables for r in lignes}
        besoins = []
        sem = spec.get("semaine")
        for s in sem if isinstance(sem, list) else [sem]:
            if isinstance(s, int) and not isinstance(s, bool):
                besoins.append((s, "affichée (« semaine »)"))
        for m in modeles:
            if isinstance(m, dict) and isinstance(m.get("entraine_sur"), int):
                besoins.append((m["entraine_sur"], "d'apprentissage du modèle (« entraine_sur »)"))
        if typ == "derive":
            ref = spec.get("reference", 1)
            if isinstance(ref, int):
                besoins.append((ref, "de référence de la dérive (« reference »)"))
        if spec.get("mesure") == "chronique":
            besoins.append((1, "de référence de la chronique (PSI et modèle surveillé)"))
        for s, quoi in besoins:
            if s not in dispo:
                err(f"la semaine {s} {quoi} n'est pas dans « donnees » ({', '.join(noms)} : "
                    f"semaine(s) {', '.join(map(str, sorted(dispo)))}) ; ajoute le jeu de cette semaine")
        if (typ == "derive" or spec.get("mesure") == "chronique") and len(dispo) < 2:
            err(f"une scène {'derive' if typ == 'derive' else 'chronique'} compare deux semaines : "
                f"« donnees » n'en couvre qu'une ({', '.join(noms)})")

    def scene_filtres_vides(self, spec, noms, warn):
        """Un filtre (filtre, filtres, surligne, revele.surligne) qui ne sélectionne aucune ligne
        des jeux cités est presque toujours une faute de frappe ou de type (session_id entier)."""
        tables = self.scene_tables(noms)
        if not tables:
            return
        construites = CONSTRUITES.get(self.dom["id"] if self.dom else "", {})
        filtres = [("filtre", spec.get("filtre"))]
        filtres += [(f"filtres « {c.get('libelle')} »", c.get("filtre")) for c in spec.get("filtres") or [] if isinstance(c, dict)]
        if isinstance(spec.get("surligne"), dict):
            filtres.append(("surligne", spec["surligne"].get("filtre")))
        if isinstance(spec.get("revele"), dict):
            filtres.append(("revele.surligne", spec["revele"].get("surligne")))
        egal = lambda v, w: v == w and isinstance(v, str) == isinstance(w, str)
        for where, f in filtres:
            if not isinstance(f, dict) or not f or any(k in construites for k in f):
                continue
            if not all(k in cols for k in f for cols, _ in tables):
                continue
            n = 0
            for cols, lignes in tables:
                idx = {k: cols.index(k) for k in f}
                for r in lignes:
                    if all(any(egal(r[idx[k]], w) for w in (v if isinstance(v, list) else [v])) for k, v in f.items()):
                        n += 1
            if n == 0:
                types = {k: sorted({type(r[cols.index(k)]).__name__ for cols, lignes in tables for r in lignes[:200]}) for k in f}
                warn(f"« {where} » {f} ne sélectionne aucune ligne de {', '.join(noms)} "
                     f"(types des colonnes : {', '.join(f'{k} {"/".join(v)}' for k, v in types.items())})")

    @staticmethod
    def scene_filtre(f, where, err, colonne, vide=False):
        scal = lambda v: isinstance(v, (str, int, float, bool))
        if not isinstance(f, dict) or (not f and not vide):
            err(f"« {where} » est un dictionnaire {{colonne: valeur ou liste de valeurs}}")
            return
        for k, v in f.items():
            colonne(k, f"{where} (colonne)")
            if not (scal(v) or (isinstance(v, list) and v and all(scal(x) for x in v))):
                err(f"« {where} » : la valeur de « {k} » est une valeur ou une liste de valeurs")

    @staticmethod
    def scene_modele(m, types_ok, err, colonne, where):
        if not isinstance(m, dict):
            err(f"« {where} » est un dictionnaire {{type, hyperparamètres…}}")
            return
        t = m.get("type")
        if t not in types_ok:
            err(f"{where} : type « {t} » non admis ici ; types admis : {', '.join(types_ok)}")
            return
        extra = sorted(set(map(str, m)) - SCENE_MODELE_COMMUNS - SCENE_MODELES[t])
        if extra:
            err(f"{where} : champ(s) non admis pour {t} : {', '.join(extra)} ; admis : "
                + ", ".join(sorted(SCENE_MODELE_COMMUNS | SCENE_MODELES[t])))
        ent = lambda v, lo=1: isinstance(v, int) and not isinstance(v, bool) and v >= lo
        pos = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0
        checks = {"C": (pos, "un nombre positif"), "max_depth": (lambda v: v is None or ent(v), "un entier ≥ 1, ou null (sans limite)"),
                  "n_estimators": (ent, "un entier ≥ 1"), "min_samples_leaf": (ent, "un entier ≥ 1"),
                  "k": (ent, "un entier ≥ 1"), "eps": (pos, "un nombre positif"), "min_samples": (ent, "un entier ≥ 1"),
                  "class_weight": (lambda v: v in (None, "balanced"), "null ou balanced"),
                  "init": (lambda v: v in ("k-means++", "premiers") or (isinstance(v, list) and v), "k-means++, premiers ou une liste de centres"),
                  "entraine_sur": (ent, "un numéro de semaine"),
                  "libelle": (lambda v: isinstance(v, str) and v.strip(), "un texte")}
        for k, v in m.items():
            if k in checks and not checks[k][0](v):
                err(f"{where} : « {k} » doit être {checks[k][1]}")
        if "colonnes" in m:
            if not isinstance(m["colonnes"], list) or not m["colonnes"]:
                err(f"{where} : « colonnes » liste les colonnes d'entrée du modèle")
            else:
                for c in m["colonnes"]:
                    colonne(c, f"{where}.colonnes")

    @staticmethod
    def scene_curseurs(curseurs, params, err, typ):
        if curseurs is None:
            return
        if not params:
            err(f"le type {typ} n'a pas de curseur")
            return
        if not isinstance(curseurs, list) or not curseurs:
            err("« curseurs » est une liste non vide de {param, libelle, min, max, pas, valeur} ou {param, libelle, valeurs, valeur}")
            return
        nombre = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        vus = set()
        for i, c in enumerate(curseurs, 1):
            where = f"curseur {i}"
            if not isinstance(c, dict):
                err(f"{where} : attendu un dictionnaire")
                continue
            extra = sorted(set(map(str, c)) - SCENE_CURSEUR_KEYS)
            if extra:
                err(f"{where} : champ(s) inconnu(s) {', '.join(extra)} ; champs admis : " + ", ".join(sorted(SCENE_CURSEUR_KEYS)))
            if c.get("param") not in params:
                err(f"{where} : « param » vaut, pour le type {typ} : {', '.join(sorted(params))}")
            elif c["param"] in vus:
                err(f"{where} : deux curseurs sur « {c['param']} »")
            vus.add(c.get("param"))
            if not (isinstance(c.get("libelle"), str) and c["libelle"].strip()):
                err(f"{where} : « libelle » obligatoire, c'est ce que le lecteur d'écran annonce")
            if "valeurs" in c:
                vals = c["valeurs"]
                if {"min", "max", "pas"} & set(c):
                    err(f"{where} : « valeurs » (positions fixes) exclut min, max et pas")
                if not isinstance(vals, list) or len(vals) < 2 or not all(v is None or nombre(v) for v in vals):
                    err(f"{where} : « valeurs » liste au moins deux positions (nombres, null = sans limite)")
                elif "valeur" in c and c["valeur"] not in vals:
                    err(f"{where} : « valeur » (position de départ) est l'une des « valeurs »")
                continue
            lo, hi = c.get("min"), c.get("max")
            if not (nombre(lo) and nombre(hi) and lo < hi):
                err(f"{where} : « min » et « max » sont deux nombres, min < max (ou « valeurs » pour des positions fixes)")
                continue
            if "pas" in c and not (nombre(c["pas"]) and c["pas"] > 0):
                err(f"{where} : « pas » est un nombre positif")
            if "valeur" in c and not (nombre(c["valeur"]) and lo <= c["valeur"] <= hi):
                err(f"{where} : « valeur » (position de départ) est un nombre entre min et max")

    def scene_donnees(self, donnees, err):
        """Un nom ou une liste de noms de fichiers de content/<domaine>/donnees/, avec ou sans
        « .json ». Rend (noms sans extension, colonnes communes connues ou None), et garde le
        JSON de chaque jeu pour l'embarquer dans la page."""
        liste = donnees if isinstance(donnees, list) else [donnees]
        if not liste or len(liste) > 4 or not all(isinstance(n, str) and n.strip() for n in liste):
            err("« donnees » nomme un fichier de content/<domaine>/donnees/, ou une liste de 1 à 4 fichiers")
            return [], None
        did = self.dom["id"] if self.dom else ""
        ddir = (self.dom["dir"] if self.dom else CONTENT) / "donnees"
        noms, sets = [], []
        for nom in liste:
            nom = nom.strip()
            nom = nom[:-5] if nom.endswith(".json") else nom
            f = ddir / f"{nom}.json"
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", nom) or not f.is_file():
                dispo = sorted(p.stem for p in ddir.glob("*.json")) if ddir.is_dir() else []
                err(f"jeu de données « {nom} » introuvable dans {rel(ddir)}/"
                    + (f" ; disponibles : {', '.join(dispo)}" if dispo else " (dossier vide ou absent)"))
                continue
            if (did, nom) not in DONNEES:
                try:
                    data = json.loads(f.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, UnicodeDecodeError) as exc:
                    err(f"{rel(f)} n'est pas un JSON valide : {exc}")
                    continue
                DONNEES[(did, nom)] = {"nom": nom, "path": f, "data": data,
                                       "json": Markup(json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"))}
            noms.append(nom)
            sets.append(colonnes_de(DONNEES[(did, nom)]["data"]))
        # Colonnes connues : l'union des jeux, si chacun déclare les siennes ; sinon inconnues.
        if not sets or any(s is None for s in sets):
            return noms, None
        return noms, list(dict.fromkeys(c for s in sets for c in s))

    def inline(self, text):
        return Markup(self.md.renderInline(text))

    def render(self, text, path, shift=1):
        self.path = path

        def xref(m):
            qid = m.group(1)
            if qid not in self.titles:
                self.problems.error(path, f"renvoi [[{qid}]] vers une question, un épisode ou un module du Labo ML qui n'existe pas")
                return m.group(0)
            return f"KBXREF{qid.replace('-', 'Z9Z')}KBEND"
        parts, fence = [], None
        for line in text.split("\n"):
            m = FENCE_RE.match(line)
            if m:
                if fence is None:
                    fence = m.group(1)[0] * 3
                elif line.startswith(fence) and not m.group(2).strip():
                    fence = None
                parts.append(line)
            else:
                parts.append(line if fence else XREF_RE.sub(xref, line))
        out = self.md.render("\n".join(parts))

        def unref(m):
            qid = m.group(1).replace("Z9Z", "-")
            return f'<a class="xref" href="kb:{qid}">{self.md.renderInline(self.titles[qid])}</a>'
        out = re.sub(r"KBXREF([A-Za-z0-9]+)KBEND", unref, out)
        if shift:
            out = re.sub(r"<(/?)h([1-5])>", lambda m: f"<{m.group(1)}h{min(6, int(m.group(2)) + shift)}>", out)
        return Markup(out)


def colonnes_de(data):
    """Colonnes d'un jeu de données si sa forme les donne : liste d'objets, ou objet qui porte
    « colonnes » (liste de noms) ou une liste d'objets sous « lignes », « sessions » ou
    « donnees ». Rend None si la forme ne permet pas de le savoir."""
    if isinstance(data, list) and data and isinstance(data[0], dict):
        return list(data[0])
    if isinstance(data, dict):
        if isinstance(data.get("colonnes"), list) and all(isinstance(c, str) for c in data["colonnes"]):
            return data["colonnes"]
        for key in ("lignes", "sessions", "donnees"):
            rows = data.get(key)
            if isinstance(rows, list) and rows and isinstance(rows[0], dict):
                return list(rows[0])
    return None


def table_de(data):
    """(noms de colonnes, lignes en listes) d'un jeu en lignes ({colonnes, lignes} ou liste
    d'objets), sinon (None, None)."""
    if isinstance(data, dict) and isinstance(data.get("colonnes"), list) and isinstance(data.get("lignes"), list) \
            and all(isinstance(c, str) for c in data["colonnes"]):
        noms = data["colonnes"]
        if all(isinstance(r, list) for r in data["lignes"]):
            return noms, data["lignes"]
        if all(isinstance(r, dict) for r in data["lignes"]):
            return noms, [[r.get(c) for c in noms] for r in data["lignes"]]
    elif isinstance(data, list) and data and all(isinstance(r, dict) for r in data):
        noms = list(data[0])
        return noms, [[r.get(c) for c in noms] for r in data]
    return None, None


def parse_sources(text, path, problems, allowed):
    items, cur = [], None
    for line in text.strip().split("\n"):
        if not line.strip():
            continue
        m = LINK_RE.match(line)
        if m:
            url, note = m.group(1), m.group(2).strip()
            host = urlparse(url).netloc.lower()
            if not url.startswith("https://"):
                problems.error(path, f"source non https : {url}")
            elif allowed and not any(host == d or host.endswith("." + d) for d in allowed):
                problems.error(path, f"domaine absent de sources_admises dans domaine.yml : {host}")
            cur = {"url": url, "note": note}
            items.append(cur)
        elif line.startswith("  ") and cur:
            cur["note"] += " " + line.strip()
        else:
            problems.error(path, f"ligne de source mal formée (attendu « - #link URL — ce que la page établit ») : {line.strip()[:70]}")
    if not items:
        problems.error(path, "la section Sources ne contient aucun lien marqué #link")
    return items


def check_prose(text, path, problems, where):
    for line in strip_code(text).split("\n"):
        if LINK_RE.match(line):
            continue
        for url in URL_RE.findall(line):
            problems.error(path, f"URL hors de la section Sources ({where}) : {url} ; "
                                 "les liens se citent dans Sources, marqués #link")


def check_flags(text, path, problems, where):
    explained = " ".join(re.findall(r"`([^`]+)`", strip_fences_only(text)))
    for lang, code in fences(text):
        if lang != "bash":
            continue
        for flag in flags_of(code):
            if not re.search(r"(?<![\w-])" + re.escape(flag) + r"(?![\w-])", explained):
                problems.error(path, f"option {flag} utilisée dans un bloc bash ({where}) mais expliquée "
                                     "nulle part dans la section ; cite-la entre accents graves avec son rôle")


def strip_fences_only(text):
    out, fence = [], None
    for line in text.split("\n"):
        m = FENCE_RE.match(line)
        if m:
            if fence is None:
                fence = m.group(1)[0] * 3
            elif line.startswith(fence) and not m.group(2).strip():
                fence = None
            continue
        if fence is None:
            out.append(line)
    return "\n".join(out)


# -------------------------------------------------------------------------- chargement

ETATS = ("actif", "a-venir")
PAGE_LABELS = {
    "accueil": "Chapitres",
    "parcours": "Parcours",
    "questions": "Toutes les questions",
    "labo": "Simulateur réseau",
    "chaines": "Chaînes",
    "entretiens": "Entretiens blancs",
    "simulateur": "Entretien simulé",
    "glossaire": "Glossaire",
    "methode": "Méthode",
    "sources": "Sources",
}
CHAIN_NODE_TYPES = ("source", "config", "geste", "objet", "acteur", "externe", "paquet")
CHAIN_LINK_TYPES = ("envoie", "repond", "lit", "cree", "declenche", "encapsule", "configure")
CHAIN_KEYS = {"id", "titre", "resume", "colonnes", "noeuds", "liens", "pannes", "verifie"}
COL_KEYS = {"id", "titre", "sous_titre"}
NODE_KEYS = {"id", "col", "type", "titre", "sous", "lignes", "voir", "voir_options"}
LINK_KEYS = {"de", "a", "type", "label", "etape", "recit"}
PANNE_KEYS = {"id", "titre", "casse", "symptome", "diagnostic", "explication", "diagnostic_options", "aval"}
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
# Simulateurs : labo_moteur de domaine.yml → dossier des fichiers sous theme/ et sous
# docs/assets/ (engine.js, ui.js, sim.css). theme/sim/core.js, commun à tous, va dans
# docs/assets/sim/core.js. Libellé et chapeau par défaut de la page labo, si domaine.yml ne
# donne pas labo_libelle ou labo_chapeau.
LABO_MOTEURS = {"reseau": "sim/", "linux": "sim/linux/", "ml": "sim/ml/"}
LABO_LIBELLES = {"reseau": "Simulateur réseau", "linux": "Simulateur Linux", "ml": "Labo ML"}
LABO_CHAPEAUX = {
    "reseau": "Tu construis, tu configures, tu envoies un paquet. Quand l'objectif échoue, le "
              "simulateur montre où le trajet casse et quel type d'erreur tu as commise, avec des "
              "indices de plus en plus précis, sans jamais donner la valeur attendue.",
    "linux": "Tu modifies un système simulé et tu observes ce qu'il fait. Quand l'objectif échoue, "
             "le simulateur montre où ça casse et quel type d'erreur tu as commise, avec des "
             "indices de plus en plus précis, sans jamais donner la valeur attendue.",
    "ml": "Tu répares un modèle : tu choisis les features, le découpage, la normalisation, le seuil "
          "ou la régularisation, et le modèle est recalculé sous tes yeux. Quand l'objectif échoue, "
          "le labo montre où le raisonnement casse et quel type d'erreur tu as commise, avec des "
          "indices de plus en plus précis, sans jamais donner la valeur attendue.",
}
# Identifiants internes d'une chaîne (colonnes, nœuds, pannes) : sans espace, « : » ni « > »,
# qui servent de séparateurs dans « noeud:id » et « lien:de>a ».
NODE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")


def read_yaml(path, problems):
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        problems.error(path, f"YAML invalide : {exc}")
        return None


def load_site(problems):
    path = CONTENT / "site.yml"
    site = read_yaml(path, problems) or {}
    for key in ("nom", "description", "accroche", "depot", "domaines"):
        if not site.get(key):
            problems.error(path, f"champ « {key} » manquant")
    site.setdefault("polices", "")
    domains = []
    seen = set()
    for did in site.get("domaines") or []:
        did = str(did)
        dpath = CONTENT / did / "domaine.yml"
        if did in seen:
            problems.error(path, f"domaine « {did} » listé deux fois")
            continue
        seen.add(did)
        if not dpath.exists():
            problems.error(path, f"le domaine « {did} » n'a pas de fichier content/{did}/domaine.yml")
            continue
        dom = read_yaml(dpath, problems) or {}
        dom["path"], dom["dir"] = dpath, dpath.parent
        if str(dom.get("id", "")) != did:
            problems.error(dpath, f"id « {dom.get('id')} » différent du nom du dossier « {did} »")
        dom["id"] = did
        for key in ("onglet", "etat", "accent", "titre", "description"):
            if not dom.get(key):
                problems.error(dpath, f"champ « {key} » manquant")
        if dom.get("etat") not in ETATS:
            problems.error(dpath, "etat doit valoir actif ou a-venir")
        for key in ("accent", "accent_sombre"):
            if dom.get(key) and not COLOR_RE.match(str(dom[key])):
                problems.error(dpath, f"{key} doit être une couleur #rrggbb")
        dom.setdefault("accent_sombre", dom.get("accent", "#888888"))
        dom.setdefault("icone", "")
        dom.setdefault("sujet", str(dom.get("titre", did)))
        dom.setdefault("commande_table", f"ls content/{did}/")
        # « pages » de domaine.yml : l'ordre de la sous-navigation. Gardé à part, car
        # dom["pages"] désigne ensuite les pages Markdown du dossier pages/.
        dom["nav_pages"] = [str(p) for p in dom.pop("pages", None) or list(PAGE_LABELS)[1:]]
        unknown = [p for p in dom["nav_pages"] if p not in PAGE_LABELS]
        if unknown:
            problems.error(dpath, f"pages inconnues : {', '.join(map(str, unknown))} ; pages admises : "
                                  + ", ".join(list(PAGE_LABELS)[1:]))
        if dom.get("labo_moteur") is not None and dom["labo_moteur"] not in LABO_MOTEURS:
            problems.error(dpath, f"labo_moteur doit valoir {' ou '.join(LABO_MOTEURS)}")
        for key in ("labo_libelle", "labo_chapeau"):
            if dom.get(key) is not None and not (isinstance(dom[key], str) and dom[key].strip()):
                problems.error(dpath, f"{key} doit être un texte non vide")
        if dom.get("etat") == "a-venir" and not dom.get("programme"):
            problems.error(dpath, "un domaine à venir annonce son « programme » (liste de thèmes)")
        domains.append(dom)
    return site, domains


def load_versions(dom):
    dom["k8s"], dom["kind"] = "", ""
    venv = dom.get("versions_env")
    if not venv or not (ROOT / venv).exists():
        return
    versions = {}
    for line in (ROOT / venv).read_text().split("\n"):
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            versions[k] = v
    if versions.get("NODE_IMAGE") and ":" in versions["NODE_IMAGE"]:
        dom["k8s"] = versions["NODE_IMAGE"].split(":")[1].split("@")[0]
    dom["kind"] = versions.get("KIND_VERSION", "")


def load_questions_raw(dom, problems, titles, ids):
    """Première passe : chapitres et en-têtes des questions, sans rendu."""
    ddir = dom["dir"]
    chapters, raw = [], []
    num = 0
    for pi, part in enumerate(dom.get("parties") or [], 1):
        part["num"] = pi
        part["chapters"], part["prevus"] = [], []
        for slug in part.get("chapitres") or []:
            cdir = ddir / slug
            files = sorted(p for p in cdir.glob("*.md") if not p.name.startswith("_")) if cdir.is_dir() else []
            if not files:
                prevu = (dom.get("prevu") or {}).get(slug)
                part["prevus"].append({"slug": slug, "titre": str(prevu or slug)})
                continue
            num += 1
            cpath = cdir / "_chapitre.md"
            if not cpath.exists():
                problems.error(cdir, "il manque _chapitre.md")
                continue
            meta, body = read_front(cpath, problems)
            for key in ("titre", "resume", "objectifs"):
                if not meta.get(key):
                    problems.error(cpath, f"champ « {key} » manquant dans l'en-tête")
            check_prose(body, cpath, problems, "introduction")
            ch = {"slug": slug, "page": f"c-{slug}", "num": num, "part": part, "path": cpath,
                  "titre": str(meta.get("titre", slug)), "resume": str(meta.get("resume", "")),
                  "objectifs": [objectif_texte(o, cpath, problems) for o in meta.get("objectifs") or []], "body": body,
                  "questions": [], "dom": dom}
            for f in files:
                qmeta, qbody = read_front(f, problems)
                q = {"path": f, "meta": qmeta, "body": qbody, "chapter": ch, "file": f.name, "dom": dom}
                qid = str(qmeta.get("id", ""))
                if not ID_RE.match(qid):
                    problems.error(f, f"id invalide « {qid} » (minuscules, chiffres et tirets)")
                elif qid in ids:
                    problems.error(f, f"id « {qid} » déjà pris par {rel(ids[qid])} (les id sont uniques dans tout le site)")
                else:
                    ids[qid] = f
                    titles[qid] = str(qmeta.get("titre", qid))
                raw.append(q)
                ch["questions"].append(q)
            chapters.append(ch)
            part["chapters"].append(ch)
    # Un chapitre présent sur disque mais absent des parties serait invisible : on le signale.
    listed = {s for p in dom.get("parties") or [] for s in p.get("chapitres") or []}
    for cdir in sorted(ddir.iterdir()):
        if cdir.is_dir() and re.match(r"^\d\d-", cdir.name) and cdir.name not in listed and any(cdir.glob("*.md")):
            problems.error(cdir, "chapitre absent des « parties » de domaine.yml : il ne serait pas publié")
    dom["chapters"], dom["raw_questions"] = chapters, raw


def load_parcours_raw(dom, problems, titles, ids):
    """Première passe du parcours : en-têtes des épisodes et réservation de leurs id (uniques
    dans tout le site, comme ceux des questions ; [[id]] mène à l'épisode)."""
    pdir = dom["dir"] / "parcours"
    raw = []
    for f in sorted(pdir.glob("*.md")) if pdir.is_dir() else []:
        if f.name.startswith("_"):
            continue
        meta, body = read_front(f, problems)
        eid = str(meta.get("id", ""))
        m = EP_FILE_RE.match(f.name)
        if not ID_RE.match(eid):
            problems.error(f, f"id invalide « {eid} » (minuscules, chiffres et tirets)")
        elif eid in ids:
            problems.error(f, f"id « {eid} » déjà pris par {rel(ids[eid])} (les id sont uniques dans tout le site)")
        else:
            ids[eid] = f
            titles[eid] = str(meta.get("titre", eid))
        if not m or m.group(1) != eid:
            problems.error(f, f"le fichier d'un épisode s'appelle <id>.md, ici {eid or '<id>'}.md")
        raw.append({"path": f, "meta": meta, "body": body, "id": eid, "dom": dom})
    dom["raw_episodes"] = raw


def labo_route(moteur):
    """Préfixe des routes internes d'un simulateur : #/m/… pour le réseau, #/<moteur>/… sinon."""
    return "/m/" if moteur == "reseau" else f"/{moteur}/"


def load_labo_raw(dom, problems, titles, ids):
    """Première passe des modules du Labo ML : leur id rejoint les id du site, si bien qu'un
    épisode ou une question écrit [[id-du-module]] pour ouvrir le module dans le labo (titre du
    lien : celui du module). Les erreurs de forme du module sont signalées par load_labo."""
    if dom.get("labo_moteur") != "ml":
        return
    ldir = dom["dir"] / "labo"
    for f in sorted(ldir.glob("*.yml")) if ldir.is_dir() else []:
        try:
            data = yaml.safe_load(f.read_text(encoding="utf-8"))
        except yaml.YAMLError:
            continue
        if not isinstance(data, dict):
            continue
        mid, titre = str(data.get("id") or ""), data.get("titre")
        if not ID_RE.match(mid) or not titre:
            continue
        if mid in ids:
            problems.error(f, f"id de module « {mid} » déjà pris par {rel(ids[mid])} (les id sont uniques dans tout le site)")
        else:
            ids[mid] = f
            titles[mid] = str(titre)


def episodes_prevus(dom, problems):
    """Le champ « episodes » de domaine.yml : {id: titre provisoire}, dans l'ordre de lecture."""
    prevus = dom.get("episodes")
    if prevus is None:
        return {}
    if not isinstance(prevus, dict):
        problems.error(dom["path"], "« episodes » est un dictionnaire {id: titre provisoire}, dans l'ordre du parcours")
        return {}
    out = {}
    for k, v in prevus.items():
        if not ID_RE.match(str(k)) or not isinstance(v, str) or not v.strip():
            problems.error(dom["path"], f"episodes : entrée mal formée « {k} » (attendu id: \"titre\")")
            continue
        out[str(k)] = v.strip()
    return out


def load_construites(dom, problems):
    """colonnes_construites de domaine.yml : {nom: [colonnes sources]}. Si le moteur ML existe,
    la liste des noms doit être celle de sa table CONSTRUITES."""
    raw = dom.get("colonnes_construites")
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        problems.error(dom["path"], "« colonnes_construites » est un dictionnaire {nom: [colonnes sources]}")
        return {}
    out = {}
    for nom, src in raw.items():
        if not isinstance(src, list) or not src or not all(isinstance(c, str) and c.strip() for c in src):
            problems.error(dom["path"], f"colonnes_construites : « {nom} » liste ses colonnes sources (au moins une)")
            continue
        out[str(nom)] = [str(c) for c in src]
    moteur = THEME / SCENE_DOSSIER / "engine.js"
    if out and moteur.exists():
        m = CONSTRUITES_RE.search(moteur.read_text(encoding="utf-8"))
        if m:
            noms = set(re.findall(r"['\"]([^'\"]+)['\"]", m.group(1)))
            if noms != set(out):
                problems.warn(dom["path"], "colonnes_construites ne correspond pas à CONSTRUITES de "
                                           f"{rel(moteur)} : domaine.yml {sorted(out)}, moteur {sorted(noms)}")
    return out


def build_parcours(dom, r, problems, allowed):
    """Seconde passe : contrôle et rendu des épisodes, puis la frise (épisodes écrits et
    épisodes annoncés dans domaine.yml), les prérequis et les liens précédent / suivant."""
    matrice = dom.get("matrice_critique")
    if matrice is not None and (not isinstance(matrice, list) or not matrice
                                or not all(isinstance(x, str) and x.strip() for x in matrice)):
        problems.error(dom["path"], "« matrice_critique » est une liste de questions (des textes)")
        matrice = None
    dom["matrice"] = [str(x) for x in matrice or []]
    nmat = len(dom["matrice"]) or 6
    prevus = episodes_prevus(dom, problems)
    written = []
    for ep in dom.get("raw_episodes") or []:
        build_episode(ep, r, problems, allowed, nmat)
        written.append(ep)
    by_id = {ep["id"]: ep for ep in written}
    frise = []
    if prevus:
        for eid, titre in prevus.items():
            mm = re.match(r"^m(\d+[a-z]?)-", eid)
            frise.append(by_id.get(eid) or {"id": eid, "titre": titre, "titre_html": r.inline(titre), "prevu": True,
                                            "module": mm.group(1).upper() if mm else None})
        for ep in written:
            if ep["id"] not in prevus:
                problems.error(ep["path"], f"épisode « {ep['id']} » absent de « episodes » dans domaine.yml : "
                                           "tout fichier parcours/<id>.md doit être un id de « episodes », qui "
                                           "fixe l'ordre du parcours")
    else:
        frise = list(written)
    pos = {e["id"]: i for i, e in enumerate(frise)}
    for i, e in enumerate(frise, 1):
        e["rang"], e["total"] = i, len(frise)
    for ep in written:
        ep["prereq"] = []
        for pid in ep["prerequis"]:
            if pid not in pos:
                problems.error(ep["path"], f"prérequis « {pid} » inconnu : ni épisode écrit ni épisode annoncé dans domaine.yml")
            elif pid == ep["id"] or (ep["id"] in pos and pos[pid] >= pos[ep["id"]]):
                problems.error(ep["path"], f"prérequis « {pid} » : un prérequis vient avant l'épisode dans le parcours")
            else:
                ep["prereq"].append(frise[pos[pid]])
    ordered = [e for e in frise if not e.get("prevu")] if prevus else written
    for i, ep in enumerate(ordered):
        ep["prev"] = ordered[i - 1] if i > 0 else None
        ep["next"] = ordered[i + 1] if i + 1 < len(ordered) else None
    dom["parcours"], dom["frise"] = ordered, frise if written else []


def build_episode(ep, r, problems, allowed, nmat):
    path, meta = ep["path"], ep["meta"]
    extra = sorted(set(map(str, meta)) - EP_KEYS)
    if extra:
        problems.error(path, f"champ(s) inconnu(s) dans l'en-tête : {', '.join(extra)} ; champs d'un épisode : "
                             + ", ".join(sorted(EP_KEYS)))
    for key in ("titre", "resume", "livrable"):
        if not (isinstance(meta.get(key), str) and meta[key].strip()):
            problems.error(path, f"champ « {key} » manquant ou vide dans l'en-tête")
    ep["titre"] = str(meta.get("titre", ep["id"]))
    ep["titre_html"] = r.inline(ep["titre"])
    ep["titre_plain"] = plain(ep["titre"])
    ep["resume"] = str(meta.get("resume", ""))
    ep["livrable_txt"] = str(meta.get("livrable", ""))
    ep["livrable_html"] = r.inline(ep["livrable_txt"])
    ep["page"] = f"ep-{ep['id']}"
    module = meta.get("module")
    if module is None or isinstance(module, bool) or not EP_MODULE_RE.match(str(module)):
        problems.error(path, "champ « module » manquant ou mal formé : le numéro du module, 1 à 9, suivi au besoin "
                             "d'une lettre majuscule (2A, 2B)")
    ep["module"] = str(module or "?")
    objectifs = meta.get("objectifs")
    if not isinstance(objectifs, list) or not 3 <= len(objectifs) <= 5:
        problems.error(path, "« objectifs » est une liste de trois à cinq objectifs")
        objectifs = objectifs if isinstance(objectifs, list) else []
    ep["objectifs_html"] = [r.inline(objectif_texte(o, path, problems)) for o in objectifs]
    prerequis = meta.get("prerequis", [])
    if prerequis is None:
        prerequis = []
    if not isinstance(prerequis, list):
        problems.error(path, "« prerequis » est une liste d'id d'épisodes (vide pour le premier)")
        prerequis = []
    ep["prerequis"] = [str(x) for x in prerequis]
    qc = meta.get("questions_critiques")
    ok = (isinstance(qc, list) and 1 <= len(qc) <= nmat and len(set(map(str, qc))) == len(qc)
          and all(isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= nmat for n in qc))
    if not ok:
        problems.error(path, f"« questions_critiques » est une liste de 1 à {nmat} numéros distincts de la matrice "
                             f"d'esprit critique, chacun entre 1 et {nmat}")
        qc = [n for n in qc if isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= nmat] if isinstance(qc, list) else []
    ep["questions_critiques"] = sorted(set(qc))

    found, order = {}, []
    for title, text in split_sections(ep["body"]):
        if title is None:
            if text.strip():
                problems.error(path, "du texte précède la première section « ## »")
            continue
        key = EP_SECTION_KEY.get(title)
        if key is None:
            problems.error(path, f"section inconnue « {title} » ; sections d'un épisode, dans l'ordre : "
                                 + ", ".join(t for _, t in EP_SECTIONS))
            continue
        if key in found:
            problems.error(path, f"section « {title} » en double")
        found[key] = text
        order.append(key)
    if order != [k for k, _ in EP_SECTIONS if k in found]:
        problems.error(path, "sections dans le désordre ; ordre attendu : " + ", ".join(t for _, t in EP_SECTIONS))
    for key, title in EP_SECTIONS:
        if not found.get(key, "").strip():
            problems.error(path, f"section obligatoire absente ou vide : « {title} »")
    langs = [lang for lang, _ in fences(found.get("experience", ""))]
    if "python" not in langs or "console" not in langs:
        problems.error(path, "« L'expérience » contient au moins un bloc python (le code lancé dans le conteneur "
                             "de labo) et un bloc console (sa sortie, recopiée telle quelle)")
    if not any(lang == "scene" for _, text in found.items() for lang, _ in fences(text)):
        problems.error(path, "un épisode montre au moins une scène (bloc ```scene)")

    ep["sections"], ep["sources"] = [], []
    words = 0
    for key, title in EP_SECTIONS:
        text = found.get(key)
        if text is None or not text.strip():
            continue
        if key == "sources":
            ep["sources"] = parse_sources(text, path, problems, allowed)
            continue
        check_prose(text, path, problems, title)
        check_flags(text, path, problems, title)
        words += len(re.findall(r"\w+", strip_code(text)))
        rendered = link_glossary(r.render(text, path, shift=0), r.glossary)
        ep["sections"].append({"key": key, "titre": title, "html": rendered, "ancre": f"{ep['id']}-{key}",
                               "temps": EP_TEMPS.index(key) + 1 if key in EP_TEMPS else None})
    ep["minutes"] = max(1, round(words / 200))


def load_domain(dom, problems, titles):
    """Seconde passe : rendu des questions, entretiens, pages, glossaire, chaînes, labo."""
    ddir = dom["dir"]
    allowed = [d.lower() for d in dom.get("sources_admises") or []]
    load_versions(dom)
    r = Renderer(problems)
    r.titles = titles
    dom["glossaire"] = load_glossary(ddir / "glossaire.yml", problems)
    r.glossary = dom["glossaire"]
    chapters = dom["chapters"]
    for ch in chapters:
        ch["intro"] = r.render(ch["body"], ch["path"])
        ch["titre_html"] = r.inline(ch["titre"])
        ch["objectifs_html"] = [r.inline(o) for o in ch["objectifs"]]
    r.dom = dom
    CONSTRUITES[dom["id"]] = load_construites(dom, problems)
    for q in dom["raw_questions"]:
        build_question(q, r, problems, allowed, dom)
    build_parcours(dom, r, problems, allowed)
    for ch in chapters:
        ch["questions"].sort(key=lambda q: (q["niveau"], q["file"]))
        for i, q in enumerate(ch["questions"], 1):
            q["num"] = f"{ch['num']}.{i:02d}"
        levels = [q["niveau"] for q in ch["questions"]]
        ch["lmin"], ch["lmax"] = min(levels), max(levels)

    interviews = []
    edir = ddir / "entretiens"
    for f in sorted(edir.glob("*.md")) if edir.is_dir() else []:
        meta, body = read_front(f, problems)
        for key in ("id", "titre", "profil", "duree", "poste", "resume"):
            if not meta.get(key):
                problems.error(f, f"champ « {key} » manquant dans l'en-tête")
        if meta.get("profil") not in ("mid", "senior"):
            problems.error(f, "profil doit valoir mid ou senior")
        srcs, kept = [], []
        for title, text in split_sections(body):
            if title == "Sources":
                srcs = parse_sources(text, f, problems, allowed)
            else:
                check_prose(text, f, problems, title or "introduction")
                kept.append((f"## {title}\n" if title else "") + text)
        interviews.append({"id": str(meta.get("id", f.stem)), "page": f"e-{meta.get('id', f.stem)}",
                           "titre": str(meta.get("titre", "")), "titre_html": r.inline(str(meta.get("titre", ""))),
                           "profil": meta.get("profil"), "duree": meta.get("duree"),
                           "poste": str(meta.get("poste", "")), "resume": str(meta.get("resume", "")),
                           "html": r.render("\n".join(kept), f), "sources": srcs, "path": f,
                           "ordre": meta.get("ordre", 99)})
    interviews.sort(key=lambda it: (it["ordre"], it["path"].name))

    pages = []
    pdir = ddir / "pages"
    for f in sorted(pdir.glob("*.md")) if pdir.is_dir() else []:
        if f.stem in PAGE_LABELS and f.stem != "methode":
            problems.error(f, f"le nom « {f.stem} » est réservé à une page générée")
            continue
        meta, body = read_front(f, problems)
        srcs, kept = [], []
        for title, text in split_sections(body):
            if title == "Sources":
                srcs = parse_sources(text, f, problems, allowed)
            else:
                check_prose(text, f, problems, title or "introduction")
                kept.append((f"## {title}\n" if title else "") + text)
        pages.append({"page": f.stem, "titre": str(meta.get("titre", f.stem)), "resume": str(meta.get("resume", "")),
                      "html": r.render("\n".join(kept), f), "sources": srcs, "path": f})

    questions = [q for ch in chapters for q in ch["questions"]]
    by_id = {q["id"]: q for q in questions}
    for entry in dom["glossaire"]["entries"]:
        for qid in entry["voir"]:
            if qid not in by_id:
                problems.error(dom["glossaire"]["path"], f"« {entry['terme']} » renvoie vers une question inconnue : {qid}")
        entry["questions"] = [by_id[qid] for qid in entry["voir"] if qid in by_id]
    dom.update(questions=questions, interviews=interviews, pages=pages,
               chaines=load_chains(ddir / "chaines", problems, r),
               labo=load_labo(ddir / "labo", problems))
    labo_renvois_controle(ddir / "labo", dom["labo"], titles, problems)
    dom["nscenes"] = r.nscenes
    ids_scenes = r.scene_ids.get(dom["id"], {})
    for path, cible, where in r.scene_liens:
        if ids_scenes.get(cible) != path:
            problems.error(path, f"scène {where} : « lie_a: {cible} » ne désigne aucune scène de ce fichier")
    labo_defauts(dom)


def labo_defauts(dom):
    """Moteur, libellé et chapeau du simulateur d'un domaine. Un domaine qui a des modules
    de labo sans labo_moteur utilise le simulateur réseau (le cas du Réseau)."""
    moteur = dom.get("labo_moteur")
    if moteur not in LABO_MOTEURS:
        moteur = "reseau" if dom.get("labo") else None
    dom["labo_moteur"] = moteur
    dom["labo_libelle"] = str(dom.get("labo_libelle") or LABO_LIBELLES.get(moteur, LABO_LIBELLES["reseau"])).strip()
    dom["labo_chapeau"] = str(dom.get("labo_chapeau") or LABO_CHAPEAUX.get(moteur, LABO_CHAPEAUX["reseau"])).strip()


def slugify(text):
    text = text.lower()
    for a, b in (("é", "e"), ("è", "e"), ("ê", "e"), ("à", "a"), ("â", "a"), ("ô", "o"), ("î", "i"),
                 ("ï", "i"), ("ù", "u"), ("û", "u"), ("ç", "c"), ("œ", "oe")):
        text = text.replace(a, b)
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def load_glossary(path, problems):
    """Lit le glossaire d'un domaine : une liste de termes avec leur définition."""
    if not path.exists():
        return {"entries": [], "regex": None, "forms": {}, "path": path}
    raw = read_yaml(path, problems) or []
    entries, forms = [], {}
    for item in raw:
        terme = str(item.get("terme", "")).strip()
        definition = str(item.get("definition", "")).strip()
        if not terme or not definition:
            problems.error(path, f"entrée de glossaire sans terme ou sans définition : {item!r}")
            continue
        if len(re.findall(r"\w+", definition)) > 60:
            problems.error(path, f"définition de « {terme} » trop longue : 60 mots au plus")
        if URL_RE.search(definition):
            problems.error(path, f"URL dans la définition de « {terme} » : renvoie plutôt vers une question avec « voir »")
        entry = {"terme": terme, "slug": slugify(terme), "definition": definition,
                 "voir": [str(v) for v in ([item["voir"]] if isinstance(item.get("voir"), str) else item.get("voir") or [])]}
        entries.append(entry)
        for form in [terme] + [str(f) for f in item.get("aussi") or []]:
            if form.lower() in forms:
                problems.error(path, f"forme « {form} » déclarée deux fois dans le glossaire")
            forms[form.lower()] = entry
    entries.sort(key=lambda e: slugify(e["terme"]))
    alternation = "|".join(re.escape(f).replace(r"\ ", r"\s+") for f in sorted(forms, key=len, reverse=True))
    regex = re.compile(r"(?<![\w-])(" + alternation + r")(?![\w-])", re.I) if forms else None
    return {"entries": entries, "regex": regex, "forms": forms, "path": path}


def link_glossary(markup, glossary):
    """Relie à sa définition la première occurrence de chaque terme, hors code et hors liens."""
    if not glossary["regex"]:
        return markup
    seen, out, skip = set(), [], 0
    for part in re.split(r"(<[^>]+>)", str(markup)):
        if part.startswith("<"):
            if re.match(r"<(code|a|pre)\b", part):
                skip += 1
            elif re.match(r"</(code|a|pre)>", part):
                skip = max(0, skip - 1)
            out.append(part)
            continue
        if skip:
            out.append(part)
            continue

        def repl(m):
            entry = glossary["forms"][re.sub(r"\s+", " ", m.group(1).lower())]
            if entry["slug"] in seen:
                return m.group(0)
            seen.add(entry["slug"])
            return (f'<a class="gloss" href="kbg:{entry["slug"]}" '
                    f'title="{html.escape(entry["definition"], quote=True)}">{m.group(0)}</a>')
        out.append(glossary["regex"].sub(repl, part))
    return Markup("".join(out))


VERIFIE = {"cluster": "rejoué sur cluster", "labo": "rejoué en laboratoire", "docs": "appuyé sur la documentation"}


def build_question(q, r, problems, allowed, dom):
    path, meta = q["path"], q["meta"]
    q["id"] = str(meta.get("id", path.stem))
    q["titre"] = str(meta.get("titre", ""))
    if not q["titre"]:
        problems.error(path, "champ « titre » manquant : la question telle que la pose l'intervieweur")
    elif not q["titre"].rstrip().endswith("?") and not meta.get("titre_libre"):
        problems.warn(path, "le titre n'est pas une question (pas de point d'interrogation final)")
    q["titre_html"] = r.inline(q["titre"])
    q["titre_plain"] = plain(q["titre"])
    niveau = meta.get("niveau")
    if niveau not in LEVELS:
        problems.error(path, "champ « niveau » manquant ou hors de 1 à 5")
        niveau = 1
    q["niveau"], q["niveau_nom"] = niveau, LEVELS[niveau]
    q["tags"] = [str(t) for t in meta.get("tags") or []]
    if not q["tags"]:
        problems.error(path, "champ « tags » manquant (une à quatre étiquettes)")
    q["verifie"] = meta.get("verifie")
    if q["verifie"] not in VERIFIE:
        problems.error(path, "champ « verifie » doit valoir cluster, labo ou docs")

    found, order = {}, []
    for title, text in split_sections(q["body"]):
        if title is None:
            if text.strip():
                problems.error(path, "du texte précède la première section « ## »")
            continue
        key = SECTION_KEY.get(title)
        if key is None:
            problems.error(path, f"section inconnue « {title} » ; sections admises : "
                                 + ", ".join(t for _, t, _ in SECTIONS))
            continue
        if key in found:
            problems.error(path, f"section « {title} » en double")
        found[key] = text
        order.append(key)
    expected = [k for k, _, _ in SECTIONS if k in found]
    if order != expected:
        problems.error(path, "sections dans le désordre ; ordre attendu : " + ", ".join(t for k, t, _ in SECTIONS if k in found))
    for key, title, required in SECTIONS:
        if required and not found.get(key, "").strip():
            problems.error(path, f"section obligatoire absente ou vide : « {title} »")
    if q["verifie"] in ("cluster", "labo"):
        langs = [lang for lang, _ in fences(found.get("verifie", ""))]
        if "bash" not in langs or "console" not in langs:
            problems.error(path, f"verifie: {q['verifie']} exige, dans « Vérifie-le toi-même », au moins un bloc bash "
                                 "(la commande) et un bloc console (la sortie relevée)")
    if niveau >= 4 and not found.get("senior", "").strip():
        problems.error(path, "une question de niveau 4 ou 5 exige la section « Ce qui distingue une réponse senior »")

    q["sections"] = []
    q["sources"] = []
    for key, title, _ in SECTIONS:
        text = found.get(key)
        if text is None or not text.strip():
            continue
        if key == "sources":
            q["sources"] = parse_sources(text, path, problems, allowed)
            continue
        check_prose(text, path, problems, title)
        check_flags(text, path, problems, title)
        rendered = r.render(text, path, shift=2)
        if key == "courte":
            rendered = link_glossary(rendered, r.glossary)
        q["sections"].append({"key": key, "titre": title, "html": rendered})
    words = len(re.findall(r"\w+", strip_code(found.get("comprendre", ""))))
    if words < 120:
        problems.warn(path, f"« Comprendre » ne fait que {words} mots : l'explication est-elle développée ?")
    courte = len(re.findall(r"\w+", strip_code(found.get("courte", ""))))
    if courte > 130:
        problems.error(path, f"« Réponse en 30 secondes » fait {courte} mots : 130 au plus, c'est ce qu'on dit à l'oral")


# ----------------------------------------------------------------------------- chaînes

def _str_field(obj, key, path, problems, where, required=True):
    val = obj.get(key)
    if val is None or (isinstance(val, str) and not val.strip()):
        if required:
            problems.error(path, f"{where} : champ « {key} » manquant")
        return ""
    if not isinstance(val, (str, int, float)) or isinstance(val, bool):
        problems.error(path, f"{where} : « {key} » doit être un texte")
        return ""
    return str(val)


def _unknown(obj, known, path, problems, where):
    extra = sorted(set(obj) - known)
    if extra:
        problems.warn(path, f"{where} : champ(s) non prévu(s) par le contrat (PLAN §3) : {', '.join(map(str, extra))}")


def validate_chain(data, path, problems):
    """Contrôle strict d'une chaîne (contrat PLAN §3). Rend True si la chaîne est utilisable."""
    before = len(problems.errors)
    if not isinstance(data, dict):
        problems.error(path, "une chaîne est un dictionnaire YAML (id, titre, resume, colonnes, noeuds, liens, pannes)")
        return False
    _unknown(data, CHAIN_KEYS, path, problems, "chaîne")
    cid = str(data.get("id", ""))
    if not ID_RE.match(cid):
        problems.error(path, f"id invalide « {cid} » (minuscules, chiffres et tirets)")
    elif cid != path.stem:
        problems.error(path, f"id « {cid} » différent du nom de fichier « {path.stem} »")
    _str_field(data, "titre", path, problems, "chaîne")
    _str_field(data, "resume", path, problems, "chaîne")

    def listof(key, required=True):
        val = data.get(key)
        if val is None:
            if required:
                problems.error(path, f"liste « {key} » manquante")
            return []
        if not isinstance(val, list):
            problems.error(path, f"« {key} » doit être une liste")
            return []
        return val

    cols = set()
    for i, c in enumerate(listof("colonnes"), 1):
        where = f"colonne {i}"
        if not isinstance(c, dict):
            problems.error(path, f"{where} : attendu {{id, titre, sous_titre}}")
            continue
        _unknown(c, COL_KEYS, path, problems, where)
        ccid = str(c.get("id", ""))
        if not NODE_ID_RE.match(ccid):
            problems.error(path, f"{where} : id invalide « {ccid} »")
        elif ccid in cols:
            problems.error(path, f"{where} : id « {ccid} » en double")
        cols.add(ccid)
        _str_field(c, "titre", path, problems, f"colonne « {ccid} »")
        _str_field(c, "sous_titre", path, problems, f"colonne « {ccid} »", required=False)
    if not cols:
        problems.error(path, "au moins une colonne est nécessaire")

    nodes = set()
    for i, n in enumerate(listof("noeuds"), 1):
        if not isinstance(n, dict):
            problems.error(path, f"nœud {i} : attendu un dictionnaire")
            continue
        nid = str(n.get("id", ""))
        where = f"nœud « {nid or i} »"
        _unknown(n, NODE_KEYS, path, problems, where)
        if not NODE_ID_RE.match(nid):
            problems.error(path, f"{where} : id invalide (lettres, chiffres, « _ » et « - », sans espace)")
        elif nid in nodes:
            problems.error(path, f"{where} : id en double")
        nodes.add(nid)
        if str(n.get("col", "")) not in cols:
            problems.error(path, f"{where} : colonne « {n.get('col')} » inconnue ; colonnes : {', '.join(sorted(cols))}")
        if n.get("type") not in CHAIN_NODE_TYPES:
            problems.error(path, f"{where} : type « {n.get('type')} » inconnu ; types admis : {', '.join(CHAIN_NODE_TYPES)}")
        _str_field(n, "titre", path, problems, where)
        _str_field(n, "sous", path, problems, where, required=False)
        _str_field(n, "voir", path, problems, where, required=False)
        lignes = n.get("lignes", [])
        if not isinstance(lignes, list):
            problems.error(path, f"{where} : « lignes » doit être une liste de {{k, v}}")
        else:
            for li in lignes:
                if not isinstance(li, dict) or set(li) - {"k", "v"} or "k" not in li or "v" not in li:
                    problems.error(path, f"{where} : ligne mal formée {li!r} ; attendu {{k: …, v: …}}")
    if not nodes:
        problems.error(path, "au moins un nœud est nécessaire")

    links, steps = set(), set()
    for i, l in enumerate(listof("liens"), 1):
        if not isinstance(l, dict):
            problems.error(path, f"lien {i} : attendu un dictionnaire")
            continue
        de, a = str(l.get("de", "")), str(l.get("a", ""))
        where = f"lien {i} ({de} → {a})"
        _unknown(l, LINK_KEYS, path, problems, where)
        for end, val in (("de", de), ("a", a)):
            if val not in nodes:
                problems.error(path, f"{where} : « {end} » vise le nœud inconnu « {val} »")
        if de == a and de:
            problems.error(path, f"{where} : un lien relie deux nœuds différents")
        if l.get("type") not in CHAIN_LINK_TYPES:
            problems.error(path, f"{where} : type « {l.get('type')} » inconnu ; types admis : {', '.join(CHAIN_LINK_TYPES)}")
        _str_field(l, "label", path, problems, where, required=False)
        if "etape" in l:
            et = l["etape"]
            if not isinstance(et, int) or isinstance(et, bool) or et < 1:
                problems.error(path, f"{where} : « etape » doit être un entier supérieur ou égal à 1 (reçu {et!r})")
        # Un même couple peut revenir à des étapes différentes (aller puis retour au cache) ;
        # deux fois à la même étape, c'est un doublon.
        key = (de, a, l.get("etape"))
        if key in steps:
            problems.error(path, f"{where} : lien en double (mêmes nœuds, même étape)")
        steps.add(key)
        links.add((de, a))

    pids = set()
    for i, p in enumerate(listof("pannes", required=False), 1):
        if not isinstance(p, dict):
            problems.error(path, f"panne {i} : attendu un dictionnaire")
            continue
        pid = str(p.get("id", ""))
        where = f"panne « {pid or i} »"
        _unknown(p, PANNE_KEYS, path, problems, where)
        if not NODE_ID_RE.match(pid):
            problems.error(path, f"{where} : id invalide")
        elif pid in pids:
            problems.error(path, f"{where} : id en double")
        pids.add(pid)
        for key in ("titre", "symptome", "diagnostic", "explication"):
            _str_field(p, key, path, problems, where)
        casse = p.get("casse")
        if not isinstance(casse, list) or not casse:
            problems.error(path, f"{where} : « casse » doit être une liste non vide de « noeud:id » ou « lien:de>a »")
            continue
        for ref in casse:
            ref = str(ref)
            m = re.fullmatch(r"noeud:([A-Za-z0-9_-]+)|lien:([A-Za-z0-9_-]+)>([A-Za-z0-9_-]+)", ref)
            if not m:
                problems.error(path, f"{where} : référence « {ref} » mal formée ; attendu « noeud:id » ou « lien:de>a »")
            elif m.group(1) and m.group(1) not in nodes:
                problems.error(path, f"{where} : « {ref} » vise un nœud inconnu")
            elif m.group(2) and (m.group(2), m.group(3)) not in links:
                problems.error(path, f"{where} : « {ref} » vise un lien qui n'existe pas (de {m.group(2)} vers {m.group(3)})")
    return len(problems.errors) == before


def load_chains(cdir, problems, r):
    chains = []
    for f in sorted(cdir.glob("*.yml")) if cdir.is_dir() else []:
        data = read_yaml(f, problems)
        if data is None or not validate_chain(data, f, problems):
            continue
        cols = {c["id"]: c for c in data["colonnes"]}
        chains.append({"id": data["id"], "page": f"chaine-{data['id']}", "titre": str(data["titre"]),
                       "titre_html": r.inline(str(data["titre"])), "resume": str(data["resume"]),
                       "colonnes": [str(c["titre"]) for c in data["colonnes"]],
                       "ncols": len(cols), "nnoeuds": len(data.get("noeuds") or []),
                       "nliens": len(data.get("liens") or []), "npannes": len(data.get("pannes") or []),
                       "netapes": len({l["etape"] for l in data.get("liens") or [] if "etape" in l}),
                       "json": Markup(json.dumps(data, ensure_ascii=False).replace("</", "<\\/")),
                       "path": f})
    return chains


# -------------------------------------------------------------------------------- labo

def load_labo(ldir, problems):
    modules = []
    for f in sorted(ldir.glob("*.yml")) if ldir.is_dir() else []:
        data = read_yaml(f, problems)
        if data is None:
            continue
        if not isinstance(data, dict):
            problems.error(f, "un module de labo est un dictionnaire YAML (id, titre, exercices)")
            continue
        for key in ("id", "titre", "exercices"):
            if not data.get(key):
                problems.error(f, f"module de labo : champ « {key} » manquant")
        if data.get("exercices") is not None and not isinstance(data.get("exercices"), list):
            problems.error(f, "module de labo : « exercices » doit être une liste")
            continue
        if data.get("id") and data.get("titre") and data.get("exercices"):
            modules.append(data)
    ids = [m["id"] for m in modules]
    for mid in {i for i in ids if ids.count(i) > 1}:
        problems.error(ldir, f"id de module de labo en double : {mid}")
    return modules


# Clés d'un exercice qui ne quittent jamais le dépôt : la page n'en reçoit que des empreintes.
LABO_SECRETS = ("solution", "erreurs_typiques", "preuve_moteur")


def labo_renvois(modules):
    """Les [[id]] cités dans la partie publiée des modules de labo (textes de consigne, concept,
    indices, conclusion…), dans l'ordre de première apparition, avec le module qui les cite."""
    vus = {}

    def visite(v, mid):
        if isinstance(v, str):
            for qid in XREF_RE.findall(v):
                vus.setdefault(qid, mid)
        elif isinstance(v, dict):
            for k, x in v.items():
                if k not in LABO_SECRETS:
                    visite(x, mid)
        elif isinstance(v, list):
            for x in v:
                visite(x, mid)
    for m in modules:
        visite(m, m.get("id"))
    return vus


def labo_renvois_controle(ldir, modules, titles, problems):
    """Un [[id]] d'un module de labo doit désigner une question ou un épisode du site, comme
    dans les questions ; l'interface en fait un lien (theme/sim/ml/MODULES.md §8)."""
    for qid, mid in labo_renvois(modules).items():
        if qid not in titles:
            m = next((x for x in modules if x.get("id") == mid), {})
            f = next(iter(sorted(ldir.glob(f"*-{mid}.yml"))), ldir) if ldir.is_dir() else ldir
            problems.error(f, f"renvoi [[{qid}]] vers une question, un épisode ou un module du Labo ML qui n'existe pas (module « {m.get('titre', mid)} »)")


LABO_GROUPES = re.compile(r"^[0-9]{1,3}([ \u00a0\u202f\u2009][0-9]{3})+$")


def labo_canon(v):
    """Forme canonique d'une réponse, identique à core.canon de theme/sim/ui.js : sans
    espaces autour, en minuscules ; un nombre groupé à la française perd ses espaces."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    t = str(v).strip().lower()
    return re.sub(r"[ \u00a0\u202f\u2009]", "", t) if LABO_GROUPES.match(t) else t


def labo_empreinte(mid, eid, cle, valeur):
    """FNV-1a 32 bits sur l'UTF-8, identique à core.empreinte de theme/sim/ui.js."""
    h = 0x811C9DC5
    for b in f"{mid}/{eid}/{cle}={labo_canon(valeur)}".encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def labo_feuilles(sol, prefixe="", out=None):
    """Feuilles scalaires d'une solution, hors du sous-arbre « modifications »."""
    out = {} if out is None else out
    if isinstance(sol, list):
        for i, v in enumerate(sol):
            labo_feuilles(v, f"{prefixe}.{i}" if prefixe else str(i), out)
    elif isinstance(sol, dict):
        for k, v in sol.items():
            if k != "modifications":
                labo_feuilles(v, f"{prefixe}.{k}" if prefixe else str(k), out)
    elif prefixe:
        out[prefixe] = sol
    return out


def public_labo(modules):
    """Copie publiable des modules : sans solution ni erreurs typiques, avec les empreintes
    qui permettent à l'interface de vérifier une réponse sans la connaître."""
    out = []
    for m in modules:
        pm = json.loads(json.dumps(m, ensure_ascii=False, default=str))
        for ex, src in zip(pm.get("exercices") or [], m.get("exercices") or []):
            if not isinstance(ex, dict):
                continue
            if isinstance(src, dict) and "solution" in src:
                ex["empreintes"] = {k: labo_empreinte(m["id"], ex.get("id"), k, v)
                                    for k, v in labo_feuilles(src["solution"]).items()}
            for k in LABO_SECRETS:
                ex.pop(k, None)
        out.append(pm)
    return out


# --------------------------------------------------------------------------- écriture

def link_report():
    path = ROOT / "verification" / "liens.json"
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return None
    return None


def collect_sources(chapters, interviews, pages, episodes=()):
    groups = []
    for ch in chapters:
        seen = {}
        for q in ch["questions"]:
            for s in q["sources"]:
                seen.setdefault(s["url"], {"url": s["url"], "note": s["note"], "refs": []})["refs"].append(q)
        if seen:
            groups.append({"titre": f"{ch['num']}. {ch['titre']}", "items": list(seen.values())})
    seen = {}
    for ep in episodes:
        for s in ep["sources"]:
            seen.setdefault(s["url"], {"url": s["url"], "note": s["note"], "refs": []})["refs"].append(ep)
    if seen:
        groups.insert(0, {"titre": "Le parcours", "items": list(seen.values())})
    extra = {}
    for it in list(interviews) + list(pages):
        for s in it["sources"]:
            extra.setdefault(s["url"], {"url": s["url"], "note": s["note"], "refs": []})
    if extra:
        groups.append({"titre": "Entretiens blancs et méthode", "items": list(extra.values())})
    return groups


def all_links(questions, interviews, pages, episodes=()):
    out = []
    for q in list(questions) + list(episodes):
        out += [(s["url"], rel(q["path"])) for s in q["sources"]]
    for it in list(interviews) + list(pages):
        out += [(s["url"], rel(it["path"])) for s in it["sources"]]
    return out


def domain_nav(dom):
    """Pages de la sous-navigation d'un domaine actif : seulement celles qui ont du contenu."""
    has = {
        "parcours": bool(dom.get("parcours")),
        "questions": bool(dom["questions"]),
        "labo": bool(dom["labo"]),
        "chaines": bool(dom["chaines"]),
        "entretiens": bool(dom["interviews"]),
        "simulateur": bool(dom["questions"]),
        "glossaire": bool(dom["glossaire"]["entries"]),
        "methode": any(p["page"] == "methode" for p in dom["pages"]),
        "sources": bool(dom["questions"] or dom["interviews"] or dom["pages"] or dom.get("parcours")),
    }
    nav = [("accueil", "Chapitres" if dom["questions"] else "Programme")]
    nav += [(p, dom["labo_libelle"] if p == "labo" else PAGE_LABELS[p]) for p in dom["nav_pages"] if has.get(p)]
    # Le parcours, quand un domaine en a un, est la première page de sa sous-navigation.
    return sorted(nav, key=lambda item: item[0] != "parcours")


def domain_views(dom):
    """Liste (page, gabarit, contexte, titre) des pages d'un domaine."""
    if dom["etat"] == "a-venir":
        return [("accueil", "avenir.html", {}, dom["titre"])]
    nav = {p for p, _ in domain_nav(dom)}
    views = [("accueil", "home.html", {}, dom["titre"])]
    if "parcours" in nav:
        views.append(("parcours", "parcours.html", {}, "Parcours"))
        views += [(ep["page"], "episode.html", {"ep": ep}, ep["titre_plain"]) for ep in dom["parcours"]]
    views += [(ch["page"], "chapter.html", {"ch": ch}, f"{ch['num']}. {plain(ch['titre'])}") for ch in dom["chapters"]]
    if "questions" in nav:
        views.append(("questions", "questions.html", {}, "Toutes les questions"))
    if "simulateur" in nav:
        views.append(("simulateur", "simulator.html", {}, "Entretien simulé"))
    if "entretiens" in nav:
        views.append(("entretiens", "interviews.html", {}, "Entretiens blancs"))
        views += [(it["page"], "interview.html", {"it": it}, plain(it["titre"])) for it in dom["interviews"]]
    views += [(p["page"], "page.html", {"p": p}, p["titre"]) for p in dom["pages"]]
    if "glossaire" in nav:
        views.append(("glossaire", "glossary.html", {}, "Glossaire"))
    if "chaines" in nav:
        views.append(("chaines", "chains.html", {}, "Chaînes"))
        views += [(c["page"], "chain.html", {"chain": c}, plain(c["titre"])) for c in dom["chaines"]]
    if "labo" in nav:
        views.append(("labo", "labo.html", {}, dom["labo_libelle"]))
    if "sources" in nav:
        views.append(("sources", "sources.html", {}, "Sources"))
    return views


ES_MODULE_RE = re.compile(r"^\s*(export|import)\s", re.M)


def theme_assets():
    """Fichiers partagés fournis par d'autres modules du thème, s'ils existent déjà.

    « moteurs » : pour chaque simulateur de LABO_MOTEURS, le texte de son engine.js, ui.js
    et sim.css (None si absent) ; « ok » quand le moteur et l'interface existent tous deux.
    Un domaine ne charge que le simulateur de son labo_moteur (voir sim_ctx)."""
    def lire(p):
        return p.read_text(encoding="utf-8") if p.exists() else None
    out = {"chain_css": lire(THEME / "chain.css"), "chain_js": lire(THEME / "chain.js"),
           "sim_core": lire(THEME / "sim" / "core.js")}
    out["chain"] = bool(out["chain_js"])
    out["chain_module"] = bool(out["chain_js"] and ES_MODULE_RE.search(out["chain_js"]))
    out["moteurs"] = {}
    for mid, dossier in LABO_MOTEURS.items():
        d = THEME / dossier
        m = {"id": mid, "dossier": dossier, "css": lire(d / "sim.css"),
             "engine": lire(d / "engine.js"), "ui": lire(d / "ui.js")}
        m["ok"] = bool(m["engine"] and m["ui"] and out["sim_core"])
        # Un fichier écrit comme module ES (export/import en tête de ligne) se charge en type="module".
        m["module"] = any(v and ES_MODULE_RE.search(v) for v in (m["engine"], m["ui"]))
        out["moteurs"][mid] = m
    # Scènes : moteur ML, dessin des scènes et leur feuille de style, chacun facultatif.
    d = THEME / SCENE_DOSSIER
    sc = {"engine": lire(d / "engine.js"), "scene": lire(d / "scene.js"), "css": lire(d / "scene.css")}
    sc["module"] = any(v and ES_MODULE_RE.search(v) for v in (sc["engine"], sc["scene"]))
    out["scenes"] = sc
    return out


SCENE_FIG = '<figure class="scene'
SCENE_SPEC_RE = re.compile(r"data-scene='([^']*)'")
# Colonnes toujours embarquées quand le jeu les a : l'étiquette, le profil et la semaine servent
# aux couleurs, aux modèles et aux bascules de semaine.
DONNEES_TOUJOURS = ("est_bot", "profil", "semaine")


def colonnes_scene(spec):
    """Colonnes qu'une scène lit : axes, couleurs, filtres, surlignage, colonnes des modèles
    (par défaut x et y), plus debut pour une chronique. None : toutes (un modèle sans
    « colonnes » dans une scène sans axes)."""
    cols = set(DONNEES_TOUJOURS)
    cols.update(spec[k] for k in ("x", "y", "z") if isinstance(spec.get(k), str))
    for c in spec.get("couleur") if isinstance(spec.get("couleur"), list) else [spec.get("couleur")]:
        if isinstance(c, str) and c != "aucune":
            cols.add(c)
    rv = spec.get("revele") if isinstance(spec.get("revele"), dict) else {}
    if isinstance(rv.get("couleur"), str):
        cols.add(rv["couleur"])
    filtres = [spec.get("filtre"), rv.get("surligne")]
    filtres += [c.get("filtre") for c in spec.get("filtres") or [] if isinstance(c, dict)]
    if isinstance(spec.get("surligne"), dict):
        filtres.append(spec["surligne"].get("filtre"))
    for f in filtres:
        if isinstance(f, dict):
            cols.update(map(str, f))
    modeles = spec.get("modeles") if isinstance(spec.get("modeles"), list) else [spec.get("modele")]
    axes = [spec[k] for k in ("x", "y") if isinstance(spec.get(k), str)]
    for m in modeles:
        if not isinstance(m, dict):
            continue
        if isinstance(m.get("colonnes"), list):
            cols.update(map(str, m["colonnes"]))
        elif axes:
            cols.update(axes)
        else:
            return None
    if spec.get("mesure") == "chronique":
        cols.add("debut")
    return cols


def donnees_embarquees(entree, cols):
    """JSON embarqué d'un jeu : pour un jeu en lignes ({colonnes, lignes} ou liste d'objets),
    le format colonnaire {"format": "colonnes", "source", "n", "colonnes": {nom: [valeurs]}}
    réduit aux colonnes cols (toutes si None), dans l'ordre du fichier. Les nombres gardent
    la forme la plus courte qui redonne exactement la valeur lue, donc sans perte. Un jeu d'une
    autre forme (plan2d.json) est embarqué tel quel. Voir .cache/sysbank/mlops-format-donnees.md."""
    data = entree["data"]
    noms, lignes = table_de(data)
    if noms is None:
        out = data
    else:
        garde = [i for i, c in enumerate(noms) if cols is None or c in cols]
        out = {"format": "colonnes", "source": entree["nom"], "n": len(lignes),
               "colonnes": {noms[i]: [r[i] if i < len(r) else None for r in lignes] for i in garde}}
    return Markup(json.dumps(out, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"))
SCENE_DATA_RE = re.compile(r'data-donnees="([^"]+)"')
# Jeux que la page du Labo ML embarque toujours, toutes colonnes (theme/sim/ml/MODULES.md §1).
LABO_ML_DONNEES = ("semaine1", "semaine2")


def scene_ctx(html_text, dom_ids, assets, labo_sim=None):
    """Ce qu'une page (ou la page unique) doit charger pour ses scènes : rien si elle n'en a
    pas ; sinon theme/sim/core.js, engine.js et scene.js du moteur ML s'ils existent (sans
    recharger ce que la page labo charge déjà) et chaque jeu de données cité, une fois.
    html_text : le HTML principal ; dom_ids : les domaines dont il peut citer des données.
    La page du Labo ML (labo_sim de moteur ml) charge aussi scene.js et embarque toujours les
    jeux de LABO_ML_DONNEES en entier : ses exercices jugent sur toutes les colonnes."""
    labo_ml = bool(labo_sim and labo_sim.get("ok") and labo_sim.get("moteur") == "ml")
    if SCENE_FIG not in html_text and not labo_ml:
        return None
    sc = assets["scenes"]
    # Colonnes utilisées par les scènes de la page, jeu par jeu : seules celles-là sont embarquées.
    besoins = {}
    for attr in SCENE_SPEC_RE.findall(html_text):
        try:
            spec = json.loads(html.unescape(attr))
        except json.JSONDecodeError:
            continue
        noms_spec = spec.get("donnees") or []
        for nom in noms_spec if isinstance(noms_spec, list) else [noms_spec]:
            cols = colonnes_scene(spec)
            if cols is None or besoins.get(nom, set()) is None:
                besoins[nom] = None
            else:
                besoins.setdefault(nom, set()).update(cols)
    if labo_ml:
        for nom in LABO_ML_DONNEES:
            besoins[nom] = None
    construites = {}
    for did in dom_ids:
        construites.update(CONSTRUITES.get(did, {}))
    for cols in besoins.values():
        if cols is not None:
            for c in list(cols):
                cols.update(construites.get(c, []))
    donnees = []
    for nom in besoins:
        for did in dom_ids:
            if (did, nom) in DONNEES:
                donnees.append({"nom": nom, "json": donnees_embarquees(DONNEES[(did, nom)], besoins[nom])})
                break
    labo_any = bool(labo_sim and labo_sim.get("ok"))
    return {"core": assets["sim_core"] is not None and not labo_any, "engine": sc["engine"] is not None and not labo_ml,
            "scene": sc["scene"] is not None, "css": sc["css"] is not None, "module": sc["module"],
            "dossier": SCENE_DOSSIER, "donnees": donnees}


def sim_ctx(dom, assets):
    """Ce que labo.html et site.html savent du simulateur d'un domaine : dossier des
    fichiers, présence du moteur, libellé, chapeau, identifiants des éléments de la page et
    préfixe des routes (#/m/… pour le réseau, #/<moteur>/… pour les autres)."""
    mid = dom.get("labo_moteur")
    if not mid or not dom.get("labo"):
        return None
    m = assets["moteurs"][mid]
    ids = ("labo-data", "labo-root") if mid == "reseau" else (f"labo-{mid}-data", f"labo-{mid}-root")
    return {"moteur": mid, "dossier": m["dossier"], "ok": m["ok"], "css": m["css"] is not None,
            "module": m["module"], "libelle": dom["labo_libelle"], "chapeau": dom["labo_chapeau"],
            "data_id": ids[0], "root_id": ids[1], "route": "/m/" if mid == "reseau" else f"/{mid}/"}


def sim_utilises(domains, assets):
    """Les simulateurs dont au moins un domaine actif a besoin, dans l'ordre de LABO_MOTEURS."""
    ids = {d["labo_moteur"] for d in domains if d["etat"] == "actif" and d.get("labo") and d.get("labo_moteur")}
    return [assets["moteurs"][mid] for mid in LABO_MOTEURS if mid in ids]


def make_env(target, site, domains, dom=None):
    """Environnement de gabarits. target vaut « site » (docs/) ou « artifact » (page unique).

    En mode site, une page de domaine vit dans docs/<domaine>/ : les liens internes au
    domaine sont relatifs (page.html), les assets sont dans ../assets/. En mode artifact,
    chaque vue est une section dont l'id est <domaine>-<page>.
    """
    env = Environment(loader=FileSystemLoader(str(THEME / "templates")),
                      autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)
    qwhere = {q["id"]: (d["id"], q["chapter"]["page"]) for d in domains if d["etat"] == "actif" for q in d["questions"]}
    ewhere = {ep["id"]: (d["id"], ep["page"]) for d in domains if d["etat"] == "actif" for ep in d.get("parcours") or []}
    lwhere = {m["id"]: (d["id"], labo_route(d["labo_moteur"])) for d in domains
              if d["etat"] == "actif" and d.get("labo_moteur") == "ml" for m in d.get("labo") or []}
    summaries = [summary(d) for d in domains]
    cur = dom["id"] if dom else None
    root = "../" if (target == "site" and dom) else ""

    def pkey(page, d=None):
        d = d or cur
        return f"{d}-{page}" if (target == "artifact" and d) else page

    def url(page, q=None, d=None):
        d = d or cur
        if target == "artifact":
            if q:
                return f"#q-{q}"
            if page == "portail" or not d:
                return "#accueil"
            return f"#{d}-{page}"
        if page == "portail" or not d:
            return f"{root}index.html"
        base = "index.html" if page == "accueil" else f"{page}.html"
        if d != cur:
            base = f"{root}{d}/{base}"
        return f"{base}#q-{q}" if q else base

    def gid(slug, d=None):
        d = d or cur
        return f"g-{d}-{slug}" if target == "artifact" else f"g-{slug}"

    def anchor(page, frag, d=None):
        """Lien vers une ancre d'une page : page.html#frag sur le site, #frag dans la page unique
        (les ancres y sont uniques dans tout le fichier)."""
        return f"#{frag}" if target == "artifact" else f"{url(page, d=d)}#{frag}"

    def labo_href(mid):
        """Lien vers un module du Labo ML : labo.html#/ml/<id> sur le site, #/ml/<id> dans la
        page unique (app.js y garde la page du labo grâce à data-labo-route)."""
        d, route = lwhere[mid]
        return f"#{route}{mid}" if target == "artifact" else f"{url('labo', d=d)}#{route}{mid}"

    def resolve(markup):
        def sub(m):
            qid = m.group(1)
            if qid in ewhere:
                d, page = ewhere[qid]
                return f'href="{url(page, d=d)}"'
            if qid in lwhere:
                return f'href="{labo_href(qid)}"'
            if qid not in qwhere:
                return m.group(0)
            d, page = qwhere[qid]
            return f'href="{url(page, qid, d)}"'
        text = re.sub(r'href="kb:([a-z0-9-]+)"', sub, str(markup))
        if target == "artifact":
            return Markup(re.sub(r'href="kbg:([a-z0-9-]+)"', lambda m: f'href="#{gid(m.group(1))}"', text))
        return Markup(re.sub(r'href="kbg:([a-z0-9-]+)"', lambda m: f'href="glossaire.html#g-{m.group(1)}"', text))

    def gauge(lo, hi=None):
        hi = hi or lo
        start = lo if hi != lo else 1
        cells = "".join(f'<i class="{"on" if start <= k <= hi else ""}"></i>' for k in range(1, 6))
        label = f"niveau {lo} sur 5" if lo == hi else f"niveaux {lo} à {hi} sur 5"
        return Markup(f'<span class="gauge lv{hi}" role="img" aria-label="{label}">{cells}</span>')

    titres_renvoi = {q["id"]: q["titre_plain"] for d in domains if d["etat"] == "actif" for q in d["questions"]}
    titres_renvoi.update({ep["id"]: ep["titre_plain"] for d in domains if d["etat"] == "actif" for ep in d.get("parcours") or []})
    titres_renvoi.update({m["id"]: str(m["titre"]) for d in domains if d["etat"] == "actif"
                          and d.get("labo_moteur") == "ml" for m in d.get("labo") or []})

    def renvois_json(ids):
        """Table des renvois [[id]] d'un labo, résolus pour la cible : {id: {t: titre, href}}.
        Le site et la page unique ont chacun leurs URL ; l'interface ne fait que la lire."""
        out = {}
        for qid in ids or []:
            if qid in ewhere:
                d, page = ewhere[qid]
                out[qid] = {"t": titres_renvoi.get(qid, qid), "href": url(page, d=d)}
            elif qid in qwhere:
                d, page = qwhere[qid]
                out[qid] = {"t": titres_renvoi.get(qid, qid), "href": url(page, qid, d)}
            elif qid in lwhere:
                out[qid] = {"t": titres_renvoi.get(qid, qid), "href": labo_href(qid)}
        return Markup(json.dumps(out, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"))

    env.globals.update(renvois_json=renvois_json)
    env.globals.update(url=url, anchor=anchor, pkey=pkey, gid=gid, gauge=gauge, target=target, LEVELS=LEVELS,
                       VERIFIE=VERIFIE, root=root, site=site, domains=summaries, PAGE_LABELS=PAGE_LABELS)
    env.filters["resolve"] = resolve
    return env


def qindex(questions, target, from_root=False):
    """Index léger des questions pour app.js : href calculé selon l'endroit de la page."""
    out = []
    for q in questions:
        d, page = q["dom"]["id"], q["chapter"]["page"]
        if target == "artifact":
            h, c = f"#q-{q['id']}", f"{d}-{page}"
        else:
            h = (f"{d}/" if from_root else "") + f"{page}.html#q-{q['id']}"
            c = page
        out.append({"id": q["id"], "d": d, "t": q["titre_plain"], "n": q["niveau"], "c": c,
                    "ct": plain(q["chapter"]["titre"]), "num": q["num"], "tags": q["tags"],
                    "v": q["verifie"], "h": h})
    return Markup(json.dumps(out, ensure_ascii=False).replace("</", "<\\/"))


def domain_ctx(dom, today, report, assets):
    ctx = dict(dom=dom, book=dom, today=today, report=report)
    if dom["etat"] != "actif":
        return ctx
    questions = dom["questions"]
    ctx.update(chapters=dom["chapters"], questions=questions, interviews=dom["interviews"],
               pages=dom["pages"], chaines=dom["chaines"], labo=dom["labo"],
               ranked=sorted(questions, key=lambda q: (q["niveau"], q["chapter"]["num"], q["num"])),
               parcours=dom.get("parcours") or [], frise=dom.get("frise") or [], matrice=dom.get("matrice") or [],
               sources=collect_sources(dom["chapters"], dom["interviews"], dom["pages"], dom.get("parcours") or []),
               nlinks=len({u for u, _ in all_links(questions, dom["interviews"], dom["pages"], dom.get("parcours") or [])}),
               nav=domain_nav(dom), labo_sim=sim_ctx(dom, assets),
               labo_json=Markup(json.dumps(public_labo(dom["labo"]), ensure_ascii=False, default=str).replace("</", "<\\/")),
               labo_renvois=list(labo_renvois(dom["labo"])))
    return ctx


def summary(dom):
    """Ce que le portail et les onglets affichent d'un domaine."""
    s = {"id": dom["id"], "onglet": dom["onglet"], "titre": dom["titre"], "etat": dom["etat"],
         "accent": dom["accent"], "accent_sombre": dom["accent_sombre"], "icone": dom["icone"],
         "description": dom["description"], "programme": dom.get("programme") or [],
         "nep": len(dom.get("parcours") or []), "nfrise": len(dom.get("frise") or []),
         "cible": "parcours" if dom["etat"] == "actif" and dom.get("parcours") else "accueil"}
    if dom["etat"] == "actif":
        s.update(nq=len(dom["questions"]), nch=len(dom["chapters"]), ne=len(dom["interviews"]),
                 nchaines=len(dom["chaines"]), nlabo=len(dom["labo"]),
                 nexos=sum(len(m.get("exercices") or []) for m in dom["labo"]),
                 nprevus=sum(len(p["prevus"]) for p in dom.get("parties") or []),
                 parties=[p["titre"] for p in dom.get("parties") or []])
        s["prepa"] = not s["nq"]
    return s


# Anciennes URL de kubebank (à la racine de docs/) → nouvelles pages de docs/kubernetes/.
REDIRECT = """<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Page déplacée · sysbank</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="{to}">
<meta http-equiv="refresh" content="0; url={to}">
<script>location.replace("{to}" + location.hash);</script>
</head><body><p>Cette page a déménagé : <a href="{to}">{to}</a>.</p></body></html>
"""


def write_page(env, path, page, tpl, title, ctx, extra, dom, assets):
    main = env.get_template(tpl).render(page=page, assets=assets, **ctx, **extra)
    scenes = scene_ctx(main, [dom["id"]] if dom else [], assets, ctx.get("labo_sim") if page == "labo" else None)
    doc = env.get_template("site.html").render(page=page, title=title, main=Markup(main), assets=assets, scenes=scenes,
                                               **ctx, **{k: v for k, v in extra.items() if k == "chain"})
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(doc, encoding="utf-8")


def build(site, domains):
    today = datetime.date.today().isoformat()
    report = link_report()
    assets = theme_assets()
    css = (THEME / "style.css").read_text(encoding="utf-8")
    js = (THEME / "app.js").read_text(encoding="utf-8")
    actifs = [d for d in domains if d["etat"] == "actif"]
    all_q = [q for d in actifs for q in d["questions"]]
    summaries = [summary(d) for d in domains]

    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "assets").mkdir(parents=True)
    (OUT / "assets" / "style.css").write_text(css, encoding="utf-8")
    (OUT / "assets" / "app.js").write_text(js, encoding="utf-8")
    if assets["chain_css"] is not None:
        (OUT / "assets" / "chain.css").write_text(assets["chain_css"], encoding="utf-8")
    if assets["chain_js"] is not None:
        (OUT / "assets" / "chain.js").write_text(assets["chain_js"], encoding="utf-8")
    # Simulateurs : seulement ceux qu'un domaine utilise, chacun dans son dossier
    # (assets/sim/ pour le réseau, assets/sim/linux/ pour Linux), plus le noyau commun.
    utilises = sim_utilises(domains, assets)
    if utilises and assets["sim_core"] is not None:
        (OUT / "assets" / "sim").mkdir(parents=True, exist_ok=True)
        (OUT / "assets" / "sim" / "core.js").write_text(assets["sim_core"], encoding="utf-8")
    for m in utilises:
        for nom, cle in (("engine.js", "engine"), ("ui.js", "ui"), ("sim.css", "css")):
            if m[cle] is not None:
                cible = OUT / "assets" / m["dossier"] / nom
                cible.parent.mkdir(parents=True, exist_ok=True)
                cible.write_text(m[cle], encoding="utf-8")
    # Scènes : noyau commun, moteur ML et dessin des scènes, si un domaine en montre.
    if any(d.get("nscenes") for d in actifs):
        sc = assets["scenes"]
        for nom, texte in (("core.js", assets["sim_core"]),):
            if texte is not None:
                (OUT / "assets" / "sim").mkdir(parents=True, exist_ok=True)
                (OUT / "assets" / "sim" / nom).write_text(texte, encoding="utf-8")
        for nom, cle in (("engine.js", "engine"), ("scene.js", "scene"), ("scene.css", "css")):
            if sc[cle] is not None:
                cible = OUT / "assets" / SCENE_DOSSIER / nom
                cible.parent.mkdir(parents=True, exist_ok=True)
                cible.write_text(sc[cle], encoding="utf-8")
    (OUT / ".nojekyll").write_text("", encoding="utf-8")

    npages = 0
    # Portail.
    env = make_env("site", site, domains)
    pctx = dict(dom=None, book=None, today=today, summaries=summaries, nq_total=len(all_q),
                index_json=qindex(all_q, "site", from_root=True))
    write_page(env, OUT / "index.html", "portail", "portal.html", site["nom"], pctx, {}, None, assets)
    npages += 1
    # Domaines.
    old_pages = []
    for dom in domains:
        env = make_env("site", site, domains, dom)
        ctx = domain_ctx(dom, today, report, assets)
        ctx["index_json"] = qindex(dom.get("questions") or [], "site")
        for page, tpl, extra, title in domain_views(dom):
            name = "index.html" if page == "accueil" else f"{page}.html"
            write_page(env, OUT / dom["id"] / name, page, tpl, title, ctx, extra, dom, assets)
            npages += 1
            if dom["id"] == "kubernetes" and page != "accueil":
                old_pages.append(name)
    for name in old_pages:
        (OUT / name).write_text(REDIRECT.format(to=f"kubernetes/{name}"), encoding="utf-8")

    # Page unique : le portail et toutes les vues de tous les domaines dans un seul fichier.
    sections = []
    env = make_env("artifact", site, domains)
    sections.append({"id": "accueil", "page": "portail", "dom": "", "title": site["nom"],
                     "main": Markup(env.get_template("portal.html").render(
                         page="portail", assets=assets, **pctx))})
    navs = []
    for dom in domains:
        env = make_env("artifact", site, domains, dom)
        ctx = domain_ctx(dom, today, report, assets)
        if dom["etat"] == "actif":
            navs.append({"id": dom["id"], "nav": ctx["nav"]})
        for page, tpl, extra, title in domain_views(dom):
            main = env.get_template(tpl).render(page=page, assets=assets, **ctx, **extra)
            sections.append({"id": f"{dom['id']}-{page}", "page": page, "dom": dom["id"], "title": title,
                             "main": Markup(main)})
    env = make_env("artifact", site, domains)
    DIST.mkdir(exist_ok=True)
    old = DIST / "kubebank.html"
    if old.exists():
        old.unlink()
    def inline(v):
        return Markup(v.replace("</script", "<\\/script")) if isinstance(v, str) else v
    # Chaque simulateur utilisé une seule fois ; chaque interface trouve sa section par ses
    # propres identifiants (labo-data / labo-<moteur>-data).
    sim_inline = [{"id": m["id"], "ok": m["ok"], "module": m["module"], "css": inline(m["css"]),
                   "engine": inline(m["engine"]), "ui": inline(m["ui"])} for m in sim_utilises(domains, assets)]
    # Scènes de la page unique : scripts et jeux de données une seule fois pour tout le fichier.
    scenes = scene_ctx("".join(str(s["main"]) for s in sections), [d["id"] for d in actifs], assets,
                       {"ok": any(m["ok"] for m in sim_inline),
                        "moteur": "ml" if any(m["ok"] and m["id"] == "ml" for m in sim_inline) else None})
    if scenes:
        sc = assets["scenes"]
        scenes.update(core_text=inline(assets["sim_core"]), engine_text=inline(sc["engine"]),
                      scene_text=inline(sc["scene"]), css_text=inline(sc["css"]))
        if scenes["core"] is False and not any(m["ok"] for m in sim_inline) and assets["sim_core"] is not None:
            scenes["core"] = True
    single = env.get_template("artifact.html").render(scenes=scenes,
        sections=sections, navs=navs, css=Markup(css), js=Markup(js), assets=assets,
        asset_text={k: inline(v) for k, v in assets.items() if k != "moteurs"},
        sim_moteurs=sim_inline, sim_core=inline(assets["sim_core"]),
        index_json=qindex(all_q, "artifact"), today=today, dom=None, summaries=summaries)
    (DIST / "sysbank.html").write_text(single, encoding="utf-8")
    return npages, len(single)


def load_all(problems):
    site, domains = load_site(problems)
    titles, ids = {}, {}
    for dom in domains:
        if dom.get("etat") == "actif":
            load_questions_raw(dom, problems, titles, ids)
            load_parcours_raw(dom, problems, titles, ids)
            load_labo_raw(dom, problems, titles, ids)
    for dom in domains:
        if dom.get("etat") == "actif":
            load_domain(dom, problems, titles)
        else:
            for sub in ("chaines", "labo", "entretiens", "parcours"):
                if (dom["dir"] / sub).is_dir():
                    problems.warn(dom["dir"] / sub, "domaine à venir : ce dossier n'est pas publié tant que etat vaut a-venir")
    # Les scènes se dessinent avec theme/sim/ml/scene.js et engine.js (vagues 2 et 3) : tant
    # qu'ils manquent, les pages s'affichent avec le repli, et on le signale une fois.
    if any(d.get("nscenes") for d in domains):
        manque = [n for n in ("engine.js", "scene.js") if not (THEME / SCENE_DOSSIER / n).exists()]
        if manque:
            problems.warn(THEME / SCENE_DOSSIER, f"{' et '.join(manque)} absent(s) : les scènes s'affichent en repli "
                                                 "(légende et mention « scène interactive »)")
    return site, domains


def main():
    ap = argparse.ArgumentParser(description="Générateur de sysbank")
    ap.add_argument("--check", action="store_true", help="contrôle le contenu sans écrire le site")
    ap.add_argument("--links", action="store_true", help="liste les URL marquées #link, une par ligne")
    args = ap.parse_args()
    problems = Problems()
    site, domains = load_all(problems)
    actifs = [d for d in domains if d.get("etat") == "actif" and "questions" in d]
    if args.links:
        urls = set()
        for d in actifs:
            urls |= {u for u, _ in all_links(d["questions"], d["interviews"], d["pages"], d.get("parcours") or [])}
        for url in sorted(urls):
            print(url)
        return 0
    for w in problems.warnings:
        print(f"attention  {w}", file=sys.stderr)
    for e in problems.errors:
        print(f"ERREUR     {e}", file=sys.stderr)
    counts = " ; ".join(
        f"{d['id']} : {len(d['chapters'])} chapitres, {len(d['questions'])} questions, "
        f"{len(d['interviews'])} entretiens, {len(d['chaines'])} chaînes, {len(d['labo'])} modules de labo"
        + (f", {len(d['parcours'])} épisode(s) de parcours" if d.get("parcours") else "")
        for d in actifs)
    avenir = [d["id"] for d in domains if d.get("etat") == "a-venir"]
    if avenir:
        counts += " ; à venir : " + ", ".join(avenir)
    if problems.errors:
        print(f"\n{len(problems.errors)} erreur(s), {len(problems.warnings)} avertissement(s) — {counts}. "
              "Rien n'a été écrit.", file=sys.stderr)
        return 1
    if args.check:
        print(f"contenu valide — {counts} — {len(problems.warnings)} avertissement(s)")
        return 0
    npages, size = build(site, domains)
    print(f"site écrit dans docs/ ({npages} pages) et dist/sysbank.html ({size // 1024} Ko) — {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
