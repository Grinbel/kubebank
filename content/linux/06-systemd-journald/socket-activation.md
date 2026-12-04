---
id: sysd-socket-activation
titre: "Qu'est-ce que l'activation par socket, et qu'apporte-t-elle ?"
niveau: 3
tags: [systemd, socket, activation, listen-fds]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu comprends qui ouvre la socket et comment le service la reçoit :
systemd écoute, puis transmet un descripteur déjà ouvert. Il attend la différence entre
`Accept=no` et `Accept=yes`, et les bénéfices réels, démarrage à la demande et
parallélisme sans ordre explicite. Répondre « systemd fait un proxy vers le service »
montre que le mécanisme n'est pas compris.

## Réponse en 30 secondes

Avec l'activation par socket, c'est systemd qui crée la socket d'écoute, décrite dans
une unité `.socket`, dès le démarrage. Le service n'est pas lancé. À la première
connexion, systemd démarre le service et lui passe la socket déjà ouverte en héritage, à
partir du descripteur 3, avec les variables `LISTEN_FDS` et `LISTEN_PID` ; la fonction
`sd_listen_fds()` les lit. Avec `Accept=no`, le défaut, un seul service reçoit la socket
d'écoute et accepte lui-même les connexions. Avec `Accept=yes`, systemd accepte chaque
connexion et lance une instance de service par connexion, comme inetd. Le bénéfice : les
clients peuvent se connecter avant que le serveur soit prêt, leurs connexions attendent
dans la file du noyau, donc on peut démarrer en parallèle sans `After=`.

## Comprendre

Sur la VM de labo, `lr06-echo.socket` écoute sur 127.0.0.1:7777. Le service associé,
`lr06-echo.service`, est un petit serveur Python qui renvoie en majuscules ce qu'il
reçoit. Juste après `systemctl start lr06-echo.socket`, le service est arrêté, et pourtant
le port est ouvert : c'est le PID 1 qui le tient.

```console
$ systemctl is-active lr06-echo.socket lr06-echo.service
active
inactive
$ sudo ss -ltnp "sport = :7777"
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      4096       127.0.0.1:7777      0.0.0.0:*    users:(("systemd",pid=1,fd=75))
```

Une première connexion avec `nc` reçoit sa réponse, et le service est apparu entre
temps. La même socket est maintenant tenue par deux processus : systemd, qui la garde,
et Python, qui l'a reçue comme descripteur 3.

```console
$ echo bonjour | nc -q1 127.0.0.1 7777
BONJOUR
$ sudo ss -ltnp "sport = :7777"
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      4096       127.0.0.1:7777      0.0.0.0:*    users:(("python3",pid=2643,fd=3),("systemd",pid=1,fd=75))
```

```diagram
type: sequence
caption: systemd écoute à la place du service, le démarre à la première connexion et lui passe la socket ouverte comme descripteur 3.
actors: [client, noyau, systemd PID 1, lr06-echo.service]
steps:
  - systemd PID 1 -> noyau: socket, bind 127.0.0.1:7777, listen
  - client -> noyau: connexion TCP
  - note noyau: connexion en file d'attente
  - noyau --> systemd PID 1: la socket devient lisible
  - systemd PID 1 => lr06-echo.service: fork, exec, fd 3 = socket
  - note lr06-echo.service: LISTEN_FDS=1, LISTEN_PID
  - lr06-echo.service -> noyau: accept() sur le fd 3
  - lr06-echo.service --> client: BONJOUR
```

Le mécanisme repose sur l'héritage des descripteurs. systemd ouvre la socket, puis, au
moment de lancer le service, la place au descripteur 3 du nouveau processus et pose deux
variables d'environnement : `LISTEN_FDS`, le nombre de sockets passées, et `LISTEN_PID`,
le PID à qui elles sont destinées, pour qu'un processus enfant ne les prenne pas pour
lui. Le service n'appelle ni `socket()` ni `bind()` : il construit son objet socket à
partir du descripteur 3, ce que fait `sd_listen_fds()` en C, et appelle `accept()`.

Les clients ne perdent rien pendant le démarrage. La connexion est acceptée par le noyau
dans la file d'attente de la socket d'écoute dès la poignée de main TCP, avant même que
le service existe. Quand le service appelle `accept()`, il trouve la connexion qui
attendait. C'est ce qui rend les `After=` inutiles entre un client et un serveur activé
par socket : toutes les sockets sont créées très tôt au démarrage, les services partent
en parallèle, et un client trop rapide attend simplement dans la file.

Le service peut aussi s'arrêter ou planter sans fermer le port, puisque systemd le
garde : la connexion suivante relance le service. C'est utile pour un service rarement
utilisé, qui ne consomme rien tant que personne ne l'appelle.

`Accept=yes` change le modèle. systemd appelle lui-même `accept()` et lance, pour chaque
connexion, une instance d'un service gabarit `nom@.service`, avec la connexion sur
l'entrée standard. Sur la VM, deux connexions simultanées à `lr06-tr.socket` créent deux
unités, `lr06-tr@0-127.0.0.1:7778-127.0.0.1:53414.service` et
`lr06-tr@1-127.0.0.1:7778-127.0.0.1:53428.service`. C'est simple mais coûteux, un
processus par connexion. La page de manuel de la version 257 recommande donc `Accept=no`
pour tout nouveau démon ; la version actuelle nuance, et garde `Accept=yes` pour un service
rarement appelé, plus simple à écrire et à isoler.

