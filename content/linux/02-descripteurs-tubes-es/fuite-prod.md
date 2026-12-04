---
id: fd-fuite-prod
titre: "Un service ouvre de plus en plus de descripteurs jusqu'à tomber : quelle démarche ?"
niveau: 5
tags: [fuite, close-wait, lsof, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais mener l'enquête du symptôme à la cause : mesurer le nombre de
descripteurs dans le temps, les classer par type, relier des sockets en CLOSE-WAIT à un
`close()` manquant dans le code, et seulement ensuite décider d'une correction. Il veut
entendre que relever la limite n'est pas une réparation. Répondre « je passe
`LimitNOFILE` à un million » comme solution finale inquiète, parce que la panne reviendra
simplement plus tard.

## Réponse en 30 secondes

Je commence par mesurer : `ls /proc/PID/fd | wc -l` à intervalles réguliers, comparé à la
limite lue dans `/proc/PID/limits`. Un nombre qui monte sans jamais redescendre, même
quand la charge baisse, signe une fuite. Ensuite je classe : `ls -l /proc/PID/fd` ou
`lsof -p PID` disent s'il s'agit de sockets, de fichiers, de tubes, ou de fichiers
supprimés. Pour des sockets, `ss -tanp state close-wait` montre les connexions que le
client a fermées et que le service n'a jamais fermées : c'est un `close()` oublié dans le
code. La correction est dans le code ; relever la limite ne sert qu'à gagner du temps, et
redémarrer le service ne fait que remettre le compteur à zéro.

## Comprendre

Dans la VM de labo, un service Python lancé par systemd accepte des connexions, lit un
message, puis garde la socket sans jamais la fermer. Son unité limite les descripteurs à
64 pour que la panne arrive vite. Un client se connecte 20 fois, envoie `bonjour` et ferme
proprement, puis recommence. Compte les descripteurs du service avant et après chaque
série.

```console
MainPID 21068
4
24
44
```

Quatre descripteurs au départ : 0, 1, 2 et la socket d'écoute. Puis exactement vingt de
plus par série de vingt clients, alors que tous les clients sont partis. Le nombre suit
le total des connexions reçues, pas les connexions en cours : c'est la signature d'une
fuite.

```diagram
type: blocks
caption: Chaque client ferme sa connexion, mais le service garde son côté ouvert ; les sockets en CLOSE-WAIT s'accumulent jusqu'à la limite.
nodes:
  - {id: cl, label: "client", sub: "connecte, envoie, ferme", at: [1, 1], style: ext}
  - {id: so, label: "sockets CLOSE-WAIT", sub: "40 après deux séries", at: [2, 1], style: accent}
  - {id: tab, label: "table des fd", sub: "4, 24, 44… sur 64", at: [3, 1]}
  - {id: acc, label: "accept()", sub: "EMFILE, service mort", at: [3, 2], style: muted}
edges:
  - cl -> so: FIN du client
  - so -> tab: jamais close()
  - tab -> acc: à 64
```

Classe ensuite ce qui fuit. Les derniers descripteurs sont tous des sockets.

```console
lrwx------ 1 admin admin 64 Dec  4 09:11 7 -> socket:[144007]
lrwx------ 1 admin admin 64 Dec  4 09:11 8 -> socket:[144009]
lrwx------ 1 admin admin 64 Dec  4 09:11 9 -> socket:[144011]
```

`ss` dit dans quel état elles sont : en CLOSE-WAIT, toutes tenues par le processus
21068. Sans le `head`, la liste compte quarante connexions, autant que de clients.

```console
Recv-Q Send-Q Local Address:Port  Peer Address:Port Process                             
1      0          127.0.0.1:18014    127.0.0.1:46688 users:(("python3",pid=21068,fd=16))
0      0          127.0.0.1:18014    127.0.0.1:46930 users:(("python3",pid=21068,fd=43))
0      0          127.0.0.1:18014    127.0.0.1:46870 users:(("python3",pid=21068,fd=36))
```

CLOSE-WAIT veut dire que l'autre côté a fermé sa moitié de la connexion et que le noyau
attend que l'application locale ferme la sienne. Le noyau ne peut pas décider à sa place :
c'est un `close()` que le code n'appelle jamais. Une seule connexion en CLOSE-WAIT passe
inaperçue ; des centaines qui ne disparaissent jamais désignent le chemin de code qui
oublie de fermer, souvent une branche d'erreur ou une exception. La lecture des états
TCP est détaillée dans [[tcp-etats]].

Laisse le service continuer. À la série suivante, il atteint sa limite et meurt ; les
derniers clients reçoivent `ConnectionRefusedError: [Errno 111] Connection refused`, et
le journal montre la chute.

```console
failed
Traceback (most recent call last):
  File "/srv/lr02/fuite.py", line 8, in <module>
  File "/usr/lib/python3.13/socket.py", line 295, in accept
OSError: [Errno 24] Too many open files
lr02-fuite.service: Main process exited, code=exited, status=1/FAILURE
lr02-fuite.service: Failed with result 'exit-code'.
```

La démarche générale tient en quatre temps. Mesurer la pente, en descripteurs par heure,
et la comparer à la limite pour savoir combien de temps il reste. Classer par type avec
`lsof -p` : des sockets en CLOSE-WAIT pointent un `close()` oublié côté serveur, des
fichiers marqués `(deleted)` un journal tourné que le service n'a pas rouvert, des tubes
un processus enfant mal géré. Corriger le code. En attendant, relever `LimitNOFILE=` ou
redémarrer à heure fixe sont des mesures d'urgence, à présenter comme telles.

## Vérifie-le toi-même

Copie le service et le client. Avant de lancer quoi que ce soit, prédis combien de
descripteurs le service aura après quarante connexions.

```bash
cd /srv/lr02
cat > fuite.py <<'EOF'
import socket
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", 18014))
s.listen()
clients = []
while True:
    c, _ = s.accept()        # accepte...
    c.recv(100)
    clients.append(c)        # ...et ne ferme jamais : la fuite
EOF
cat > client.py <<'EOF'
import socket, sys
for _ in range(int(sys.argv[1])):
    c = socket.create_connection(("127.0.0.1", 18014))
    c.sendall(b"bonjour\n")
    c.close()                # le client ferme proprement
EOF
```

- `cat > fichier <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.

```bash
sudo systemd-run --unit lr02-fuite -p LimitNOFILE=64 -p User=admin python3 /srv/lr02/fuite.py
P=$(systemctl show -p MainPID --value lr02-fuite); echo "MainPID $P"
```

- `systemd-run --unit lr02-fuite` : lance le programme comme service transitoire.
- `-p LimitNOFILE=64` : limite le service à 64 descripteurs.
- `-p User=admin` : exécute le service sous le compte `admin` plutôt que root.
- `systemctl show -p MainPID --value` : n'affiche que la valeur du PID principal.

```bash
ls /proc/$P/fd | wc -l
python3 client.py 20; ls /proc/$P/fd | wc -l
python3 client.py 20; ls /proc/$P/fd | wc -l
```

- `ls /proc/$P/fd | wc -l` : compte les descripteurs ouverts ; `wc -l` compte les lignes.
- `client.py 20` : vingt connexions qui envoient un message et ferment.

Les comptes sont ceux de la section précédente, 4, 24 et 44. Classe ensuite les
descripteurs et les connexions.

```bash
ss -tanp state close-wait 'sport = :18014' | head -4
lsof -p $P | awk 'NR>1 {print $5}' | sort | uniq -c
```

- `ss -tanp` : sockets TCP, `-t`, dans tous les états, `-a`, sans résolution, `-n`, avec
  le processus, `-p`.
- `state close-wait` : ne garde que les connexions en CLOSE-WAIT.
- `lsof -p $P` : liste les fichiers ouverts par ce processus.
- `awk 'NR>1 {print $5}'` : saute l'en-tête et garde la colonne TYPE.
- `sort | uniq -c` : regroupe et compte chaque type.

```console
lsof: WARNING: can't stat() tracefs file system /sys/kernel/debug/tracing
      Output information may be incomplete.
      1 CHR
      2 DIR
     41 IPv4
      8 REG
      2 unix
```

Les 41 sockets IPv4 sont la socket d'écoute et les 40 connexions fuies ; les lignes `REG`
et `DIR` comptent aussi l'exécutable, les bibliothèques et les répertoires courant et
racine. Envoie trente connexions de plus, puis lis l'état et le journal.

```bash
python3 client.py 30; sleep 1
systemctl is-active lr02-fuite
journalctl -u lr02-fuite --no-pager -o cat | tail -6
sudo systemctl reset-failed lr02-fuite
```

- `sleep 1` : laisse au service le temps de mourir et à systemd celui de le constater ;
  sans cette pause, un essai a encore affiché `active`.
- `systemctl is-active` : affiche l'état de l'unité, ici `failed`.
- `journalctl -u lr02-fuite` : journal de cette unité ; `--no-pager` sans pagineur ; `-o cat`
  le message seul, sans date ni nom de machine.
- `reset-failed` : efface la trace d'échec de l'unité transitoire.

## Idée reçue

« Too many open files, il suffit de relever la limite. » Si le nombre de descripteurs
suit le total des requêtes reçues, chaque limite sera atteinte : 64 en quelques secondes
ici, 524288 en quelques jours ailleurs. Relever la limite est légitime pour un vrai besoin,
décrit dans [[fd-trop-de-fichiers]], pas pour une fuite.

## Relances probables

- **Comment distinguer une fuite d'une montée de charge ?** Compare le nombre de
  descripteurs au nombre de connexions actives : une fuite garde ses descripteurs quand
  la charge retombe, et `ss` montre des connexions mortes, en CLOSE-WAIT.
- **Et si ce sont des fichiers `(deleted)` ?** Le service garde ouvert un fichier que
  quelqu'un a supprimé, souvent un journal tourné : l'espace disque n'est pas libéré tant
  que le descripteur reste ouvert. La recherche de qui tient quoi est décrite dans
  [[fd-qui-tient]].
- **Pourquoi pas un redémarrage nocturne ?** Il masque la pente sans la corriger, et une
  pointe de trafic peut atteindre la limite entre deux redémarrages.

## Ce qui distingue une réponse senior

Un senior chiffre et surveille. Il exporte le nombre de descripteurs par processus et sa
limite, alerte sur la pente plutôt que sur un seuil, et calcule le temps restant avant la
chute. Il sait que CLOSE-WAIT accuse l'application locale, qui n'a pas fermé, et non le réseau
ni le client. Il sait aussi
qu'une erreur `EMFILE` dans `accept()` peut être pire qu'une mort franche : la connexion
reste dans la file d'attente de la socket d'écoute, donc un serveur qui attrape l'erreur
et réessaie aussitôt échoue de nouveau, en boucle, sans servir personne. Dans la VM, une
telle boucle a échoué 2,6 millions de fois en trois secondes, pendant que `ss -ltn`
montrait la connexion en attente dans la colonne Recv-Q de la socket d'écoute. Enfin,
il corrige à la source, par une gestion de contexte qui ferme la socket même en cas
d'exception, et ajoute un test qui compte les descripteurs avant et après mille requêtes.

## Sources

- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html — proc_pid_fd(5) : une entrée par descripteur ouvert, `socket:[inode]` pour une socket.
- #link https://man7.org/linux/man-pages/man5/proc_pid_limits.5.html — proc_pid_limits(5) : les limites de ressources du processus, dont « Max open files ».
- #link https://man7.org/linux/man-pages/man8/ss.8.html#STATE-FILTER — ss(8), STATE-FILTER : filtre par état TCP, dont `close-wait`.
- #link https://man7.org/linux/man-pages/man8/lsof.8.html#OUTPUT — lsof(8), OUTPUT : colonnes FD et TYPE, dont `IPv4`, `REG`, `DIR`, `CHR` et `unix`.
- #link https://man7.org/linux/man-pages/man2/accept.2.html#ERRORS — accept(2), ERRORS : `EMFILE` quand la limite de descripteurs du processus est atteinte.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#LimitCPU= — systemd.exec(5), `LimitNOFILE=` : limite de descripteurs d'un service.
- #link https://man7.org/linux/man-pages/man2/listen.2.html#DESCRIPTION — listen(2) : la file des connexions en attente d'`accept()` sur une socket d'écoute.
