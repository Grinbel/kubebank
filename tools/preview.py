#!/usr/bin/env python3
"""Aperçu des schémas d'une question : rend chaque bloc ```diagram du fichier dans une image.

  python3 tools/preview.py content/kubernetes/05-services-dns/headless.md

L'image est écrite dans dist/preview/<nom-du-fichier>.png. Il faut un Chromium sans
interface : celui de Playwright s'il est installé, sinon chromium ou google-chrome.
"""
import glob
import os
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import diagram  # noqa: E402


def browser():
    shells = sorted(glob.glob(os.path.expanduser(
        "~/.cache/ms-playwright/chromium_headless_shell-*/chrome-linux/headless_shell")))
    if shells:
        return shells[-1]
    for name in ("chromium", "chromium-browser", "google-chrome"):
        if shutil.which(name):
            return shutil.which(name)
    sys.exit("aucun Chromium trouvé pour produire l'aperçu")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = pathlib.Path(sys.argv[1]).resolve()
    blocks, buf, inside = [], [], False
    for line in src.read_text(encoding="utf-8").split("\n"):
        if line.startswith("```diagram"):
            inside, buf = True, []
        elif inside and line.startswith("```"):
            inside = False
            blocks.append("\n".join(buf))
        elif inside:
            buf.append(line)
    if not blocks:
        sys.exit("aucun bloc diagram dans ce fichier")
    figures = []
    for i, block in enumerate(blocks, 1):
        try:
            figures.append(diagram.render(block))
        except diagram.DiagramError as exc:
            sys.exit(f"schéma {i} : {exc}")
    out = ROOT / "dist" / "preview"
    out.mkdir(parents=True, exist_ok=True)
    css = (ROOT / "theme" / "style.css").read_text(encoding="utf-8")
    page = out / f"{src.stem}.html"
    page.write_text("<!doctype html><meta charset='utf-8'><style>" + css + "</style>"
                    "<main class='page'><div class='prose'>" + "".join(figures) + "</div></main>",
                    encoding="utf-8")
    png = out / f"{src.stem}.png"
    height = 420 * len(figures) + 200
    subprocess.run([browser(), "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
                    f"--window-size=820,{height}", f"--screenshot={png}", page.as_uri()],
                   check=True, capture_output=True, timeout=90)
    page.unlink()
    print(png)


if __name__ == "__main__":
    main()
