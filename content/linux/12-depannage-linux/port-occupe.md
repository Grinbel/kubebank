---
id: diag-port-occupe
titre: "« Address already in use », ou un service qui ne répond pas sur son port : qui écoute, et sur quelle adresse ?"
niveau: 3
tags: [ss, socket, ports, descripteurs]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu identifies le processus propriétaire d'un port avec `ss`, et que tu
lis l'adresse locale : 127.0.0.1 n'est pas 0.0.0.0. Il attend aussi le cas d'un port tenu
par un processus inattendu, un enfant qui a hérité de la socket après la mort du parent.
Proposer de « changer de port » ou de redémarrer la machine sans savoir qui tient le port
inquiète.

## Réponse en 30 secondes

Je lance `sudo ss -tlnp` : il liste les sockets TCP en écoute, l'adresse locale et le
processus qui les détient. L'adresse dit qui peut se connecter : 127.0.0.1 n'accepte que la
machine elle-même, 0.0.0.0 toutes ses interfaces. Un service qui écoute sur 127.0.0.1 marche
donc en local et refuse tout de l'extérieur. Si `bind` échoue avec « Address already in
use », c'est qu'une socket écoute déjà sur ce port, parfois un enfant qui a hérité du
descripteur et survit à son parent : `ss -p` le nomme. Les connexions en TIME-WAIT, elles, ne
bloquent pas un serveur qui pose `SO_REUSEADDR`.

## Comprendre

Dans la VM, un service `lr12-web` écoute sur le port 8012. `curl` vers 127.0.0.1 répond 200 ;
vers l'adresse de la VM, il échoue aussitôt, code 7, sans délai d'attente. `ss -tln` montre
pourquoi : `127.0.0.1:8012`. Le service n'a jamais écouté sur l'interface réseau, et le noyau
répond à la connexion entrante par un refus, puisque personne n'écoute à cette adresse.

L'adresse locale d'une socket en écoute est un filtre. 0.0.0.0, ou `[::]` en IPv6, accepte
les connexions destinées à n'importe quelle adresse de la machine. Une adresse précise
n'accepte que celles qui visent cette adresse. C'est le premier réflexe quand un service
« tourne » mais que personne ne le joint : le processus est vivant, `systemctl status` est
vert, et pourtant il écoute au mauvais endroit, souvent à cause d'une valeur par défaut
prudente. Le domaine Réseau détaille ce que signifie l'adresse d'écoute dans [[tcp-ports]].

Le second cas est le port tenu par un processus qu'on n'attendait pas. Dans la VM, un petit
serveur Python ouvre le port 8013, puis lance un travailleur, `sleep 600`, en lui transmettant
le descripteur de la socket, comme le fait un démon écrit sans le drapeau `O_CLOEXEC`.

```diagram
type: blocks
caption: Le parent meurt, mais l'enfant garde le descripteur 3 ; la socket reste en écoute tant qu'un descripteur y pointe.
nodes:
  - {id: parent, label: "python3, PID 13252", sub: "tué par kill", at: [1, 1], style: muted}
  - {id: enfant, label: "sleep, PID 13254", sub: "fd 3 hérité, PPID 1", at: [1, 2], style: ext}
  - {id: sock, label: "socket:[88030]", sub: "LISTEN 127.0.0.1:8013", at: [2, 1], style: accent}
  - {id: neuf, label: nouveau serveur, sub: "bind 8013 : errno 98", at: [3, 1]}
edges:
  - parent --> sock: fd 3 fermé à sa mort
  - enfant -> sock: fd 3 ouvert
  - neuf -> sock: Address already in use
```

Un descripteur de fichier survit à `fork` et à `execve` tant qu'il ne porte pas le drapeau
close-on-exec. La socket est un objet du noyau : elle reste ouverte, et en écoute, tant
qu'un seul descripteur y pointe. Quand le parent meurt, le port reste donc pris, et
`ss -tlnp` ne montre plus que `sleep`, rattaché au PID 1. Le nouveau serveur reçoit
« Address already in use », l'erreur EADDRINUSE de `bind`. Tuer l'enfant libère le port.

Reste la confusion avec TIME-WAIT. Après la fermeture d'une connexion, son côté actif garde
quelques dizaines de secondes une trace de la connexion. Elle peut gêner un serveur qui
redémarre sans poser `SO_REUSEADDR`, mais cette option ne contourne jamais une socket
réellement en écoute, comme le précise socket(7). Le serveur Python de la démonstration pose
d'ailleurs `SO_REUSEADDR`, et `bind` échoue quand même.

## Vérifie-le toi-même

Lance un serveur web sur l'adresse de bouclage seulement.

```bash
sudo mkdir -p /srv/lr12
sudo systemd-run --unit lr12-web python3 -m http.server 8012 --bind 127.0.0.1 --directory /srv/lr12
```

- `mkdir -p` : crée le dossier servi, sans erreur s'il existe déjà.
- `systemd-run --unit lr12-web` : lance la commande comme service transitoire.
- `python3 -m http.server 8012` : petit serveur HTTP sur le port 8012.
- `--bind 127.0.0.1` : n'écoute que sur l'adresse de bouclage ; `--directory` : dossier servi.

Prédis la colonne « Local Address », puis vérifie, avec et sans les droits de root.

```bash
ss -tln "sport = :8012"; sudo ss -tlnp "sport = :8012"
```

