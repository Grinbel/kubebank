# kubebank

Une banque de questions d'entretien Kubernetes, en français, pour les profils mid-level et
senior. Les questions sont rangées de la plus simple à la plus dure. Chaque réponse a été
rejouée sur un cluster Kubernetes ou appuyée sur la documentation officielle, et chaque
source est citée et contrôlée.

Le site : <https://grinbel.github.io/kubebank/>

## Ce que contient le dépôt

| Dossier | Contenu |
|---|---|
| `content/` | Le livre : un dossier par chapitre, un fichier Markdown par question, les entretiens blancs, la page de méthode. |
| `lab/` | Le laboratoire : un cluster kind de quatre nœuds, aux versions avec lesquelles les réponses ont été vérifiées. |
| `theme/` | Les gabarits, la feuille de style et le script du site. |
| `tools/` | Le rendu des schémas, l'aperçu d'un schéma, le contrôle des liens. |
| `docs/` | Le site construit, servi par GitHub Pages. Ne se modifie pas à la main. |
| `verification/` | Le rapport du dernier contrôle des liens. |

## Lire le livre

Ouvre le site. Chaque réponse est repliée : réponds d'abord à voix haute, ouvre ensuite,
puis note-toi. Les questions que tu as ratées te sont représentées les jours suivants. La
page « Méthode » du site explique pourquoi le livre fonctionne ainsi.

## Rejouer les vérifications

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

## Ajouter une question

1. Crée un fichier Markdown dans le dossier du chapitre, au format décrit dans
   [CONTRIBUTING.md](CONTRIBUTING.md).
2. Vérifie ta réponse sur le laboratoire et recopie les sorties réelles.
3. Cite tes sources dans la section « Sources », chaque lien précédé du marqueur `#link`.
4. Contrôle, construis et relis :

```bash
make check
make build
make links
make serve
```

- `make check` : contrôle le format de toutes les questions.
- `make build` : construit le site dans `docs/`.
- `make links` : contrôle tous les liens marqués `#link`.
- `make serve` : sert le site sur `http://127.0.0.1:8000` pour le relire.

Le générateur demande Python 3 avec `markdown-it-py`, `pygments`, `jinja2` et `pyyaml`
(`pip install -r requirements.txt`).

5. Enregistre `content/` et `docs/` dans git et pousse : GitHub Pages publie le dossier `docs/`.

## Retrouver tous les liens

```bash
grep -rhoE '#link [^ ]+' content/ | sort -u
```

- `-r` : cherche dans tout le dossier ; `-h` : sans nom de fichier ; `-o` : seulement le
  texte trouvé ; `-E` : expressions régulières étendues.
- `sort -u` : trie et retire les doublons.

## Versions

Les réponses marquées « rejoué sur cluster » ont été vérifiées avec les versions de
`lab/versions.env`. Kubernetes publie environ trois versions par an : après un changement
de version du laboratoire, ces réponses sont à rejouer.
