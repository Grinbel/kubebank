"""Générateur du jeu de données « Bot Hunter » du domaine MLOps de sysbank.

Déterministe : graine fixe (GRAINE), mêmes fichiers octet pour octet à chaque lancement avec
les versions de versions.env. Écrit dans content/mlops/donnees/ :

  semaine1.json / .csv   3000 sessions de la semaine du 2 au 8 novembre 2026 (entraînement)
  semaine2.json / .csv   3000 sessions de la semaine du 9 au 15 novembre 2026 (production)
  plan2d.json            sous-ensembles 2D prêts pour les scènes (vitesse x linéarité, etc.)
  schema.json            description de chaque colonne (nom, unité, sens) et des profils

Lancement (depuis la racine du dépôt) : lab/mlops/py.sh lab/mlops/botgen.py

Le monde simulé
---------------
Une plateforme web observe chaque session : vitesse de clic, rythme des requêtes, forme des
trajectoires de souris. Six profils, tirés de lois choisies pour rester plausibles :

  humains  bureau        souris classique : clics lents, trajectoires courbes, rythme irrégulier
           gros_cliqueur joueurs, saisie en masse : clics rapides, trajectoires assez droites
                         (moins que celles d'un script), rythme rapide mais irrégulier
           tactile       doigt sur écran : pas de survol, le pointeur saute en ligne droite
                         d'un point à l'autre (linéarité proche de 1), clics lents
  bots     rapide        script naïf : clics très rapides, lignes droites, rythme d'horloge,
                         hébergé dans des centres de données (pays « cloud »)
           lent          le même script ralenti en semaine 2 pour passer sous les règles :
                         vitesse humaine, mais toujours lignes droites et rythme d'horloge,
                         et proxys résidentiels (pays humains)
           furtif        rejoue une session humaine enregistrée, avec un bruit de 1 % :
                         toutes les mesures sont humaines et presque identiques entre elles

La semaine 2 change aussi côté humain : une application mobile sort et fait passer la part
des tactiles de 14 % à 35 %. Les bots passent de 4 % à 6 % des sessions.

L'étiquette est_bot vient de l'équipe de modération et contient des erreurs voulues (0,2 % des
humains signalés à tort, 4 % des bots non repérés, nombres exacts arrondis) : c'est ce qu'un
modèle trop complexe apprend par cœur (module 3). profil garde la vérité du générateur.

La fuite construite (module 4) : en semaine 1, les sessions de bots confirmés ont été
réimportées depuis l'outil de modération, qui leur a attribué un nouvel identifiant dans un
bloc à part. session_id « contient » donc l'étiquette. En semaine 2 (flux de production),
les identifiants sont séquentiels dans l'ordre d'arrivée, sans lien avec l'étiquette.
"""

import csv
import json
import os
from datetime import datetime, timedelta, timezone

import numpy as np

GRAINE = 20261205
SORTIE = os.path.join("content", "mlops", "donnees")

PAYS_HUMAINS = (["FR", "BE", "CH", "CA", "MA", "DZ", "SN", "TN", "US", "DE"],
                [0.50, 0.08, 0.06, 0.08, 0.07, 0.06, 0.04, 0.04, 0.04, 0.03])
PAYS_CLOUD = (["US", "NL", "DE", "SG", "IE", "FR"],
              [0.32, 0.24, 0.16, 0.12, 0.08, 0.08])

# Composition de chaque semaine : profil -> nombre de sessions.
COMPOSITION = {
    1: {"bureau": 2160, "gros_cliqueur": 300, "tactile": 420,
        "bot_rapide": 120, "bot_lent": 0, "bot_furtif": 0},
    2: {"bureau": 1530, "gros_cliqueur": 240, "tactile": 1050,
        "bot_rapide": 15, "bot_lent": 120, "bot_furtif": 45},
}


def lognormal(rng, mediane, sigma, n):
    """Loi log-normale de médiane donnée : la plupart des durées et des vitesses en suivent une."""
    return mediane * np.exp(sigma * rng.standard_normal(n))


def heures_humaines(rng, n):
    """Heures de connexion humaines : creux la nuit, pic à midi et pic du soir."""
    poids = np.array([1, 0.6, 0.4, 0.3, 0.3, 0.4, 1, 2, 3, 3.5, 3.5, 4,
                      5, 5, 4, 3.5, 3.5, 4, 5, 6, 7, 7, 5, 2.5])
    return rng.choice(24, size=n, p=poids / poids.sum())


