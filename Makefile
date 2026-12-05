# sysbank : contrôle du contenu, construction du site, tests du simulateur, laboratoire.
.PHONY: check build links serve test-sim check-labo oracle test-linsim check-labo-linux oracle-linux test-mlsim check-labo-ml oracle-ml lab-up lab-down lab-linux-up lab-linux-down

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

# Tests du moteur du simulateur Linux (theme/sim/linux/engine.js), sous Node.
# --test : lance le testeur intégré de Node sur les fichiers du dossier.
test-linsim:
	node --test tests/linsim/

# Contrôle les modules du simulateur Linux (content/linux/labo/*.yml) avec le moteur Linux,
# mêmes règles que check-labo. --domaine linux : lit content/linux/labo et charge
# theme/sim/linux/. Sort en erreur tant que le moteur Linux n'est pas installé.
check-labo-linux:
	node tools/check_labo.mjs --domaine linux

# Tests du moteur ML (theme/sim/ml/engine.js), sous Node.
# --test : lance le testeur intégré de Node sur les fichiers du dossier.
test-mlsim:
	node --test tests/mlsim/

# Rejoue les calculs du moteur ML avec scikit-learn 1.9.1 et SciPy dans un conteneur jetable du
# labo (lab/mlops/x.sh, --rm, réseau coupé) et compare ; écrit verification/oracle-mlops.json.
oracle-ml:
	python3 tools/oracle_ml.py

# Contrôle les modules du Labo ML (content/mlops/labo/*.yml) avec le moteur ML, mêmes règles
# que check-labo. --domaine mlops : lit content/mlops/labo et charge theme/sim/ml/. Sort en
# erreur (code 2) tant que le moteur ML n'est pas installé.
check-labo-ml:
	node tools/check_labo.mjs --domaine mlops

# Rejoue les scénarios du simulateur Linux dans la VM de labo (lab/linux, ou un clone
# jetable) et compare au moteur ; écrit verification/oracle-linux.json.
oracle-linux:
	python3 tools/oracle_linux.py

# Crée ou supprime le cluster de laboratoire Kubernetes (kind dans Docker).
lab-up:
	sh lab/up.sh

lab-down:
	sh lab/down.sh

# Crée ou complète la VM de labo Linux sb-linux (Debian 13 sous libvirt, KVM) ; relançable,
# ne détruit rien. Usage et règles du labo partagé : lab/linux/README.md.
lab-linux-up:
	bash lab/linux/up.sh

# Supprime la VM sb-linux, ses clones et leurs disques ; garde l'image Debian téléchargée.
lab-linux-down:
	bash lab/linux/down.sh
