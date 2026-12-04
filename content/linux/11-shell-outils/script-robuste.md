---
id: sh-script-robuste
titre: "Comment écris-tu un script d'exploitation qui ne fait pas de dégâts ?"
niveau: 4
tags: [bash, flock, idempotence, shellcheck]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu penses aux cas qui font les incidents : deux exécutions qui se
chevauchent, une relance après un échec, une variable vide, une suppression sans trace. Il
attend un verrou `flock`, l'idempotence, une simulation, une journalisation et un passage de
`shellcheck`. Un senior sait aussi ce qu'un verrou ne garantit pas.

## Réponse en 30 secondes

Je commence par `set -euo pipefail` et des guillemets partout, puis je fais relire le
script par `shellcheck`.
J'empêche deux exécutions simultanées avec `flock -n` sur un descripteur ouvert au début du
script : la seconde échoue tout de suite au lieu de travailler en même temps que la première.
J'écris le script pour qu'il soit idempotent : le relancer après un succès ou un échec
partiel ne fait que ce qui reste à faire. J'ajoute un mode simulation, je journalise chaque
action avec `logger` vers le journal système, et je renvoie des codes distincts selon la
cause de l'arrêt. Le verrou est libéré par le noyau à la fermeture du fichier, même après un
`kill -9`.

## Comprendre

Le script de la VM garde les trois versions les plus récentes d'une application et supprime
les autres. Il tourne depuis un timer, et quelqu'un le lance parfois à la main.

```bash
#!/bin/bash
# purge-releases : garde les GARDE versions les plus récentes de DIR.
set -euo pipefail

readonly DIR=${DIR:-/srv/lr11/app/releases}
readonly GARDE=${GARDE:-3}
readonly VERROU=/srv/lr11/app/purge.lock
SIMULATION=0
[[ ${1:-} == --simulation ]] && SIMULATION=1

log() {
  logger -t purge-releases --id=$$ -- "$*"
  printf '%s %s\n' "$(date +%T)" "$*" >&2
}

exec 9>"$VERROU"
if ! flock -n 9; then
  log "une autre purge tourne déjà, abandon"
  exit 1
fi

[[ -d $DIR ]] || { log "répertoire absent : $DIR"; exit 2; }

mapfile -t anciennes < <(find "$DIR" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
  | sort -rn | tail -n +"$((GARDE + 1))" | cut -d' ' -f2-)

if (( ${#anciennes[@]} == 0 )); then
  log "rien à purger, $GARDE versions au plus dans $DIR"
  exit 0
fi

for d in "${anciennes[@]}"; do
  if (( SIMULATION )); then
    log "simulation : supprimerait $d"
  else
    rm -rf -- "$d"
    log "supprimé : $d"
  fi
done
sleep "${PAUSE:-0}"
```

- `set -euo pipefail` : arrêt sur erreur, sur variable indéfinie et sur échec d'un étage de tube.
- `--simulation` : premier argument facultatif qui n'affiche que ce qui serait supprimé.
- `logger -t purge-releases --id=$$` : écrit dans le journal sous l'étiquette donnée ; `--id=$$`
  range le PID du script dans le champ `SYSLOG_PID` du message, au lieu de celui de `logger`.
- `exec 9>"$VERROU"` : ouvre le fichier de verrou sur le descripteur 9 pour toute la durée
  du script.
- `flock -n 9` : prend un verrou exclusif sur ce descripteur, sans attendre ; échoue avec le
  code 1 s'il est déjà pris.
- `find … -mindepth 1 -maxdepth 1 -type d` : les sous-répertoires directs seulement.
- `-printf '%T@ %p\n'` : date de modification en secondes, puis chemin.
- `sort -rn` : tri numérique décroissant, les plus récents d'abord.
- `tail -n +4` : à partir de la quatrième ligne, donc tout sauf les trois premières.
- `cut -d' ' -f2-` : retire la date et garde le chemin, même s'il contient des espaces.
- `mapfile -t` : range chaque ligne dans une case du tableau, sans le retour à la ligne.
- `rm -rf -- "$d"` : `--` empêche un nom commençant par un tiret d'être lu comme une option.
- `PAUSE` : variable de démonstration qui garde le verrou quelques secondes.