- `ss -tln` : sockets TCP (`-t`), en écoute (`-l`), adresses et ports en chiffres (`-n`).
- `-tlnp` : la même chose avec `-p`, le processus et son descripteur, visibles pour tous les processus seulement en root.
- `"sport = :8012"` : filtre sur le port local.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 0      5          127.0.0.1:8012      0.0.0.0:*   
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess                            
LISTEN 0      5          127.0.0.1:8012      0.0.0.0:*    users:(("python3",pid=13113,fd=3))
```

Essaie d'ouvrir le même port, puis joins le service par les deux adresses.

```bash
python3 -m http.server 8012 --bind 127.0.0.1 2>&1 | tail -1
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8012/; curl -s -o /dev/null -w "%{http_code}\n" "http://$(hostname -I | cut -d" " -f1):8012/"; echo "code retour : $?"
```

- `2>&1 | tail -1` : garde la dernière ligne de l'erreur.
- `curl -s` : silencieux ; `-o /dev/null` : jette le corps de la réponse.
- `-w "%{http_code}\n"` : affiche le code HTTP, 000 si aucune réponse.
- `hostname -I | cut -d" " -f1` : première adresse IP de la VM.

```console
OSError: [Errno 98] Address already in use
200
000
code retour : 7
```

Le code 7 de `curl` signifie « impossible de se connecter ». Arrête le service, puis écris
le serveur qui transmet sa socket à un enfant : `pass_fds` garde le descripteur de la socket
ouvert dans le processus `sleep`.

```bash
sudo systemctl stop lr12-web
sudo tee /srv/lr12/serveur.py >/dev/null <<'EOF'
import socket, subprocess, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", 8013))
s.listen()
# un « travailleur » lancé sans fermer le descripteur de la socket
subprocess.Popen(["sleep", "600"], pass_fds=(s.fileno(),))
time.sleep(600)
EOF
```

- `systemctl stop` : arrête le service et tous les processus de son cgroup.
- `tee … >/dev/null <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.

```bash
setsid -f python3 /srv/lr12/serveur.py </dev/null >/dev/null 2>&1; sleep 1; ss -tlnp "sport = :8013"
```

- `setsid -f` : lance le programme dans une nouvelle session, détaché du shell.
- `</dev/null >/dev/null 2>&1` : ne garde aucun lien avec le terminal de la session.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess                                                     
LISTEN 0      128        127.0.0.1:8013      0.0.0.0:*    users:(("sleep",pid=13254,fd=3),("python3",pid=13252,fd=3))
```

Deux processus partagent la socket. Tue le parent et prédis ce qui reste ; remplace 13252
et 13254 par les PID que `ss` affiche chez toi.

```bash
kill 13252; sleep 0.5; ss -tlnp "sport = :8013"; ps -o pid,ppid,stat,cmd -p 13254
python3 -m http.server 8013 --bind 127.0.0.1 2>&1 | tail -1
```

- `kill 13252` : envoie SIGTERM au serveur parent.
- `ps -o pid,ppid,stat,cmd` : colonnes PID, parent, état et commande ; `-p` : ce PID seulement.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess                          
LISTEN 0      128        127.0.0.1:8013      0.0.0.0:*    users:(("sleep",pid=13254,fd=3))
    PID    PPID STAT CMD
  13254       1 S    sleep 600
OSError: [Errno 98] Address already in use
```

```bash
ls -l /proc/13254/fd; kill 13254
```

- `ls -l /proc/13254/fd` : les descripteurs ouverts de l'enfant et leur cible.

```console
total 0
lr-x------ 1 admin admin 64 Dec  4 08:51 0 -> /dev/null
l-wx------ 1 admin admin 64 Dec  4 08:51 1 -> /dev/null
l-wx------ 1 admin admin 64 Dec  4 08:51 2 -> /dev/null
lrwx------ 1 admin admin 64 Dec  4 08:51 3 -> socket:[88030]
```

## Idée reçue

« Address already in use, c'est TIME-WAIT, il suffit d'attendre une minute. » Si `ss -tlnp`
montre une socket en écoute sur ce port, attendre ne changera rien : un processus la tient,
et il faut le nommer. TIME-WAIT ne bloque qu'un serveur qui oublie `SO_REUSEADDR`, et ne se
voit pas dans la liste des sockets en écoute.

## Relances probables

- **Refus immédiat ou délai d'attente : que t'apprend chacun ?** Le refus vient d'une machine
  joignable où rien n'écoute ; le délai d'attente, d'un filtrage ou d'une route absente, voir
  [[tcp-refused-timeout]].
- **Que partagent un parent et son enfant après `fork` ?** Tous les descripteurs ouverts,
  sockets comprises, voir [[fd-heritage-fork]].
- **Pourquoi TIME-WAIT existe-t-il ?** Pour absorber les segments retardés de l'ancienne
  connexion et garantir la fermeture, voir [[tcp-time-wait]].
- **Et sans `ss` ?** `lsof -i :8012` donne la même information, et `/proc/net/tcp` liste les
  sockets avec leur inode, à rapprocher des liens `socket:[…]` de `/proc/PID/fd`. La méthode
  réseau complète est dans [[dep-methode]].

## Sources

- #link https://man7.org/linux/man-pages/man8/ss.8.html#OPTIONS — ss(8), options `-t`, `-l`, `-n`, `-p` et filtres sur les ports.
- #link https://man7.org/linux/man-pages/man7/socket.7.html#DESCRIPTION — socket(7), `SO_REUSEADDR` : la réutilisation est permise sauf quand une socket active est en écoute sur l'adresse.
- #link https://man7.org/linux/man-pages/man2/bind.2.html#ERRORS — bind(2), `EADDRINUSE` : l'adresse locale est déjà utilisée.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_CLOEXEC` : le descripteur est fermé à l'`execve`, sinon il reste ouvert dans le nouveau programme.
- #link https://man7.org/linux/man-pages/man7/ip.7.html#DESCRIPTION — ip(7), `INADDR_ANY` : une socket liée à cette adresse reçoit sur toutes les interfaces locales.
