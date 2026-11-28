#!/usr/bin/env python3
"""Générateur de kubebank.

  python3 build.py            contrôle le contenu puis écrit le site dans docs/
                              et la page unique dans dist/kubebank.html
  python3 build.py --check    contrôle seulement, sans rien écrire
  python3 build.py --links    liste les liens marqués #link (une URL par ligne)

Le contenu vit dans content/ : un dossier par chapitre, un fichier Markdown par question.
Le format exact d'une question est décrit dans CONTRIBUTING.md ; ce script refuse de
construire le site tant qu'une question ne le respecte pas.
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
                problems.error(path, f"domaine absent de sources_admises dans book.yml : {host}")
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

def load(problems):
    book = yaml.safe_load((CONTENT / "book.yml").read_text(encoding="utf-8"))
    allowed = [d.lower() for d in book.get("sources_admises", [])]
    versions = {}
    for line in (ROOT / "lab" / "versions.env").read_text().split("\n"):
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            versions[k] = v
    k8s = versions.get("NODE_IMAGE", "").split(":")[1].split("@")[0] if versions.get("NODE_IMAGE") else ""
    book["k8s"], book["kind"] = k8s, versions.get("KIND_VERSION", "")

    r = Renderer(problems)
    book["glossaire"] = load_glossary(problems)
    r.glossary = book["glossaire"]
    chapters, raw_questions, ids = [], [], {}
    num = 0
    for pi, part in enumerate(book["parties"], 1):
        part["num"] = pi
        part["chapters"] = []
        for slug in part["chapitres"]:
            cdir = CONTENT / slug
            files = sorted(p for p in cdir.glob("*.md") if not p.name.startswith("_")) if cdir.is_dir() else []
            if not files:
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
                  "objectifs": [str(o) for o in meta.get("objectifs") or []], "body": body, "questions": []}
            for f in files:
                qmeta, qbody = read_front(f, problems)
                q = {"path": f, "meta": qmeta, "body": qbody, "chapter": ch, "file": f.name}
                qid = str(qmeta.get("id", ""))
                if not ID_RE.match(qid):
                    problems.error(f, f"id invalide « {qid} » (minuscules, chiffres et tirets)")
                elif qid in ids:
                    problems.error(f, f"id « {qid} » déjà pris par {rel(ids[qid])}")
                else:
                    ids[qid] = f
                    r.titles[qid] = str(qmeta.get("titre", qid))
                raw_questions.append(q)
                ch["questions"].append(q)
            chapters.append(ch)
            part["chapters"].append(ch)

    for ch in chapters:
        ch["intro"] = r.render(ch["body"], ch["path"])
        ch["titre_html"] = r.inline(ch["titre"])
        ch["objectifs_html"] = [r.inline(o) for o in ch["objectifs"]]
    for q in raw_questions:
        build_question(q, r, problems, allowed)
    for ch in chapters:
        ch["questions"].sort(key=lambda q: (q["niveau"], q["file"]))
        for i, q in enumerate(ch["questions"], 1):
            q["num"] = f"{ch['num']}.{i:02d}"
        levels = [q["niveau"] for q in ch["questions"]]
        ch["lmin"], ch["lmax"] = min(levels), max(levels)

    interviews = []
    edir = CONTENT / "entretiens"
    for f in sorted(edir.glob("*.md")) if edir.is_dir() else []:
        meta, body = read_front(f, problems)
        for key in ("id", "titre", "profil", "duree", "poste", "resume"):
            if not meta.get(key):
                problems.error(f, f"champ « {key} » manquant dans l'en-tête")
        if meta.get("profil") not in ("mid", "senior"):
            problems.error(f, "profil doit valoir mid ou senior")
        secs = split_sections(body)
        srcs, kept = [], []
        for title, text in secs:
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
    pdir = CONTENT / "pages"
    for f in sorted(pdir.glob("*.md")) if pdir.is_dir() else []:
        meta, body = read_front(f, problems)
        secs = split_sections(body)
        srcs, kept = [], []
        for title, text in secs:
            if title == "Sources":
                srcs = parse_sources(text, f, problems, allowed)
            else:
                check_prose(text, f, problems, title or "introduction")
                kept.append((f"## {title}\n" if title else "") + text)
        pages.append({"page": f.stem, "titre": str(meta.get("titre", f.stem)), "resume": str(meta.get("resume", "")),
                      "html": r.render("\n".join(kept), f), "sources": srcs, "path": f})

    questions = [q for ch in chapters for q in ch["questions"]]
    by_id = {q["id"]: q for q in questions}
    for entry in book["glossaire"]["entries"]:
        for qid in entry["voir"]:
            if qid not in by_id:
                problems.error(book["glossaire"]["path"], f"« {entry['terme']} » renvoie vers une question inconnue : {qid}")
        entry["questions"] = [by_id[qid] for qid in entry["voir"] if qid in by_id]
    return book, chapters, questions, interviews, pages


def slugify(text):
    text = text.lower()
    for a, b in (("é", "e"), ("è", "e"), ("ê", "e"), ("à", "a"), ("â", "a"), ("ô", "o"), ("î", "i"),
                 ("ï", "i"), ("ù", "u"), ("û", "u"), ("ç", "c"), ("œ", "oe")):
        text = text.replace(a, b)
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def load_glossary(problems):
    """Lit content/glossaire.yml : une liste de termes avec leur définition."""
    path = CONTENT / "glossaire.yml"
    if not path.exists():
        return {"entries": [], "regex": None, "forms": {}}
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8")) or []
    except yaml.YAMLError as exc:
        problems.error(path, f"YAML invalide : {exc}")
        raw = []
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


def build_question(q, r, problems, allowed):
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
    if q["verifie"] not in ("cluster", "docs"):
        problems.error(path, "champ « verifie » doit valoir cluster ou docs")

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
    if q["verifie"] == "cluster":
        langs = [lang for lang, _ in fences(found.get("verifie", ""))]
        if "bash" not in langs or "console" not in langs:
            problems.error(path, "verifie: cluster exige, dans « Vérifie-le toi-même », au moins un bloc bash "
                                 "(la commande) et un bloc console (la sortie relevée sur le cluster)")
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


# --------------------------------------------------------------------------- écriture

def link_report():
    path = ROOT / "verification" / "liens.json"
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return None
    return None


def make_env(target, chapters, questions):
    env = Environment(loader=FileSystemLoader(str(THEME / "templates")),
                      autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)
    qpage = {q["id"]: q["chapter"]["page"] for q in questions}

    def url(page, q=None):
        if target == "artifact":
            return f"#q-{q}" if q else f"#{page}"
        base = "index.html" if page == "accueil" else f"{page}.html"
        return f"{base}#q-{q}" if q else base

    def resolve(markup):
        def sub(m):
            qid = m.group(1)
            return f'href="{url(qpage[qid], qid)}"' if qid in qpage else m.group(0)
        text = re.sub(r'href="kb:([a-z0-9-]+)"', sub, str(markup))
        anchor = "#g-" if target == "artifact" else "glossaire.html#g-"
        return Markup(re.sub(r'href="kbg:([a-z0-9-]+)"', lambda m: f'href="{anchor}{m.group(1)}"', text))

    def gauge(lo, hi=None):
        hi = hi or lo
        start = lo if hi != lo else 1
        cells = "".join(f'<i class="{"on" if start <= k <= hi else ""}"></i>' for k in range(1, 6))
        label = f"niveau {lo} sur 5" if lo == hi else f"niveaux {lo} à {hi} sur 5"
        return Markup(f'<span class="gauge lv{hi}" role="img" aria-label="{label}">{cells}</span>')

    env.globals.update(url=url, gauge=gauge, target=target, LEVELS=LEVELS)
    env.filters["resolve"] = resolve
    return env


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


def build(book, chapters, questions, interviews, pages):
    today = datetime.date.today().isoformat()
    index = [{"id": q["id"], "t": q["titre_plain"], "n": q["niveau"], "c": q["chapter"]["page"],
              "ct": plain(q["chapter"]["titre"]), "num": q["num"], "tags": q["tags"], "v": q["verifie"]}
             for q in questions]
    ranked = sorted(questions, key=lambda q: (q["niveau"], q["chapter"]["num"], q["num"]))
    sources = collect_sources(chapters, interviews, pages)
    report = link_report()
    nlinks = len({u for u, _ in all_links(questions, interviews, pages)})
    css = (THEME / "style.css").read_text(encoding="utf-8")
    js = (THEME / "app.js").read_text(encoding="utf-8")
    ctx = dict(book=book, chapters=chapters, questions=questions, ranked=ranked, interviews=interviews,
               pages=pages, sources=sources, report=report, nlinks=nlinks, today=today,
               index_json=Markup(json.dumps(index, ensure_ascii=False).replace("</", "<\\/")),
               pygments_css="")

    views = [("accueil", "home.html", {}, book["titre"])]
    views += [(ch["page"], "chapter.html", {"ch": ch}, f"{ch['num']}. {plain(ch['titre'])}") for ch in chapters]
    views += [("questions", "questions.html", {}, "Toutes les questions"),
              ("simulateur", "simulator.html", {}, "Simulateur d'entretien"),
              ("entretiens", "interviews.html", {}, "Entretiens blancs")]
    views += [(it["page"], "interview.html", {"it": it}, plain(it["titre"])) for it in interviews]
    views += [(p["page"], "page.html", {"p": p}, p["titre"]) for p in pages]
    if book["glossaire"]["entries"]:
        views += [("glossaire", "glossary.html", {}, "Glossaire")]
    views += [("sources", "sources.html", {}, "Sources")]

    # Site statique : une page HTML complète par vue.
    env = make_env("site", chapters, questions)
    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "assets").mkdir(parents=True)
    (OUT / "assets" / "style.css").write_text(css, encoding="utf-8")
    (OUT / "assets" / "app.js").write_text(js, encoding="utf-8")
    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    base = env.get_template("site.html")
    for page, tpl, extra, title in views:
        main = env.get_template(tpl).render(page=page, **ctx, **extra)
        doc = base.render(page=page, title=title, main=Markup(main), **ctx)
        name = "index.html" if page == "accueil" else f"{page}.html"
        (OUT / name).write_text(doc, encoding="utf-8")

    # Page unique : toutes les vues dans un seul fichier, pour l'artefact.
    env = make_env("artifact", chapters, questions)
    sections = []
    for page, tpl, extra, title in views:
        main = env.get_template(tpl).render(page=page, **ctx, **extra)
        sections.append({"page": page, "title": title, "main": Markup(main)})
    DIST.mkdir(exist_ok=True)
    single = env.get_template("artifact.html").render(sections=sections, css=Markup(css), js=Markup(js), **ctx)
    (DIST / "kubebank.html").write_text(single, encoding="utf-8")
    return len(views), len(single)


def main():
    ap = argparse.ArgumentParser(description="Générateur de kubebank")
    ap.add_argument("--check", action="store_true", help="contrôle le contenu sans écrire le site")
    ap.add_argument("--links", action="store_true", help="liste les URL marquées #link, une par ligne")
    args = ap.parse_args()
    problems = Problems()
    book, chapters, questions, interviews, pages = load(problems)
    if args.links:
        for url in sorted({u for u, _ in all_links(questions, interviews, pages)}):
            print(url)
        return 0
    for w in problems.warnings:
        print(f"attention  {w}", file=sys.stderr)
    for e in problems.errors:
        print(f"ERREUR     {e}", file=sys.stderr)
    counts = f"{len(chapters)} chapitres, {len(questions)} questions, {len(interviews)} entretiens"
    if problems.errors:
        print(f"\n{len(problems.errors)} erreur(s), {len(problems.warnings)} avertissement(s) — {counts}. "
              "Rien n'a été écrit.", file=sys.stderr)
        return 1
    if args.check:
        print(f"contenu valide : {counts}, {len(problems.warnings)} avertissement(s)")
        return 0
    nviews, size = build(book, chapters, questions, interviews, pages)
    print(f"site écrit dans docs/ ({nviews} pages) et dist/kubebank.html ({size // 1024} Ko) — {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
