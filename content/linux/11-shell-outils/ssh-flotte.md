---
id: sh-ssh-flotte
titre: "Comment travailles-tu sur cinquante machines en SSH, et pourquoi pas avec une simple boucle shell ?"
niveau: 4
tags: [ssh, proxyjump, controlmaster, flotte]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les options de SSH qui rendent une flotte praticable :
`ProxyJump` pour passer par un bastion, `ControlMaster` pour réutiliser une connexion,
`BatchMode` et `ConnectTimeout` pour qu'un script ne reste jamais bloqué. Il attend surtout
les limites d'une boucle shell, et le moment où l'on passe à un outil de gestion de
configuration. Une boucle `for` séquentielle sans délai d'expiration est la réponse qui
inquiète.

## Réponse en 30 secondes

Je décris la flotte dans `~/.ssh/config` : un `ProxyJump` vers le bastion, `BatchMode yes`
pour qu'aucune question ne bloque un script, `ConnectTimeout` pour qu'une machine éteinte ne
fige pas tout. `ControlMaster` avec `ControlPersist` garde une connexion ouverte et y fait
passer les commandes suivantes, ce qui supprime le coût de l'établissement. Pour une action
ponctuelle, `xargs -P` parallélise. Une boucle shell a des pièges : `ssh` lit l'entrée
standard et vide la liste d'hôtes, l'exécution est séquentielle, et rien ne gère les échecs
partiels ni l'état voulu. Au-delà de quelques commandes, je passe à un outil de gestion de
configuration idempotent.

## Comprendre

Dans la VM, le fichier `hotes` contient trois noms qui désignent tous la machine locale :
`localhost`, `labo` et `127.0.0.1`. Une boucle lit la liste et lance une commande sur
chaque hôte.

```console
$ while read -r h; do ssh -F config "$h" 'echo "$(hostname) via $SSH_CONNECTION"'; done < hotes
labo via ::1 47654 ::1 22
```

Une seule ligne au lieu de trois, et aucune erreur. Le premier `ssh` a hérité de l'entrée
standard de la boucle, c'est-à-dire du fichier `hotes`, et l'a lue jusqu'au bout pour la
transmettre à la commande distante. Le `read` suivant ne trouve plus rien et la boucle
s'arrête. `ssh -n` redirige l'entrée depuis `/dev/null`, et les trois hôtes répondent. Le
même piège guette un script lu sur l'entrée standard : dans la VM, un `ssh` sans `-n`, placé
dans un script passé à `bash -s` par un heredoc, a avalé toutes les lignes qui le suivaient,
même en passant par une connexion maître déjà ouverte.

```diagram
type: blocks
caption: La connexion maître traverse le bastion une fois ; les commandes suivantes passent par sa socket locale sans nouvel échange de clés.
nodes:
  - {id: poste, label: "poste d'admin", sub: "ssh -F config app-1", at: [1, 1], style: ext}
  - {id: sock, label: "socket cm-%C", sub: "ControlMaster auto", at: [1, 2], style: accent}
  - {id: bast, label: rebond, sub: "ProxyJump, -W host:22", at: [2, 1]}
  - {id: a1, label: app-1, at: [3, 1]}
  - {id: a2, label: app-2, at: [3, 2]}
  - {id: a3, label: "app-…", sub: "50 machines", at: [3, 3], style: muted}
edges:
  - poste -> sock: ssh suivants
  - poste -> bast: TCP 22
  - sock --> bast: maître ouvert
  - bast -> a1: transfert TCP
  - bast -> a2
  - bast -> a3
```

Le fichier `config` de la VM décrit le reste. `ProxyJump rebond` fait d'abord une connexion
SSH vers le bastion, puis lui demande un transfert TCP jusqu'à la cible : le mode verbeux
affiche « Setting implicit ProxyCommand from ProxyJump: … -W '[%h]:%p' rebond ». La cible ne
voit jamais ton poste, et tes clés privées restent chez toi, contrairement au transfert
d'agent.

`ControlMaster auto` fait du premier `ssh` une connexion maître qui écoute sur une socket
locale, `ControlPath`. Les `ssh` suivants vers le même hôte passent par cette socket et ouvrent
une nouvelle session dans la connexion existante, sans nouvelle poignée de main TCP ni échange
de clés. `ControlPersist 60s` garde le maître soixante secondes après la dernière session. Dans
la VM, dix commandes vers `app-1` prennent environ 0,09 s avec un maître ouvert et 2,0 s
sans, sur une boucle locale ; à travers un bastion distant, l'écart grandit avec la latence.

