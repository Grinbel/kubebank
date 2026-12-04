"""Schémas de kubebank : un petit langage YAML rendu en SVG statique.

Deux types de schéma :

  type: sequence   des acteurs en colonnes et des messages numérotés dans le temps ;
  type: blocks     des boîtes posées sur une grille, des groupes et des flèches nommées.

Le SVG ne porte aucune couleur : tout passe par des classes CSS (préfixe dg-), ce qui
le rend lisible en thème clair comme en thème sombre. La police est à chasse fixe, donc
la largeur d'un texte se calcule sans navigateur.
"""
import html
import re

import yaml


class DiagramError(ValueError):
    pass


def esc(s):
    return html.escape(str(s), quote=True)


def tw(s, size=12.0):
    """Largeur en pixels d'un texte en JetBrains Mono à la taille donnée."""
    return len(str(s)) * size * 0.602


def arrow_head(x, y, dx, dy, cls="dg-arrow", size=7.5):
    """Triangle plein dont la pointe est en (x, y) et qui regarde vers (dx, dy)."""
    n = (dx * dx + dy * dy) ** 0.5 or 1.0
    ux, uy = dx / n, dy / n
    bx, by = x - ux * size, y - uy * size
    px, py = -uy * size * 0.45, ux * size * 0.45
    return (f'<polygon class="{cls}" points="{x:.1f},{y:.1f} {bx + px:.1f},{by + py:.1f} '
            f'{bx - px:.1f},{by - py:.1f}"/>')


GLABEL_SPACING = 0.1  # titres de groupe : majuscules et letter-spacing 0.06em (style.css), mesurés à 0,70 em


def text_bg(x, y, label, size, anchor="middle", cls="dg-elabel", pad=3.5, spacing=0.0):
    """Texte posé sur un rectangle de la couleur du fond, pour couper le trait dessous."""
    w = tw(label, size) + len(str(label)) * size * spacing + 2 * pad
    if anchor == "middle":
        rx = x - w / 2
    elif anchor == "start":
        rx = x - pad
    else:
        rx = x - w + pad
    return (f'<rect class="dg-knock" x="{rx:.1f}" y="{y - size:.1f}" width="{w:.1f}" '
            f'height="{size + 5:.1f}" rx="3"/>'
            f'<text class="{cls}" x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}" '
            f'font-size="{size}">{esc(label)}</text>')


def wrap(text, width):
    words, lines, cur = str(text).split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > width:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    return lines or [""]


def svg_open(w, h, caption, kind):
    floor = int(min(w, 620))
    return (f'<svg class="dg dg-{kind}" role="img" aria-label="{esc(caption)}" '
            f'viewBox="0 0 {w:.0f} {h:.0f}" width="{w:.0f}" height="{h:.0f}" '
            f'style="min-width:{floor}px" xmlns="http://www.w3.org/2000/svg">')


def as_line(raw):
    """Une entrée YAML « a -> b: texte » non citée est lue comme un dictionnaire : on la recolle."""
    if isinstance(raw, dict) and len(raw) == 1:
        (k, v), = raw.items()
        return f"{k}: {'' if v is None else v}".strip()
    return str(raw).strip()


# --------------------------------------------------------------------------- sequence

STEP_RE = re.compile(r"^(.+?)\s+(-->|->|=>)\s+(.+?)\s*:\s*(.*)$")
NOTE_RE = re.compile(r"^note\s+(.+?)\s*:\s*(.+)$", re.I)
SEP_RE = re.compile(r"^==\s*(.+?)\s*==$")