Chaque ligne répond à une panne connue. `readonly` et `${DIR:-…}` donnent des valeurs sûres.
Le verrou empêche deux purges de calculer la même liste et de se marcher dessus. Le test
d'existence du répertoire évite qu'un chemin mal monté donne une liste vide ou fausse. Le
tableau et les guillemets protègent les noms à espaces. Chaque suppression est journalisée
avec son chemin, ce qui permet de répondre à « qu'est-ce qui a disparu, et quand ? ».

```diagram
type: sequence
caption: Le premier lancement prend le verrou ; le second échoue aussitôt avec le code 1 au lieu de purger en parallèle.
actors: [lancement A, purge.lock, lancement B, journal]
steps:
  - lancement A => purge.lock: flock -n 9, accordé
  - lancement A -> journal: supprimé v1.1, v1.0
  - lancement B -> purge.lock: flock -n 9
  - purge.lock --> lancement B: refusé, code 1
  - lancement B -> journal: une autre purge tourne déjà
  - lancement A --> purge.lock: fin du script, fd 9 fermé
  - note purge.lock: verrou libéré par le noyau
```

Le verrou de `flock` appartient à la description de fichier ouverte, pas au nom du fichier.
Le noyau le libère quand le dernier descripteur qui la désigne se ferme, ce qui arrive
toujours à la mort du processus. Contrairement à un fichier de PID, il ne reste donc jamais
« coincé » après un `kill -9`. Le revers est moins connu : un enfant hérite du descripteur 9,
et le verrou reste pris tant que cet enfant vit. Dans la VM, un `sleep 20` lancé par le script
tué garde `/proc/PID/fd/9` ouvert sur `purge.lock`, et la relance échoue jusqu'à sa fin.
Une redirection `9>&-` sur la commande lancée ferme le descripteur chez l'enfant. Quand
c'est `flock` qui lance lui-même la commande, sous la forme `flock -o fichier commande`,
l'option `-o` fait la même chose.

L'idempotence se voit à la relance : une seconde exécution ne trouve rien à faire et le dit.
`shellcheck` complète le tout : cet analyseur statique signale les erreurs et les pièges
courants d'un script sh ou bash avant la mise en production.

## Vérifie-le toi-même

Enregistre le script ci-dessus sous `/srv/lr11/app/purge-releases.sh` et rends-le
exécutable avec `chmod +x`. Crée cinq versions datées, puis prédis ce que fera la simulation.

```bash
cd /srv/lr11/app
for v in 1.0 1.1 1.2 1.3 1.4; do mkdir -p "releases/v$v"; touch -d "2026-12-0$(( ${v#1.} + 1 )) 10:00" "releases/v$v"; done
./purge-releases.sh --simulation; echo "code $?"
```

- `mkdir -p` : crée le répertoire et ses parents, sans erreur s'il existe.
- `touch -d "…"` : fixe la date de modification de chaque répertoire, v1.0 la plus ancienne.
- `${v#1.}` : retire le préfixe `1.` de la valeur, pour calculer le jour.
- `--simulation` : affiche ce qui serait supprimé sans rien supprimer.

```console
09:03:39 simulation : supprimerait /srv/lr11/app/releases/v1.1
09:03:39 simulation : supprimerait /srv/lr11/app/releases/v1.0
code 0
```

Lance maintenant deux purges presque en même temps, la première gardant le verrou trois
secondes, puis relance.

```bash
PAUSE=3 ./purge-releases.sh & sleep 0.5; ./purge-releases.sh; echo "second : code $?"; wait $!; echo "premier : code $?"
./purge-releases.sh; echo "code $?"
```

- `PAUSE=3` : variable d'environnement pour ce seul lancement ; le script dort trois
  secondes avant de sortir.
- `wait $!` : attend le premier lancement et rend son code.

