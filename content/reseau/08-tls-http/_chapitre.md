---
titre: "TLS et HTTP : certificats, SNI, proxys"
resume: >-
  Ce qui se dit entre un client et un serveur web, comment TLS le protège, et pourquoi une
  poignée de main échoue chez un client et pas chez l'autre.
objectifs:
  - lire une requête et une réponse HTTP/1.1, et dire ce que change HTTP/2 ou HTTP/3 ;
  - dérouler une poignée de main TLS 1.3 message par message, mTLS compris ;
  - diagnostiquer une chaîne de certificats incomplète, un nom absent du SAN ou un certificat expiré ;
  - choisir où terminer TLS et expliquer ce qu'un proxy direct ou inverse voit ;
  - mener seul le diagnostic d'une poignée de main qui échoue chez un client.
---

Presque tout le trafic d'une infrastructure cloud est du HTTP chiffré par TLS : les API, les
appels entre microservices, les sondes de santé, les webhooks. Un jury pose ces questions
parce qu'une panne TLS ressemble à une panne réseau, une connexion qui se ferme sans
explication, alors qu'elle se diagnostique en lisant trois lignes de `curl -v`. Le
candidat qui sait dire quel message de la poignée de main a échoué, et pourquoi, gagne
des heures sur un incident.

Trois idées structurent le chapitre. La première est que HTTP est un texte simple dont
TLS chiffre le transport sans le changer. La deuxième est que l'authentification repose
sur une chaîne de signatures, de la feuille présentée par le serveur jusqu'à une racine que
le client connaît déjà : la plupart des erreurs viennent d'un maillon absent, d'un nom qui
ne correspond pas ou d'une date. La troisième est que chaque intermédiaire, répartiteur
ou proxy, choisit s'il ouvre le chiffrement ou s'il le laisse passer, et que ce choix
décide de ce qu'il voit et de ce qu'il peut faire.

## Le banc du chapitre

Les questions vérifiées au laboratoire utilisent un petit banc à part, monté à côté du
laboratoire réseau commun sans le modifier. Il contient deux espaces de noms réseau :
`ch08-cli`, le client en 10.8.0.2, et `ch08-srv`, le serveur en 10.8.0.1 et 10.8.0.3. Une
autorité de certification à deux étages, une racine et un intermédiaire, signe les
certificats de `www.lab.test`, d'`api.lab.test` et d'un client `app-paiement`. HAProxy
répond en HTTP sur le port 80 et en HTTPS sur 443, 8443, 9443 et 10443 ; tinyproxy sert de
proxy direct sur 10.8.0.3:3128. Il faut `haproxy`, `tinyproxy`, `openssl`, `curl` et
`tcpdump`. Si le paquet `tinyproxy` démarre un service système à l'installation, arrête-le
et désactive-le : le banc lance le sien dans `ch08-srv`.

Enregistre ce script sous `/tmp/banc-tls.sh` :

