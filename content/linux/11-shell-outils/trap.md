---
id: sh-trap
titre: "Comment nettoies-tu derrière un script, même s'il est interrompu ?"
niveau: 3
tags: [bash, trap, signaux, mktemp]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais garantir le ménage d'un script : fichiers temporaires, verrous,
processus lancés. Il attend `trap … EXIT`, `mktemp`, la conservation du code de retour et
la limite absolue de SIGKILL. Un candidat qui supprime ses fichiers temporaires à la dernière
ligne du script, sans `trap`, laisse des débris à chaque erreur ou Ctrl+C.

## Réponse en 30 secondes

Je crée les fichiers temporaires avec `mktemp`, qui donne un nom unique et imprévisible, et
j'enregistre tout de suite une fonction de nettoyage avec `trap nettoie EXIT`. Bash
l'exécute quand le script se termine, que ce soit normalement, sur une erreur sous `set -e`
ou par un `exit` appelé depuis un autre trap. J'ajoute donc `trap 'exit 130' INT` et
`trap 'exit 143' TERM`, pour que Ctrl+C et un arrêt de service passent par le même nettoyage
avec le code habituel. La fonction lit `$?` en premier et le renvoie, sinon le code d'origine
est perdu. Rien ne survit à SIGKILL : aucun trap ne s'exécute.

## Comprendre

Voici le script `job.sh` de la VM, qui travaille dans un répertoire temporaire.

```bash
#!/bin/bash
set -euo pipefail
tmp=$(mktemp -d /srv/lr11/q10/job.XXXXXX)
nettoie() {
  rc=$?
  rm -rf -- "$tmp"
  echo "nettoyage de $tmp, code $rc" >&2
  exit "$rc"
}
trap nettoie EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo "travail dans $tmp"
case "${1:-}" in
  erreur)   ls /nexiste ;;
  attente)  sleep 30 & wait "$!" ;;
  bloquant) sleep 5 ;;
esac
echo "fin normale"
```

- `set -euo pipefail` : arrêt sur erreur, sur variable indéfinie et sur échec d'un étage de tube.
- `mktemp -d` : crée un répertoire au nom unique, les `X` du modèle étant remplacés.
- `rm -rf --` : supprime récursivement sans confirmation ; `--` clôt les options.
- `trap nettoie EXIT` : exécute la fonction à la sortie du shell.

Le premier argument choisit le scénario. Dans les quatre cas où le shell a la main, la
fonction s'exécute et le code de retour est conservé. Voici le scénario `erreur`, lancé avec
`./job.sh erreur; echo "code $?"` :

```console
travail dans /srv/lr11/q10/job.xNAeuK
ls: cannot access '/nexiste': No such file or directory
nettoyage de /srv/lr11/q10/job.xNAeuK, code 2
code 2
```

```diagram
type: blocks
caption: Toutes les fins passent par le trap EXIT, sauf SIGKILL, que le noyau applique sans que le script puisse réagir.
nodes:
  - {id: ok, label: "fin normale", sub: "code 0", at: [1, 1]}
  - {id: err, label: "erreur sous set -e", sub: "code 2 de ls", at: [1, 2]}
  - {id: int, label: "Ctrl+C, SIGINT", at: [1, 3]}
  - {id: term, label: "SIGTERM", at: [1, 4]}
  - {id: kill, label: "SIGKILL", at: [1, 5], style: ext}
  - {id: tint, label: "trap INT", sub: "exit 130", at: [2, 3]}
  - {id: tterm, label: "trap TERM", sub: "exit 143", at: [2, 4]}
  - {id: exit, label: "trap EXIT", sub: "nettoie : rc=$?", at: [3, 2], style: accent}
  - {id: rm, label: "rm -rf $tmp", sub: "exit $rc", at: [4, 2]}
  - {id: reste, label: "aucun trap", sub: "répertoire laissé, 137", at: [2, 5], style: muted}
edges:
  - ok -> exit
  - err -> exit
  - int -> tint
  - term -> tterm
  - tint -> exit
  - tterm -> exit
  - exit -> rm
  - kill -> reste
```

Le trap EXIT est lié à la sortie du shell, pas à un signal. Dans la VM, bash 5.2 l'exécute
aussi quand un SIGTERM non piégé le tue, mais le manuel ne le promet pas, et dash, le
`/bin/sh` de Debian, ne le fait pas : le même script en `#!/bin/sh` meurt avec le code 143
sans rien nettoyer. Traduire INT et TERM en `exit 130` et `exit 143` rend le chemin explicite
et portable : le shell sort par `exit`, le trap EXIT prend le relais, et l'appelant reçoit le
code qu'il attend d'un processus interrompu. Dans la fonction, `rc=$?` doit venir en premier, parce que la commande suivante
écraserait `$?`. Le `exit "$rc"` final rend ce code au lieu de celui du dernier `echo`.