def profil(rng, nom, n):
    """Tire n sessions d'un profil. Renvoie un dictionnaire de colonnes numpy."""
    if nom == "bureau":
        clics = lognormal(rng, 6.0, 0.55, n)
        lin = rng.beta(5, 6, n)
        inter = lognormal(rng, 5200, 0.55, n)
        cv = lognormal(rng, 1.0, 0.30, n)
        req = lognormal(rng, 24, 0.7, n)
        heure = heures_humaines(rng, n)
        pays = rng.choice(PAYS_HUMAINS[0], size=n, p=PAYS_HUMAINS[1])
    elif nom == "gros_cliqueur":
        clics = lognormal(rng, 26.0, 0.35, n)
        lin = rng.beta(5, 3.5, n)
        inter = lognormal(rng, 700, 0.45, n)
        cv = lognormal(rng, 0.75, 0.30, n)
        req = lognormal(rng, 60, 0.6, n)
        heure = heures_humaines(rng, n)
        pays = rng.choice(PAYS_HUMAINS[0], size=n, p=PAYS_HUMAINS[1])
    elif nom == "tactile":
        clics = lognormal(rng, 8.0, 0.8, n)
        lin = rng.beta(120, 1.5, n)
        inter = lognormal(rng, 6000, 0.5, n)
        cv = lognormal(rng, 1.1, 0.30, n)
        req = lognormal(rng, 20, 0.7, n)
        heure = heures_humaines(rng, n)
        pays = rng.choice(PAYS_HUMAINS[0], size=n, p=PAYS_HUMAINS[1])
    elif nom == "bot_rapide":
        clics = lognormal(rng, 60.0, 0.30, n)
        lin = rng.beta(40, 4, n)
        inter = lognormal(rng, 900, 0.35, n)
        cv = lognormal(rng, 0.18, 0.35, n)
        req = lognormal(rng, 220, 0.5, n)
        heure = rng.integers(0, 24, n)
        pays = rng.choice(PAYS_CLOUD[0], size=n, p=PAYS_CLOUD[1])
    elif nom == "bot_lent":
        clics = lognormal(rng, 8.0, 0.40, n)
        lin = rng.beta(40, 4, n)
        inter = lognormal(rng, 5500, 0.40, n)
        cv = lognormal(rng, 0.18, 0.35, n)
        req = lognormal(rng, 30, 0.5, n)
        # La moitié suit des heures humaines (le script s'adapte), l'autre tourne en continu.
        heure = np.where(rng.random(n) < 0.5, heures_humaines(rng, n), rng.integers(0, 24, n))
        pays = rng.choice(PAYS_HUMAINS[0], size=n, p=PAYS_HUMAINS[1])
    elif nom == "bot_furtif":
        # Une seule session humaine enregistrée, rejouée avec 1 % de bruit multiplicatif.
        def rejoue(valeur):
            return valeur * (1 + 0.01 * rng.standard_normal(n))
        clics = rejoue(9.4)
        lin = rejoue(0.47)
        inter = rejoue(6100.0)
        cv = rejoue(0.94)
        req = rejoue(41.0)
        heure = rng.choice([2, 3, 4], size=n)
        pays = np.full(n, "FR")
    else:
        raise ValueError(nom)
    ecart = inter * cv
    return {
        "clics_par_min": np.round(clics, 1),
        "intervalle_moyen_ms": np.round(inter).astype(int),
        "intervalle_ecart_type_ms": np.round(ecart).astype(int),
        "linearite_souris": np.round(np.clip(lin, 0, 1), 3),
        "nb_requetes": np.maximum(2, np.round(req)).astype(int),
        "heure": heure.astype(int),
        "pays": pays.astype(str),
    }


