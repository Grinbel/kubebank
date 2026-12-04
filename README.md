# sysbank

Un site pédagogique, en français, pour boucher les trous d'un ingénieur cloud. Chaque onglet
couvre un terrain, des fondamentaux jusqu'aux pannes de production, avec des schémas, des
exercices qui montrent où l'on se trompe et des réponses vérifiées sur machine ou dans la
documentation officielle.

Le site : <https://grinbel.github.io/sysbank/>

## Les onglets

| Onglet | État | Contenu |
|---|---|---|
| Kubernetes | ouvert | L'ancien kubebank : 222 questions d'entretien mid-level et senior, six entretiens blancs, un entretien simulé, un glossaire. Les réponses sont rejouées sur un cluster kind ou appuyées sur la documentation officielle. |
| Réseau | en préparation | De l'adresse IP et des couches jusqu'aux routeurs, NAT, pare-feu, DNS, TLS et tunnels VPN : questions, chaînes interactives et simulateur réseau. |
| Linux | à venir | Processus, mémoire, systemd, permissions, noyau, diagnostic de performance. |
| Stockage | à venir | Disques, systèmes de fichiers, stockage bloc, fichier et objet, sauvegardes. |
| Sécurité | à venir | Identités, secrets, chiffrement, durcissement, détection et réponse aux incidents. |

Le portail (`docs/index.html`) présente les domaines ; chaque domaine a ses pages dans
`docs/<domaine>/`. Les anciennes adresses de kubebank (`docs/c-*.html`, `e-*.html`…)
redirigent vers `docs/kubernetes/`. Les notes de révision restent dans le navigateur ;
celles prises sous l'ancien nom kubebank sont reprises au premier chargement.

## Ce que contient le dépôt

| Dossier | Contenu |
|---|---|
| `content/` | `site.yml` (nom, accroche, ordre des onglets) et un dossier par domaine : `domaine.yml`, un dossier par chapitre avec un fichier Markdown par question, et selon le domaine `entretiens/`, `pages/`, `glossaire.yml`, `chaines/` et `labo/`. |
| `lab/` | Le laboratoire Kubernetes : un cluster kind de quatre nœuds, aux versions avec lesquelles les réponses ont été vérifiées. |
| `theme/` | Les gabarits, la feuille de style et le script du site ; `chain.js` et `chain.css` dessinent les chaînes ; `sim/` contient le moteur et l'interface du simulateur réseau. |
| `tests/sim/` | Les tests du moteur du simulateur. |
| `tools/` | Le rendu des schémas, l'aperçu d'un schéma, le contrôle des liens, l'oracle réseau (espaces de noms Linux). |
| `docs/` | Le site construit, servi par GitHub Pages. Ne se modifie pas à la main. |
| `verification/` | Les rapports du contrôle des liens et de l'oracle réseau. |

## Construire le site

Le générateur demande Python 3 avec `markdown-it-py`, `pygments`, `jinja2` et `pyyaml`.

```bash
pip install -r requirements.txt
make check
make build
make serve
```

- `pip install -r requirements.txt` : installe les bibliothèques listées dans le fichier ;
  `-r` lit la liste depuis ce fichier.
- `make check` : contrôle le format de tous les domaines (questions, chaînes, modules du
  simulateur) sans rien écrire.
- `make build` : construit le site dans `docs/` et la page unique hors ligne
  `dist/sysbank.html`, qui contient le portail et tous les onglets.
- `make serve` : sert le site sur `http://127.0.0.1:8000` pour le relire.

Autres cibles :

- `make links` : contrôle tous les liens marqués `#link` et écrit `verification/liens.json`.
- `make test-sim` : lance les tests du moteur du simulateur sous Node (`node --test tests/sim/`).
- `make oracle` : rejoue des topologies dans de vrais espaces de noms réseau Linux et
  compare au moteur ; demande `sudo`.

## Rejouer les vérifications Kubernetes

Il te faut Docker et environ 4 Go de mémoire libre.

```bash
sh lab/up.sh
export KUBECONFIG="$PWD/lab/kubeconfig"
export PATH="$PWD/lab/bin:$PATH"
kubectl get nodes
```

- `sh lab/up.sh` : télécharge kind et kubectl aux versions de `lab/versions.env`, puis crée
  le cluster. Ton fichier `~/.kube/config` n'est pas modifié.
- `KUBECONFIG` : le fichier d'accès que `kubectl` doit utiliser.
- `PATH` : place les binaires du laboratoire avant ceux de ta machine.

`sh lab/down.sh` supprime le cluster.

## Ajouter du contenu

Le format d'une question, d'un domaine, d'une chaîne et d'un module du simulateur est
décrit dans [CONTRIBUTING.md](CONTRIBUTING.md). Dans tous les cas :

1. Écris le fichier au bon endroit dans `content/<domaine>/`.
2. Vérifie chaque affirmation sur le laboratoire ou dans une source primaire.
3. Lance `make check`, puis `make build`, puis relis avec `make serve`.
4. Enregistre `content/` et `docs/` dans git et pousse : GitHub Pages publie le dossier `docs/`.

## Retrouver tous les liens

```bash
grep -rhoE '#link [^ ]+' content/ | sort -u
```

- `-r` : cherche dans tout le dossier ; `-h` : sans nom de fichier ; `-o` : seulement le
  texte trouvé ; `-E` : expressions régulières étendues.
- `sort -u` : trie et retire les doublons.

## Versions

Les réponses Kubernetes marquées « rejoué sur cluster » ont été vérifiées avec les versions
de `lab/versions.env`. Kubernetes publie environ trois versions par an : après un
changement de version du laboratoire, ces réponses sont à rejouer.
