# kubebank : contrôle du contenu, construction du site, laboratoire.
.PHONY: check build links serve lab-up lab-down

# Contrôle le format de toutes les questions sans rien écrire.
check:
	python3 build.py --check

# Construit le site dans docs/ et la page unique dans dist/kubebank.html.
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

# Crée ou supprime le cluster de laboratoire (kind dans Docker).
lab-up:
	sh lab/up.sh

lab-down:
	sh lab/down.sh
