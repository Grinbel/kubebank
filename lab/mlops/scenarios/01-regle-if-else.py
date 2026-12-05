"""Module 1, l'éveil : une règle if/else sur la vitesse de clic, semaine 1 puis semaine 2."""
from commun import charge, titre, pct, matrice, scores, par_profil

s1, s2 = charge(1), charge(2)
SEUIL = 40  # clics par minute


def est_bot(clics_par_min):
    if clics_par_min > SEUIL:
        return 1
    return 0


titre("Les deux semaines")
for nom, d in (("semaine 1", s1), ("semaine 2", s2)):
    print(f"  {nom} : {len(d)} sessions, {d.est_bot.sum()} bots ({pct(d.est_bot.mean()).strip()})")

titre("Vitesse de clic médiane (clics/min) selon l'étiquette")
for nom, d in (("semaine 1", s1), ("semaine 2", s2)):
    m = d.groupby("est_bot").clics_par_min.median()
    print(f"  {nom} : humains {m[0]:.1f}   bots {m[1]:.1f}")

for nom, d in (("semaine 1", s1), ("semaine 2", s2)):
    titre(f"Règle « bot si clics_par_min > {SEUIL} », {nom}")
    p = d.clics_par_min.map(est_bot)
    matrice(d.est_bot, p)
    scores("règle", d.est_bot, p)
    print(f"  bots attrapés : {int((p & d.est_bot).sum())} sur {d.est_bot.sum()}")

titre("Et si on change le seuil ? (rappel = part des bots attrapés)")
print("  seuil   rappel s1   rappel s2   fausses alertes s1   fausses alertes s2")
for seuil in (10, 15, 20, 30, 40, 50):
    r = []
    for d in (s1, s2):
        p = d.clics_par_min > seuil
        r.append(((p & (d.est_bot == 1)).sum() / d.est_bot.sum(), (p & (d.est_bot == 0)).sum()))
    print(f"  {seuil:5d}   {pct(r[0][0])}     {pct(r[1][0])}     {r[0][1]:18d}   {r[1][1]:18d}")

titre("Semaine 2 : qui la règle laisse-t-elle passer ? (vérité du générateur)")
par_profil(s2, s2.clics_par_min.map(est_bot))

# --- La correction : laisser une boucle choisir le seuil (programmation inductive) ---------
import numpy as np

from commun import ajoute_regularite


def apprend_seuil(d, col):
    """Essaie chaque valeur de la colonne comme seuil, dans les deux sens ; garde la règle
    qui fait le moins d'erreurs sur les données d'entraînement."""
    meilleur = None
    for s in np.unique(d[col]):
        for sens in (">", "<="):
            p = (d[col] > s) if sens == ">" else (d[col] <= s)
            err = int((p.astype(int) != d.est_bot).sum())
            if meilleur is None or err < meilleur[0]:
                meilleur = (err, s, sens)
    return meilleur


def bilan(d, col, s, sens):
    p = ((d[col] > s) if sens == ">" else (d[col] <= s)).astype(int)
    return int(((p == 1) & (d.est_bot == 1)).sum()), int(((p == 1) & (d.est_bot == 0)).sum())


r1, r2 = ajoute_regularite(s1), ajoute_regularite(s2)
titre("La correction : une boucle apprend le meilleur seuil sur la semaine 1, colonne par colonne")
print(f"  pour comparaison, la règle écrite à la main (clics_par_min > {SEUIL}) : "
      f"{int(((s1.clics_par_min > SEUIL).astype(int) != s1.est_bot).sum())} erreurs en semaine 1")
print("  colonne                    règle apprise              erreurs s1   bots s1    bots s2   fausses alertes s2")
for col in ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris",
            "nb_requetes", "regularite"]:
    err, s, sens = apprend_seuil(r1, col)
    v1, _ = bilan(r1, col, s, sens)
    v2, f2 = bilan(r2, col, s, sens)
    print(f"  {col:26s} {sens:2s} {s:<22g} {err:10d}   {v1:3d}/{r1.est_bot.sum()}   {v2:3d}/{r2.est_bot.sum()}   {f2:18d}")
print("  (regularite = intervalle_ecart_type_ms / intervalle_moyen_ms, la colonne construite du module 4)")

titre("Réapprendre la règle sur la semaine 2 ? Seuil appris sur les jours 1 à 3, jugé sur les jours 4 à 7")
r2j = r2.assign(jour=r2.debut.str[8:10].astype(int))
deb, fin = r2j[r2j.jour <= 11], r2j[r2j.jour > 11]
print(f"  apprentissage : {len(deb)} sessions, {deb.est_bot.sum()} bots ; jugement : {len(fin)} sessions, "
      f"{fin.est_bot.sum()} bots")
print("  colonne                    règle apprise              bots jugés   fausses alertes")
for col in ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris",
            "nb_requetes", "regularite"]:
    err, s, sens = apprend_seuil(deb, col)
    v, f = bilan(fin, col, s, sens)
    print(f"  {col:26s} {sens:2s} {s:<22g} {v:4d}/{fin.est_bot.sum()}   {f:15d}")
