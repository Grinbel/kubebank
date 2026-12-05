"""Module 5 : client de l'API Bot Hunter, lancé dans un second conteneur du réseau du labo.

  lab/mlops/py.sh --reseau lab/mlops/scenarios/09-client.py http://sysbank-mlops-api:8000
"""
import sys
import time

import httpx

from commun import NUMERIQUES, charge, pct, titre

URL = sys.argv[1]
client = httpx.Client(base_url=URL, timeout=10)

for essai in range(60):  # l'API met quelques secondes à charger le modèle
    try:
        r = client.get("/sante")
        break
    except httpx.TransportError:
        time.sleep(0.5)
else:
    sys.exit("API injoignable")

titre("GET /sante")
print(f"  {r.status_code} {r.json()}")

titre("POST /predire : une session humaine et un bot ralenti de la semaine 2")
s2 = charge(2)
for prof in ("bureau", "bot_lent"):
    ligne = s2[s2.profil == prof].iloc[0]
    corps = {c: ligne[c].item() for c in NUMERIQUES}
    r = client.post("/predire", json=corps)
    print(f"  {prof:9s} {corps}")
    print(f"            -> {r.status_code} {r.json()}")

titre("POST /predire avec une entrée absurde (linéarité 1,7)")
r = client.post("/predire", json={"clics_par_min": 5, "intervalle_moyen_ms": 4000,
                                  "intervalle_ecart_type_ms": 3000, "linearite_souris": 1.7,
                                  "nb_requetes": 20})
print(f"  {r.status_code} {r.json()['detail'][0]['msg']} (champ {r.json()['detail'][0]['loc'][-1]})")

titre("POST /predire sans le champ nb_requetes")
r = client.post("/predire", json={"clics_par_min": 5, "intervalle_moyen_ms": 4000,
                                  "intervalle_ecart_type_ms": 3000, "linearite_souris": 0.4})
print(f"  {r.status_code} {r.json()['detail'][0]['msg']} (champ {r.json()['detail'][0]['loc'][-1]})")

titre("Rejouer toute la semaine 2 à travers l'API")
debut = time.perf_counter()
decisions = []
for corps in s2[NUMERIQUES].to_dict(orient="records"):
    r = client.post("/predire", json=corps)
    decisions.append(r.json()["est_bot"])
duree = time.perf_counter() - debut
vp = sum(d and b for d, b in zip(decisions, s2.est_bot))
print(f"  {len(s2)} requêtes en {duree:.1f} s ({1000 * duree / len(s2):.1f} ms par requête)")
print(f"  bots attrapés : {vp} sur {s2.est_bot.sum()} ; sessions classées bot : {sum(decisions)}")

titre("GET /metriques")
print(f"  {client.get('/metriques').json()}")
