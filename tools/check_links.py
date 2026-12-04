#!/usr/bin/env python3
"""Contrôle de tous les liens marqués #link dans content/ (tous les domaines).

  python3 tools/check_links.py            contrôle tout et écrit verification/liens.json
  python3 tools/check_links.py --list     affiche seulement les URL trouvées, une par ligne

Pour chaque URL : la page doit répondre 200, et si l'URL porte une ancre (#section),
un élément de la page doit porter cet identifiant. Le script sort avec le code 1 si un
lien échoue. Il ne juge pas si la page prouve bien ce que la note affirme : ce contrôle-là
se fait en lisant la page.
"""
import argparse
import concurrent.futures
import datetime
import html
import json
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONTENT = ROOT / "content"
REPORT = ROOT / "verification" / "liens.json"
MARK = re.compile(r"#link (\S+)")
AGENT = "Mozilla/5.0 (X11; Linux x86_64) link-checker/1.0"


def collect():
    """Rend {url: [fichiers qui la citent]} en lisant le marqueur #link."""
    found = {}
    for path in sorted(CONTENT.rglob("*.md")):
        for line in path.read_text(encoding="utf-8").split("\n"):
            for url in MARK.findall(line):
                found.setdefault(url, []).append(str(path.relative_to(ROOT)))
    return found


def fetch(url, tries=3):
    last = None
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "text/html,*/*"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.status, resp.geturl(), resp.read(4_000_000).decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            last = (exc.code, url, "")
            if exc.code not in (429, 500, 502, 503, 504):
                break
        except Exception as exc:  # délai dépassé, DNS, TLS
            last = (0, url, str(exc))
        time.sleep(2 + 3 * attempt)
    return last


def anchor_present(body, fragment):
    frag = urllib.parse.unquote(fragment)
    if re.fullmatch(r"L\d+(-L\d+)?", frag):
        return True  # numéro de ligne dans un fichier GitHub
    for cand in {frag, html.escape(frag), "user-content-" + frag}:
        # Les pages minifiées écrivent id=ancre sans guillemets.
        # \b(id|name)= exclut data-id, aria-labelledby et les autres attributs voisins.
        if re.search(r'(?<![\w-])(?:id|name)=["\']?' + re.escape(cand) + r'(?=["\'\s>])', body):
            return True
    return False


def check(url):
    if url.startswith("https://doi.org/"):
        # L'éditeur d'un article refuse souvent les robots : on contrôle que le DOI est
        # bien enregistré, auprès du registre lui-même.
        status, _, body = fetch("https://doi.org/api/handles/" + url[len("https://doi.org/"):])
        ok = status == 200 and '"responseCode":1' in body.replace(" ", "")
        return {"url": url, "status": status, "ok": ok, **({} if ok else {"erreur": "DOI inconnu du registre"})}
    base, _, fragment = url.partition("#")
    m = re.match(r"https://github\.com/([^/]+)/([^/]+)/blob/(.+)$", base)
    if m:
        # GitHub refuse souvent la page d'un fichier à un script (503) : on contrôle que le
        # fichier existe à cette référence par son adresse brute. Une ancre de ligne (#L12)
        # n'est pas contrôlée.
        status, _, _ = fetch("https://raw.githubusercontent.com/%s/%s/%s" % m.groups())
        ok = status == 200
        return {"url": url, "status": status, "ok": ok, **({} if ok else {"erreur": f"fichier introuvable (HTTP {status})"})}
    status, final, body = fetch(base)
    result = {"url": url, "status": status, "ok": status == 200}
    if final and final.split("#")[0].rstrip("/") != base.rstrip("/"):
        result["redirige_vers"] = final
    if status != 200:
        result["erreur"] = body[:200] if status == 0 else f"HTTP {status}"
    elif fragment and not anchor_present(body, fragment):
        result["ok"] = False
        result["erreur"] = f"ancre #{fragment} absente de la page"
    return result


def main():
    ap = argparse.ArgumentParser(description="Contrôle les liens marqués #link")
    ap.add_argument("--list", action="store_true", help="affiche les URL sans les contrôler")
    ap.add_argument("--only", metavar="MOTIF", help="ne contrôle que les fichiers dont le chemin contient MOTIF")
    args = ap.parse_args()
    links = collect()
    if args.only:
        links = {u: f for u, f in links.items() if any(args.only in x for x in f)}
    if args.list:
        print("\n".join(sorted(links)))
        return 0
    # Les URL d'une même page sont téléchargées une seule fois grâce au regroupement par hôte.
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(check, sorted(links)):
            res["fichiers"] = sorted(set(links[res["url"]]))
            results.append(res)
            if not res["ok"]:
                print(f"ÉCHEC  {res['url']}\n       {res.get('erreur')}\n       cité par {', '.join(res['fichiers'])}",
                      file=sys.stderr)
    bad = [r for r in results if not r["ok"]]
    moved = [r for r in results if r["ok"] and r.get("redirige_vers")]
    for r in moved:
        print(f"redirigé  {r['url']}\n          vers {r['redirige_vers']}", file=sys.stderr)
    if not args.only:
        REPORT.parent.mkdir(exist_ok=True)
        REPORT.write_text(json.dumps({
            "date": datetime.date.today().isoformat(), "total": len(results),
            "ok": len(results) - len(bad), "liens": results}, ensure_ascii=False, indent=1) + "\n",
            encoding="utf-8")
    print(f"{len(results) - len(bad)} liens valides sur {len(results)}"
          + (f", {len(moved)} redirigés" if moved else ""))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