```text
#!/bin/bash
# Banc du chapitre TLS et HTTP : deux netns, une AC à deux étages, HAProxy et tinyproxy.
set -eu
B=/tmp/banc-tls
mkdir -p "$B/pki" && cd "$B/pki"

# 1. L'autorité de certification : une racine, un intermédiaire, trois certificats feuilles.
cle() { openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1.key"; }
cle racine
openssl req -x509 -new -key racine.key -out racine.crt -days 3650 -subj "/CN=Lab Racine" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
cle inter
openssl req -new -key inter.key -out inter.csr -subj "/CN=Lab Intermediaire"
printf 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n' > inter.ext
openssl x509 -req -in inter.csr -CA racine.crt -CAkey racine.key -CAcreateserial \
  -out inter.crt -days 1825 -extfile inter.ext
feuille() { # nom, CN, SAN, durée en jours, usage
  cle "$1"
  openssl req -new -key "$1.key" -out "$1.csr" -subj "/CN=$2"
  printf 'subjectAltName=%s\nextendedKeyUsage=%s\n' "$3" "$5" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA inter.crt -CAkey inter.key -CAcreateserial \
    -out "$1.crt" -days "$4" -extfile "$1.ext"
}
feuille www www.lab.test "DNS:www.lab.test,DNS:lab.test,IP:10.8.0.1" 90 serverAuth
feuille api api.lab.test "DNS:api.lab.test" 90 serverAuth
feuille client app-paiement "DNS:app-paiement.lab.test" 30 clientAuth
cat www.crt inter.crt www.key > www-complet.pem    # feuille + intermédiaire + clé
cat www.crt www.key > www-seul.pem                 # la même, sans intermédiaire
cat api.crt inter.crt api.key > api-complet.pem
cat client.crt client.key > client.pem
cat inter.crt racine.crt > ca-clients.pem

# 2. Le réseau : ch08-cli (10.8.0.2) relié à ch08-srv (10.8.0.1 et 10.8.0.3) par une paire veth.
for n in ch08-cli ch08-srv; do
  ip netns del "$n" 2>/dev/null || true
  ip netns add "$n"
  ip -n "$n" link set lo up
done
ip link add ch08-c netns ch08-cli type veth peer name ch08-s netns ch08-srv
ip -n ch08-cli addr add 10.8.0.2/24 dev ch08-c
ip -n ch08-srv addr add 10.8.0.1/24 dev ch08-s
ip -n ch08-srv addr add 10.8.0.3/24 dev ch08-s
ip -n ch08-cli link set ch08-c up
ip -n ch08-srv link set ch08-s up

# 3. Les serveurs.
cat > "$B/haproxy.cfg" <<CFG
global
    daemon
    pidfile $B/haproxy.pid
defaults
    mode http
    timeout connect 5s
    timeout client 30s
    timeout server 30s
frontend web
    bind 10.8.0.1:80
    bind 10.8.0.1:443 ssl crt $B/pki/www-complet.pem crt $B/pki/api-complet.pem alpn h2,http/1.1
    http-request return status 404 content-type text/plain string "introuvable\n" if { path /absent }
    http-request return status 200 content-type text/plain lf-string "bonjour de %[req.hdr(host)] en %HV\n"
frontend sansinter
    bind 10.8.0.1:8443 ssl crt $B/pki/www-seul.pem
    http-request return status 200 content-type text/plain string "ok\n"
frontend mtls
    bind 10.8.0.1:9443 ssl crt $B/pki/www-complet.pem ca-file $B/pki/ca-clients.pem verify required
    http-request return status 200 content-type text/plain lf-string "client authentifié : %[ssl_c_s_dn(CN)]\n"
frontend tls13seul
    bind 10.8.0.1:10443 ssl crt $B/pki/www-complet.pem ssl-min-ver TLSv1.3
    http-request return status 200 content-type text/plain string "ok\n"
CFG
cat > "$B/tinyproxy.conf" <<CFG
User nobody
Group nogroup
Listen 10.8.0.3
Port 3128
Allow 10.8.0.0/24
ConnectPort 443
ViaProxyName "proxy"
CFG
ip netns exec ch08-srv haproxy -f "$B/haproxy.cfg"
ip netns exec ch08-srv tinyproxy -c "$B/tinyproxy.conf"
echo "banc prêt"
```

```bash
sudo bash /tmp/banc-tls.sh
cd /tmp/banc-tls/pki
```

- `sudo bash /tmp/banc-tls.sh` : lance le script avec les droits root, nécessaires pour créer des netns et des interfaces.
- `cd /tmp/banc-tls/pki` : toutes les commandes du chapitre se lancent depuis le dossier des certificats.

Le script est relançable : il recrée les netns et les certificats à chaque exécution, donc
les dates et les tailles affichées changent d'un montage à l'autre. Pour tout démonter,
arrête les deux serveurs puis supprime les netns.

```bash
sudo ip netns pids ch08-srv | sudo xargs -r kill
sudo ip netns del ch08-cli
sudo ip netns del ch08-srv
```

- `ip netns pids ch08-srv` : liste les processus qui tournent dans le netns `ch08-srv`.
- `xargs -r kill` : envoie le signal d'arrêt à chacun ; `-r` ne lance rien si la liste est vide.
- `ip netns del` : supprime le netns et, avec lui, son extrémité de la paire veth.