```console
09:03:39 supprimé : /srv/lr11/app/releases/v1.1
09:03:39 supprimé : /srv/lr11/app/releases/v1.0
09:03:40 une autre purge tourne déjà, abandon
second : code 1
premier : code 0
09:03:43 rien à purger, 3 versions au plus dans /srv/lr11/app/releases
code 0
```

```bash
journalctl -t purge-releases --no-pager -o short --since -1min | tail -n 4
```

- `-t purge-releases` : ne garde que les messages de cette étiquette.
- `-o short` : format classique, date, hôte, étiquette et PID.
- `--since -1min` : depuis une minute ; `--no-pager` écrit tout sans passer par `less`.
- `tail -n 4` : les quatre dernières lignes.

```console
[…]
Dec 04 09:03:40 labo purge-releases[18656]: une autre purge tourne déjà, abandon
Dec 04 09:03:43 labo purge-releases[18665]: rien à purger, 3 versions au plus dans /srv/lr11/app/releases
```

Les deux lignes retirées en tête sont les suppressions du premier lancement, et pourtant
elles portent deux PID différents. Le format
`short` affiche le PID que journald a lu sur la connexion, celui de chaque processus
`logger`, et non la valeur de `--id`. Le PID du script est bien enregistré, dans le champ
`SYSLOG_PID` : `-o verbose` le montre. La page de `logger` prévient que journald remplace ce
PID par celui de la connexion, sauf quand `logger` tourne en root.

Supprime `/srv/lr11/app` à la fin avec `rm -rf`.

## Idée reçue

« Un fichier de PID suffit à empêcher deux exécutions. » Un fichier de PID écrit puis relu
laisse une fenêtre où deux lancements le trouvent absent, et il reste après un `kill -9`, ce
qui bloque les lancements suivants ou pousse à le supprimer à la main. `flock` demande le
verrou au noyau en une seule opération et disparaît avec le processus.

## Relances probables

- **Pourquoi `flock -n` plutôt qu'une attente ?** Pour une tâche planifiée, une seconde
  exécution qui attend s'empile derrière la première ; `-w 30` borne l'attente si on la
  veut. `-E` choisit le code de sortie en cas de conflit.
- **Comment nettoyer si le script est interrompu ?** Avec `trap … EXIT`, détaillé dans
  [[sh-trap]].
- **Et si deux machines lancent la purge sur un stockage partagé ?** `flock` protège une
  machine ; entre machines, il faut un verrou distribué ou un seul ordonnanceur.

## Ce qui distingue une réponse senior

Le senior décrit les limites de son verrou : il protège une machine et pas une flotte, il est
hérité par les enfants, et il ne remplace pas l'idempotence, puisqu'un script peut mourir au
milieu de son travail. Il prévoit la relance plutôt que la réussite parfaite : chaque étape
vérifie l'état avant d'agir, la simulation montre l'effet, et le journal permet de
reconstituer ce qui s'est passé. Il passe `shellcheck` dans la chaîne d'intégration.

## Sources

- #link https://man7.org/linux/man-pages/man1/flock.1.html — flock(1) : `-n` échoue au lieu d'attendre, code 1 par défaut, réglable par `-E` ; `-w` borne l'attente ; `-o` ferme le descripteur avant de lancer une commande, pour qu'un enfant ne garde pas le verrou.
- #link https://man7.org/linux/man-pages/man2/flock.2.html — flock(2) : le verrou est attaché à la description de fichier ouverte, partagé par les descripteurs dupliqués par `fork` ou `dup`, et libéré quand tous sont fermés.
- #link https://man7.org/linux/man-pages/man1/logger.1.html — logger(1) : `-t` fixe l'étiquette ; `--id=$$` est recommandé dans les scripts qui envoient plusieurs messages ; journald peut lui préférer le PID lu sur la connexion, que `logger` ne remplace qu'en root.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `mapfile` : `-t` retire le séparateur de fin de chaque ligne lue.
- #link https://manpages.debian.org/trixie/shellcheck/shellcheck.1.en.html — shellcheck(1), Debian 13 : outil d'analyse statique des scripts sh et bash, centré sur les erreurs de syntaxe et les pièges courants.
