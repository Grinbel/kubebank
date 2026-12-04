---
id: lb-ip-source
titre: "Le serveur voit l'adresse du répartiteur, pas celle du client : comment la retrouver ?"
niveau: 2
tags: [repartiteur, x-forwarded-for, proxy-protocol, haproxy]
verifie: labo
---

## Ce que l'intervieweur cherche

La question arrive sous la forme « nos journaux n'affichent qu'une seule adresse, celle du
répartiteur ». Le jury attend la cause, puis les trois familles de solutions avec leur
limite, et surtout la question de confiance : qui a le droit d'écrire l'adresse du client ?

## Réponse en 30 secondes

Un répartiteur mandataire termine la connexion du client et en ouvre une nouvelle vers le
serveur, donc l'adresse source que voit le serveur est la sienne. En HTTP, il ajoute
l'adresse du client dans l'en-tête `X-Forwarded-For` ou `Forwarded`. Pour un autre
protocole, il fait précéder le flux TCP d'une ligne du PROXY protocol qui porte l'adresse
et le port d'origine. Troisième voie, un répartiteur L4 qui ne fait que transmettre les
paquets peut conserver l'adresse source, ou laisser le serveur répondre directement au
client. Dans les deux premiers cas, le serveur ne doit croire l'information que si elle
vient d'un mandataire de confiance, sinon n'importe quel client peut la falsifier.

## Comprendre

Dans le laboratoire, le client 10.11.0.100 passe par HAProxy en 10.11.0.3, en mode HTTP
avec `option forwardfor`. Le serveur `s1` affiche `vu depuis 10.11.0.3` : la connexion
TCP qu'il a reçue vient bien du répartiteur, qui est un mandataire, ou proxy, et ouvre sa
propre connexion. L'adresse du client n'est plus dans l'en-tête IP, elle voyage dans
l'en-tête HTTP `X-Forwarded-For`. Le même client envoie ensuite sa propre ligne
`X-Forwarded-For: 192.0.2.66`, et le serveur, qui lit la première ligne de l'en-tête,
affiche `192.0.2.66`. HAProxy a ajouté la vraie adresse à la suite, mais l'application
naïve a cru le client.

```diagram
type: blocks
caption: L'adresse du client sort de l'en-tête IP au passage du mandataire ; elle doit voyager dans le protocole, ou le répartiteur ne doit pas être un mandataire.
nodes:
  - {id: c, label: client, sub: "10.11.0.100", at: [1, 2], style: ext}
  - {id: l7, label: "mandataire HTTP", sub: "ajoute X-Forwarded-For", at: [2, 1]}
  - {id: l4, label: "mandataire TCP", sub: "envoie PROXY TCP4 …", at: [2, 2], style: accent}
  - {id: nat, label: "L4 sans mandataire", sub: "NLB, DSR", at: [2, 3]}
  - {id: s, label: serveur, sub: "lit l'adresse d'origine", at: [3, 2]}
edges:
  - c -> l7
  - c -> l4
  - c -> nat
  - l7 -> s: "en-tête HTTP"
  - l4 => s: "ligne avant les données"
  - nat -> s: "source IP intacte"
```

La première famille est HTTP. `X-Forwarded-For` est un en-tête répandu mais non normalisé, et
`Forwarded`, défini par la RFC 7239, en est la version normalisée. Chaque mandataire ajoute l'adresse
de celui qui l'a contacté, si bien que l'en-tête finit par lister la chaîne entière. Le
serveur ne doit garder que les entrées ajoutées par ses propres mandataires, en partant de
la fin, et ignorer le reste. La documentation de l'ALB d'AWS met en garde dans les mêmes
termes : les entrées ne sont fiables que si elles viennent de systèmes sûrs.