Un détail décide du délai de réaction. Quand bash attend une commande au premier plan et
reçoit un signal piégé, il n'exécute le trap qu'à la fin de cette commande. Le scénario
`bloquant` le montre : un SIGTERM envoyé au script seul pendant `sleep 5` attend la fin du
`sleep`. Avec `sleep 30 & wait "$!"`, le builtin `wait` est interrompu tout de suite et le
trap part aussitôt. Un Ctrl+C dans un terminal n'a pas ce problème, parce que le terminal
envoie SIGINT à tout le groupe de processus du premier plan, enfant compris.

`mktemp -d` crée le répertoire avec un nom aléatoire et les droits 700. Un nom fixe comme
`/tmp/job` permettrait à un autre utilisateur de créer d'avance un lien symbolique à cet
endroit, ou ferait se marcher dessus deux exécutions simultanées.

## Vérifie-le toi-même

Lance le scénario `attente` dans un terminal, puis tape Ctrl+C après une seconde. Prédis le
code affiché.

```bash
./job.sh attente; echo "code $?"
```

- `attente` : premier argument, qui lance `sleep 30` en arrière-plan et l'attend avec `wait`.

```console
travail dans /srv/lr11/q10/job.ib7VJX
^Cnettoyage de /srv/lr11/q10/job.ib7VJX, code 130
code 130
```

Envoie maintenant SIGTERM au seul script pendant un `sleep` au premier plan, en notant
l'heure.

```bash
./job.sh bloquant & p=$!; sleep 1; date +%T; kill -TERM $p; wait $p; echo "code $? à $(date +%T)"
```

- `& p=$!` : lance le script en arrière-plan et garde son PID.
- `date +%T` : affiche l'heure, au format heures, minutes et secondes.
- `kill -TERM $p` : envoie SIGTERM au script seulement, pas à son `sleep`.

```console
travail dans /srv/lr11/q10/job.WPYalc
08:59:56
nettoyage de /srv/lr11/q10/job.WPYalc, code 143
code 143 à 09:00:00
```

Le nettoyage a attendu quatre secondes, la fin du `sleep 5`. Dans un terminal, bash écrit
en plus une ligne `[1] 4242` au lancement en arrière-plan : c'est le numéro de tâche et le
PID, pas une sortie du script. Termine par SIGKILL.

```bash
./job.sh attente & sleep 1; kill -KILL $!; wait $! 2>/dev/null; echo "code $?"
ls /srv/lr11/q10
```

- `kill -KILL` : envoie SIGKILL, que le processus ne peut ni intercepter ni ignorer.

```console
travail dans /srv/lr11/q10/job.Pug4hT
code 137
job.Pug4hT
job.sh
```

Le répertoire `job.Pug4hT` est resté : supprime-le à la main avec `rm -rf`.

## Idée reçue

« Un `trap` sur KILL permet de nettoyer même après un `kill -9`. » SIGKILL et SIGSTOP ne
peuvent être ni interceptés ni ignorés : le noyau termine le processus sans lui rendre la
main. C'est la raison pour laquelle un arrêt propre commence toujours par SIGTERM, et pour
laquelle systemd ou Kubernetes n'envoient SIGKILL qu'après un délai de grâce.

## Relances probables

- **Pourquoi `130` et `143`, et pas `1` ?** Pour respecter la convention 128+n que lisent les
  appelants, superviseurs et orchestrateurs, détaillée dans [[sh-code-retour]].
- **Le trap EXIT s'exécute-t-il quand `set -e` arrête le script ?** Oui, c'est une sortie du
  shell comme une autre ; le scénario `erreur` le montre avec le code 2 conservé, voir
  [[sh-set-euo]].
- **Et les processus lancés en arrière-plan par le script ?** Le nettoyage doit les arrêter
  lui-même, par exemple avec `kill` sur les PID gardés dans `$!`, sinon ils survivent au
  script.

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `trap` : l'action associée à EXIT s'exécute à la sortie du shell ; un signal ignoré à l'entrée d'un shell non interactif ne peut pas être piégé.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SIGNALS — bash(1), « SIGNALS » : un trap reçu pendant une commande au premier plan attend la fin de la commande ; pendant `wait`, le builtin rend la main aussitôt et le trap s'exécute.
- #link https://man7.org/linux/man-pages/man7/signal.7.html — signal(7) : SIGKILL et SIGSTOP ne peuvent être ni interceptés, ni bloqués, ni ignorés.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.kill.html — systemd.kill(5), version 257 : l'arrêt envoie d'abord `KillSignal=`, SIGTERM par défaut, puis SIGKILL si le service n'est pas terminé après le délai d'arrêt.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination — Pod Lifecycle, « Termination of Pods » : le kubelet envoie SIGTERM, puis SIGKILL aux processus restants à l'expiration du délai de grâce.
- #link https://man7.org/linux/man-pages/man1/mktemp.1.html — mktemp(1) : `-d` crée un répertoire au nom unique, les X du modèle étant remplacés.
- #link https://man7.org/linux/man-pages/man3/mkdtemp.3.html — mkdtemp(3) : le répertoire temporaire est créé avec les droits 0700.