def render_sequence(spec):
    actors = spec.get("actors")
    if not isinstance(actors, list) or len(actors) < 2:
        raise DiagramError("sequence : « actors » doit lister au moins deux acteurs")
    ids, labels = [], {}
    for a in actors:
        if isinstance(a, dict):
            (k, v), = a.items()
            ids.append(str(k))
            labels[str(k)] = str(v)
        else:
            ids.append(str(a))
            labels[str(a)] = str(a)
    if len(ids) > 5:
        raise DiagramError("sequence : cinq acteurs au plus, sinon le schéma devient illisible sur téléphone")
    idx = {a: i for i, a in enumerate(ids)}
    steps = []
    for raw in spec.get("steps") or []:
        raw = as_line(raw)
        m = SEP_RE.match(raw)
        if m:
            steps.append({"kind": "sep", "text": m.group(1)})
            continue
        m = NOTE_RE.match(raw)
        if m:
            if m.group(1) not in idx:
                raise DiagramError(f"sequence : acteur inconnu « {m.group(1)} » dans « {raw} »")
            steps.append({"kind": "note", "a": m.group(1), "lines": wrap(m.group(2), 32)})
            continue
        m = STEP_RE.match(raw)
        if not m:
            raise DiagramError(f"sequence : étape illisible « {raw} » (attendu : A -> B: texte)")
        a, arrow, b, label = m.groups()
        for x in (a, b):
            if x not in idx:
                raise DiagramError(f"sequence : acteur inconnu « {x} » dans « {raw} »")
        if len(label) > 46:
            raise DiagramError(f"sequence : libellé trop long (46 caractères au plus) : « {label} »")
        steps.append({"kind": "msg", "a": a, "b": b, "label": label, "arrow": arrow})
    if not steps:
        raise DiagramError("sequence : aucune étape")

    n = len(ids)
    head_w = [max(92.0, tw(labels[i], 13) + 28) for i in ids]
    gaps = [max(118.0, (head_w[k] + head_w[k + 1]) / 2 + 22) for k in range(n - 1)]
    left = head_w[0] / 2
    right = head_w[-1] / 2
    for s in steps:
        if s["kind"] == "msg":
            i, j = idx[s["a"]], idx[s["b"]]
            if i == j:
                need = tw(s["label"], 12) + 46
                if i == n - 1:
                    right = max(right, need)
                else:
                    gaps[i] = max(gaps[i], need + 10)
                continue
            lo, hi = min(i, j), max(i, j)
            need = tw(s["label"], 12) + 62
            cur = sum(gaps[lo:hi])
            if cur < need:
                add = (need - cur) / (hi - lo)
                for k in range(lo, hi):
                    gaps[k] += add
        elif s["kind"] == "note":
            i = idx[s["a"]]
            half = max(tw(l, 12) for l in s["lines"]) / 2 + 12
            if i == 0:
                left = max(left, half)
            if i == n - 1:
                right = max(right, half)
    m = 14
    xs = [m + left]
    for g in gaps:
        xs.append(xs[-1] + g)
    width = xs[-1] + right + m

    out, y = [], 12.0
    head_h = 30.0
    body_top = y + head_h
    y = body_top + 30
    num = 0
    body = []
    for s in steps:
        if s["kind"] == "sep":
            y += 4
            body.append(f'<line class="dg-sepline" x1="{m}" y1="{y:.1f}" x2="{width - m:.1f}" y2="{y:.1f}"/>')
            body.append(text_bg(width / 2, y + 4, s["text"], 11, cls="dg-sep"))
            y += 34
        elif s["kind"] == "note":
            x = xs[idx[s["a"]]]
            w = max(tw(l, 12) for l in s["lines"]) + 22
            h = len(s["lines"]) * 16 + 12
            body.append(f'<rect class="dg-note" x="{x - w / 2:.1f}" y="{y - 14:.1f}" width="{w:.1f}" '
                        f'height="{h:.1f}" rx="4"/>')
            for k, l in enumerate(s["lines"]):
                body.append(f'<text class="dg-notetext" x="{x:.1f}" y="{y + 3 + k * 16:.1f}" '
                            f'text-anchor="middle" font-size="12">{esc(l)}</text>')
            y += h + 20
        else:
            num += 1
            i, j = idx[s["a"]], idx[s["b"]]
            cls = "dg-edge" + (" dashed" if s["arrow"] == "-->" else "") + (" accent" if s["arrow"] == "=>" else "")
            acls = "dg-arrow" + (" accent" if s["arrow"] == "=>" else "")
            xa, xb = xs[i], xs[j]
            if i == j:
                body.append(f'<path class="{cls}" d="M{xa:.1f},{y:.1f} h26 v18 h-19"/>')
                body.append(arrow_head(xa + 1, y + 18, -1, 0, acls))
                body.append(f'<circle class="dg-num" cx="{xa:.1f}" cy="{y:.1f}" r="8.5"/>'
                            f'<text class="dg-numtext" x="{xa:.1f}" y="{y + 3.6:.1f}" text-anchor="middle" '
                            f'font-size="10">{num}</text>')
                body.append(f'<text class="dg-elabel" x="{xa + 34:.1f}" y="{y + 13:.1f}" font-size="12">'
                            f'{esc(s["label"])}</text>')
                y += 52
            else:
                d = 1 if xb > xa else -1
                body.append(f'<line class="{cls}" x1="{xa:.1f}" y1="{y:.1f}" x2="{xb - d * 2:.1f}" y2="{y:.1f}"/>')
                body.append(arrow_head(xb - d * 1, y, d, 0, acls))
                body.append(f'<circle class="dg-num" cx="{xa:.1f}" cy="{y:.1f}" r="8.5"/>'
                            f'<text class="dg-numtext" x="{xa:.1f}" y="{y + 3.6:.1f}" text-anchor="middle" '
                            f'font-size="10">{num}</text>')
                body.append(f'<text class="dg-elabel" x="{(xa + xb) / 2:.1f}" y="{y - 7:.1f}" '
                            f'text-anchor="middle" font-size="12">{esc(s["label"])}</text>')
                y += 40
    height = y + 2
    caption = spec.get("caption", "")
    out.append(svg_open(width, height, caption, "sequence"))
    for i, a in enumerate(ids):
        out.append(f'<line class="dg-life" x1="{xs[i]:.1f}" y1="{body_top:.1f}" x2="{xs[i]:.1f}" '
                   f'y2="{height - 6:.1f}"/>')
    out.extend(body)
    for i, a in enumerate(ids):
        w = head_w[i]
        out.append(f'<rect class="dg-actor" x="{xs[i] - w / 2:.1f}" y="12" width="{w:.1f}" height="{head_h}" rx="6"/>'
                   f'<text class="dg-label" x="{xs[i]:.1f}" y="{12 + head_h / 2 + 4.2:.1f}" text-anchor="middle" '
                   f'font-size="13">{esc(labels[a])}</text>')
    out.append("</svg>")
    return "".join(out)


