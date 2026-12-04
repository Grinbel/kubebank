# sysbank : contrôle du contenu, construction du site, tests du simulateur, laboratoire.
.PHONY: check build links serve test-sim check-labo oracle lab-up lab-down

# Contrôle le format de tous les domaines (questions, chaînes, modules de labo) sans rien écrire.
check:
	python3 build.py --check

# Construit le site dans docs/ et la page unique dans dist/sysbank.html.
build:
	python3 build.py

# Contrôle tous les liens marqués #link et écrit verification/liens.json.
links:
	python3 tools/check_links.py

# Sert docs/ sur http://127.0.0.1:8000 pour relire le site avant de pousser.
# -m http.server : le serveur de fichiers de la bibliothèque standard ;
# --bind 127.0.0.1 : n'écoute que sur la machine locale ; --directory : dossier servi.
serve: build
	python3 -m http.server 8000 --bind 127.0.0.1 --directory docs

# Tests du moteur du simulateur réseau, sous Node.
# --test : lance le testeur intégré de Node sur les fichiers du dossier.
test-sim:
	node --test tests/sim/

# Contrôle les modules du simulateur réseau (content/reseau/labo/*.yml) : départ en échec
# localisé, solution qui réussit, indices sans valeur de la solution, erreurs typiques,
# aucune solution dans la page construite. Format : theme/sim/MODULES.md.
check-labo:
	node tools/check_labo.mjs

# Rejoue les topologies du simulateur dans de vrais espaces de noms réseau Linux et compare
# au moteur ; écrit verification/oracle-reseau.json. Demande les droits root (ip netns).
oracle:
	sudo python3 tools/oracle_netns.py

# Crée ou supprime le cluster de laboratoire Kubernetes (kind dans Docker).
lab-up:
	sh lab/up.sh

lab-down:
	sh lab/down.sh