def semaine(rng, numero):
    """Assemble une semaine : profils mélangés, horodatages, identifiants de session."""
    blocs = []
    for nom, n in COMPOSITION[numero].items():
        if n == 0:
            continue
        cols = profil(rng, nom, n)
        cols["profil"] = np.full(n, nom)
        blocs.append(cols)
    lignes = {k: np.concatenate([b[k] for b in blocs]) for k in blocs[0]}
    n = len(lignes["profil"])
    vrai_bot = np.char.startswith(lignes["profil"].astype(str), "bot_")
    # L'étiquette vient de l'équipe de modération, qui se trompe parfois : 0,2 % des humains
    # signalés à tort, 4 % des bots non repérés. Ces erreurs sont ce qu'un modèle trop
    # complexe apprend par cœur (module 3). Les bots furtifs, eux, sont tous repérés après
    # coup (enquête sur la semaine 2) : la vérité est dans profil.
    # Nombres exacts (arrondis), tirés au hasard parmi les candidats.
    erreur = np.zeros(n, dtype=bool)
    for candidats, taux in ((vrai_bot & (lignes["profil"] != "bot_furtif"), 0.04),
                            (~vrai_bot, 0.002)):
        idx = np.flatnonzero(candidats)
        erreur[rng.choice(idx, int(round(taux * len(idx))), replace=False)] = True
    lignes["est_bot"] = np.where(erreur, ~vrai_bot, vrai_bot).astype(int)

    # Horodatage : un jour de la semaine au hasard, l'heure tirée par le profil, minutes et
    # secondes au hasard. Lundi 2 novembre 2026 pour la semaine 1, lundi 9 pour la semaine 2.
    lundi = datetime(2026, 11, 2 + 7 * (numero - 1), tzinfo=timezone.utc)
    jours = rng.integers(0, 7, n)
    secondes = rng.integers(0, 3600, n)
    debut = [lundi + timedelta(days=int(j), hours=int(h), seconds=int(s))
             for j, h, s in zip(jours, lignes["heure"], secondes)]
    ordre = np.argsort(np.array([d.timestamp() for d in debut]), kind="stable")
    lignes = {k: v[ordre] for k, v in lignes.items()}
    debut = [debut[i] for i in ordre]
    lignes["debut"] = np.array([d.strftime("%Y-%m-%dT%H:%M:%SZ") for d in debut])

    # Identifiants : séquentiels dans l'ordre d'arrivée, avec des trous (sessions d'autres
    # services). En semaine 1, les bots confirmés sont réimportés dans un bloc à part.
    base = 4_810_000 if numero == 1 else 4_830_000
    ids = base + np.cumsum(rng.integers(1, 6, n))
    if numero == 1:
        bots = lignes["est_bot"] == 1
        nb = int(bots.sum())
        ids = ids.copy()
        ids[bots] = 4_870_000 + np.sort(rng.choice(5000, nb, replace=False))
    lignes["session_id"] = ids
    lignes["semaine"] = np.full(n, numero)
    return lignes


COLONNES = ["session_id", "semaine", "debut", "heure", "pays", "clics_par_min",
            "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris",
            "nb_requetes", "profil", "est_bot"]

SCHEMA = {
    "jeu": "Bot Hunter (synthétique, généré par lab/mlops/botgen.py, graine %d)" % GRAINE,
    "lignes": "une ligne = une session de navigation observée sur la plateforme",
    "colonnes": [
        {"nom": "session_id", "type": "entier", "unite": None,
         "sens": "identifiant de session. Piège du module 4 : en semaine 1, les bots confirmés "
                 "ont été réimportés depuis l'outil de modération avec un identifiant d'un bloc "
                 "à part (4 870 000 et plus) ; ne jamais s'en servir comme variable"},
        {"nom": "semaine", "type": "entier", "unite": None,
         "sens": "1 = semaine du 2 au 8 novembre 2026 (entraînement), 2 = du 9 au 15 (production)"},
        {"nom": "debut", "type": "texte ISO 8601", "unite": "UTC",
         "sens": "début de la session"},
        {"nom": "heure", "type": "entier", "unite": "heure (0-23, UTC)",
         "sens": "heure de début de la session"},
        {"nom": "pays", "type": "texte", "unite": "code ISO 3166-1 alpha-2",
         "sens": "pays de l'adresse IP (géolocalisation)"},
        {"nom": "clics_par_min", "type": "réel", "unite": "clics par minute",
         "sens": "vitesse de clic moyenne sur la session"},
        {"nom": "intervalle_moyen_ms", "type": "entier", "unite": "milliseconde",
         "sens": "temps moyen entre deux requêtes successives de la session"},
        {"nom": "intervalle_ecart_type_ms", "type": "entier", "unite": "milliseconde",
         "sens": "écart-type des temps entre requêtes : petit = rythme régulier, d'horloge"},
        {"nom": "linearite_souris", "type": "réel", "unite": "sans unité, 0 à 1",
         "sens": "distance en ligne droite divisée par la longueur du chemin parcouru par le "
                 "pointeur, moyennée sur les déplacements : 1 = lignes parfaitement droites"},
        {"nom": "nb_requetes", "type": "entier", "unite": "requêtes",
         "sens": "nombre de requêtes HTTP de la session"},
        {"nom": "profil", "type": "texte", "unite": None,
         "sens": "vérité du générateur, jamais une variable : bureau, gros_cliqueur, tactile "
                 "(humains), bot_rapide, bot_lent, bot_furtif (bots)"},
        {"nom": "est_bot", "type": "entier 0/1", "unite": None,
         "sens": "étiquette : 1 = bot, 0 = humain, posée par l'équipe de modération. Elle contient des "
                 "erreurs voulues : environ 0,2 % des humains signalés à tort et 4 % des bots "
                 "non repérés (la vérité du générateur est dans profil)"},
    ],
    "profils": {
        "bureau": "humain à la souris : clics lents, trajectoires courbes, rythme irrégulier",
        "gros_cliqueur": "humain très actif (jeu, saisie en masse) : clics rapides, trajectoires très courbes",
        "tactile": "humain au doigt : le pointeur saute en ligne droite (linéarité proche de 1), clics lents",
        "bot_rapide": "script naïf hébergé dans le cloud : clics très rapides, lignes droites, rythme d'horloge",
        "bot_lent": "le script ralenti de la semaine 2 : vitesse humaine, lignes droites, rythme d'horloge, proxys résidentiels",
        "bot_furtif": "rejoue une session humaine enregistrée avec 1 % de bruit : mesures humaines, presque identiques entre elles",
    },
    "composition": COMPOSITION,
    "features_construites": {
        "regularite": "intervalle_ecart_type_ms / intervalle_moyen_ms (coefficient de variation, "
                      "sans unité), arrondi à 3 décimales ; calculée par les scénarios (module 4), "
                      "absente des fichiers"},
}