Pour la sûreté d'un script, `BatchMode yes` refuse toute question interactive, mot de passe
ou nouvelle clé d'hôte, et fait échouer `ssh` au lieu de l'attendre indéfiniment.
`StrictHostKeyChecking accept-new` ajoute une clé inconnue mais refuse une clé modifiée, ce
qui garde la protection contre une interception. `ConnectTimeout 5` borne l'attente d'une
machine éteinte.

Restent les limites de la boucle elle-même. Elle est séquentielle : cinquante machines à dix
secondes font plus de huit minutes. `xargs -P` lance plusieurs `ssh` en même temps, mais
sans résumé des échecs ni reprise. Côté serveur, `MaxStartups` de sshd vaut par défaut
`10:30:100` : au-delà de dix connexions non encore authentifiées, il en refuse une partie, ce
qui borne le parallélisme vers un même bastion. Surtout, une boucle exécute des commandes ;
elle ne décrit pas un état voulu et ne sait pas ce qu'elle a déjà fait.

## Vérifie-le toi-même

Le compte `lr11-ops` de la VM possède une clé sans phrase de passe, `id_ed25519`, rangée
dans `/srv/lr11/ssh` et autorisée dans son propre `~/.ssh/authorized_keys` : il peut donc se
connecter à lui-même. Dans `/srv/lr11/ssh`, le fichier `hotes` contient les trois noms, un
par ligne, et le fichier `config` décrit le rebond et la flotte.

```bash
cat > config <<'EOF'
Host rebond
    HostName localhost
Host app-*
    HostName localhost
    ProxyJump rebond
Host *
    User lr11-ops
    IdentityFile /srv/lr11/ssh/id_ed25519
    UserKnownHostsFile /srv/lr11/ssh/known_hosts
    BatchMode yes
    StrictHostKeyChecking accept-new
    ConnectTimeout 5
    ControlMaster auto
    ControlPath /srv/lr11/ssh/cm-%C
    ControlPersist 60s
EOF
```

- `cat > config <<'EOF'` : écrit dans `config` les lignes qui suivent, jusqu'à `EOF` ; les
  apostrophes autour du premier `EOF` empêchent le shell de toucher au texte.
- `Host app-*` : bloc appliqué à tout nom qui commence par `app-` ; `Host *` s'applique à
  tous les noms, après les blocs plus précis.

Prédis le nombre de lignes, puis relance la boucle avec `-n`.

```bash
while read -r h; do ssh -n -F config "$h" 'echo "$(hostname) via $SSH_CONNECTION"'; done < hotes
```

- `read -r` : lit une ligne sans interpréter les barres obliques inverses.
- `-n` : redirige l'entrée standard de `ssh` depuis `/dev/null`.
- `-F config` : lit ce fichier de configuration au lieu de `~/.ssh/config`.
- `$SSH_CONNECTION` : variable posée par sshd, adresse et port du client puis du serveur ;
  les guillemets simples la font évaluer sur la machine distante.

```console
labo via ::1 47660 ::1 22
labo via 127.0.0.1 40494 127.0.1.1 22
labo via 127.0.0.1 49424 127.0.0.1 22
```

Au premier contact avec un nom, `ssh` écrit aussi « Warning: Permanently added 'labo'
(ED25519) to the list of known hosts. » : c'est `accept-new` qui enregistre la clé de l'hôte.
`labo` arrive par 127.0.1.1, l'adresse que le fichier `/etc/hosts` de Debian donne au nom de
la machine.

Affiche la configuration effective pour `app-1`, telle que `ssh` la calcule.

```bash
ssh -G -F config app-1 | grep -E '^(hostname|user|proxyjump|controlmaster|controlpath|controlpersist|batchmode|connecttimeout) '
```

- `-G` : affiche la configuration résolue pour cet hôte, sans se connecter.
- `grep -E '^(…) '` : ne garde que les options citées.

```console
user lr11-ops
hostname localhost
batchmode yes
controlmaster auto
controlpath /srv/lr11/ssh/cm-124e129f710377d5f725e391dba089e108115258
connecttimeout 5
controlpersist 60
proxyjump rebond
```

`%C` est devenu une empreinte du nom de la machine locale, de l'hôte, du port, de
l'utilisateur et du rebond, ce qui donne une socket par destination. Vérifie l'état du maître, puis compare la durée de dix commandes.

```bash
ssh -F config -O check app-1
time (for i in $(seq 10); do ssh -F config app-1 true </dev/null; done)
```

