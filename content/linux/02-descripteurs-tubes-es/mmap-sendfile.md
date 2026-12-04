---
id: fd-mmap-sendfile
titre: "Servir un fichier sans le copier : mmap, sendfile, splice ?"
niveau: 4
tags: [sendfile, mmap, splice, zero-copie]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où passent les octets quand un serveur envoie un fichier :
avec `read` et `write`, ils traversent la mémoire du programme ; avec `sendfile` ou
`splice`, ils restent dans le noyau. Il attend aussi le prix de `mmap`, le signal SIGBUS
quand le fichier projeté rétrécit. Parler de « zéro copie » comme d'une magie, sans dire
ce qui n'est plus copié ni ce qui peut casser, inquiète.

## Réponse en 30 secondes

Envoyer un fichier avec `read` puis `write` fait passer chaque octet du noyau vers un
tampon du programme, puis du programme vers le noyau, avec deux appels système par bloc.
`sendfile` demande au noyau de copier directement d'un descripteur de fichier vers un
autre, souvent une socket, sans passer par la mémoire du programme. `splice` fait de même
quand l'un des deux côtés est un tube, et `copy_file_range` entre deux fichiers, ce
qu'utilise `cp`. `mmap`, lui, projette le fichier dans la mémoire du processus, qui le
lit comme un tableau. Le piège : si un autre processus tronque le fichier, accéder à une
page projetée au-delà de la nouvelle fin tue le processus par SIGBUS.

## Comprendre

Dans la VM de labo, un petit programme Python crée une paire de sockets reliées, puis
envoie un fichier de 1 Mio d'un côté avec la méthode `sendfile` des sockets. Un enfant
lit tout de l'autre côté et compte. Trace les appels `sendfile` du parent.

```console
sendfile(3, 4, [0] => [1048576], 1048576) = 1048576
sendfile(3, 4, [1048576], 1048576)      = 0
reçu 1048576 octets
```

Un seul appel a transféré le mégaoctet entier, du descripteur 4, le fichier, vers le
descripteur 3, la socket. Le second appel renvoie 0, la fin du fichier. Aucun `read()`
n'a ramené les données dans le programme Python.

```diagram
type: blocks
caption: Avec read et write, les octets font l'aller-retour par le programme ; avec sendfile, ils vont du fichier à la socket sans quitter le noyau.
nodes:
  - {id: f, label: "fichier, fd 4", sub: "pages en mémoire noyau", at: [1, 1], style: store}
  - {id: s, label: "socket, fd 3", sub: "tampon d'envoi", at: [3, 1]}
  - {id: u, label: "tampon du programme", sub: "espace utilisateur", at: [2, 2], style: muted}
edges:
  - f => s: sendfile, 1 appel
  - f -> u: read, copie
  - u -> s: write, copie
```

La différence tient au trajet des données. Avec `read()`, le noyau copie les octets du
fichier dans un tampon du programme ; avec `write()`, il les recopie vers le tampon
d'envoi de la socket. Pour un fichier servi tel quel, ces deux copies et ces deux appels
par bloc ne servent à rien. `sendfile(out_fd, in_fd, …)` fait la copie dans le noyau,
d'où son efficacité. `splice()` déplace des octets entre deux descripteurs dont l'un est
un tube, sans copie entre le noyau et le programme. `copy_file_range()` copie entre deux
fichiers ; `cp` de coreutils 9.7 l'emploie dans la VM, un seul appel pour 1 Mio.

`mmap()` prend un autre chemin. Il crée une projection, une plage d'adresses du processus
qui correspond au fichier : lire `m[500000]` lit l'octet 500000 du fichier sans aucun
`read()`. Avec `MAP_SHARED`, les écritures dans la projection remontent dans le fichier et
sont visibles des autres processus qui le projettent. C'est pratique pour une base de
données ou un index, mais le fichier peut changer sous les pieds du programme.

Le même programme Python projette le fichier, vérifie qu'il lit l'octet 500000, puis
tronque le fichier à zéro et relit cet octet.

```console
taille projetée 1048576 octet 500000 lisible True
bash: line 1: 19592 Bus error               python3 bus.py
code 135
```

La page projetée n'a plus de fichier derrière elle. Le noyau envoie SIGBUS, numéro 7, qui
termine le processus ; bash affiche 135, soit 128 plus 7. Aucune exception Python ne
l'attrape : c'est un accès mémoire qui échoue, pas un appel système qui renvoie une
erreur.

## Vérifie-le toi-même

Crée le fichier de test et le programme d'envoi, puis prédis combien d'appels
`sendfile` apparaîtront pour 1 Mio.

```bash
cd /srv/lr02
head -c 1048576 /dev/urandom > gros
cat > sendf.py <<'EOF'
import socket, os
a, b = socket.socketpair()
if os.fork() == 0:                  # enfant : lit tout ce qui arrive
    a.close()
    n = 0
    while d := b.recv(65536):
        n += len(d)
    print("reçu", n, "octets", flush=True)
    os._exit(0)
b.close()
with open("/srv/lr02/gros", "rb") as f:
    a.sendfile(f)                   # le noyau copie du fichier vers la socket
a.close()
os.wait()
EOF
```

- `head -c 1048576 /dev/urandom` : prend 1 048 576 octets aléatoires ; `-c` compte en
  octets.
- `cat > sendf.py <<'EOF'` : écrit le programme placé entre les deux `EOF`.

```bash
strace -e trace=sendfile python3 sendf.py
```

- `strace -e trace=sendfile` : ne trace que l'appel `sendfile`, dans le seul processus
  parent, faute de `-f`.