def ecrit(lignes, nom):
    n = len(lignes["session_id"])
    enregistrements = []
    for i in range(n):
        e = {}
        for c in COLONNES:
            v = lignes[c][i]
            e[c] = v.item() if hasattr(v, "item") else v
        enregistrements.append(e)
    with open(os.path.join(SORTIE, nom + ".json"), "w", encoding="utf-8") as f:
        json.dump({"colonnes": COLONNES, "lignes": [[e[c] for c in COLONNES] for e in enregistrements]},
                  f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    with open(os.path.join(SORTIE, nom + ".csv"), "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(COLONNES)
        for e in enregistrements:
            w.writerow([e[c] for c in COLONNES])
    return enregistrements


def plan2d(s1, s2):
    """Sous-ensembles 2D pour les scènes : peu de points, déjà séparés par classe."""
    def extrait(ens, x, y):
        return [[e[x], e[y], e["est_bot"], e["profil"]] for e in ens]
    return {
        "note": "chaque point : [x, y, est_bot, profil] ; mêmes sessions que semaine1/semaine2",
        "vitesse_linearite_s1": {"x": "clics_par_min", "y": "linearite_souris",
                                 "points": extrait(s1, "clics_par_min", "linearite_souris")},
        "vitesse_linearite_s2": {"x": "clics_par_min", "y": "linearite_souris",
                                 "points": extrait(s2, "clics_par_min", "linearite_souris")},
        "intervalle_ecart_s2": {"x": "intervalle_moyen_ms", "y": "intervalle_ecart_type_ms",
                                "points": extrait(s2, "intervalle_moyen_ms", "intervalle_ecart_type_ms")},
    }


def main():
    rng = np.random.default_rng(GRAINE)
    os.makedirs(SORTIE, exist_ok=True)
    s1 = ecrit(semaine(rng, 1), "semaine1")
    s2 = ecrit(semaine(rng, 2), "semaine2")
    with open(os.path.join(SORTIE, "plan2d.json"), "w", encoding="utf-8") as f:
        json.dump(plan2d(s1, s2), f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    with open(os.path.join(SORTIE, "schema.json"), "w", encoding="utf-8") as f:
        json.dump(SCHEMA, f, ensure_ascii=False, indent=1)
        f.write("\n")
    for nom, ens in (("semaine1", s1), ("semaine2", s2)):
        bots = sum(e["est_bot"] for e in ens)
        print(f"{nom} : {len(ens)} sessions, {bots} bots ({100 * bots / len(ens):.1f} %)")


if __name__ == "__main__":
    main()