- `-O check` : demande au maître s'il est vivant ; `-O exit` l'arrête.
- `time ( … )` : mesure la durée de tout le groupe de commandes.

```console
Master running (pid=37351)

real	0m0.086s
```

Lance la parallélisation par `xargs` sur la liste.

```bash
xargs -P 3 -I{} ssh -n -F config {} 'echo "{} : $(uptime -p)"' < hotes
```

- `-P 3` : jusqu'à trois `ssh` en même temps.
- `-I{}` : remplace `{}` par chaque ligne lue, un lancement par hôte.
- `uptime -p` : durée de fonctionnement, en toutes lettres.

```console
localhost : up 31 minutes
127.0.0.1 : up 31 minutes
labo : up 31 minutes
```

L'ordre des réponses dépend de qui finit le premier, preuve que les connexions tournent en
parallèle. Arrête le maître avec `ssh -F config -O exit app-1`.

## Idée reçue

« Le transfert d'agent avec `ssh -A` est la façon normale de rebondir par un bastion. » Avec
`-A`, quiconque peut contourner les droits de fichiers sur le bastion, root par exemple, peut
utiliser ton agent pendant ta connexion. Il ne lit pas tes clés, mais il s'authentifie
ailleurs en ton nom. La page de manuel de `ssh` recommande elle-même le rebond par `-J`, qui
fait seulement transiter un flux chiffré de bout en bout par le bastion.

## Relances probables

- **Comment éviter que tout s'arrête sur une machine qui ne répond pas ?** `ConnectTimeout`,
  plus `ServerAliveInterval` pour détecter une connexion morte en cours de route.
- **Comment récupérer le code de chaque machine ?** Une boucle qui garde `$?` par hôte, ou
  `xargs`, dont le code passe à 123 si une commande lancée échoue ; les conventions sont
  dans [[sh-code-retour]].
- **Pourquoi la boucle est-elle fragile sur des noms ou des commandes à espaces ?** À cause du
  découpage en mots, voir [[sh-guillemets-expansion]].

## Ce qui distingue une réponse senior

Le senior trace la frontière : SSH et une boucle conviennent pour lire un état ou lancer une
action ponctuelle, pas pour gérer une configuration. Dès qu'il faut un état voulu, une
reprise après un échec partiel, un inventaire et un compte rendu par machine, il passe à un
outil de gestion de configuration idempotent, ou à des images immuables reconstruites plutôt
que modifiées. Il sécurise l'accès : bastion unique, `ProxyJump` plutôt que `-A`,
`StrictHostKeyChecking` jamais à `no`, et il connaît `MaxStartups` quand le parallélisme
sature le bastion.

## Sources

- #link https://man.openbsd.org/ssh_config.5#ProxyJump — ssh_config(5), `ProxyJump` : connexion au bastion puis transfert TCP vers la cible.
- #link https://man.openbsd.org/ssh_config.5#ControlMaster — ssh_config(5), `ControlMaster`, `ControlPath` et `ControlPersist` : partage d'une connexion par une socket locale, maintien en arrière-plan, `%C` recommandé dans le chemin ; section « TOKENS » : `%C` est une empreinte de `%l%h%p%r%j`.
- #link https://man.openbsd.org/ssh_config.5#BatchMode — ssh_config(5), `BatchMode` : désactive les questions interactives, pour les scripts.
- #link https://man.openbsd.org/ssh_config.5#StrictHostKeyChecking — ssh_config(5), `StrictHostKeyChecking` : `accept-new` ajoute les nouvelles clés mais refuse une clé modifiée.
- #link https://man.openbsd.org/ssh_config.5#ConnectTimeout — ssh_config(5), `ConnectTimeout` : délai d'établissement de la connexion et de l'échange initial.
- #link https://man.openbsd.org/ssh.1#n — ssh(1), `-n` : redirige l'entrée standard depuis `/dev/null` ; `-G` affiche la configuration évaluée ; `-A` à activer avec prudence, le rebond `-J` étant plus sûr ; `-O`.
- #link https://man.openbsd.org/sshd_config.5#MaxStartups — sshd_config(5), `MaxStartups` : 10:30:100 par défaut, refus aléatoire des connexions non authentifiées au-delà de dix.
- #link https://man7.org/linux/man-pages/man1/xargs.1.html#EXIT_STATUS — xargs(1), « Exit status » : 123 si une invocation de la commande a renvoyé un code entre 1 et 125 ; `-P` et `-I`.
