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
               "text": "", "ini": "ini", "toml": "toml", "go": "go", "dockerfile": "dockerfile"}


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

    def inline(self, text):
        return Markup(self.md.renderInline(text))

    def render(self, text, path, shift=1):
        self.path = path

        def xref(m):
            qid = m.group(1)
            if qid not in self.titles:
                self.problems.error(path, f"renvoi [[{qid}]] vers une question qui n'existe pas")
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
LABO_MOTEURS = {"reseau": "sim/", "linux": "sim/linux/"}
LABO_LIBELLES = {"reseau": "Simulateur réseau", "linux": "Simulateur Linux"}
LABO_CHAPEAUX = {
    "reseau": "Tu construis, tu configures, tu envoies un paquet. Quand l'objectif échoue, le "
              "simulateur montre où le trajet casse et quel type d'erreur tu as commise, avec des "
              "indices de plus en plus précis, sans jamais donner la valeur attendue.",
    "linux": "Tu modifies un système simulé et tu observes ce qu'il fait. Quand l'objectif échoue, "
             "le simulateur montre où ça casse et quel type d'erreur tu as commise, avec des "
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
    for q in dom["raw_questions"]:
        build_question(q, r, problems, allowed, dom)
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
    alternation = "|".join(re.escape(f) for f in sorted(forms, key=len, reverse=True))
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
            entry = glossary["forms"][m.group(1).lower()]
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


def collect_sources(chapters, interviews, pages):
    groups = []
    for ch in chapters:
        seen = {}
        for q in ch["questions"]:
            for s in q["sources"]:
                seen.setdefault(s["url"], {"url": s["url"], "note": s["note"], "refs": []})["refs"].append(q)
        if seen:
            groups.append({"titre": f"{ch['num']}. {ch['titre']}", "items": list(seen.values())})
    extra = {}
    for it in list(interviews) + list(pages):
        for s in it["sources"]:
            extra.setdefault(s["url"], {"url": s["url"], "note": s["note"], "refs": []})
    if extra:
        groups.append({"titre": "Entretiens blancs et méthode", "items": list(extra.values())})
    return groups


def all_links(questions, interviews, pages):
    out = []
    for q in questions:
        out += [(s["url"], rel(q["path"])) for s in q["sources"]]
    for it in list(interviews) + list(pages):
        out += [(s["url"], rel(it["path"])) for s in it["sources"]]
    return out


def domain_nav(dom):
    """Pages de la sous-navigation d'un domaine actif : seulement celles qui ont du contenu."""
    has = {
        "questions": bool(dom["questions"]),
        "labo": bool(dom["labo"]),
        "chaines": bool(dom["chaines"]),
        "entretiens": bool(dom["interviews"]),
        "simulateur": bool(dom["questions"]),
        "glossaire": bool(dom["glossaire"]["entries"]),
        "methode": any(p["page"] == "methode" for p in dom["pages"]),
        "sources": bool(dom["questions"] or dom["interviews"] or dom["pages"]),
    }
    nav = [("accueil", "Chapitres" if dom["questions"] else "Programme")]
    nav += [(p, dom["labo_libelle"] if p == "labo" else PAGE_LABELS[p]) for p in dom["nav_pages"] if has.get(p)]
    return nav


def domain_views(dom):
    """Liste (page, gabarit, contexte, titre) des pages d'un domaine."""
    if dom["etat"] == "a-venir":
        return [("accueil", "avenir.html", {}, dom["titre"])]
    nav = {p for p, _ in domain_nav(dom)}
    views = [("accueil", "home.html", {}, dom["titre"])]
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
    return out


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

    def resolve(markup):
        def sub(m):
            qid = m.group(1)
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

    env.globals.update(url=url, pkey=pkey, gid=gid, gauge=gauge, target=target, LEVELS=LEVELS,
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
               sources=collect_sources(dom["chapters"], dom["interviews"], dom["pages"]),
               nlinks=len({u for u, _ in all_links(questions, dom["interviews"], dom["pages"])}),
               nav=domain_nav(dom), labo_sim=sim_ctx(dom, assets),
               labo_json=Markup(json.dumps(public_labo(dom["labo"]), ensure_ascii=False, default=str).replace("</", "<\\/")))
    return ctx


def summary(dom):
    """Ce que le portail et les onglets affichent d'un domaine."""
    s = {"id": dom["id"], "onglet": dom["onglet"], "titre": dom["titre"], "etat": dom["etat"],
         "accent": dom["accent"], "accent_sombre": dom["accent_sombre"], "icone": dom["icone"],
         "description": dom["description"], "programme": dom.get("programme") or []}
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
    doc = env.get_template("site.html").render(page=page, title=title, main=Markup(main), assets=assets,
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
    single = env.get_template("artifact.html").render(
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
    for dom in domains:
        if dom.get("etat") == "actif":
            load_domain(dom, problems, titles)
        else:
            for sub in ("chaines", "labo", "entretiens"):
                if (dom["dir"] / sub).is_dir():
                    problems.warn(dom["dir"] / sub, "domaine à venir : ce dossier n'est pas publié tant que etat vaut a-venir")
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
            urls |= {u for u, _ in all_links(d["questions"], d["interviews"], d["pages"])}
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