## Vérifie-le toi-même

Crée les deux unités et le programme. Le service n'a pas de section `[Install]` : c'est
la socket qu'on active.

```text
# /etc/systemd/system/lr06-echo.socket
[Unit]
Description=lr06-echo : socket d ecoute

[Socket]
ListenStream=127.0.0.1:7777

[Install]
WantedBy=sockets.target

# /etc/systemd/system/lr06-echo.service
[Unit]
Description=lr06-echo : service active par socket

[Service]
ExecStart=/usr/bin/python3 -u /srv/lr06/echo.py
```

```text
# /srv/lr06/echo.py
import os, socket
print("LISTEN_PID=%s LISTEN_FDS=%s pid=%d" % (os.environ["LISTEN_PID"], os.environ["LISTEN_FDS"], os.getpid()))
srv = socket.socket(fileno=3)          # le descripteur 3 recu de systemd
while True:
    conn, _ = srv.accept()
    conn.sendall(conn.recv(1024).upper())
    conn.close()
```

Démarre la socket seule.

```bash
sudo systemctl daemon-reload
sudo systemctl start lr06-echo.socket
sudo ss -ltnp "sport = :7777"
```

- `start lr06-echo.socket` : crée la socket d'écoute ; le service associé, de même nom, n'est pas lancé.
- `ss -ltnp` : `-l` sockets en écoute, `-t` TCP, `-n` sans résolution de noms, `-p` processus qui tient la socket.
- `"sport = :7777"` : filtre sur le port local 7777.

Prédis quel processus apparaîtra dans la colonne `Process` avant et après une connexion.

```bash
echo bonjour | nc -q1 127.0.0.1 7777
journalctl -u lr06-echo.service -o short-precise --no-pager | tail -2
```

- `nc -q1` : envoie l'entrée standard, puis attend une seconde après la fin de l'entrée avant de fermer.
- `-u lr06-echo.service` : entrées du service.
- `-o short-precise` : horodatage à la microseconde.
- `--no-pager` : écrit directement sans passer par `less`.
- `tail -2` : les deux dernières lignes.

```console
BONJOUR
Dec 04 08:44:24.480660 labo systemd[1]: Started lr06-echo.service - lr06-echo : service active par socket.
Dec 04 08:44:24.532615 labo python3[2643]: LISTEN_PID=2643 LISTEN_FDS=1 pid=2643
```

`LISTEN_PID` égale le PID du service : la socket lui est bien destinée. Regarde enfin la
socket du côté systemd.

```bash
systemctl status lr06-echo.socket --no-pager | head -6
```

- `head -6` : les six premières lignes de l'état ; `--no-pager` écrit sans passer par `less`.

```console
● lr06-echo.socket - lr06-echo : socket d ecoute
     Loaded: loaded (/etc/systemd/system/lr06-echo.socket; disabled; preset: enabled)
     Active: active (running) since Fri 2026-12-04 08:44:24 UTC; 1s ago
 Invocation: 6b15d559698049a3ba63fd17f9433065
   Triggers: ● lr06-echo.service
     Listen: 127.0.0.1:7777 (Stream)
```

Nettoie avec `sudo systemctl stop lr06-echo.service lr06-echo.socket`, puis supprime les
fichiers et `/srv/lr06`.

## Idée reçue

« L'activation par socket ajoute un proxy, donc de la latence. » systemd ne relaie aucun
octet : il passe la socket elle-même au service, qui lit et écrit directement. Après le
premier démarrage, le chemin est exactement celui d'un serveur qui aurait ouvert son port
seul. Le proxy existe, `systemd-socket-proxyd`, mais c'est un outil à part, pour les
programmes qui ne savent pas recevoir une socket.

## Relances probables

- **Pourquoi arrêter le service ne libère-t-il pas le port ?** Parce que la socket
  appartient à l'unité `.socket` ; il faut arrêter les deux, sinon la connexion suivante
  relance le service.
- **Quel service connais-tu qui fonctionne ainsi sur Debian ?** `ssh.socket` existe à côté
  de `ssh.service`, désactivé par défaut sur la VM ; `systemd-journald` reçoit aussi les
  journaux par des sockets activées.
- **Quel rapport avec le Type= du service ?** Avec une socket prête d'avance, même un
  `Type=simple` suffit pour que les clients n'échouent pas ; voir [[sysd-types]].

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.socket.5.html#OPTIONS — systemd.socket(5), « Options » : `ListenStream=`, `Accept=` (non par défaut, instance par connexion si oui ; `Accept=no` préférable pour un service sollicité, `Accept=yes` pour un service rarement utilisé).
- #link https://man7.org/linux/man-pages/man5/systemd.socket.5.html#DESCRIPTION — systemd.socket(5), « Description » : le service de même nom est activé par la socket, et un gabarit `@` est requis avec `Accept=yes`.
- #link https://man7.org/linux/man-pages/man3/sd_listen_fds.3.html#DESCRIPTION — sd_listen_fds(3) : sockets passées à partir du descripteur 3, `LISTEN_FDS` et `LISTEN_PID`.
- #link https://man7.org/linux/man-pages/man2/listen.2.html#NOTES — listen(2), « Notes » : sous Linux, la file d'attente de la socket d'écoute contient les connexions complètement établies qui attendent un `accept()`.
- #link https://man7.org/linux/man-pages/man8/ss.8.html#OPTIONS — ss(8) : options `-l`, `-t`, `-n`, `-p`.