La sortie est celle de la section précédente. Note le `a.close()` de l'enfant : sans lui,
l'enfant garde une copie de l'autre bout de la paire, ne voit jamais la fin de flux et
attend pour toujours. Regarde ensuite comment `cp` copie.

```bash
strace -e trace=read,write,copy_file_range cp gros gros2 2>&1 | tail -3
```

- `-e trace=read,write,copy_file_range` : ne garde que ces trois appels.
- `2>&1 | tail -3` : passe la trace dans le tube et n'en garde que les trois dernières
  lignes.

```console
copy_file_range(3, NULL, 4, NULL, 9223372035781033984, 0) = 1048576
copy_file_range(3, NULL, 4, NULL, 9223372035781033984, 0) = 0
+++ exited with 0 +++
```

Provoque enfin SIGBUS avec un fichier projeté puis tronqué.

```bash
cat > bus.py <<'EOF'
import mmap, os
f = open("/srv/lr02/gros", "r+b")
m = mmap.mmap(f.fileno(), 0)        # projette le fichier entier en mémoire
print("taille projetée", len(m), "octet 500000 lisible", m[500000] >= 0, flush=True)
os.truncate("/srv/lr02/gros", 0)    # quelqu'un tronque le fichier
print(m[500000])                    # la page n'a plus de fichier derrière elle
EOF
python3 bus.py; echo "code $?"
```

- `mmap.mmap(f.fileno(), 0)` : projette tout le fichier ; 0 veut dire « toute sa taille ».
- `flush=True` : vide le tampon de sortie tout de suite ; sans lui, la ligne serait perdue
  avec le processus tué.
- `echo "code $?"` : affiche le statut du programme.

La sortie est celle de la section précédente. Le fichier `gros` est maintenant vide :
recrée-le avant de relancer `sendf.py`.

## Idée reçue

« Avec `mmap`, lire un fichier est sans risque, c'est juste de la mémoire. » La
projection évite des appels `read()`, mais un fichier tronqué par un autre processus
transforme une simple lecture en SIGBUS, qu'aucun code de retour ne signale : le
programme meurt au lieu de recevoir une erreur.

## Relances probables

- **Comment envoyer un en-tête HTTP puis le fichier avec `sendfile` ?** La page de manuel
  conseille l'option TCP `TCP_CORK` pour que l'en-tête et le début du fichier partent dans
  les mêmes paquets.
- **Et si l'on veut transformer les données, les compresser par exemple ?** Le programme
  doit alors les lire et les modifier lui-même : `sendfile` ne sert qu'à envoyer des
  octets tels qu'ils sont dans le fichier.
- **Quel rapport avec les tubes ?** `splice` exige qu'un des deux descripteurs soit un
  tube, dont le tampon est décrit dans [[fd-tubes]].

## Ce qui distingue une réponse senior

Un senior connaît les limites écrites dans les pages de manuel. Un appel `sendfile`
transfère au plus 0x7ffff000 octets, soit 2 147 479 552, et renvoie le nombre réellement
transféré : il faut boucler. Il peut échouer avec `EINVAL` ou `ENOSYS` selon les
descripteurs, et le programme doit alors revenir à `read` et `write`. Vers une socket ou
un tube qui fait vraiment de la zéro copie, la portion du fichier envoyée ne doit pas
changer avant que le lecteur l'ait consommée. Côté `mmap`, il sait qu'un fichier vidé
par troncature pendant qu'un autre processus le projette tue ce lecteur par SIGBUS ; pour
un fichier que d'autres réécrivent, il préfère la lecture classique, ou un remplacement
par renommage, qui laisse l'ancien inode intact pour ceux qui l'ont ouvert.

## Sources

- #link https://man7.org/linux/man-pages/man2/sendfile.2.html#DESCRIPTION — sendfile(2) : copie entre deux descripteurs dans le noyau, plus efficace que `read` et `write` qui passent par l'espace utilisateur.
- #link https://man7.org/linux/man-pages/man2/sendfile.2.html#NOTES — sendfile(2), NOTES : au plus 0x7ffff000 octets par appel ; `TCP_CORK` pour un en-tête ; repli sur `read` et `write` en cas d'`EINVAL` ou `ENOSYS` ; les données ne doivent pas changer avant consommation en zéro copie.
- #link https://man7.org/linux/man-pages/man2/splice.2.html#DESCRIPTION — splice(2) : déplace des données entre deux descripteurs sans copie entre noyau et espace utilisateur, l'un des deux étant un tube.
- #link https://man7.org/linux/man-pages/man2/copy_file_range.2.html#DESCRIPTION — copy_file_range(2) : copie dans le noyau entre deux descripteurs de fichiers.
- #link https://man7.org/linux/man-pages/man2/mmap.2.html#DESCRIPTION — mmap(2) : `MAP_SHARED` rend les écritures visibles des autres processus et les reporte dans le fichier.
- #link https://man7.org/linux/man-pages/man2/mmap.2.html#ERRORS — mmap(2) : SIGBUS lors d'un accès à une page de la projection située au-delà de la fin du fichier.
- #link https://man7.org/linux/man-pages/man7/signal.7.html — signal(7) : SIGBUS porte le numéro 7 sur x86 et termine le processus.
- #link https://man7.org/linux/man-pages/man2/rename.2.html#DESCRIPTION — rename(2) : la cible existante est remplacée atomiquement.
- #link https://man7.org/linux/man-pages/man2/close.2.html#DESCRIPTION — close(2) : un fichier dont le nom a été retiré n'est supprimé qu'à la fermeture de son dernier descripteur, donc l'ancien inode reste lisible par ceux qui l'ont encore ouvert.