# ----------------------------------------------------------------------------- blocks

EDGE_RE = re.compile(r"^(\S+)\s+(<->|-->|->|=>|--)\s+(\S+?)\s*(?::\s*(.*))?$")
NODE_STYLES = {"default", "accent", "store", "ext", "muted"}
NODE_H = 54.0
LANE = 20.0


def render_blocks(spec):
    raw_nodes = spec.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise DiagramError("blocks : « nodes » est vide")
    nodes, order = {}, []
    for raw in raw_nodes:
        try:
            nid = str(raw["id"])
            col, row = int(raw["at"][0]), int(raw["at"][1])
        except Exception:
            raise DiagramError(f"blocks : nœud illisible {raw!r} (attendu : id, label, at: [colonne, ligne])")
        style = raw.get("style", "default")
        if style not in NODE_STYLES:
            raise DiagramError(f"blocks : style inconnu « {style} » pour « {nid} »")
        label = str(raw.get("label", nid))
        sub = str(raw.get("sub", "") or "")
        span = int(raw.get("w", 1))
        if len(label) > 26 * span or len(sub) > 32 * span:
            raise DiagramError(f"blocks : texte trop long pour « {nid} » (label 26, sub 32 caractères au plus "
                               "par colonne occupée)")
        if nid in nodes:
            raise DiagramError(f"blocks : identifiant en double « {nid} »")
        if col < 1 or row < 1:
            raise DiagramError(f"blocks : « {nid} » hors grille (les colonnes et lignes commencent à 1)")
        nodes[nid] = {"id": nid, "label": label, "sub": sub, "col": col, "row": row,
                      "w": int(raw.get("w", 1)), "style": style}
        order.append(nid)
    ncols = max(n["col"] + n["w"] - 1 for n in nodes.values())
    nrows = max(n["row"] for n in nodes.values())
    if ncols > 4:
        raise DiagramError("blocks : quatre colonnes au plus, sinon le schéma devient illisible sur téléphone")
    cells = {}
    for n in nodes.values():
        for c in range(n["col"], n["col"] + n["w"]):
            if (c, n["row"]) in cells:
                raise DiagramError(f"blocks : « {n['id']} » et « {cells[(c, n['row'])]} » occupent la même case")
            cells[(c, n["row"])] = n["id"]

    edges = []
    for raw in spec.get("edges") or []:
        raw = as_line(raw)
        m = EDGE_RE.match(raw)
        if not m:
            raise DiagramError(f"blocks : flèche illisible « {raw} » (attendu : a -> b: texte)")
        a, arrow, b, label = m.groups()
        for x in (a, b):
            if x not in nodes:
                raise DiagramError(f"blocks : nœud inconnu « {x} » dans « {raw} »")
        if a == b:
            raise DiagramError(f"blocks : une flèche ne peut pas boucler sur « {a} »")
        label = (label or "").strip()
        if len(label) > 30:
            raise DiagramError(f"blocks : libellé de flèche trop long (30 caractères au plus) : « {label} »")
        edges.append({"a": a, "b": b, "arrow": arrow, "label": label})

    groups = []
    for raw in spec.get("groups") or []:
        try:
            c1, r1 = int(raw["from"][0]), int(raw["from"][1])
            c2, r2 = int(raw["to"][0]), int(raw["to"][1])
        except Exception:
            raise DiagramError(f"blocks : groupe illisible {raw!r} (attendu : label, from, to)")
        if not (1 <= c1 <= c2 <= ncols and 1 <= r1 <= r2 <= nrows):
            raise DiagramError(f"blocks : groupe « {raw.get('label')} » hors grille")
        groups.append({"label": str(raw.get("label", "")), "c1": c1, "r1": r1, "c2": c2, "r2": r2,
                       "style": raw.get("style", "default")})
    for g in groups:
        g["height"] = sum(1 for o in groups if o is not g and o["c1"] >= g["c1"] and o["c2"] <= g["c2"]
                          and o["r1"] >= g["r1"] and o["r2"] <= g["r2"])
        g["pad"] = 13.0 + 13.0 * g["height"]
    max_pad = max([g["pad"] for g in groups], default=0.0)

    # Classement de chaque flèche : droite horizontale, droite verticale, arc ou coude.
    def between_row(row, c_lo, c_hi):
        return [cells[(c, row)] for c in range(c_lo + 1, c_hi) if (c, row) in cells]

    for e in edges:
        a, b = nodes[e["a"]], nodes[e["b"]]
        if a["row"] == b["row"]:
            left, right = (a, b) if a["col"] < b["col"] else (b, a)
            blockers = [x for x in between_row(a["row"], left["col"] + left["w"] - 1, right["col"])
                        if x not in (a["id"], b["id"])]
            e["route"] = "arc" if blockers else "h"
            if e["route"] == "arc":
                e["gap"] = a["row"] - 2
        elif ((a["col"] >= b["col"] and a["col"] + a["w"] <= b["col"] + b["w"])
              or (b["col"] >= a["col"] and b["col"] + b["w"] <= a["col"] + a["w"])):
            # L'une des deux boîtes est au-dessus de l'autre : trait vertical à l'aplomb de la plus étroite.
            narrow = a if a["w"] <= b["w"] else b
            lo, hi = sorted((a["row"], b["row"]))
            for r in range(lo + 1, hi):
                for c in range(narrow["col"], narrow["col"] + narrow["w"]):
                    if (c, r) in cells:
                        raise DiagramError(f"blocks : la flèche {e['a']} -> {e['b']} traverse « {cells[(c, r)]} »")
            e["route"] = "v"
            e["narrow"] = "a" if narrow is a else "b"
        else:
            down = b["row"] > a["row"]
            lo, hi = sorted((a["row"], b["row"]))

            def free(node):
                return all((c, r) not in cells for r in range(lo + 1, hi)
                           for c in range(node["col"], node["col"] + node["w"]))
            if hi - lo == 1 or free(b):
                e["gap"] = a["row"] - 1 if down else a["row"] - 2
            elif free(a):
                e["gap"] = b["row"] - 2 if down else b["row"] - 1
            else:
                raise DiagramError(f"blocks : la flèche {e['a']} -> {e['b']} traverserait une boîte ; "
                                   "rapproche les deux nœuds ou libère une colonne")
            e["route"] = "z"

    lanes = {}
    for e in edges:
        if e["route"] in ("arc", "z"):
            lanes.setdefault(e["gap"], []).append(e)
    for gap, lst in lanes.items():
        for k, e in enumerate(lst):
            e["lane"] = k
            e["lanes"] = len(lst)

    # Largeurs de colonnes et d'intervalles.
    colw = [128.0] * ncols
    for n in nodes.values():
        need = max(tw(n["label"], 13.5) + 30, tw(n["sub"], 11.5) + 24)
        if n["w"] == 1:
            colw[n["col"] - 1] = max(colw[n["col"] - 1], need)
    colgap = [54.0 + 2 * max_pad * 0.5] * max(ncols - 1, 0)
    rowgap = [50.0 + max_pad] * max(nrows - 1, 0)
    top_extra = 0.0
    for e in edges:
        a, b = nodes[e["a"]], nodes[e["b"]]
        if e["route"] == "h":
            left, right = (a, b) if a["col"] < b["col"] else (b, a)
            k0, k1 = left["col"] + left["w"] - 2, right["col"] - 2
            span = list(range(k0, k1 + 1))
            need = tw(e["label"], 12) + 30 if e["label"] else 0
            cur = sum(colgap[k] for k in span) + sum(colw[k] for k in span[1:])
            if cur < need:
                for k in span:
                    colgap[k] += (need - cur) / len(span)
        elif e["route"] in ("arc", "z"):
            need = 50.0 + max_pad + (e["lanes"] - 1) * LANE + (8 if e["label"] else 0)
            if e["gap"] < 0:
                top_extra = max(top_extra, 30.0 + e["lanes"] * LANE)
            elif e["gap"] < len(rowgap):
                rowgap[e["gap"]] = max(rowgap[e["gap"]], need)
    for n in nodes.values():
        if n["w"] > 1:
            need = max(tw(n["label"], 13.5) + 30, tw(n["sub"], 11.5) + 24)
            ks = range(n["col"] - 1, n["col"] - 1 + n["w"])
            cur = sum(colw[k] for k in ks) + sum(colgap[k] for k in list(ks)[:-1])
            if cur < need:
                for k in ks:
                    colw[k] += (need - cur) / n["w"]
    for g in groups:
        # Le cadre d'un groupe doit contenir son titre (majuscules espacées, voir GLABEL_SPACING).
        if g["label"]:
            need = 14 + tw(g["label"], 11) + len(g["label"]) * 11 * GLABEL_SPACING + 10 - 2 * g["pad"]
            ks = range(g["c1"] - 1, g["c2"])
            cur = sum(colw[k] for k in ks) + sum(colgap[k] for k in list(ks)[:-1])
            if cur < need:
                for k in ks:
                    colw[k] += (need - cur) / len(ks)

    margin = 14.0 + max_pad + (8 if groups else 0)
    colx = [margin]
    for k in range(ncols - 1):
        colx.append(colx[-1] + colw[k] + colgap[k])
    rowy = [margin + top_extra]
    for k in range(nrows - 1):
        rowy.append(rowy[-1] + NODE_H + rowgap[k])
    width = colx[-1] + colw[-1] + margin
    height = rowy[-1] + NODE_H + margin
    for g in groups:
        # Le titre d'un groupe part du bord gauche du cadre : il ne doit pas sortir du SVG.
        if g["label"]:
            gx1 = colx[g["c1"] - 1] - g["pad"]
            need = gx1 + 14 + tw(g["label"], 11) + len(g["label"]) * 11 * GLABEL_SPACING + 10
            width = max(width, need)

    for n in nodes.values():
        n["x"] = colx[n["col"] - 1]
        last = n["col"] + n["w"] - 2
        n["wd"] = colx[last] + colw[last] - n["x"]
        n["y"] = rowy[n["row"] - 1]
        n["cx"], n["cy"] = n["x"] + n["wd"] / 2, n["y"] + NODE_H / 2

    def gap_y(gap):
        if gap < 0:
            return rowy[0] - 26.0
        return rowy[gap] + NODE_H + rowgap[gap] / 2

    # Ports : les flèches qui touchent le même côté d'une boîte s'y répartissent.
    sides = {}
    for e in edges:
        a, b = nodes[e["a"]], nodes[e["b"]]
        if e["route"] == "h":
            left = a if a["col"] < b["col"] else b
            e["sa"], e["sb"] = ("right", "left") if left is a else ("left", "right")
        elif e["route"] == "v":
            e["sa"], e["sb"] = ("bottom", "top") if b["row"] > a["row"] else ("top", "bottom")
        elif e["route"] == "arc":
            e["sa"] = e["sb"] = "top"
        else:
            gy = gap_y(e["gap"])
            e["sa"] = "bottom" if gy > a["cy"] else "top"
            e["sb"] = "bottom" if gy > b["cy"] else "top"
        sides.setdefault((e["a"], e["sa"]), []).append((e, "a"))
        sides.setdefault((e["b"], e["sb"]), []).append((e, "b"))
    for (nid, side), lst in sides.items():
        n = nodes[nid]

        def other(item):
            e, end = item
            o = nodes[e["b"] if end == "a" else e["a"]]
            return (o["cx"], o["cy"]) if side in ("top", "bottom") else (o["cy"], o["cx"])
        lst.sort(key=other)
        for k, (e, end) in enumerate(lst):
            f = (k + 1) / (len(lst) + 1)
            if side in ("top", "bottom"):
                p = (n["x"] + n["wd"] * f, n["y"] if side == "top" else n["y"] + NODE_H)
            else:
                p = (n["x"] if side == "left" else n["x"] + n["wd"], n["y"] + NODE_H * f)
            e["p" + end] = p

    out = [svg_open(width, height, spec.get("caption", ""), "blocks")]
    for g in sorted(groups, key=lambda g: -g["height"]):
        x1 = colx[g["c1"] - 1] - g["pad"]
        y1 = rowy[g["r1"] - 1] - g["pad"] - 4
        x2 = colx[g["c2"] - 1] + colw[g["c2"] - 1] + g["pad"]
        y2 = rowy[g["r2"] - 1] + NODE_H + g["pad"]
        cls = "dg-group" + (" accent" if g["style"] == "accent" else "")
        out.append(f'<rect class="{cls}" x="{x1:.1f}" y="{y1:.1f}" width="{x2 - x1:.1f}" '
                   f'height="{y2 - y1:.1f}" rx="10"/>')
        if g["label"]:
            out.append(text_bg(x1 + 14, y1 + 3.5, g["label"], 11, anchor="start", cls="dg-glabel", pad=5,
                               spacing=GLABEL_SPACING))

    labels_svg = []
    for e in edges:
        (ax, ay), (bx, by) = e["pa"], e["pb"]
        cls = "dg-edge" + (" dashed" if e["arrow"] == "-->" else "") + (" accent" if e["arrow"] == "=>" else "")
        acls = "dg-arrow" + (" accent" if e["arrow"] == "=>" else "")
        if e["route"] == "h":
            y = (ay + by) / 2
            ay = by = y
            pts = [(ax, ay), (bx, by)]
            lx, ly, anchor = (ax + bx) / 2, y - 6, "middle"
        elif e["route"] == "v":
            x = ax if e["narrow"] == "a" else bx
            ax = bx = x
            pts = [(ax, ay), (bx, by)]
            lx, ly, anchor = x + 8, (ay + by) / 2 + 4, "start"
        else:
            gy = gap_y(e["gap"]) + (e["lane"] - (e["lanes"] - 1) / 2) * LANE
            pts = [(ax, ay), (ax, gy), (bx, gy), (bx, by)]
            lx, ly, anchor = (ax + bx) / 2, gy - 6, "middle"
        d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts)
        out.append(f'<path class="{cls}" d="{d}"/>')
        if e["arrow"] != "--":
            (px, py), (qx, qy) = pts[-2], pts[-1]
            out.append(arrow_head(qx, qy, qx - px, qy - py, acls))
        if e["arrow"] == "<->":
            (px, py), (qx, qy) = pts[1], pts[0]
            out.append(arrow_head(qx, qy, qx - px, qy - py, acls))
        if e["label"]:
            labels_svg.append(text_bg(lx, ly, e["label"], 12, anchor=anchor))
            if anchor == "start":
                # Libellé d'un lien vertical, posé à droite du trait : le SVG s'élargit s'il en sort.
                right = lx + tw(e["label"], 12) + 3.5 + 8
                if right > width:
                    width = right
                    out[0] = svg_open(width, height, spec.get("caption", ""), "blocks")

    for nid in order:
        n = nodes[nid]
        out.append(f'<rect class="dg-node {n["style"]}" x="{n["x"]:.1f}" y="{n["y"]:.1f}" '
                   f'width="{n["wd"]:.1f}" height="{NODE_H}" rx="7"/>')
        if n["style"] == "store":
            out.append(f'<line class="dg-storeline" x1="{n["x"] + 6:.1f}" y1="{n["y"] + NODE_H - 6:.1f}" '
                       f'x2="{n["x"] + n["wd"] - 6:.1f}" y2="{n["y"] + NODE_H - 6:.1f}"/>')
        ty = n["cy"] + 4.5 if not n["sub"] else n["cy"] - 3
        out.append(f'<text class="dg-label {n["style"]}" x="{n["cx"]:.1f}" y="{ty:.1f}" text-anchor="middle" '
                   f'font-size="13.5">{esc(n["label"])}</text>')
        if n["sub"]:
            out.append(f'<text class="dg-sub" x="{n["cx"]:.1f}" y="{n["cy"] + 13:.1f}" text-anchor="middle" '
                       f'font-size="11.5">{esc(n["sub"])}</text>')
    out.extend(labels_svg)
    out.append("</svg>")
    return "".join(out)


def render(source):
    """Rend le contenu d'un bloc ```diagram en <figure> HTML. Lève DiagramError."""
    try:
        spec = yaml.safe_load(source)
    except yaml.YAMLError as exc:
        raise DiagramError(f"YAML invalide : {exc}")
    if not isinstance(spec, dict):
        raise DiagramError("le bloc diagram doit être un dictionnaire YAML")
    caption = str(spec.get("caption", "")).strip()
    if not caption:
        raise DiagramError("« caption » est obligatoire : la phrase qui dit ce que le schéma montre")
    kind = spec.get("type")
    if kind == "sequence":
        svg = render_sequence(spec)
    elif kind == "blocks":
        svg = render_blocks(spec)
    else:
        raise DiagramError("« type » doit valoir sequence ou blocks")
    return (f'<figure class="fig"><div class="fig-scroll">{svg}</div>'
            f'<figcaption>{esc(caption)}</figcaption></figure>')