La deuxième famille sert tout protocole TCP, une base de données, du SMTP ou du TLS que
le répartiteur ne déchiffre pas. Avec `send-proxy`, HAProxy écrit au début de la
connexion une ligne `PROXY TCP4 10.11.0.100 10.11.0.3 53974 81`, l'adresse et le port du
client puis ceux du répartiteur, avant le premier octet du client. La version 2 du
protocole encode la même chose en binaire, et c'est celle qu'utilise le Network Load
Balancer d'AWS. La spécification interdit de deviner si la ligne est présente : le serveur
doit être configuré pour l'attendre, et seulement de la part de sources connues.

La troisième famille évite le mandataire. Un répartiteur L4 qui transmet les paquets en
gardant l'adresse source, comme le NLB avec la conservation de l'adresse client, livre le
vrai client au serveur. Le retour direct, ou DSR pour Direct Server Return, va plus loin :
le serveur répond au client sans repasser par le répartiteur. Le prix est une contrainte
sur le routage du retour, puisque la réponse doit sortir avec l'adresse du service. Le
domaine Kubernetes traite le même problème pour les Services dans [[svc-traffic-policy]].

## Vérifie-le toi-même

Il faut le décor du chapitre, monté dans la première partie de « Vérifie-le toi-même » de
[[lb-l4-l7]]. Cette fois, le répartiteur est `ch11-lb2`. Le port 80 fait du HTTP avec
`option forwardfor` vers `s1` ; le port 81 fait du TCP avec `send-proxy` vers un écouteur
`socat` qui recopie dans un fichier tout ce qu'il reçoit.

```bash
cat > /tmp/ch11-proxy.cfg <<'EOF'
defaults
    timeout connect 2s
    timeout client 30s
    timeout server 30s

frontend l7
    mode http
    bind 10.11.0.3:80
    option forwardfor
    default_backend web

frontend proxy_v1
    mode tcp
    bind 10.11.0.3:81
    default_backend brut

backend web
    mode http
    server s1 10.11.0.11:8080

backend brut
    mode tcp
    server s2 10.11.0.12:8082 send-proxy
EOF
sudo ip netns pids ch11-lb2 | xargs -r sudo kill
sudo ip netns exec ch11-lb2 haproxy -D -f /tmp/ch11-proxy.cfg
sudo ip netns exec ch11-s2 socat -u TCP-LISTEN:8082,reuseaddr OPEN:/tmp/ch11-recu.txt,creat &
```

- `option forwardfor` : ajoute l'en-tête `X-Forwarded-For` avec l'adresse du client.
- `send-proxy` : envoie une ligne du PROXY protocol version 1 au début de chaque connexion
  vers ce serveur.
- `ip netns pids ch11-lb2 | xargs -r sudo kill` : arrête ce qui tournait dans `ch11-lb2` ;
  `-r` ne lance rien si la liste est vide.
- `-D` : arrière-plan ; `-f` : le fichier de configuration.
- `socat -u` : copie dans un seul sens, de la connexion vers le fichier.
- `TCP-LISTEN:8082,reuseaddr` : écoute sur le port 8082 ; `reuseaddr` permet de relancer
  aussitôt.
- `OPEN:/tmp/ch11-recu.txt,creat` : écrit dans ce fichier, créé s'il manque.

Envoie une requête normale, puis une requête où le client écrit lui-même un
`X-Forwarded-For`. Prédis ce que le serveur affichera dans le second cas.

```bash
sudo ip netns exec ch11-c curl -s http://10.11.0.3/
sudo ip netns exec ch11-c curl -s -H "X-Forwarded-For: 192.0.2.66" http://10.11.0.3/
```

- `curl -s` : `-s` masque la barre de progression.
- `-H "X-Forwarded-For: 192.0.2.66"` : ajoute cet en-tête à la requête.

```console
s1 vu depuis 10.11.0.3 XFF=10.11.0.100
s1 vu depuis 10.11.0.3 XFF=192.0.2.66
```

La connexion vient toujours du répartiteur. Dans le second cas, la requête arrivée au
serveur porte deux lignes `X-Forwarded-For`, celle du client puis celle d'HAProxy, et le
serveur de test, qui ne lit que la première, affiche l'adresse inventée. Passe maintenant
par le port 81 et lis ce que l'écouteur a reçu.

```bash
sudo ip netns exec ch11-c curl -s --max-time 1 http://10.11.0.3:81/
cat -A /tmp/ch11-recu.txt
```

- `--max-time 1` : abandonne au bout d'une seconde, puisque l'écouteur ne répond jamais.
- `cat -A` : affiche les caractères invisibles ; `^M$` marque une fin de ligne `\r\n`.

```console
PROXY TCP4 10.11.0.100 10.11.0.3 53974 81^M$
GET / HTTP/1.1^M$
Host: 10.11.0.3:81^M$
User-Agent: curl/8.5.0^M$
Accept: */*^M$
^M$
```

La première ligne n'a pas été envoyée par le client : HAProxy l'a écrite avant la requête,
avec l'adresse et le port source du client. Un serveur qui n'attend pas cette ligne la
prend pour une requête invalide, d'où l'interdiction de l'activer d'un seul côté. Garde
le décor pour la suite.

## Idée reçue

« Il suffit de lire `X-Forwarded-For` pour connaître le client. » L'en-tête est du texte
que n'importe qui peut écrire, comme le montre la deuxième requête. Un contrôle d'accès ou
une limite de débit fondés sur sa première valeur se contournent en une option de `curl`.
Seules les entrées ajoutées par tes propres mandataires sont fiables.

## Relances probables

- **Où place-t-on la confiance en pratique ?** Dans la liste des adresses de mandataires
  de confiance, configurée côté serveur, par exemple le module `realip` de nginx. Le
  serveur ne retient l'en-tête que si la connexion vient de l'une d'elles.
- **Pourquoi le PROXY protocol plutôt qu'un en-tête ?** Parce qu'il marche pour n'importe
  quel protocole TCP et sans déchiffrer TLS, alors qu'un en-tête HTTP demande de lire et
  de modifier la requête.
- **Et si le répartiteur et le serveur ne sont pas d'accord ?** Le serveur rejette la
  connexion ou la prend pour du bruit, ce qui coupe tout le trafic : on active les deux
  côtés dans le même changement. Les autres causes d'erreurs partielles sont dans
  [[lb-panne-partielle]].

## Sources

- #link https://www.haproxy.org/download/2.8/doc/proxy-protocol.txt — Spécification du PROXY protocol, versions 1 et 2 : format de la ligne `PROXY TCP4`, et section 5, ne jamais deviner la présence de l'en-tête et ne l'accepter que de sources connues.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-send-proxy — HAProxy 2.8, option de serveur « send-proxy » : envoyer l'en-tête PROXY version 1 au serveur.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-option%20forwardfor — HAProxy 2.8, « option forwardfor » : ajout de l'en-tête `X-Forwarded-For`.
- #link https://www.rfc-editor.org/rfc/rfc7239.html#section-4 — RFC 7239 : `X-Forwarded-For` est un en-tête non standard ; section 4, l'en-tête normalisé `Forwarded`, auquel chaque mandataire ajoute ses paramètres.
- #link https://nginx.org/en/docs/http/ngx_http_realip_module.html#set_real_ip_from — nginx, module realip, « set_real_ip_from » : les adresses de confiance dont nginx accepte l'adresse client transmise dans un en-tête.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/application/x-forwarded-headers.html — AWS, X-Forwarded headers de l'ALB : l'en-tête n'est fiable que s'il est ajouté par des systèmes sûrs.
- #link https://docs.aws.amazon.com/elasticloadbalancing/latest/network/edit-target-group-attributes.html#client-ip-preservation — AWS, Network Load Balancer, conservation de l'adresse client et PROXY protocol version 2.
- #link https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/#direct-server-return-dsr — Cilium, Direct Server Return : le serveur répond directement au client et l'adresse source du client est conservée.
